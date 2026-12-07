/**
 * Tavily raw-material search & full-text ingestion module (`src/lib/tavily-research.ts`).
 *
 * Strict separation of responsibilities:
 * - Tavily searches & gathers raw materials (5 articles + 3 videos) with `include_raw_content: true`.
 * - For articles where Tavily `raw_content` is absent or shorter than `MIN_FULLTEXT_CHARS` (2000),
 *   attempts a bounded HTML full-text fetch and plain-text extraction so Gemini receives full text
 *   or at least the first 2000 body characters (Rule 4 — never judge from title + snippet alone).
 * - For videos, captures `raw_content` / transcript / full description honestly and records actual
 *   `contentCharCount` so downstream scoring never inflates thin video snippets.
 * - Zero LLM scoring or editorial rewriting happens here; that belongs to `research-curator.ts`.
 */

import { MIN_FULLTEXT_CHARS } from './rubric-core.ts';
import {
  CurationDedupIndex,
  type DedupReferenceItem,
} from './curation-dedup.ts';

export type MaterialKind = 'article' | 'video';
export type MaterialContentSource = 'tavily_raw' | 'html_fetch' | 'tavily_snippet';

export interface ResearchMaterial {
  kind: MaterialKind;
  title: string;
  url: string;
  snippet: string;
  rawContent?: string;
  contentCharCount?: number;
  contentSource?: MaterialContentSource;
  source: string;
  publishedAt?: string;
  tavilyScore?: number;
}

export interface TavilyResearchResult {
  query: string;
  articles: ResearchMaterial[];
  videos: ResearchMaterial[];
  materials: ResearchMaterial[];
  warnings: string[];
}

export interface TavilySearchOptions {
  query: string;
  apiKey?: string;
  articleLimit?: number;
  videoLimit?: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  enableHtmlFallback?: boolean;
  historicalItems?: readonly DedupReferenceItem[];
  maxPerSource?: number;
}

interface TavilyRawItem {
  title?: string;
  url?: string;
  content?: string;
  raw_content?: string | null;
  score?: number;
  published_date?: string;
}

interface TavilyApiResponse {
  results?: TavilyRawItem[];
}

export const TAVILY_SEARCH_ENDPOINT = 'https://api.tavily.com/search';
export const MAX_STORED_RAW_CONTENT_CHARS = 12_000;

export const VIDEO_INCLUDE_DOMAINS = [
  'youtube.com',
  'youtu.be',
  'bilibili.com',
  'vimeo.com',
  'ted.com',
] as const;

export const ARTICLE_EXCLUDE_DOMAINS = [
  'youtube.com',
  'youtu.be',
  'bilibili.com',
  'vimeo.com',
  'tiktok.com',
  'douyin.com',
] as const;

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'ref',
  'spm',
  'vd_source',
  'spm_id_from',
  'from_spmid',
]);

export function canonicalizeMaterialUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.hash = '';
    const serialized = parsed.toString();
    return serialized.endsWith('/') && parsed.pathname !== '/'
      ? serialized.slice(0, -1)
      : serialized;
  } catch {
    return '';
  }
}

