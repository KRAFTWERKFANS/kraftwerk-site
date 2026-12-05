/**
 * pipeline.ts — End-to-end daily curation pipeline:
 * 1. Fetch verified seed RSS feeds (+ small-web sources)
 * 2. Canonicalize URLs & deduplicate
 * 3. Fetch article HTML & extract clean text
 * 4. Apply domain blocklist + anti-SEO/short-post rule filters
 * 5. Score with 5-dimension rubric (>9.0 strict threshold, max 5/day)
 * 6. Emit copyright-safe DailyPickIssue JSON (& optionally commit via GitHub PR/direct)
 */

import { extractArticleTextFromHtml, parseFeedXml } from './extractor.ts';
import {
  deduplicateCandidates,
  evaluateRuleFilter,
  extractRegistrableDomain,
  type CandidateArticle,
} from './filters.ts';
import {
  DAILY_MAX_PICKS,
  scoreArticle,
  selectTopPicks,
  STRICT_SCORE_THRESHOLD,
  type LlmConfig,
  type ScoredCandidate,
} from './scorer.ts';

export interface SeedSource {
  id: string;
  title: string;
  author: string;
  domain: string;
  siteUrl: string;
  feedUrl: string;
}

export interface PipelineOptions {
  sources: SeedSource[];
  date?: string;
  maxSourcesToScan?: number;
  maxItemsPerFeed?: number;
  maxCandidatesToScore?: number;
  threshold?: number;
  dailyMaxPicks?: number;
  seenUrls?: ReadonlySet<string>;
  llm: LlmConfig;
  timeoutMs?: number;
}

export interface PipelineReport {
  date: string;
  scannedSources: number;
  fetchedEntries: number;
  dedupedEntries: number;
  passedRuleFilter: number;
  rejectedByRules: number;
  evaluatedCandidates: number;
  selectedPicksCount: number;
  issueJson: Record<string, unknown>;
  allScored: ScoredCandidate[];
}

const UA = 'kraftwerk.site-daily-curator/1.0 (+https://kraftwerk.site/about)';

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

export async function runCurationPipeline(opts: PipelineOptions): Promise<PipelineReport> {
  const date = opts.date || new Date().toISOString().slice(0, 10);
  const timeoutMs = opts.timeoutMs ?? 9000;
  const sourcesToScan = opts.sources.slice(0, opts.maxSourcesToScan ?? opts.sources.length);
  const maxPerFeed = opts.maxItemsPerFeed ?? 2;

  const rawEntries: Array<{
    url: string;
    title: string;
    author: string;
    sourceName: string;
    domain: string;
    publishedAt: string;
    summary: string;
  }> = [];

  for (const src of sourcesToScan) {
    try {
      const res = await fetchWithTimeout(src.feedUrl, timeoutMs);
      if (!res.ok) continue;
      const xml = await res.text();
      const entries = parseFeedXml(xml, src.author, maxPerFeed);
      for (const e of entries) {
        rawEntries.push({
          url: e.url,
          title: e.title,
          author: e.author || src.author,
          sourceName: src.title,
          domain: src.domain,
          publishedAt: e.publishedAt,
          summary: e.summary,
        });
      }
    } catch {
      // Skip transient network error on individual feed
    }
  }

  const deduped = deduplicateCandidates(rawEntries, opts.seenUrls);
  const maxToScore = opts.maxCandidatesToScore ?? 24;

  const passedCandidates: CandidateArticle[] = [];
  let rejectedByRules = 0;

  for (const entry of deduped.slice(0, maxToScore)) {
    let text = entry.summary || '';
    let linkCount = 0;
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
      // Fall back to RSS summary if article fetch fails
    }

    const candidate: CandidateArticle = {
      url: entry.url,
      title: entry.title,
      author: entry.author,
      sourceName: entry.sourceName,
      domain: entry.domain,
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
  const selected = selectTopPicks(allScored, threshold, dailyMax);

  const issueJson = {
    date,
    issueNumber: `AUTO ${date}`,
    editionTitle: `${date} 全网独立博客 >9.0 精选雷达`,
    editorialIntro: `本期由 kraftwerk.site 每日拉取流水线自动扫描 ${sourcesToScan.length} 个独立博客信源，经去重、反 SEO 过滤与 5 维加权评分，仅收录严格高于 ${threshold.toFixed(1)}/10 的 ${selected.length} 篇文章。绝不搬运全文，请点击外链直达原作者站点。`,
    generatedAt: new Date().toISOString(),
    scannedSources: sourcesToScan.length,
    evaluatedCandidates: allScored.length,
    picks: selected.map((s, idx) => ({
      id: `${date}-${idx + 1}-${extractRegistrableDomain(s.candidate.url).replace(/[^a-z0-9]+/g, '-')}`,
      title: s.candidate.title,
      author: s.candidate.author,
      sourceName: s.candidate.sourceName,
      sourceDomain: extractRegistrableDomain(s.candidate.url),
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
    passedRuleFilter: passedCandidates.length,
    rejectedByRules,
    evaluatedCandidates: allScored.length,
    selectedPicksCount: selected.length,
    issueJson,
    allScored,
  };
}
