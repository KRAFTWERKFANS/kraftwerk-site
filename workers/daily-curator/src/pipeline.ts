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
  deduplicateCandidates,
  evaluateRuleFilter,
  extractRegistrableDomain,
  type CandidateArticle,
  type SourceTier,
} from './filters.ts';
import {
  DAILY_MAX_PICKS,
  EIGHT_DOMAINS,
  PICKS_PER_DOMAIN,
  scoreArticle,
  selectTopPicksByDomain,
  STRICT_SCORE_THRESHOLD,
  type LlmConfig,
  type ScoredCandidate,
} from './scorer.ts';

export interface SeedSource {
  id: string;
  title: string;
  author: string;
  domain: string;
  tier?: SourceTier;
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

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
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
  domains: readonly string[] = EIGHT_DOMAINS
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
  domains: readonly string[] = EIGHT_DOMAINS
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
    if (fetchFullHtml || text.length < 1200) {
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
    return { candidate, rule };
  });

  for (const item of evaluatedRaw) {
    if (!item.rule.pass) {
      rejectedByRules += 1;
      continue;
    }
    passedCandidates.push(item.candidate);
  }

  const allScored: ScoredCandidate[] = [];
  for (const candidate of passedCandidates) {
    try {
      const scored = await scoreArticle(candidate, opts.llm);
      allScored.push(scored);
    } catch {
      // Skip candidate on transient LLM failure
    }
  }

  const threshold = opts.threshold ?? STRICT_SCORE_THRESHOLD;
  const dailyMax = opts.dailyMaxPicks ?? DAILY_MAX_PICKS;
  const selected = selectTopPicksByDomain(allScored, threshold, picksPerDomain).slice(0, dailyMax);

  const tierDistribution = { mainstream: 0, indie: 0 };
  const domainDistribution: Record<string, number> = {};
  for (const d of EIGHT_DOMAINS) domainDistribution[d] = 0;
  for (const s of selected) {
    const t = s.candidate.tier === 'mainstream' ? 'mainstream' : 'indie';
    tierDistribution[t] += 1;
    domainDistribution[s.candidate.domain] = (domainDistribution[s.candidate.domain] || 0) + 1;
  }

  const issueJson = {
    date,
    issueNumber: `AUTO ${date}`,
    editionTitle: `${date} 精选文库 · 八大板块高分编选`,
    editorialIntro: `本期由 kraftwerk.site 自动策展引擎扫描 ${sourcesToScan.length} 个主流深度媒体与独立博客信源（自适应时间窗：${windowUsed}），初筛评估 ${allScored.length} 篇候选文章，按 8 大板块每板块严选 Top ${picksPerDomain} 篇严格高于 ${threshold.toFixed(1)}/10 的作品，共收录 ${selected.length} 篇。绝不搬运全文，请点击外链直达原作者站点阅读。`,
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
