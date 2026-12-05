/**
 * extractor.ts — Lightweight zero-dependency RSS 2.0 / Atom XML parser
 * and HTML-to-plain-text article extractor designed for Cloudflare Workers.
 */

export interface FeedEntry {
  title: string;
  url: string;
  publishedAt: string;
  author: string;
  summary: string;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function readTag(block: string, tagNames: string[]): string {
  for (const tag of tagNames) {
    const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
    const m = block.match(re);
    if (m && m[1]) return decodeHtmlEntities(m[1]).trim();
  }
  return '';
}

export function parseFeedXml(xml: string, fallbackAuthor: string, maxItems = 5): FeedEntry[] {
  const blocks = xml.match(/<(?:item|entry)[\s>][\s\S]*?<\/(?:item|entry)>/gi) || [];
  const entries: FeedEntry[] = [];

  for (const block of blocks.slice(0, maxItems)) {
    const title = stripTags(readTag(block, ['title']));
    let url = '';
    const atomLink =
      block.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i)?.[1] ||
      block.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1];
    if (atomLink) {
      url = decodeHtmlEntities(atomLink).trim();
    } else {
      url = readTag(block, ['link', 'guid']);
    }

    if (!title || !url || !/^https?:\/\//i.test(url)) continue;

    const rawDate = readTag(block, ['pubDate', 'published', 'updated', 'dc:date']);
    const parsedDate = rawDate ? new Date(rawDate) : new Date();
    const publishedAt = Number.isNaN(parsedDate.getTime())
      ? new Date().toISOString().slice(0, 10)
      : parsedDate.toISOString().slice(0, 10);

    const author =
      stripTags(readTag(block, ['dc:creator', 'author', 'name'])) || fallbackAuthor;
    const summary = stripTags(readTag(block, ['content:encoded', 'content', 'description', 'summary']));

    entries.push({
      title,
      url,
      publishedAt,
      author,
      summary,
    });
  }

  return entries;
}

export function extractArticleTextFromHtml(html: string): { text: string; linkCount: number } {
  // Prefer <article> or <main> region when present
  const mainMatch =
    html.match(/<article[\s>][\s\S]*?<\/article>/i)?.[0] ||
    html.match(/<main[\s>][\s\S]*?<\/main>/i)?.[0] ||
    html.match(/<body[\s>][\s\S]*?<\/body>/i)?.[0] ||
    html;

  const cleaned = mainMatch
    .replace(/<(?:nav|header|footer|aside|form|script|style|noscript|svg)[\s\S]*?<\/(?:nav|header|footer|aside|form|script|style|noscript|svg)>/gi, ' ');

  const linkCount = (cleaned.match(/<a\s+[^>]*href=/gi) || []).length;
  const text = stripTags(cleaned);
  return { text, linkCount };
}
