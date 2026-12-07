/**
 * pipeline.ts — End-to-end V2 daily curation pipeline:
 * 1. Fetch verified mainstream deep media + independent blog RSS/Atom feeds concurrently
 * 2. Canonicalize URLs & deduplicate
 * 3. Adaptive time-window candidate pool (48h -> 7d -> 30d -> all) targeting >= 100 candidates
 * 4. Apply domain blocklist + anti-SEO/short-post rule filters
 * 5. Score with 5-dimension rubric (> 9.0 strict threshold)
 * 6. Select Top 10 per domain across all 8 domains (80 total) & emit copyright-safe JSON
 */

import { extractArticleTextFromHtml, parseFeedXml } from './extractor.ts';
import {
  canonicalizeUrl,
  deduplicateCandidates,
  evaluateRuleFilter,
  extractRegistrableDomain,
  type CandidateArticle,
  type SourceTier,
} from './filters.ts';
import {
  BATCH_SCORE_SIZE,
  classifyScoreTier,
  DAILY_MAX_PICKS,
  MIN_FULLTEXT_CHARS,
  NINE_DOMAINS,
  PICKS_PER_DOMAIN,
  REVIEW_BAND_MIN_SCORE,
  scoreArticle,
  scoreArticlesBatch,
  selectTopPicksByDomain,
  STRICT_SCORE_THRESHOLD,
  type DownvotedPickSample,
  type LlmConfig,
  type ScoreBreakdown,
  type ScoredCandidate,
  type ScoreEvidenceMap,
} from './scorer.ts';

export interface StoredPick {
  id: string;
  title: string;
  author: string;
  sourceName: string;
  sourceDomain: string;
  tier?: SourceTier;
  url: string;
  publishedAt: string;
  domain: string;
  score: number;
  breakdown: ScoreBreakdown;
  quotes?: ScoreEvidenceMap;
  curatorNote: string;
  excerpt: string;
  satireScene?: string;
  readingMinutes?: number;
  manuallyApproved?: boolean;
}

export interface SeedSource {
  id: string;
  title: string;
  author: string;
  domain: string;
  tier?: SourceTier;
  lang?: 'zh' | 'en';
  siteUrl: string;
  feedUrl: string;
}

export type AdaptiveWindow = '48h' | '7d' | '30d' | 'all';

export interface PipelineOptions {
  sources: SeedSource[];
  date?: string;
  maxSourcesToScan?: number;
  maxItemsPerFeed?: number;
  minCandidates?: number;
  maxCandidatesToScore?: number;
  threshold?: number;
  dailyMaxPicks?: number;
  picksPerDomain?: number;
  fetchFullHtml?: boolean;
  concurrency?: number;
  seenUrls?: ReadonlySet<string>;
  llm: LlmConfig;
  timeoutMs?: number;
}

export interface PipelineReport {
  date: string;
  scannedSources: number;
  fetchedEntries: number;
  dedupedEntries: number;
  adaptiveWindowUsed: AdaptiveWindow;
  candidatePoolSize: number;
  passedRuleFilter: number;
  rejectedByRules: number;
  evaluatedCandidates: number;
  selectedPicksCount: number;
  issueJson: Record<string, unknown>;
  allScored: ScoredCandidate[];
}

export interface RawFeedEntry {
  url: string;
  title: string;
  author: string;
  sourceName: string;
  domain: string;
  tier: SourceTier;
  publishedAt: string;
  summary: string;
}

const UA = 'Mozilla/5.0 (compatible; kraftwerk.site-daily-curator/2.0; +https://kraftwerk.site/about)';

async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': UA,
        Accept: 'application/rss+xml, application/atom+xml, text/html, application/xml;q=0.9, */*;q=0.5',
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  async function worker() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * Adaptive time-window filter:
 * Starts at 48h; if fewer than `minCandidates` (default 100) or not every domain
 * has at least `minPerDomain` items, expands to 7d -> 30d -> all available entries.
 */