export function isVideoUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    if (
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host === 'youtu.be' ||
      host === 'bilibili.com' ||
      host.endsWith('.bilibili.com') ||
      host === 'b23.tv' ||
      host === 'vimeo.com' ||
      host.endsWith('.vimeo.com')
    ) {
      return true;
    }
    if ((host === 'ted.com' || host.endsWith('.ted.com')) && u.pathname.includes('/talks')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function inferSourceLabel(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
    if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') {
      return 'YouTube';
    }
    if (host === 'bilibili.com' || host.endsWith('.bilibili.com') || host === 'b23.tv') {
      return 'Bilibili';
    }
    if (host === 'vimeo.com' || host.endsWith('.vimeo.com')) {
      return 'Vimeo';
    }
    if (host === 'ted.com' || host.endsWith('.ted.com')) {
      return 'TED';
    }
    return host || 'web';
  } catch {
    return 'web';
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function cleanText(raw: string, maxLen: number): string {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Cleans HTML or Markdown raw_content returned by Tavily or fallback HTML fetch
 * into high-signal plain body text suitable for >=2000-char Gemini evaluation.
 */
export function extractCleanBodyText(raw: string, maxLen = MAX_STORED_RAW_CONTENT_CHARS): string {
  const input = String(raw || '');
  if (!input.trim()) return '';

  const looksLikeHtml = /<(?:html|body|article|main|p|div|section|h[1-6])\b/i.test(input);
  let text = input;
  if (looksLikeHtml) {
    const mainMatch =
      input.match(/<article[\s>][\s\S]*?<\/article>/i)?.[0] ||
      input.match(/<main[\s>][\s\S]*?<\/main>/i)?.[0] ||
      input.match(/<body[\s>][\s\S]*?<\/body>/i)?.[0] ||
      input;
    text = mainMatch
      .replace(
        /<(?:nav|header|footer|aside|form|script|style|noscript|svg|iframe)[\s\S]*?<\/(?:nav|header|footer|aside|form|script|style|noscript|svg|iframe)>/gi,
        ' '
      )
      .replace(/<\/(?:p|div|li|h[1-6]|blockquote|section|article|br)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ');
    text = decodeHtmlEntities(text);
  } else {
    // Strip markdown image tags & inline data URLs while preserving link text and prose
    text = decodeHtmlEntities(text)
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\((?:https?:\/\/|\/)[^)]+\)/g, '$1')
      .replace(/```[\s\S]*?```/g, ' ');
  }

  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function normalizeTavilyItems(
  rawItems: readonly TavilyRawItem[],
  forcedKind: MaterialKind,
  dedupIndex: CurationDedupIndex,
  limit: number,
  maxPerSource: number,
  skippedReasons?: string[]
): ResearchMaterial[] {
  const out: ResearchMaterial[] = [];
  for (const item of rawItems) {
    if (out.length >= limit) break;
    const url = canonicalizeMaterialUrl(item.url || '');
    if (!url) continue;

    const detectedVideo = isVideoUrl(url);
    if (forcedKind === 'article' && detectedVideo) continue;
    if (forcedKind === 'video' && !detectedVideo) continue;

    const title = cleanText(item.title || '', 200);
    const snippet = cleanText(item.content || '', 900);
    const cleanedRaw = extractCleanBodyText(item.raw_content || '', MAX_STORED_RAW_CONTENT_CHARS);
    const effectiveBody = cleanedRaw.length > snippet.length ? cleanedRaw : snippet;
    const contentSource: MaterialContentSource =
      cleanedRaw.length > snippet.length ? 'tavily_raw' : 'tavily_snippet';

    if (!title || effectiveBody.length < 12) continue;

    const source = inferSourceLabel(url);
    const dedupRef: DedupReferenceItem = {
      url,
      title,
      sourceName: source,
      snippet: snippet || effectiveBody.slice(0, 400),
      kind: forcedKind,
    };
    const match = dedupIndex.check(dedupRef, {
      maxPerSource: forcedKind === 'article' ? maxPerSource : Number.POSITIVE_INFINITY,
      checkTopicAgainstAdmitted: false,
    });
    if (match.isDuplicate) {
      if (skippedReasons && match.reason) {
        skippedReasons.push(`${title.slice(0, 48)} (${match.reason})`);
      }
      continue;
    }

    dedupIndex.recordAdmitted(dedupRef, { countTowardsSourceCap: forcedKind === 'article' });
    out.push({
      kind: forcedKind,
      title,
      url,
      snippet: snippet || effectiveBody.slice(0, 400),
      rawContent: effectiveBody,
      contentCharCount: effectiveBody.length,
      contentSource,
      source,
      publishedAt:
        typeof item.published_date === 'string' && item.published_date.trim()
          ? item.published_date.trim().slice(0, 32)
          : undefined,
      tavilyScore:
        typeof item.score === 'number' && Number.isFinite(item.score)
          ? Math.round(item.score * 1000) / 1000
          : undefined,
    });
  }
  return out;
}

async function fetchArticleBodyFallback(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 5_000));
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': 'kraftwerk.site-research/2.0 (+https://kraftwerk.site)',
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.5',
      },
    });
    if (!res.ok) return '';
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct && !ct.includes('text/html') && !ct.includes('text/plain') && !ct.includes('xhtml')) {
      return '';
    }
    const html = await res.text();
    if (!html || html.length < 200) return '';
    return extractCleanBodyText(html, MAX_STORED_RAW_CONTENT_CHARS);
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

