export interface RobotsRule {
  allow: boolean;
  pattern: string;
}

export interface RobotsGroup {
  agents: string[];
  rules: RobotsRule[];
  crawlDelaySec: number | null;
}

export interface RobotsFile {
  groups: RobotsGroup[];
}

export type RobotsFetchClass =
  | { kind: "enforced"; body: string }
  | { kind: "absent" }
  | { kind: "forbidden" }
  | { kind: "unavailable"; detail: string };

/**
 * Robots retrieval policy:
 * - 2xx: parse and enforce the matching group for our product token.
 * - 404 and 410: no robots file. Allow URLs that pass the other controls. Status `absent`.
 * - 401 and 403: do not crawl. Status `forbidden`.
 * - Network failure, timeout, SSRF block, 5xx, and other statuses: retrieval failure.
 *   Default crawl policy `abort` fetches no pages. `crawl_with_warning` is manual-only,
 *   blocked for scheduled crawls, and labels the run robots-unverified.
 * - robots.txt redirects are followed only when they stay on the same host, up to 2 hops.
 *   An off-host redirect is a retrieval failure. Another host's rules are not adopted.
 */
export function classifyRobotsResponse(status: number | null, error: string | null): RobotsFetchClass {
  if (error) return { kind: "unavailable", detail: error };
  if (status === 404 || status === 410) return { kind: "absent" };
  if (status === 401 || status === 403) return { kind: "forbidden" };
  if (status != null && status >= 200 && status < 300) return { kind: "enforced", body: "" };
  return { kind: "unavailable", detail: `unexpected_status_${status ?? "none"}` };
}

export function parseRobots(text: string): RobotsFile {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const stripped = line.replace(/#.*$/, "").trim();
    if (!stripped) continue;
    const split = stripped.indexOf(":");
    if (split === -1) continue;
    const field = stripped.slice(0, split).trim().toLowerCase();
    const value = stripped.slice(split + 1).trim();
    if (field === "user-agent") {
      if (!current || current.rules.length > 0 || current.crawlDelaySec != null) {
        current = { agents: [], rules: [], crawlDelaySec: null };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      continue;
    }
    if (!current) continue;
    if (field === "allow") current.rules.push({ allow: true, pattern: value });
    else if (field === "disallow") current.rules.push({ allow: false, pattern: value });
    else if (field === "crawl-delay") {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed >= 0) current.crawlDelaySec = parsed;
    }
  }
  return { groups };
}

export function productToken(userAgent: string): string {
  const token = userAgent.trim().split(/[\s/]/)[0] ?? "";
  return token.toLowerCase();
}

export function robotsAllows(
  file: RobotsFile,
  userAgent: string,
  pathname: string,
): { allowed: boolean; crawlDelaySec: number | null } {
  const token = productToken(userAgent);
  const specific = file.groups.filter((group) => group.agents.some((agent) => agent !== "*" && agent === token));
  const selected = specific.length > 0 ? specific : file.groups.filter((group) => group.agents.includes("*"));
  const rules = selected.flatMap((group) => group.rules);
  const delays = selected.map((group) => group.crawlDelaySec).filter((value): value is number => value != null);
  const crawlDelaySec = delays.length > 0 ? Math.max(...delays) : null;
  let winner: { allow: boolean; length: number } | null = null;
  for (const rule of rules) {
    if (!rule.pattern) continue;
    if (!robotsPatternMatches(rule.pattern, pathname)) continue;
    if (!winner || rule.pattern.length > winner.length || (rule.pattern.length === winner.length && rule.allow)) {
      winner = { allow: rule.allow, length: rule.pattern.length };
    }
  }
  return { allowed: winner ? winner.allow : true, crawlDelaySec };
}

function robotsPatternMatches(pattern: string, pathname: string): boolean {
  let source = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i]!;
    if (char === "*") source += ".*";
    else if (char === "$" && i === pattern.length - 1) source += "$";
    else source += char.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  if (!pattern.endsWith("$")) source += ".*";
  return new RegExp(source).test(pathname);
}

export const ROBOTS_CRAWL_DELAY_CAP_MS = 10_000;