export function selectCandidatesWithAdaptiveWindow<T extends { publishedAt: string; domain: string }>(
  entries: readonly T[],
  referenceDateIso: string,
  minCandidates = 100,
  minPerDomain = PICKS_PER_DOMAIN,
  domains: readonly string[] = NINE_DOMAINS
): { entries: T[]; windowUsed: AdaptiveWindow } {
  const refMs = Date.parse(`${referenceDateIso.slice(0, 10)}T23:59:59Z`) || Date.now();
  const windows: Array<{ label: AdaptiveWindow; maxAgeDays: number }> = [
    { label: '48h', maxAgeDays: 2 },
    { label: '7d', maxAgeDays: 7 },
    { label: '30d', maxAgeDays: 30 },
    { label: 'all', maxAgeDays: Number.POSITIVE_INFINITY },
  ];

  const sorted = [...entries].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));

  for (const w of windows) {
    const filtered =
      w.maxAgeDays === Number.POSITIVE_INFINITY
        ? sorted
        : sorted.filter((e) => {
            const ms = Date.parse(`${e.publishedAt.slice(0, 10)}T00:00:00Z`);
            if (Number.isNaN(ms)) return false;
            const ageDays = (refMs - ms) / 86_400_000;
            return ageDays >= -2 && ageDays <= w.maxAgeDays;
          });

    const perDomain = new Map<string, number>();
    for (const item of filtered) {
      perDomain.set(item.domain, (perDomain.get(item.domain) || 0) + 1);
    }
    const allDomainsCovered = domains.every((d) => (perDomain.get(d) || 0) >= minPerDomain);

    if (filtered.length >= minCandidates && allDomainsCovered) {
      return { entries: filtered, windowUsed: w.label };
    }
    if (w.label === 'all') {
      return { entries: filtered, windowUsed: 'all' };
    }
  }

  return { entries: sorted, windowUsed: 'all' };
}

function balanceByDomain<T extends { domain: string }>(
  entries: readonly T[],
  maxTotal: number,
  domains: readonly string[] = NINE_DOMAINS
): T[] {
  const buckets = new Map<string, T[]>();
  for (const d of domains) buckets.set(d, []);
  for (const e of entries) {
    const b = buckets.get(e.domain);
    if (b) b.push(e);
  }

  const out: T[] = [];
  let cursor = 0;
  let added = true;
  while (out.length < maxTotal && added) {
    added = false;
    for (const d of domains) {
      const b = buckets.get(d)!;
      if (cursor < b.length && out.length < maxTotal) {
        out.push(b[cursor]);
        added = true;
      }
    }
    cursor += 1;
  }
  return out;
}