async function enrichShortArticlesWithFullText(
  articles: ResearchMaterial[],
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<ResearchMaterial[]> {
  return Promise.all(
    articles.map(async (article) => {
      const currentLen = (article.rawContent || article.snippet || '').length;
      if (currentLen >= MIN_FULLTEXT_CHARS) {
        return article;
      }
      const fetched = await fetchArticleBodyFallback(article.url, fetchImpl, timeoutMs);
      if (fetched.length > currentLen) {
        return {
          ...article,
          rawContent: fetched,
          contentCharCount: fetched.length,
          contentSource: 'html_fetch' as const,
        };
      }
      return article;
    })
  );
}

async function callTavilySearch(
  body: Record<string, unknown>,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<TavilyRawItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(TAVILY_SEARCH_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const errText = (await res.text()).slice(0, 240);
      throw new Error(`Tavily API error (${res.status}): ${errText}`);
    }
    const data = (await res.json()) as TavilyApiResponse;
    return Array.isArray(data.results) ? data.results : [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Searches the web via Tavily for raw materials matching the owner's one-line query:
 * up to 5 articles + 3 videos (covering YouTube, Bilibili, Vimeo, TED), requesting
 * `include_raw_content: true` and falling back to direct HTML extraction for articles
 * under `MIN_FULLTEXT_CHARS` (2000) chars.
 */
export async function searchResearchMaterials(
  opts: TavilySearchOptions
): Promise<TavilyResearchResult> {
  const query = cleanText(opts.query, 400);
  if (query.length < 2) {
    throw new Error('Research query must be at least 2 characters.');
  }

  const apiKey = opts.apiKey?.trim();
  if (!apiKey) {
    throw new Error('Missing TAVILY_API_KEY environment variable.');
  }

  const articleLimit = Math.max(1, Math.min(8, Math.floor(opts.articleLimit ?? 5)));
  const videoLimit = Math.max(1, Math.min(5, Math.floor(opts.videoLimit ?? 3)));
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = Math.max(3_000, Math.min(30_000, opts.timeoutMs ?? 15_000));
  const enableHtmlFallback = opts.enableHtmlFallback !== false;

  const warnings: string[] = [];

  const [articleSettled, videoSettled] = await Promise.allSettled([
    callTavilySearch(
      {
        api_key: apiKey,
        query,
        search_depth: 'advanced',
        max_results: Math.min(12, articleLimit + 4),
        include_answer: false,
        include_raw_content: true,
        exclude_domains: [...ARTICLE_EXCLUDE_DOMAINS],
      },
      fetchImpl,
      timeoutMs
    ),
    callTavilySearch(
      {
        api_key: apiKey,
        query: `${query} video OR lecture OR talk OR 深度解析`,
        search_depth: 'basic',
        max_results: Math.min(10, videoLimit + 4),
        include_answer: false,
        include_raw_content: true,
        include_domains: [...VIDEO_INCLUDE_DOMAINS],
      },
      fetchImpl,
      timeoutMs
    ),
  ]);

  let rawArticles: TavilyRawItem[] = [];
  let rawVideos: TavilyRawItem[] = [];

  if (articleSettled.status === 'fulfilled') {
    rawArticles = articleSettled.value;
  } else {
    warnings.push(
      `文章检索失败：${articleSettled.reason instanceof Error ? articleSettled.reason.message : String(articleSettled.reason)}`
    );
  }

  if (videoSettled.status === 'fulfilled') {
    rawVideos = videoSettled.value;
  } else {
    warnings.push(
      `视频检索失败：${videoSettled.reason instanceof Error ? videoSettled.reason.message : String(videoSettled.reason)}`
    );
  }

  if (articleSettled.status === 'rejected' && videoSettled.status === 'rejected') {
    throw new Error(warnings.join(' | '));
  }

  const dedupIndex = new CurationDedupIndex();
  if (opts.historicalItems) {
    for (const h of opts.historicalItems) {
      dedupIndex.addHistorical(h);
    }
  }
  const maxPerSource =
    typeof opts.maxPerSource === 'number' && opts.maxPerSource > 0
      ? opts.maxPerSource
      : Number.POSITIVE_INFINITY;
  const skippedDedupReasons: string[] = [];

  let articles = normalizeTavilyItems(
    rawArticles,
    'article',
    dedupIndex,
    articleLimit,
    maxPerSource,
    skippedDedupReasons
  );
  const videos = normalizeTavilyItems(
    rawVideos,
    'video',
    dedupIndex,
    videoLimit,
    Number.POSITIVE_INFINITY,
    skippedDedupReasons
  );
  if (skippedDedupReasons.length > 0) {
    warnings.push(`去重/限流已拦截 ${skippedDedupReasons.length} 条重复或同站候选。`);
  }

  if (enableHtmlFallback && articles.some((a) => (a.contentCharCount ?? a.snippet.length) < MIN_FULLTEXT_CHARS)) {
    articles = await enrichShortArticlesWithFullText(articles, fetchImpl, timeoutMs);
  }

  if (articles.length < articleLimit) {
    warnings.push(`仅搜回 ${articles.length}/${articleLimit} 篇有效文章原材料。`);
  }
  if (videos.length < videoLimit) {
    warnings.push(`仅搜回 ${videos.length}/${videoLimit} 个有效视频原材料。`);
  }
  const shortArticleCount = articles.filter(
    (a) => (a.contentCharCount ?? (a.rawContent || a.snippet).length) < MIN_FULLTEXT_CHARS
  ).length;
  if (shortArticleCount > 0) {
    warnings.push(
      `有 ${shortArticleCount} 篇文章未能抓满 ${MIN_FULLTEXT_CHARS} 字正文，已按正文不足保守评分。`
    );
  }

  return {
    query,
    articles,
    videos,
    materials: [...articles, ...videos],
    warnings,
  };
}
