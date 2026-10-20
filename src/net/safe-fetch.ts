import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";
import { blockedHostname, classifyAddress } from "./blocklist.js";

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type DnsResolver = (hostname: string) => Promise<ResolvedAddress[]>;

export interface SafeFetchOptions {
  userAgent: string;
  timeoutMs: number;
  maxBytes: number;
  allowLoopback: boolean;
  resolve?: DnsResolver;
}

export interface SafeResponse {
  ok: true;
  url: string;
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  truncated: boolean;
  addresses: string[];
}

export interface SafeFailure {
  ok: false;
  url: string;
  error: string;
  blocked: boolean;
  retryable: boolean;
}

const HEADER_ALLOW = [
  "content-type",
  "x-robots-tag",
  "cache-control",
  "last-modified",
  "content-length",
  "location",
  "content-language",
  "etag",
];

const ALLOWED_PORTS = new Set(["", "80", "443"]);

export async function defaultResolve(hostname: string): Promise<ResolvedAddress[]> {
  const records = await dnsLookup(hostname, { all: true, verbatim: true });
  return records.map((record) => ({ address: record.address, family: record.family === 6 ? 6 : 4 }));
}

export function screenUrl(input: string, allowLoopback: boolean): { ok: true; url: URL } | { ok: false; error: string } {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, error: "invalid_url" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, error: "unsupported_scheme" };
  if (url.username || url.password) return { ok: false, error: "url_credentials" };
  if (!ALLOWED_PORTS.has(url.port) && !allowLoopback) return { ok: false, error: "disallowed_port" };
  const hostBlock = blockedHostname(url.hostname);
  if (hostBlock) return { ok: false, error: hostBlock };
  return { ok: true, url };
}

export async function screenDestination(
  input: string,
  allowLoopback: boolean,
  resolve: DnsResolver = defaultResolve,
): Promise<{ ok: true; url: URL; addresses: ResolvedAddress[] } | { ok: false; error: string; blocked: boolean }> {
  const parsed = screenUrl(input, allowLoopback);
  if (!parsed.ok) return { ok: false, error: parsed.error, blocked: true };
  const hostname = parsed.url.hostname;
  let addresses: ResolvedAddress[];
  if (isIP(hostname)) {
    addresses = [{ address: hostname, family: isIP(hostname) === 6 ? 6 : 4 }];
  } else {
    try {
      addresses = await resolve(hostname);
    } catch {
      return { ok: false, error: "unresolvable_host", blocked: false };
    }
  }
  if (addresses.length === 0) return { ok: false, error: "unresolvable_host", blocked: false };
  const verdicts = addresses.map((item) => ({ item, verdict: classifyAddress(item.address) }));
  const blocked = verdicts.filter((item) => item.verdict.blocked);
  const nonLoopbackBlocked = blocked.filter((item) => !item.verdict.loopback);
  const loopback = verdicts.filter((item) => item.verdict.loopback);
  if (nonLoopbackBlocked.length > 0) {
    return { ok: false, error: `blocked_address:${nonLoopbackBlocked[0]!.verdict.reason}`, blocked: true };
  }
  if (loopback.length > 0 && !allowLoopback) {
    return { ok: false, error: "blocked_address:loopback", blocked: true };
  }
  if (loopback.length > 0 && loopback.length !== verdicts.length) {
    return { ok: false, error: "blocked_address:mixed_loopback", blocked: true };
  }
  if (!ALLOWED_PORTS.has(parsed.url.port)) {
    const onlyLoopback = verdicts.every((item) => item.verdict.loopback);
    if (!(allowLoopback && onlyLoopback)) return { ok: false, error: "disallowed_port", blocked: true };
  }
  return { ok: true, url: parsed.url, addresses };
}

export async function safeFetch(input: string, options: SafeFetchOptions): Promise<SafeResponse | SafeFailure> {
  const resolve = options.resolve ?? defaultResolve;
  const screened = await screenDestination(input, options.allowLoopback, resolve);
  if (!screened.ok) {
    return {
      ok: false,
      url: input,
      error: screened.error,
      blocked: screened.blocked,
      retryable: screened.error === "unresolvable_host",
    };
  }
  const pinned = screened.addresses;
  const agent = new Agent({
    connect: {
      lookup: (_hostname, lookupOptions, callback) => {
        const addresses = pinned.map((item) => ({ address: item.address, family: item.family }));
        if (lookupOptions.all) callback(null, addresses);
        else callback(null, addresses[0]!.address, addresses[0]!.family);
      },
    },
  });
  try {
    const response = await undiciFetch(screened.url, {
      method: "GET",
      redirect: "manual",
      headers: {
        "user-agent": options.userAgent,
        accept: "text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5,*/*;q=0.1",
      },
      signal: AbortSignal.timeout(options.timeoutMs),
      dispatcher: agent,
    });
    const limited = await readLimited(response.body as ReadableStream<Uint8Array> | null, options.maxBytes);
    return {
      ok: true,
      url: screened.url.href,
      status: response.status,
      headers: pickHeaders(response.headers as unknown as Headers),
      body: limited.buffer,
      truncated: limited.truncated,
      addresses: pinned.map((item) => item.address),
    };
  } catch (error) {
    const message = error instanceof Error ? error.name : "fetch_failed";
    const retryable = message === "TimeoutError" || message === "AbortError" || message === "TypeError";
    return { ok: false, url: screened.url.href, error: message === "TimeoutError" ? "timeout" : "network_error", blocked: false, retryable };
  } finally {
    await agent.close();
  }
}

function pickHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of HEADER_ALLOW) {
    const value = headers.get(name);
    if (value) out[name] = value.slice(0, 500);
  }
  return out;
}

async function readLimited(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<{ buffer: Buffer; truncated: boolean }> {
  if (!body) return { buffer: Buffer.alloc(0), truncated: false };
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  let truncated = false;
  while (true) {
    const step = await reader.read();
    if (step.done) break;
    const next = Buffer.from(step.value);
    if (total + next.length > maxBytes) {
      chunks.push(next.subarray(0, Math.max(0, maxBytes - total)));
      total = maxBytes;
      truncated = true;
      await reader.cancel();
      break;
    }
    chunks.push(next);
    total += next.length;
  }
  return { buffer: Buffer.concat(chunks), truncated };
}

/**
 * String checks on the URL are the first gate, not the protection boundary.
 * safeFetch resolves the host, rejects private, loopback, link-local, reserved,
 * and metadata destinations, then connects with a lookup that returns only
 * those already screened addresses. Every redirect must call safeFetch again.
 * This does not claim complete SSRF protection: there is no separate egress
 * proxy, and a network that can spoof the pinned address is outside this process.
 */
export const SSRF_CONTROL_SUMMARY =
  "Connection-level DNS pinning after address classification. URL string checks alone are not the control.";