export async function runCurationPipeline(opts: PipelineOptions): Promise<PipelineReport> {
  const date = opts.date || new Date().toISOString().slice(0, 10);
  const timeoutMs = opts.timeoutMs ?? 10000;
  const sourcesToScan = opts.sources.slice(0, opts.maxSourcesToScan ?? opts.sources.length);
  const maxPerFeed = opts.maxItemsPerFeed ?? 6;
  const concurrency = opts.concurrency ?? 10;
  const minCandidates = opts.minCandidates ?? 100;
  const picksPerDomain = opts.picksPerDomain ?? PICKS_PER_DOMAIN;
  const maxToScore = opts.maxCandidatesToScore ?? Math.max(minCandidates, picksPerDomain * 8 * 2);
  const fetchFullHtml = opts.fetchFullHtml ?? false;

  const perSourceEntries = await mapConcurrent(sourcesToScan, concurrency, async (src) => {
    try {
      const res = await fetchWithTimeout(src.feedUrl, timeoutMs);
      if (!res.ok) return [] as RawFeedEntry[];
      const xml = await res.text();
      const entries = parseFeedXml(xml, src.author, maxPerFeed);
      return entries.map((e) => ({
        url: e.url,
        title: e.title,
        author: e.author || src.author,
        sourceName: src.title,
        domain: src.domain,
        tier: (src.tier === 'mainstream' ? 'mainstream' : 'indie') as SourceTier,
        publishedAt: e.publishedAt,
        summary: e.summary,
      }));
    } catch {
      return [] as RawFeedEntry[];
    }
  });

  const rawEntries = perSourceEntries.flat();
  const deduped = deduplicateCandidates(rawEntries, opts.seenUrls);

  const { entries: windowed, windowUsed } = selectCandidatesWithAdaptiveWindow(
    deduped,
    date,
    minCandidates,
    picksPerDomain
  );

  const candidatePool = balanceByDomain(windowed, maxToScore);

  const passedCandidates: CandidateArticle[] = [];
  let rejectedByRules = 0;

  const evaluatedRaw = await mapConcurrent(candidatePool, concurrency, async (entry) => {
    let text = entry.summary || '';
    let linkCount = 0;
    if (fetchFullHtml || text.length < MIN_FULLTEXT_CHARS) {
      try {
        const artRes = await fetchWithTimeout(entry.url, timeoutMs);
        if (artRes.ok) {
          const html = await artRes.text();
          const extracted = extractArticleTextFromHtml(html);
          if (extracted.text.length > text.length) {
            text = extracted.text;
            linkCount = extracted.linkCount;
          }
        }
      } catch {
        // Fall back to feed content
      }
    }

    const candidate: CandidateArticle = {
      url: entry.url,
      title: entry.title,
      author: entry.author,
      sourceName: entry.sourceName,
      domain: entry.domain,
      tier: entry.tier,
      publishedAt: entry.publishedAt,
      text,
      linkCount,
    };
    const rule = evaluateRuleFilter(candidate);
    return { candidate, rule, hasFullBody: text.length >= MIN_FULLTEXT_CHARS };
  });

  for (const item of evaluatedRaw) {
    if (!item.rule.pass || !item.hasFullBody) {
      rejectedByRules += 1;
      continue;
    }
    passedCandidates.push(item.candidate);
  }

  const threshold = opts.threshold ?? STRICT_SCORE_THRESHOLD;
  const allScored: ScoredCandidate[] = [];
  for (const candidate of passedCandidates) {
    try {
      const scored = await scoreArticle(candidate, opts.llm, { threshold });
      allScored.push(scored);
    } catch {
      // Skip candidate on transient LLM failure
    }
  }

  const dailyMax = opts.dailyMaxPicks ?? DAILY_MAX_PICKS;
  const selected = selectTopPicksByDomain(allScored, threshold, picksPerDomain).slice(0, dailyMax);

  const tierDistribution = { mainstream: 0, indie: 0 };
  const domainDistribution: Record<string, number> = {};
  for (const d of NINE_DOMAINS) domainDistribution[d] = 0;
  for (const s of selected) {
    const t = s.candidate.tier === 'mainstream' ? 'mainstream' : 'indie';
    tierDistribution[t] += 1;
    domainDistribution[s.candidate.domain] = (domainDistribution[s.candidate.domain] || 0) + 1;
  }

  const issueJson = {
    date,
    issueNumber: `AUTO ${date}`,
    editionTitle: `${date} 精选文库 · 九大板块高分编选`,
    editorialIntro: `本期由 kraftwerk.site 自动策展引擎扫描 ${sourcesToScan.length} 个主流深度媒体与独立博客信源（自适应时间窗：${windowUsed}），初筛评估 ${allScored.length} 篇候选文章，按 9 大板块每板块严选 Top ${picksPerDomain} 篇严格高于 ${threshold.toFixed(1)}/10 的作品，共收录 ${selected.length} 篇。绝不搬运全文，请点击外链直达原作者站点阅读。`,
    generatedAt: new Date().toISOString(),
    scannedSources: sourcesToScan.length,
    evaluatedCandidates: allScored.length,
    adaptiveWindow: windowUsed,
    tierDistribution,
    domainDistribution,
    picks: selected.map((s, idx) => ({
      id: `${date}-${idx + 1}-${extractRegistrableDomain(s.candidate.url).replace(/[^a-z0-9]+/g, '-')}`,
      title: s.candidate.title,
      author: s.candidate.author,
      sourceName: s.candidate.sourceName,
      sourceDomain: extractRegistrableDomain(s.candidate.url),
      tier: s.candidate.tier === 'mainstream' ? 'mainstream' : 'indie',
      url: s.candidate.url,
      publishedAt: s.candidate.publishedAt,
      domain: s.candidate.domain,
      score: s.score,
      breakdown: s.breakdown,
      curatorNote: s.curatorNote,
      excerpt: s.excerpt,
      readingMinutes: s.readingMinutes,
    })),
  };

  return {
    date,
    scannedSources: sourcesToScan.length,
    fetchedEntries: rawEntries.length,
    dedupedEntries: deduped.length,
    adaptiveWindowUsed: windowUsed,
    candidatePoolSize: candidatePool.length,
    passedRuleFilter: passedCandidates.length,
    rejectedByRules,
    evaluatedCandidates: allScored.length,
    selectedPicksCount: selected.length,
    issueJson,
    allScored,
  };
}

// ===========================================================================
// V8 Continuous 24/7 Discovery & Merge-Upgrade Engine (12 shards, <= 30 subrequests)
// ===========================================================================

export const DEFAULT_SHARD_COUNT = 12;
export const DEFAULT_MAX_PICKS_PER_DOMAIN = 25;
export const DEFAULT_MIN_PICKS_PER_DOMAIN = 10;
export const DEFAULT_MAX_HTML_FETCHES = 6;

