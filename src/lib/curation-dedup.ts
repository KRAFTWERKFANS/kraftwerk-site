/**
 * Shared curation deduplication & source-throttling engine (`src/lib/curation-dedup.ts`).
 *
 * Enforces two complementary editorial safeguards across both the Tavily + Gemini research
 * pipeline (`src/lib/tavily-research.ts`, `src/lib/research-curator.ts`) and the daily
 * curator Worker (`workers/daily-curator/src/`):
 *
 *  1. Cross-edition topic deduplication:
 *     Intercepts not only exact canonical URLs and exact titles, but also cross-mirror /
 *     cross-TLD URL slugs (e.g. `worksinprogress.news/p/how-the-world-wiped-out-smallpox`
 *     vs `worksinprogress.co/issue/how-the-world-wiped-out-smallpox/`) and semantically
 *     overlapping topics (same subject across consecutive editions even with different titles).
 *
 *  2. Single-edition / single-batch same-source & same-site cap (`maxPerSource = 1` default):
 *     Prevents a single edition or research batch from admitting multiple articles from the
 *     same site or publication (e.g. two `plato.stanford.edu` SEP entries in the same issue),
 *     always keeping the highest-scoring piece when candidates are evaluated score-descending.
 */

export const DEFAULT_MAX_PER_SOURCE_PER_EDITION = 1;

export interface DedupReferenceItem {
  url?: string;
  title?: string;
  sourceName?: string;
  sourceDomain?: string;
  excerpt?: string;
  curatorNote?: string;
  snippet?: string;
  summary?: string;
  kind?: 'article' | 'video';
}

export type DedupReasonKind = 'url' | 'title' | 'slug' | 'topic' | 'same-source-cap';

export interface DedupMatchResult {
  isDuplicate: boolean;
  reasonKind?: DedupReasonKind;
  reason?: string;
  matchedUrl?: string;
  matchedTitle?: string;
}

export interface SourceIdentity {
  siteKey: string;
  brandKey: string;
  hostStem: string;
  isVideoHost: boolean;
}

const DEDUP_TRACKING_PARAM_PREFIXES = [
  'utm_',
  'mc_',
  'fbclid',
  'gclid',
  'igshid',
  'spm',
  'ref',
  'source',
  'campaign',
  'vd_source',
  'from_spmid',
];

const VIDEO_PLATFORM_HOSTS = new Set([
  'youtube.com',
  'youtu.be',
  'bilibili.com',
  'b23.tv',
  'vimeo.com',
  'ted.com',
]);

const SHARED_HOST_PLATFORMS = new Set([
  'substack',
  'github',
  'wordpress',
  'blogspot',
  'medium',
  'tumblr',
  'notion',
  'ghost',
  'pages',
  'vercel',
  'netlify',
  'workers',
  'cloudflare',
  'google',
  'amazon',
  'archive',
]);

const MULTI_PART_TLDS = new Set(['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.cn', 'org.cn', 'edu.cn', 'co.jp', 'com.au']);

const GENERIC_SLUG_SEGMENTS =
  /^(?:p|issue|issues|articles?|posts?|entries|entry|blog|news|essays?|stories|story|archive|archives|index\.html?|20\d\d|19\d\d|\d{1,2})$/i;

const EN_STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'from', 'this', 'into', 'over', 'about', 'what', 'when',
  'where', 'which', 'while', 'how', 'why', 'who', 'are', 'was', 'were', 'been', 'have', 'has',
  'had', 'not', 'but', 'can', 'could', 'would', 'should', 'will', 'may', 'might', 'must', 'our',
  'your', 'their', 'its', 'they', 'them', 'these', 'those', 'than', 'then', 'there', 'here',
  'most', 'more', 'some', 'many', 'much', 'very', 'just', 'only', 'also', 'even', 'still', 'ever',
  'never', 'always', 'under', 'after', 'before', 'between', 'through', 'against', 'during',
  'without', 'within', 'across', 'beyond', 'new', 'old', 'one', 'two', 'three', 'first', 'last',
  'long', 'best', 'good', 'great', 'make', 'made', 'way', 'ways', 'time', 'years', 'year',
  'people', 'human', 'humans', 'life', 'work', 'works', 'history', 'story', 'essay', 'article',
  'issue', 'study', 'research', 'science', 'modern', 'really', 'actually', 'does', 'did', 'being',
  'because', 'other', 'another', 'every', 'each', 'such', 'both', 'well', 'back', 'down', 'out',
  'off', 'now', 'too', 'all', 'any', 'get', 'got', 'use', 'used', 'using', 'say', 'says', 'said',
  'like', 'dont', 'doesnt', 'cant', 'wont', 'you', 'we', 'us', 'he', 'she', 'his', 'her',
  'entries', 'entry', 'posts', 'post', 'blog', 'news', 'index', 'html', 'htm', 'page', 'pages',
]);

