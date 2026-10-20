import { createHash } from "node:crypto";
import type { CrawlSettings } from "../settings.js";

export interface NormalizedUrl {
  href: string;
  origin: string;
  pathname: string;
  key: string;
}

export function stripFragment(input: string): string {
  const hash = input.indexOf("#");
  return hash === -1 ? input : input.slice(0, hash);
}

export function applyQueryMode(url: URL, settings: Pick<CrawlSettings, "queryMode" | "stripParams">): void {
  if (settings.queryMode === "preserve") return;
  if (settings.queryMode === "strip_all") {
    url.search = "";
    return;
  }
  const remove = new Set(settings.stripParams.map((name) => name.toLowerCase()));
  const kept = [...url.searchParams.entries()].filter(([name]) => !remove.has(name.toLowerCase()));
  url.search = "";
  for (const [name, value] of kept) url.searchParams.append(name, value);
}

export function normalizeUrl(input: string, base: string | undefined, settings: Pick<CrawlSettings, "queryMode" | "stripParams">): NormalizedUrl {
  const absolute = base ? new URL(input, base) : new URL(input);
  absolute.hash = "";
  applyQueryMode(absolute, settings);
  const href = absolute.href;
  return {
    href,
    origin: absolute.origin,
    pathname: absolute.pathname,
    key: href,
  };
}

export function sameOrigin(a: string, b: string): boolean {
  return new URL(a).origin === new URL(b).origin;
}

export function pathExcluded(pathname: string, patterns: string[]): boolean {
  for (const raw of patterns) {
    const pattern = raw.trim();
    if (!pattern) continue;
    if (globToRegExp(pattern).test(pathname)) return true;
  }
  return false;
}

function globToRegExp(pattern: string): RegExp {
  let source = "^";
  for (const char of pattern) {
    if (char === "*") source += ".*";
    else source += char.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  source += "$";
  return new RegExp(source);
}

export function fingerprintHash(payload: string): string {
  return createHash("sha256").update(payload).digest("hex");
}

export function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}