/**
 * Deterministic rolling shard index derived from wall-clock timestamp so every
 * 2-hour Cron cycle advances to the next slice across all 116 seed sources.
 */
export function computeShardIndex(nowMs: number, shardCount = DEFAULT_SHARD_COUNT, intervalHours = 2): number {
  const safeCount = Math.max(1, Math.floor(shardCount));
  const intervalMs = Math.max(1, intervalHours) * 3_600_000;
  const bucket = Math.floor(nowMs / intervalMs);
  return ((bucket % safeCount) + safeCount) % safeCount;
}

/**
 * Interleaves sources evenly across all 8 domains and selects the exact shard slice.
 * Guarantees:
 * - Every shard covers all 8 domains and mixes mainstream + indie sources.
 * - The disjoint union of shards 0..(shardCount-1) covers 100% of seed sources.
 */
export function selectSourceShard(
  sources: readonly SeedSource[],
  shardIndex: number,
  shardCount = DEFAULT_SHARD_COUNT,
  domains: readonly string[] = NINE_DOMAINS
): SeedSource[] {
  const safeCount = Math.max(1, Math.floor(shardCount));
  const normIdx = ((Math.floor(shardIndex) % safeCount) + safeCount) % safeCount;

  // Group by domain first so round-robin interleaving spreads every domain evenly across shards
  const byDomain = new Map<string, SeedSource[]>();
  const other: SeedSource[] = [];
  for (const d of domains) byDomain.set(d, []);
  for (const s of sources) {
    const bucket = byDomain.get(s.domain);
    if (bucket) bucket.push(s);
    else other.push(s);
  }

  // Distribute each domain's sources evenly across all shards (with rotating domain offset)
  // so every shard is guaranteed to cover all 8 domains with balanced total size.
  const out: SeedSource[] = [];
  domains.forEach((d, domainIdx) => {
    const bucket = byDomain.get(d)!;
    for (let i = 0; i < bucket.length; i++) {
      if ((i + domainIdx) % safeCount === normIdx) {
        out.push(bucket[i]);
      }
    }
  });
  for (let i = 0; i < other.length; i++) {
    if (i % safeCount === normIdx) {
      out.push(other[i]);
    }
  }
  return out;
}

export interface MergeUpgradeOptions {
  existingPicks: readonly StoredPick[];
  historicalUrls?: ReadonlySet<string>;
  candidates: readonly ScoredCandidate[];
  date: string;
  threshold?: number;
  reviewMinThreshold?: number;
  maxPerDomain?: number;
  minPerDomainFloor?: number;
  domains?: readonly string[];
}

export interface ReplacedPickPair {
  domain: string;
  added: StoredPick;
  evicted: StoredPick;
}

export interface MergeUpgradeResult {
  mergedPicks: StoredPick[];
  added: StoredPick[];
  replaced: ReplacedPickPair[];
  pendingManualReview: ScoredCandidate[];
  skippedDuplicate: number;
  skippedBelowThreshold: number;
  rejectedBelowReviewFloor: number;
  skippedNotBetterThanDomainFloor: number;
  changed: boolean;
}

function toStoredPick(s: ScoredCandidate, date: string, serial: number): StoredPick {
  const slugHost = extractRegistrableDomain(s.candidate.url).replace(/[^a-z0-9]+/g, '-');
  return {
    id: `${date}-c${serial}-${slugHost}`,
    title: s.candidate.title,
    author: s.candidate.author,
    sourceName: s.candidate.sourceName,
    sourceDomain: extractRegistrableDomain(s.candidate.url),
    tier: s.candidate.tier === 'mainstream' ? 'mainstream' : 'indie',
    url: canonicalizeUrl(s.candidate.url),
    publishedAt: s.candidate.publishedAt,
    domain: s.candidate.domain,
    score: s.score,
    breakdown: s.breakdown,
    ...(s.quotes ? { quotes: s.quotes } : {}),
    curatorNote: s.curatorNote,
    excerpt: s.excerpt,
    ...(s.satireScene ? { satireScene: s.satireScene } : {}),
    readingMinutes: s.readingMinutes,
  };
}

/**
 * Merges newly discovered scored candidates into the existing curated library (V12 / 5 Iron Laws):
 * - Preserves all existing high-quality picks (zero data loss).
 * - Strictly deduplicates against all historical URLs (and normalized titles).
 * - Enforces Rule 5 3-tier decision split:
 *   1. `score > threshold` (default > 9.2): auto-admit (directly if domain < maxPerDomain, or
 *      evicting the single lowest pick when domain is at cap and score > domainFloor).
 *   2. `8.5 <= score <= threshold` (default 8.5–9.2): NEVER auto-admit; route to
 *      `pendingManualReview` for `/studio` human confirmation in `COMMUNITY_KV`.
 *   3. `score < 8.5`: discard immediately (`rejectedBelowReviewFloor`).
 */