const ZH_STOPWORDS = new Set([
  '我们', '他们', '自己', '一个', '一种', '这个', '这种', '没有', '可以', '通过', '成为', '以及',
  '还是', '来自', '关于', '其中', '不仅', '而是', '因此', '但是', '如果', '进行', '问题', '社会',
  '世界', '人类', '现代', '时代', '系统', '机制', '结构', '理论', '文化', '思想', '长文', '重磅',
  '精选', '导读', '复盘', '视角', '完整', '彻底', '如何', '为什么', '什么', '本文', '文章', '深度',
  '研究', '历史', '分析', '认为', '讨论', '揭示', '剖析', '梳理', '背后', '逻辑', '关系', '影响',
  '方法', '现象', '过程', '变化', '发展', '形成', '建立', '提供', '重要', '真正', '依然', '并非',
  '其实', '然而', '同时', '随着', '作为', '对于', '基于', '围绕', '甚至', '或者', '比如', '例如',
  '从而', '进而', '最终', '已经', '正在', '可能', '需要', '应该', '无法', '不能', '不是', '就是',
  '也是', '都是', '只有', '只要', '虽然', '尽管', '而且', '并且', '不过', '只是', '因为', '所以',
  '为了', '由于', '利用', '采用', '发现', '指出', '提出', '证明', '作者', '学者', '教授', '记者',
  '编辑', '网站', '博客', '杂志', '期刊', '论文', '报告', '书籍', '作品', '电影', '音乐', '艺术',
  '科学', '技术', '哲学', '心理', '意识', '金融', '政治', '经济', '市场', '公司', '国家', '政府',
  '制度', '政策', '今天', '当代', '过去', '未来', '世纪', '年代', '最新', '经典', '重读', '词条',
  '专栏', '访谈', '对话', '调查', '实验',
]);

function stemEnToken(word: string): string {
  if (word.length <= 4) return word;
  if (word.endsWith('ations')) return word.slice(0, -5);
  if (word.endsWith('ation')) return word.slice(0, -4);
  if (word.endsWith('ities')) return word.slice(0, -4);
  if (word.endsWith('ingly')) return word.slice(0, -5);
  if (word.endsWith('edly')) return word.slice(0, -4);
  if (word.endsWith('ment')) return word.slice(0, -4);
  if (word.endsWith('ness')) return word.slice(0, -4);
  if (word.endsWith('ing') && word.length > 5) return word.slice(0, -3);
  if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith('ed') && word.length > 4) return word.slice(0, -2);
  if (word.endsWith('es') && word.length > 4) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 4) return word.slice(0, -1);
  return word;
}

export function normalizeUrlForDedup(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    u.protocol = 'https:';
    u.hash = '';
    u.hostname = u.hostname.toLowerCase().replace(/^(?:www|m|mobile|amp)\./, '');
    const toDelete: string[] = [];
    u.searchParams.forEach((_v, k) => {
      const lower = k.toLowerCase();
      if (DEDUP_TRACKING_PARAM_PREFIXES.some((p) => lower === p || lower.startsWith(p))) {
        toDelete.push(k);
      }
    });
    for (const k of toDelete) u.searchParams.delete(k);
    u.searchParams.sort();
    if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
      u.pathname = u.pathname.slice(0, -1);
    }
    return u.toString();
  } catch {
    return trimmed.toLowerCase();
  }
}

export function normalizeTitleKey(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
    .trim();
}

export function extractMeaningfulSlug(rawUrl: string): {
  slug: string;
  alnumLen: number;
  wordCount: number;
  nonNumericWordCount: number;
} {
  try {
    const u = new URL(String(rawUrl || '').trim());
    const segs = u.pathname
      .split('/')
      .filter(Boolean)
      .filter((seg) => !GENERIC_SLUG_SEGMENTS.test(seg));
    if (segs.length === 0) return { slug: '', alnumLen: 0, wordCount: 0, nonNumericWordCount: 0 };
    const last = decodeURIComponent(segs[segs.length - 1])
      .replace(/\.(?:html?|php|aspx?|md)$/i, '')
      .replace(/-\d{5,}$/, '')
      .toLowerCase()
      .trim();
    const alnumLen = last.replace(/[^a-z0-9\u4e00-\u9fff]/g, '').length;
    const words = last.split(/[-_]+/).filter(Boolean);
    const nonNumericWordCount = words.filter((w) => !/^\d+$/.test(w)).length;
    return { slug: last, alnumLen, wordCount: words.length, nonNumericWordCount };
  } catch {
    return { slug: '', alnumLen: 0, wordCount: 0, nonNumericWordCount: 0 };
  }
}

