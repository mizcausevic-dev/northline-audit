import { BlockList, isIP } from "node:net";

const ipv4 = new BlockList();
const ipv6 = new BlockList();

function add4(cidr: string, prefix: number): void {
  ipv4.addSubnet(cidr, prefix, "ipv4");
}
function add6(cidr: string, prefix: number): void {
  ipv6.addSubnet(cidr, prefix, "ipv6");
}

add4("0.0.0.0", 8);
add4("10.0.0.0", 8);
add4("100.64.0.0", 10);
add4("127.0.0.0", 8);
add4("169.254.0.0", 16);
add4("172.16.0.0", 12);
add4("192.0.0.0", 24);
add4("192.0.2.0", 24);
add4("192.168.0.0", 16);
add4("198.18.0.0", 15);
add4("198.51.100.0", 24);
add4("203.0.113.0", 24);
add4("224.0.0.0", 4);
add4("240.0.0.0", 4);
ipv4.addAddress("100.100.100.200", "ipv4");

ipv6.addAddress("::", "ipv6");
ipv6.addAddress("::1", "ipv6");
add6("fc00::", 7);
add6("fe80::", 10);
add6("ff00::", 8);
add6("2001:db8::", 32);

const BLOCKED_HOSTS = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata.goog",
]);

export interface AddressVerdict {
  blocked: boolean;
  loopback: boolean;
  reason: string;
}

function mappedV4(address: string): string | null {
  const lower = address.toLowerCase();
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (dotted?.[1] && isIP(dotted[1]) === 4) return dotted[1];
  return null;
}

export function isLoopbackAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return address.startsWith("127.");
  if (family === 6) {
    const lower = address.toLowerCase();
    if (lower === "::1") return true;
    const mapped = mappedV4(address);
    if (mapped) return mapped.startsWith("127.");
  }
  return false;
}

export function classifyAddress(address: string): AddressVerdict {
  const mapped = mappedV4(address);
  if (mapped) {
    const inner = classifyAddress(mapped);
    return { ...inner, reason: inner.blocked ? `ipv4_mapped:${inner.reason}` : inner.reason };
  }
  const family = isIP(address);
  if (family === 0) return { blocked: true, loopback: false, reason: "not_an_ip" };
  const loopback = isLoopbackAddress(address);
  if (family === 4 && ipv4.check(address, "ipv4")) {
    return { blocked: true, loopback, reason: loopback ? "loopback" : "reserved_or_private_ipv4" };
  }
  if (family === 6 && ipv6.check(address, "ipv6")) {
    return { blocked: true, loopback, reason: loopback ? "loopback" : "reserved_or_private_ipv6" };
  }
  return { blocked: false, loopback, reason: "public" };
}

export function blockedHostname(hostname: string): string | null {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (BLOCKED_HOSTS.has(host)) return "blocked_hostname";
  if (host.endsWith(".localhost")) return "blocked_hostname";
  if (host.endsWith(".local")) return "blocked_hostname";
  return null;
}

export { BLOCKED_HOSTS };