export function mergeAndUpgradeLibrary(opts: MergeUpgradeOptions): MergeUpgradeResult {
  const threshold = opts.threshold ?? STRICT_SCORE_THRESHOLD;
  const reviewMin = Math.min(opts.reviewMinThreshold ?? REVIEW_BAND_MIN_SCORE, threshold);
  const maxPerDomain = Math.max(1, opts.maxPerDomain ?? DEFAULT_MAX_PICKS_PER_DOMAIN);
  const domains = opts.domains ?? NINE_DOMAINS;
  const allowedDomains = new Set(domains);

  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  if (opts.historicalUrls) {
    for (const u of opts.historicalUrls) {
      if (u) seenUrls.add(canonicalizeUrl(u));
    }
  }

  const byDomain = new Map<string, StoredPick[]>();
  for (const d of domains) byDomain.set(d, []);

  // Load existing picks without dropping any valid item
  for (const existing of opts.existingPicks) {
    const canon = canonicalizeUrl(existing.url);
    const normTitle = existing.title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '').trim();
    seenUrls.add(canon);
    if (normTitle.length >= 12) seenTitles.add(normTitle);
    const list = byDomain.get(existing.domain);
    if (list) {
      list.push({ ...existing });
    } else if (allowedDomains.has(existing.domain)) {
      byDomain.set(existing.domain, [{ ...existing }]);
    }
  }

  const sortDomainDesc = (list: StoredPick[]) => {
    list.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.publishedAt.localeCompare(a.publishedAt);
    });
  };
  for (const list of byDomain.values()) sortDomainDesc(list);

  const sortedCandidates = [...opts.candidates].sort((a, b) => b.score - a.score);
  const added: StoredPick[] = [];
  const replaced: ReplacedPickPair[] = [];
  const pendingManualReview: ScoredCandidate[] = [];
  let skippedDuplicate = 0;
  let skippedBelowThreshold = 0;
  let rejectedBelowReviewFloor = 0;
  let skippedNotBetterThanDomainFloor = 0;
  let serial = 1;

  for (const cand of sortedCandidates) {
    const canon = canonicalizeUrl(cand.candidate.url);
    const normTitle = cand.candidate.title
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
      .trim();

    if (seenUrls.has(canon) || (normTitle.length >= 12 && seenTitles.has(normTitle))) {
      skippedDuplicate += 1;
      continue;
    }

    const tier = classifyScoreTier(cand.score, threshold, reviewMin);
    if (tier === 'manual_review') {
      pendingManualReview.push(cand);
      skippedBelowThreshold += 1;
      seenUrls.add(canon);
      if (normTitle.length >= 12) seenTitles.add(normTitle);
      continue;
    }
    if (tier === 'reject') {
      rejectedBelowReviewFloor += 1;
      skippedBelowThreshold += 1;
      continue;
    }

    const domain = cand.candidate.domain;
    const domainList = byDomain.get(domain);
    if (!domainList) {
      continue;
    }

    sortDomainDesc(domainList);
    const lowestExisting = domainList.length > 0 ? domainList[domainList.length - 1] : undefined;
    const domainFloor = lowestExisting ? Math.max(threshold, lowestExisting.score) : threshold;

    if (domainList.length >= maxPerDomain) {
      // Domain at cap (25): require strictly better score and replace only the lowest entry
      if (cand.score <= domainFloor) {
        skippedNotBetterThanDomainFloor += 1;
        continue;
      }
      const evicted = domainList.pop()!;
      const stored = toStoredPick(cand, opts.date, serial++);
      domainList.push(stored);
      sortDomainDesc(domainList);
      seenUrls.add(canon);
      if (normTitle.length >= 12) seenTitles.add(normTitle);
      added.push(stored);
      replaced.push({ domain, added: stored, evicted });
    } else {
      // Domain below cap (< 25): admit any unseen article strictly > threshold directly
      const stored = toStoredPick(cand, opts.date, serial++);
      domainList.push(stored);
      sortDomainDesc(domainList);
      seenUrls.add(canon);
      if (normTitle.length >= 12) seenTitles.add(normTitle);
      added.push(stored);
    }
  }

  const mergedPicks: StoredPick[] = [];
  for (const d of domains) {
    const list = byDomain.get(d) || [];
    sortDomainDesc(list);
    mergedPicks.push(...list);
  }
  mergedPicks.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.publishedAt.localeCompare(a.publishedAt);
  });

  return {
    mergedPicks,
    added,
    replaced,
    pendingManualReview,
    skippedDuplicate,
    skippedBelowThreshold,
    rejectedBelowReviewFloor,
    skippedNotBetterThanDomainFloor,
    changed: added.length > 0,
  };
}