export function normalizeSourceIdentity(item: DedupReferenceItem): SourceIdentity {
  let siteKey = String(item.sourceDomain || '')
    .trim()
    .toLowerCase()
    .replace(/^(?:www|m|mobile|amp)\./, '');
  if (!siteKey && item.url) {
    try {
      siteKey = new URL(item.url.trim()).hostname
        .toLowerCase()
        .replace(/^(?:www|m|mobile|amp)\./, '');
    } catch {
      siteKey = '';
    }
  }

  const isVideoHost =
    item.kind === 'video' ||
    Array.from(VIDEO_PLATFORM_HOSTS).some((vh) => siteKey === vh || siteKey.endsWith(`.${vh}`));

  let brandKey = String(item.sourceName || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
    .trim();
  if (
    brandKey.length < 3 ||
    brandKey === 'web' ||
    brandKey === 'youtube' ||
    brandKey === 'bilibili' ||
    brandKey === 'vimeo' ||
    brandKey === 'ted' ||
    brandKey === siteKey.replace(/[^a-z0-9]+/g, '')
  ) {
    brandKey = '';
  }

  // Extract a cross-TLD brand stem (e.g. worksinprogress.news & worksinprogress.co -> worksinprogress)
  // while avoiding academic/gov/multi-tenant subdomains (e.g. plato.stanford.edu, foo.substack.com).
  let hostStem = '';
  if (siteKey && !isVideoHost) {
    const parts = siteKey.split('.').filter(Boolean);
    const lastTwo = parts.slice(-2).join('.');
    const tldCount = MULTI_PART_TLDS.has(lastTwo) ? 2 : 1;
    const tld = parts[parts.length - 1] || '';
    const isInstitutionalTld = tld === 'edu' || tld === 'gov' || tld === 'mil' || tld === 'ac';
    if (!isInstitutionalTld && parts.length === tldCount + 1) {
      const candidateStem = parts[0];
      if (candidateStem.length >= 6 && !SHARED_HOST_PLATFORMS.has(candidateStem)) {
        hostStem = candidateStem;
      }
    }
  }

  return { siteKey, brandKey, hostStem, isVideoHost };
}

export function extractTopicTokens(text: string): Set<string> {
  const lower = String(text || '').toLowerCase();
  const tokens = new Set<string>();
  for (const m of lower.matchAll(/[a-z][a-z0-9]{2,}/g)) {
    const raw = m[0];
    if (EN_STOPWORDS.has(raw)) continue;
    const stemmed = stemEnToken(raw);
    if (stemmed.length >= 3 && !EN_STOPWORDS.has(stemmed)) {
      tokens.add(stemmed);
    }
  }
  for (const m of lower.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const chunk = m[0];
    for (let i = 0; i < chunk.length - 1; i += 1) {
      const bg = chunk.slice(i, i + 2);
      if (!ZH_STOPWORDS.has(bg)) {
        tokens.add(bg);
      }
    }
  }
  return tokens;
}

interface CompiledFingerprint {
  url: string;
  normUrl: string;
  title: string;
  normTitle: string;
  slug: string;
  slugAlnumLen: number;
  slugWordCount: number;
  slugNonNumericWordCount: number;
  source: SourceIdentity;
  titleSlugTokens: Set<string>;
  fullTokens: Set<string>;
}

function compileFingerprint(item: DedupReferenceItem): CompiledFingerprint {
  const url = String(item.url || '').trim();
  const normUrl = normalizeUrlForDedup(url);
  const title = String(item.title || '').trim();
  const normTitle = normalizeTitleKey(title);
  const slugInfo = extractMeaningfulSlug(url);
  const source = normalizeSourceIdentity(item);
  const slugWordsText = slugInfo.slug.replace(/[-_]+/g, ' ');
  const titleSlugTokens = extractTopicTokens(`${title} ${slugWordsText}`);
  const bodyContext = [item.excerpt, item.curatorNote, item.snippet, item.summary]
    .filter((x) => typeof x === 'string' && x.trim().length > 0)
    .join(' ');
  const fullTokens = extractTopicTokens(`${title} ${slugWordsText} ${bodyContext}`);

  return {
    url,
    normUrl,
    title,
    normTitle,
    slug: slugInfo.slug,
    slugAlnumLen: slugInfo.alnumLen,
    slugWordCount: slugInfo.wordCount,
    slugNonNumericWordCount: slugInfo.nonNumericWordCount,
    source,
    titleSlugTokens,
    fullTokens,
  };
}

function isSamePublication(a: SourceIdentity, b: SourceIdentity): boolean {
  if (a.isVideoHost || b.isVideoHost) return false;
  if (a.siteKey && b.siteKey && a.siteKey === b.siteKey) return true;
  if (a.brandKey && b.brandKey && a.brandKey === b.brandKey) return true;
  if (a.hostStem && b.hostStem && a.hostStem === b.hostStem) return true;
  return false;
}

function countIntersection(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let count = 0;
  for (const token of small) {
    if (large.has(token)) count += 1;
  }
  return count;
}

function matchFingerprints(
  cand: CompiledFingerprint,
  ref: CompiledFingerprint,
  includeTopicCheck: boolean
): DedupMatchResult | null {
  if (cand.normUrl && ref.normUrl && cand.normUrl === ref.normUrl) {
    return {
      isDuplicate: true,
      reasonKind: 'url',
      reason: `duplicate-url:${cand.normUrl}`,
      matchedUrl: ref.url,
      matchedTitle: ref.title,
    };
  }

  if (cand.normTitle.length >= 12 && ref.normTitle && cand.normTitle === ref.normTitle) {
    return {
      isDuplicate: true,
      reasonKind: 'title',
      reason: `duplicate-title:${cand.title.slice(0, 60)}`,
      matchedUrl: ref.url,
      matchedTitle: ref.title,
    };
  }

  const samePub = isSamePublication(cand.source, ref.source);

  if (
    cand.slug &&
    ref.slug &&
    cand.slug === ref.slug &&
    ((cand.slugAlnumLen >= 20 && cand.slugNonNumericWordCount >= 4) ||
      (samePub && cand.slugAlnumLen >= 8))
  ) {
    return {
      isDuplicate: true,
      reasonKind: 'slug',
      reason: `cross-mirror-slug:${cand.slug}`,
      matchedUrl: ref.url,
      matchedTitle: ref.title,
    };
  }

  if (!includeTopicCheck) {
    return null;
  }

  // Title + URL slug topic overlap
  if (cand.titleSlugTokens.size >= 2 && ref.titleSlugTokens.size >= 2) {
    const interT = countIntersection(cand.titleSlugTokens, ref.titleSlugTokens);
    const minT = Math.min(cand.titleSlugTokens.size, ref.titleSlugTokens.size);
    const overlapT = minT > 0 ? interT / minT : 0;
    if (
      (interT >= 3 && overlapT >= 0.6) ||
      (samePub && interT >= 2 && minT <= 3 && overlapT >= 0.66)
    ) {
      return {
        isDuplicate: true,
        reasonKind: 'topic',
        reason: `topic-title-overlap:${interT}/${minT}`,
        matchedUrl: ref.url,
        matchedTitle: ref.title,
      };
    }
  }

  // Combined title + slug + excerpt/note topic overlap
  if (cand.fullTokens.size >= 5 && ref.fullTokens.size >= 5) {
    const interC = countIntersection(cand.fullTokens, ref.fullTokens);
    const unionC = cand.fullTokens.size + ref.fullTokens.size - interC;
    const jacC = unionC > 0 ? interC / unionC : 0;
    const minC = Math.min(cand.fullTokens.size, ref.fullTokens.size);
    const ovC = minC > 0 ? interC / minC : 0;

    if (samePub && interC >= 5 && (jacC >= 0.14 || ovC >= 0.24)) {
      return {
        isDuplicate: true,
        reasonKind: 'topic',
        reason: `same-pub-topic-overlap:${interC}(jac=${jacC.toFixed(2)},ov=${ovC.toFixed(2)})`,
        matchedUrl: ref.url,
        matchedTitle: ref.title,
      };
    }

    if (!samePub && interC >= 8 && (jacC >= 0.25 || ovC >= 0.42)) {
      return {
        isDuplicate: true,
        reasonKind: 'topic',
        reason: `cross-edition-topic-overlap:${interC}(jac=${jacC.toFixed(2)},ov=${ovC.toFixed(2)})`,
        matchedUrl: ref.url,
        matchedTitle: ref.title,
      };
    }
  }

  return null;
}

export class CurationDedupIndex {
  private readonly seenUrls = new Set<string>();
  private readonly seenTitles = new Set<string>();
  private readonly historicalReferences: CompiledFingerprint[] = [];
  private readonly admittedReferences: CompiledFingerprint[] = [];
  private readonly editionSiteCounts = new Map<string, number>();
  private readonly editionBrandCounts = new Map<string, number>();
  private readonly editionStemCounts = new Map<string, number>();

  addHistoricalUrl(rawUrl: string): void {
    const norm = normalizeUrlForDedup(rawUrl);
    if (!norm) return;
    this.seenUrls.add(norm);
    const slugInfo = extractMeaningfulSlug(rawUrl);
    if (slugInfo.slug && slugInfo.alnumLen >= 20 && slugInfo.nonNumericWordCount >= 4) {
      this.historicalReferences.push(compileFingerprint({ url: rawUrl }));
    }
  }

  addHistorical(item: DedupReferenceItem): void {
    const fp = compileFingerprint(item);
    if (fp.normUrl) this.seenUrls.add(fp.normUrl);
    if (fp.normTitle.length >= 12) this.seenTitles.add(fp.normTitle);
    this.historicalReferences.push(fp);
  }

  check(
    item: DedupReferenceItem,
    opts?: { maxPerSource?: number; checkTopicAgainstAdmitted?: boolean }
  ): DedupMatchResult {
    const fp = compileFingerprint(item);
    const checkTopicAgainstAdmitted = opts?.checkTopicAgainstAdmitted !== false;

    if (fp.normUrl && this.seenUrls.has(fp.normUrl)) {
      return {
        isDuplicate: true,
        reasonKind: 'url',
        reason: `duplicate-url:${fp.normUrl}`,
      };
    }

    if (fp.normTitle.length >= 12 && this.seenTitles.has(fp.normTitle)) {
      return {
        isDuplicate: true,
        reasonKind: 'title',
        reason: `duplicate-title:${fp.title.slice(0, 60)}`,
      };
    }

    // Always check cross-edition historical references (URL, title, mirror slug, AND topic)
    for (const ref of this.historicalReferences) {
      const matched = matchFingerprints(fp, ref, true);
      if (matched) return matched;
    }

    // Check within-batch admitted references (always URL/title/mirror-slug; topic optional for single-query research)
    for (const ref of this.admittedReferences) {
      const matched = matchFingerprints(fp, ref, checkTopicAgainstAdmitted);
      if (matched) return matched;
    }

    const maxPerSource = opts?.maxPerSource;
    if (
      typeof maxPerSource === 'number' &&
      Number.isFinite(maxPerSource) &&
      maxPerSource > 0 &&
      !fp.source.isVideoHost
    ) {
      if (fp.source.siteKey && (this.editionSiteCounts.get(fp.source.siteKey) ?? 0) >= maxPerSource) {
        return {
          isDuplicate: true,
          reasonKind: 'same-source-cap',
          reason: `same-source-cap:${fp.source.siteKey}(max=${maxPerSource})`,
        };
      }
      if (fp.source.brandKey && (this.editionBrandCounts.get(fp.source.brandKey) ?? 0) >= maxPerSource) {
        return {
          isDuplicate: true,
          reasonKind: 'same-source-cap',
          reason: `same-source-cap:${fp.source.brandKey}(max=${maxPerSource})`,
        };
      }
      if (fp.source.hostStem && (this.editionStemCounts.get(fp.source.hostStem) ?? 0) >= maxPerSource) {
        return {
          isDuplicate: true,
          reasonKind: 'same-source-cap',
          reason: `same-source-cap:${fp.source.hostStem}(max=${maxPerSource})`,
        };
      }
    }

    return { isDuplicate: false };
  }

  recordAdmitted(
    item: DedupReferenceItem,
    opts?: { countTowardsSourceCap?: boolean }
  ): void {
    const fp = compileFingerprint(item);
    if (fp.normUrl) this.seenUrls.add(fp.normUrl);
    if (fp.normTitle.length >= 12) this.seenTitles.add(fp.normTitle);
    this.admittedReferences.push(fp);

    if (opts?.countTowardsSourceCap !== false && !fp.source.isVideoHost) {
      if (fp.source.siteKey) {
        this.editionSiteCounts.set(
          fp.source.siteKey,
          (this.editionSiteCounts.get(fp.source.siteKey) ?? 0) + 1
        );
      }
      if (fp.source.brandKey) {
        this.editionBrandCounts.set(
          fp.source.brandKey,
          (this.editionBrandCounts.get(fp.source.brandKey) ?? 0) + 1
        );
      }
      if (fp.source.hostStem) {
        this.editionStemCounts.set(
          fp.source.hostStem,
          (this.editionStemCounts.get(fp.source.hostStem) ?? 0) + 1
        );
      }
    }
  }
}
