import { load } from "cheerio";
import { collapseWhitespace } from "../url/normalize.js";

export interface ParsedHeading {
  level: number;
  text: string;
}

export interface ParsedLink {
  rawHref: string;
  anchorText: string;
  rel: string | null;
}

export interface ParsedImage {
  src: string;
  altAttributePresent: boolean;
  altText: string | null;
  emptyAlt: boolean;
}

export interface ParsedHtml {
  title: string | null;
  metaDescription: string | null;
  headings: ParsedHeading[];
  canonicalHref: string | null;
  metaRobots: string | null;
  links: ParsedLink[];
  images: ParsedImage[];
  limitations: string[];
}

const MAX_HEADINGS = 100;
const MAX_LINKS = 200;
const MAX_IMAGES = 100;

export function parseHtml(html: string): ParsedHtml {
  const $ = load(html);
  const limitations: string[] = [];
  const baseHref = $("base[href]").first().attr("href") ?? null;
  if ($("template").length > 0) limitations.push("template_contents_not_extracted");
  if ($("iframe").length > 0) limitations.push("iframes_not_followed");

  const titles = $("title")
    .toArray()
    .map((el) => collapseWhitespace($(el).text()))
    .filter(Boolean);
  if (titles.length > 1) limitations.push("multiple_title_elements_first_used");
  const title = titles[0] ?? null;

  const description = collapseWhitespace($('meta[name="description" i]').first().attr("content") ?? "") || null;
  const canonicals = $('link[rel="canonical" i]')
    .toArray()
    .map((el) => $(el).attr("href")?.trim() ?? "")
    .filter(Boolean);
  if (new Set(canonicals).size > 1) limitations.push("multiple_distinct_canonicals_first_used");
  const canonicalHref = canonicals[0] ?? null;
  const metaRobots = collapseWhitespace($('meta[name="robots" i]').first().attr("content") ?? "") || null;

  const headings: ParsedHeading[] = [];
  $("h1, h2, h3, h4, h5, h6").each((_, el) => {
    if (headings.length >= MAX_HEADINGS) return;
    const level = Number(el.tagName.slice(1));
    const text = collapseWhitespace($(el).text());
    if (text) headings.push({ level, text: text.slice(0, 300) });
  });
  if ($("h1, h2, h3, h4, h5, h6").length > MAX_HEADINGS) limitations.push("headings_truncated");

  const links: ParsedLink[] = [];
  $("a[href]").each((_, el) => {
    if (links.length >= MAX_LINKS) return;
    const rawHref = $(el).attr("href")?.trim() ?? "";
    if (!rawHref || /^(mailto:|javascript:|data:|tel:)/i.test(rawHref)) return;
    links.push({
      rawHref,
      anchorText: collapseWhitespace($(el).text()).slice(0, 300),
      rel: $(el).attr("rel")?.slice(0, 200) ?? null,
    });
  });
  if ($("a[href]").length > MAX_LINKS) limitations.push("links_truncated");

  const images: ParsedImage[] = [];
  $("img").each((_, el) => {
    if (images.length >= MAX_IMAGES) return;
    const src = $(el).attr("src")?.trim() ?? "";
    if (!src) return;
    const alt = $(el).attr("alt");
    images.push({
      src,
      altAttributePresent: alt !== undefined,
      altText: alt === undefined ? null : alt.slice(0, 500),
      emptyAlt: alt !== undefined && alt.trim() === "",
    });
  });
  if ($("img").length > MAX_IMAGES) limitations.push("images_truncated");

  return {
    title,
    metaDescription: description,
    headings,
    canonicalHref,
    metaRobots,
    links,
    images,
    limitations: baseHref ? ["base_href_applied", ...limitations] : limitations,
  };
}

export function htmlBase(html: string, pageUrl: string): string {
  const $ = load(html);
  const baseHref = $("base[href]").first().attr("href");
  if (!baseHref) return pageUrl;
  try {
    return new URL(baseHref, pageUrl).href;
  } catch {
    return pageUrl;
  }
}

export function directiveTokens(...values: Array<string | null | undefined>): Set<string> {
  const tokens = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    for (const part of value.split(/[,;]/)) {
      const token = part.trim().toLowerCase();
      if (token) tokens.add(token);
    }
  }
  if (tokens.has("none")) {
    tokens.add("noindex");
    tokens.add("nofollow");
  }
  return tokens;
}

export function hasNoindex(metaRobots: string | null, xRobotsTag: string | null): boolean {
  return directiveTokens(metaRobots, xRobotsTag).has("noindex");
}