export interface MergeStoredPicksOptions {
  existingPicks: readonly StoredPick[];
  incomingPicks: readonly StoredPick[];
  historicalUrls?: ReadonlySet<string>;
  threshold?: number;
  maxPerDomain?: number;
  domains?: readonly string[];
}

/**
 * Merges pre-scored StoredPick items (e.g. KV staging pool + final 20:00 shard)
 * into the live curated library while strictly enforcing historical dedup, >9.0
 * weighted score threshold, and per-domain cap (25, replacing only the lowest).
 */
export function mergeStoredPicksIntoLibrary(opts: MergeStoredPicksOptions): MergeUpgradeResult {
  const threshold = opts.threshold ?? STRICT_SCORE_THRESHOLD;
  const maxPerDomain = Math.max(1, opts.maxPerDomain ?? DEFAULT_MAX_PICKS_PER_DOMAIN);
  const domains = opts.domains ?? NINE_DOMAINS;
  const allowedDomains = new Set(domains);

  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  if (opts.historicalUrls) {
    for (const u of opts.historicalUrls) {
      if (u) seenUrls.add(canonicalizeUrl(u));
    }
  }

  const byDomain = new Map<string, StoredPick[]>();
  for (const d of domains) byDomain.set(d, []);

  for (const existing of opts.existingPicks) {
    const canon = canonicalizeUrl(existing.url);
    const normTitle = existing.title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '').trim();
    seenUrls.add(canon);
    if (normTitle.length >= 12) seenTitles.add(normTitle);
    const list = byDomain.get(existing.domain);
    if (list) {
      list.push({ ...existing });
    } else if (allowedDomains.has(existing.domain)) {
      byDomain.set(existing.domain, [{ ...existing }]);
    }
  }

  const sortDomainDesc = (list: StoredPick[]) => {
    list.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.publishedAt.localeCompare(a.publishedAt);
    });
  };
  for (const list of byDomain.values()) sortDomainDesc(list);

  const sortedIncoming = [...opts.incomingPicks].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.publishedAt.localeCompare(a.publishedAt);
  });

  const added: StoredPick[] = [];
  const replaced: ReplacedPickPair[] = [];
  let skippedDuplicate = 0;
  let skippedBelowThreshold = 0;
  let skippedNotBetterThanDomainFloor = 0;

  for (const item of sortedIncoming) {
    const canon = canonicalizeUrl(item.url);
    const normTitle = item.title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '').trim();

    if (seenUrls.has(canon) || (normTitle.length >= 12 && seenTitles.has(normTitle))) {
      skippedDuplicate += 1;
      continue;
    }

    if (Number(item.score) <= threshold) {
      skippedBelowThreshold += 1;
      continue;
    }

    const domainList = byDomain.get(item.domain);
    if (!domainList) continue;

    sortDomainDesc(domainList);
    const lowestExisting = domainList.length > 0 ? domainList[domainList.length - 1] : undefined;
    const domainFloor = lowestExisting ? Math.max(threshold, lowestExisting.score) : threshold;
    const normalizedItem: StoredPick = { ...item, url: canon };

    if (domainList.length >= maxPerDomain) {
      if (normalizedItem.score <= domainFloor) {
        skippedNotBetterThanDomainFloor += 1;
        continue;
      }
      const evicted = domainList.pop()!;
      domainList.push(normalizedItem);
      sortDomainDesc(domainList);
      seenUrls.add(canon);
      if (normTitle.length >= 12) seenTitles.add(normTitle);
      added.push(normalizedItem);
      replaced.push({ domain: item.domain, added: normalizedItem, evicted });
    } else {
      domainList.push(normalizedItem);
      sortDomainDesc(domainList);
      seenUrls.add(canon);
      if (normTitle.length >= 12) seenTitles.add(normTitle);
      added.push(normalizedItem);
    }
  }

  const mergedPicks: StoredPick[] = [];
  for (const d of domains) {
    const list = byDomain.get(d) || [];
    sortDomainDesc(list);
    mergedPicks.push(...list);
  }
  mergedPicks.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.publishedAt.localeCompare(a.publishedAt);
  });

  return {
    mergedPicks,
    added,
    replaced,
    pendingManualReview: [],
    skippedDuplicate,
    skippedBelowThreshold,
    rejectedBelowReviewFloor: 0,
    skippedNotBetterThanDomainFloor,
    changed: added.length > 0,
  };
}

