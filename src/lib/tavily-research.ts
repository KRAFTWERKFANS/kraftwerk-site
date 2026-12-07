/**
 * Tavily raw-material search module (`src/lib/tavily-research.ts`).
 *
 * Strict separation of responsibilities:
 * - Tavily ONLY searches & gathers raw materials (5 articles + 3 videos) from the web:
 *   title, canonical URL, snippet/summary, and source platform.
 * - Zero LLM scoring or editorial rewriting happens here; that belongs to `research-curator.ts`.
 */

export type MaterialKind = 'article' | 'video';

export interface ResearchMaterial {
  kind: MaterialKind;
  title: string;
  url: string;
  snippet: string;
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
}

interface TavilyRawItem {
  title?: string;
  url?: string;
  content?: string;
  score?: number;
  published_date?: string;
}

interface TavilyApiResponse {
  results?: TavilyRawItem[];
}

export const TAVILY_SEARCH_ENDPOINT = 'https://api.tavily.com/search';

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

function cleanText(raw: string, maxLen: number): string {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function normalizeTavilyItems(
  rawItems: readonly TavilyRawItem[],
  forcedKind: MaterialKind,
  seenUrls: Set<string>,
  limit: number
): ResearchMaterial[] {
  const out: ResearchMaterial[] = [];
  for (const item of rawItems) {
    if (out.length >= limit) break;
    const url = canonicalizeMaterialUrl(item.url || '');
    if (!url || seenUrls.has(url)) continue;

    const detectedVideo = isVideoUrl(url);
    if (forcedKind === 'article' && detectedVideo) continue;
    if (forcedKind === 'video' && !detectedVideo) continue;

    const title = cleanText(item.title || '', 200);
    const snippet = cleanText(item.content || '', 900);
    if (!title || snippet.length < 12) continue;

    seenUrls.add(url);
    out.push({
      kind: forcedKind,
      title,
      url,
      snippet,
      source: inferSourceLabel(url),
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
 * up to 5 articles + 3 videos (covering YouTube, Bilibili, Vimeo, TED).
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

  const warnings: string[] = [];

  const [articleSettled, videoSettled] = await Promise.allSettled([
    callTavilySearch(
      {
        api_key: apiKey,
        query,
        search_depth: 'advanced',
        max_results: Math.min(12, articleLimit + 4),
        include_answer: false,
        include_raw_content: false,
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
        include_raw_content: false,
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

  const seenUrls = new Set<string>();
  const articles = normalizeTavilyItems(rawArticles, 'article', seenUrls, articleLimit);
  const videos = normalizeTavilyItems(rawVideos, 'video', seenUrls, videoLimit);

  if (articles.length < articleLimit) {
    warnings.push(`仅搜回 ${articles.length}/${articleLimit} 篇有效文章原材料。`);
  }
  if (videos.length < videoLimit) {
    warnings.push(`仅搜回 ${videos.length}/${videoLimit} 个有效视频原材料。`);
  }

  return {
    query,
    articles,
    videos,
    materials: [...articles, ...videos],
    warnings,
  };
}