export interface ContinuousPipelineOptions {
  sources: readonly SeedSource[];
  existingPicks: readonly StoredPick[];
  historicalUrls?: ReadonlySet<string>;
  date?: string;
  nowMs?: number;
  shardIndex?: number;
  shardCount?: number;
  maxItemsPerFeed?: number;
  maxCandidatesToScore?: number;
  maxHtmlFetches?: number;
  batchSize?: number;
  threshold?: number;
  maxPerDomain?: number;
  minPerDomainFloor?: number;
  concurrency?: number;
  timeoutMs?: number;
  llm: LlmConfig;
  calibrationSamples?: readonly DownvotedPickSample[];
  fetchImpl?: typeof fetch;
}

export interface ContinuousDiscoveryReport {
  date: string;
  shardIndex: number;
  shardCount: number;
  totalSeedSources: number;
  scannedSources: number;
  fetchedEntries: number;
  unseenEntries: number;
  passedRuleFilter: number;
  rejectedByRules: number;
  skippedInsufficientBody: number;
  evaluatedCandidates: number;
  htmlFetchesUsed: number;
  llmApiCalls: number;
  llmErrors: string[];
  pipelineSubrequests: number;
  merge: MergeUpgradeResult;
  issueJson: Record<string, unknown>;
}

export async function runContinuousDiscoveryPipeline(
  opts: ContinuousPipelineOptions
): Promise<ContinuousDiscoveryReport> {
  const nowMs = opts.nowMs ?? Date.now();
  const date = opts.date || new Date(nowMs).toISOString().slice(0, 10);
  const shardCount = opts.shardCount ?? DEFAULT_SHARD_COUNT;
  const shardIndex = opts.shardIndex ?? computeShardIndex(nowMs, shardCount, 2);
  const shardSources = selectSourceShard(opts.sources, shardIndex, shardCount);
  const maxPerFeed = opts.maxItemsPerFeed ?? 4;
  const concurrency = opts.concurrency ?? 6;
  const timeoutMs = opts.timeoutMs ?? 8000;
  const maxToScore = opts.maxCandidatesToScore ?? 12;
  const maxHtmlFetches = opts.maxHtmlFetches ?? DEFAULT_MAX_HTML_FETCHES;
  const batchSize = opts.batchSize ?? BATCH_SCORE_SIZE;
  const threshold = opts.threshold ?? STRICT_SCORE_THRESHOLD;
  const maxPerDomain = opts.maxPerDomain ?? DEFAULT_MAX_PICKS_PER_DOMAIN;
  const minPerDomainFloor = opts.minPerDomainFloor ?? DEFAULT_MIN_PICKS_PER_DOMAIN;
  const fetchImpl = opts.fetchImpl ?? fetch;

  const historicalUrls = new Set<string>(opts.historicalUrls ? Array.from(opts.historicalUrls) : []);
  for (const p of opts.existingPicks) {
    if (p.url) historicalUrls.add(canonicalizeUrl(p.url));
  }

  let feedFetchesUsed = 0;
  const perSourceEntries = await mapConcurrent(shardSources, concurrency, async (src) => {
    feedFetchesUsed += 1;
    try {
      const res = await fetchWithTimeout(src.feedUrl, timeoutMs, fetchImpl);
      if (!res.ok) return [] as RawFeedEntry[];
      const xml = await res.text();
      const entries = parseFeedXml(xml, src.author, maxPerFeed);
      return entries.map((e) => ({
        url: e.url,
        title: e.title,
        author: e.author || src.author,
        sourceName: src.title,
        domain: src.domain,
        tier: (src.tier === 'mainstream' ? 'mainstream' : 'indie') as SourceTier,
        publishedAt: e.publishedAt,
        summary: e.summary,
      }));
    } catch {
      return [] as RawFeedEntry[];
    }
  });

  const rawEntries = perSourceEntries.flat();
  const unseen = deduplicateCandidates(rawEntries, historicalUrls).sort((a, b) =>
    b.publishedAt.localeCompare(a.publishedAt)
  );
  const candidatePool = balanceByDomain(unseen, maxToScore * 2);

  let htmlFetchCount = 0;
  const passedCandidates: CandidateArticle[] = [];
  let rejectedByRules = 0;
  let skippedInsufficientBody = 0;

  for (const entry of candidatePool) {
    if (passedCandidates.length >= maxToScore) break;
    let text = entry.summary || '';
    let linkCount = 0;
    // Rule 4: Ensure full text or at least first 2000 body characters before scoring
    if (text.length < MIN_FULLTEXT_CHARS && htmlFetchCount < maxHtmlFetches) {
      htmlFetchCount += 1;
      try {
        const artRes = await fetchWithTimeout(entry.url, timeoutMs, fetchImpl);
        if (artRes.ok) {
          const html = await artRes.text();
          const extracted = extractArticleTextFromHtml(html);
          if (extracted.text.length > text.length) {
            text = extracted.text;
            linkCount = extracted.linkCount;
          }
        }
      } catch {
        // Fall back to feed excerpt
      }
    }

    if (text.length < MIN_FULLTEXT_CHARS) {
      skippedInsufficientBody += 1;
      continue;
    }

    const candidate: CandidateArticle = {
      url: entry.url,
      title: entry.title,
      author: entry.author,
      sourceName: entry.sourceName,
      domain: entry.domain,
      tier: entry.tier,
      publishedAt: entry.publishedAt,
      text,
      linkCount,
    };
    const rule = evaluateRuleFilter(candidate);
    if (!rule.pass) {
      rejectedByRules += 1;
      continue;
    }
    passedCandidates.push(candidate);
  }

  // Batch score up to 6 candidates per single Gemini API call (temperature=0.1, quote evidence, >=2000 chars)
  const batchResult = await scoreArticlesBatch(passedCandidates, opts.llm, {
    batchSize,
    calibrationSamples: opts.calibrationSamples,
    fetchImpl,
    threshold,
  });
  const scoredCandidates = batchResult.scored;

  const merge = mergeAndUpgradeLibrary({
    existingPicks: opts.existingPicks,
    historicalUrls,
    candidates: scoredCandidates,
    date,
    threshold,
    maxPerDomain,
    minPerDomainFloor,
  });

  const tierDistribution = { mainstream: 0, indie: 0 };
  const domainDistribution: Record<string, number> = {};
  for (const d of NINE_DOMAINS) domainDistribution[d] = 0;
  for (const p of merge.added) {
    const t = p.tier === 'mainstream' ? 'mainstream' : 'indie';
    tierDistribution[t] += 1;
    domainDistribution[p.domain] = (domainDistribution[p.domain] || 0) + 1;
  }

  const issueJson = {
    date,
    mode: 'daily',
    issueNumber: `CURATED ${date}`,
    editionTitle: `${date} 精选新刊 · 九大板块高分编选`,
    editorialIntro: `由智站-Be wise up 自动策展引擎巡检 ${shardSources.length}/${opts.sources.length} 个实测信源（分片 ${shardIndex + 1}/${shardCount}，评估 ${scoredCandidates.length} 篇全文候选），自动收录 ${merge.added.length} 篇严格高于 ${threshold.toFixed(1)}/10 的深度长文（另有 ${merge.pendingManualReview.length} 篇 8.5–${threshold.toFixed(1)} 边界候选留待 /studio 人工确认）。绝不搬运全文，请点击外链直达原作者站点阅读。`,
    generatedAt: new Date(nowMs).toISOString(),
    scannedSources: shardSources.length,
    evaluatedCandidates: scoredCandidates.length,
    shardIndex,
    shardCount,
    addedCount: merge.added.length,
    replacedCount: merge.replaced.length,
    pendingManualReviewCount: merge.pendingManualReview.length,
    tierDistribution,
    domainDistribution,
    picks: merge.added,
  };

  return {
    date,
    shardIndex,
    shardCount,
    totalSeedSources: opts.sources.length,
    scannedSources: shardSources.length,
    fetchedEntries: rawEntries.length,
    unseenEntries: unseen.length,
    passedRuleFilter: passedCandidates.length,
    rejectedByRules,
    skippedInsufficientBody,
    evaluatedCandidates: scoredCandidates.length,
    htmlFetchesUsed: htmlFetchCount,
    llmApiCalls: batchResult.apiCalls,
    llmErrors: batchResult.errors,
    pipelineSubrequests: feedFetchesUsed + htmlFetchCount + batchResult.apiCalls,
    merge,
    issueJson,
  };
}
