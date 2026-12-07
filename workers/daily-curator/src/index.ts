// Cloudflare Worker entrypoint for kraftwerk-daily-curator (V8).
// Triggers:
//  - `0 */2 * * *` : 12 rolling shards/day (<= 30 subrequests/run, 100% source coverage in 24h)
//  - `30 23 * * *` : 07:30 Beijing (UTC+8) daily freshness watchdog with fallback pull & email alert
//
// V8 Architecture Highlights:
//  1. Hard subrequest budget tracker (`<= 30` subrequests/run, safely below CF Free's 50 limit).
//  2. Single-fetch GitHub state read via `src/data/picks/latest-index.json`.
//  3. Batch Gemini scoring (up to 6 candidates per 1 API call) + KV reader-downvote calibration loop.
//  4. Unblocked admission rule: admit any unseen >9.0 essay while domain < 25; replace lowest at cap 25.
//  5. Vinyl discovery ONLY on even shards (`shardIndex % 2 === 0`) capped at <= 3 subrequests.
//  6. Structured telemetry written to `COMMUNITY_KV` (`curator:last-run` & `curator:history`) on EVERY run.

import seedSourcesData from '../../../data/seed-sources.json' with { type: 'json' };
import coversManifestData from '../../../src/data/covers.json' with { type: 'json' };
import bundledDailyEdition from '../../../src/data/daily-edition.json' with { type: 'json' };
import bundledLatestIndex from '../../../src/data/picks/latest-index.json' with { type: 'json' };
import bundledVinylCatalog from '../../../src/data/vinyl-albums.json' with { type: 'json' };
import {
  buildDailyEditionJson,
  buildPureMuralPanels,
  discoverWikimediaCoverCandidate,
  generateDailyHistoryRail,
  selectDailyCover,
  type ArchivalCover,
  type CoverKind,
  type DailyEditionData,
  type HistoryRailEdition,
} from './edition.ts';
import {
  commitDailyPicksToGitHub,
  fetchExistingPicksFromGitHub,
  fetchRepoJsonFile,
  type ExtraCommitFile,
  type LatestPicksIndexFile,
} from './github.ts';
import {
  computeShardIndex,
  DEFAULT_MAX_HTML_FETCHES,
  DEFAULT_MAX_PICKS_PER_DOMAIN,
  DEFAULT_MIN_PICKS_PER_DOMAIN,
  DEFAULT_SHARD_COUNT,
  runContinuousDiscoveryPipeline,
  type ContinuousDiscoveryReport,
  type SeedSource,
  type StoredPick,
} from './pipeline.ts';
import {
  enqueueCurationReviewItem,
} from '../../../src/lib/community-core.ts';
import {
  BATCH_SCORE_SIZE,
  REVIEW_BAND_MIN_SCORE,
  STRICT_SCORE_THRESHOLD,
  type DownvotedPickSample,
  type ScoredCandidate,
} from './scorer.ts';
import { canonicalizeUrl, extractRegistrableDomain } from './filters.ts';
import {
  MAX_VINYL_ALBUMS,
  runVinylDiscoveryPipeline,
  type VinylCatalogFile,
  type VinylDiscoveryReport,
} from './vinyl-curator.ts';

export const DEFAULT_MAX_SUBREQUESTS = 30;
export const CURATOR_TELEMETRY_KEY = 'curator:last-run';
export const CURATOR_HISTORY_KEY = 'curator:history';
export const CURATOR_ALERT_KEY = 'curator:last-alert';
export const PICK_FEEDBACK_PREFIX = 'pick-feedback:';
export const DEFAULT_ALERT_RECIPIENT = 'zoggieliu@gmail.com';
const WATCHDOG_CRON = '30 23 * * *';

export interface KVNamespaceLike {
  get(key: string): Promise<string | null>;
  put(
    key: string,
    value: string,
    options?: { expirationTtl?: number; metadata?: unknown }
  ): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: {
    prefix?: string;
    limit?: number;
    cursor?: string;
  }): Promise<{ keys: Array<{ name: string }> }>;
}

export interface Env {
  COMMUNITY_KV?: KVNamespaceLike;
  GITHUB_REPO?: string;
  GITHUB_BRANCH?: string;
  GITHUB_TOKEN?: string;
  CURATOR_MODE?: 'pr' | 'direct';
  LLM_PROVIDER?: 'openai' | 'gemini' | 'anthropic' | 'heuristic';
  LLM_API_KEY?: string;
  LLM_MODEL?: string;
  LLM_BASE_URL?: string;
  SCORE_THRESHOLD?: string;
  SHARD_COUNT?: string;
  MAX_PICKS_PER_DOMAIN?: string;
  MIN_PICKS_PER_DOMAIN?: string;
  MAX_CANDIDATES_PER_CYCLE?: string;
  MAX_HTML_FETCHES?: string;
  MAX_SUBREQUESTS_PER_CYCLE?: string;
  ENABLE_WIKIMEDIA_DISCOVERY?: string;
  CURATOR_TRIGGER_TOKEN?: string;
  PAGES_DEPLOY_HOOK_URL?: string;
  RESEND_API_KEY?: string;
  FEEDBACK_FROM_EMAIL?: string;
  ALERT_RECIPIENT?: string;
}

export interface CuratorTelemetryRecord {
  lastRunAt: string;
  trigger: 'cron' | 'watchdog' | 'manual' | 'dry-run';
  ok: boolean;
  committed: boolean;
  reason: string;
  selectedPicksCount: number;
  addedCount: number;
  replacedCount: number;
  queuedForReviewCount?: number;
  scannedSources: number;
  evaluatedCandidates: number;
  subrequestsUsed: number;
  shardIndex: number;
  shardCount: number;
  editionDate: string;
  error: string | null;
  llmErrors?: string[];
  githubStateLoaded?: boolean;
  alertSent?: boolean;
  alertAt?: string | null;
}

export interface BudgetedFetchTracker {
  fetch: typeof fetch;
  getUsed: () => number;
  getRemaining: () => number;
  maxSubrequests: number;
}

/**
 * Wraps fetch() with a hard subrequest ceiling so a Worker cycle can never
 * exceed Cloudflare Free's 50-subrequest limit (default cap = 30).
 */
export function createBudgetedFetch(
  baseFetch: typeof fetch = fetch,
  maxSubrequests = DEFAULT_MAX_SUBREQUESTS
): BudgetedFetchTracker {
  let used = 0;
  const wrapped = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (used >= maxSubrequests) {
      throw new Error(`Subrequest budget exhausted (${used}/${maxSubrequests})`);
    }
    used += 1;
    return baseFetch(input, init);
  }) as typeof fetch;

  return {
    fetch: wrapped,
    getUsed: () => used,
    getRemaining: () => Math.max(0, maxSubrequests - used),
    maxSubrequests,
  };
}

/**
 * Returns the calendar date (YYYY-MM-DD) in Asia/Shanghai (UTC+8).
 */
export function getBeijingIsoDate(nowMs = Date.now()): string {
  return new Date(nowMs + 8 * 3_600_000).toISOString().slice(0, 10);
}

async function readDownvotedCalibrationSamples(
  kv: KVNamespaceLike | undefined
): Promise<DownvotedPickSample[]> {
  if (!kv) return [];
  try {
    const listed = await kv.list({ prefix: PICK_FEEDBACK_PREFIX, limit: 30 });
    const samples: DownvotedPickSample[] = [];
    for (const k of listed.keys) {
      const raw = await kv.get(k.name);
      if (!raw) continue;
      try {
        const item = JSON.parse(raw) as Partial<DownvotedPickSample>;
        if (item && item.title && Number(item.count || 0) > 0) {
          samples.push({
            id: item.id,
            title: String(item.title),
            sourceName: item.sourceName ? String(item.sourceName) : undefined,
            domain: item.domain ? String(item.domain) : undefined,
            url: item.url ? String(item.url) : undefined,
            count: Number(item.count || 1),
          });
        }
      } catch {}
    }
    return samples.sort((a, b) => b.count - a.count).slice(0, 10);
  } catch {
    return [];
  }
}

async function writeTelemetryToKv(
  kv: KVNamespaceLike | undefined,
  record: CuratorTelemetryRecord
): Promise<void> {
  if (!kv) return;
  try {
    await kv.put(CURATOR_TELEMETRY_KEY, JSON.stringify(record));
    const prevRaw = await kv.get(CURATOR_HISTORY_KEY);
    let history: CuratorTelemetryRecord[] = [];
    if (prevRaw) {
      try {
        const parsed = JSON.parse(prevRaw);
        if (Array.isArray(parsed)) history = parsed as CuratorTelemetryRecord[];
      } catch {}
    }
    const nextHistory = [record, ...history].slice(0, 12);
    await kv.put(CURATOR_HISTORY_KEY, JSON.stringify(nextHistory));
  } catch {
    // Non-fatal: never crash Worker on telemetry write failure
  }
}

async function sendWatchdogAlertEmail(opts: {
  env: Env;
  editionDate: string;
  reason: string;
  error?: string | null;
  subrequestsUsed: number;
  fetchImpl: typeof fetch;
}): Promise<boolean> {
  const recipient = (opts.env.ALERT_RECIPIENT || DEFAULT_ALERT_RECIPIENT).trim();
  const subject = `[智站-Be wise up 告警] ${opts.editionDate} 07:30 巡检未产出新一期`;
  const text = [
    '智站-Be wise up (kraftwerk.site) 07:30 北京时间自动新鲜度巡检告警',
    `目标日期：${opts.editionDate}`,
    `时间 (UTC)：${new Date().toISOString()}`,
    `原因：${opts.reason}`,
    `错误详情：${opts.error || '无'}`,
    `本次子请求数：${opts.subrequestsUsed}`,
    '请登录 https://kraftwerk.site/studio 查看实时策展遥测面板。',
  ].join('\n');

  try {
    const resendKey = opts.env.RESEND_API_KEY?.trim();
    if (resendKey) {
      const res = await opts.fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: opts.env.FEEDBACK_FROM_EMAIL?.trim() || 'onboarding@resend.dev',
          to: [recipient],
          subject,
          text,
        }),
      });
      return res.ok;
    }

    const res = await opts.fetchImpl(`https://formsubmit.co/ajax/${recipient}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://kraftwerk.site',
        Referer: 'https://kraftwerk.site/studio/',
      },
      body: JSON.stringify({
        name: 'kraftwerk-daily-curator',
        email: 'noreply@kraftwerk.site',
        message: text,
        _subject: subject,
        _captcha: 'false',
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function formatEditionNumber(existingEditions: readonly string[], date: string): string {
  const uniqueDates = new Set(existingEditions);
  uniqueDates.add(date);
  const num = String(uniqueDates.size).padStart(3, '0');
  return `NO. ${num}`;
}

export async function executeContinuousCuration(
  env: Env,
  opts?: {
    dryRun?: boolean;
    overrideShardIndex?: number;
    trigger?: 'cron' | 'watchdog' | 'manual' | 'dry-run';
    nowMs?: number;
    fetchImpl?: typeof fetch;
    forceCoverRotation?: boolean;
  }
) {
  const dryRun = Boolean(opts?.dryRun);
  const trigger = opts?.trigger ?? (dryRun ? 'dry-run' : 'cron');
  const nowMs = opts?.nowMs ?? Date.now();
  const editionDate = getBeijingIsoDate(nowMs);
  const sources = (seedSourcesData.sources || []) as SeedSource[];
  const threshold = Number(env.SCORE_THRESHOLD || String(STRICT_SCORE_THRESHOLD));
  const shardCount = Math.max(1, Number(env.SHARD_COUNT || String(DEFAULT_SHARD_COUNT)));
  const maxPerDomain = Number(env.MAX_PICKS_PER_DOMAIN || String(DEFAULT_MAX_PICKS_PER_DOMAIN));
  const minPerDomainFloor = Number(env.MIN_PICKS_PER_DOMAIN || String(DEFAULT_MIN_PICKS_PER_DOMAIN));
  const maxCandidatesToScore = Number(env.MAX_CANDIDATES_PER_CYCLE || '12');
  const maxHtmlFetches = Number(env.MAX_HTML_FETCHES || String(DEFAULT_MAX_HTML_FETCHES));
  const maxSubrequests = Math.min(
    45,
    Math.max(10, Number(env.MAX_SUBREQUESTS_PER_CYCLE || String(DEFAULT_MAX_SUBREQUESTS)))
  );
  const shardIndex =
    typeof opts?.overrideShardIndex === 'number' && Number.isFinite(opts.overrideShardIndex)
      ? ((Math.floor(opts.overrideShardIndex) % shardCount) + shardCount) % shardCount
      : computeShardIndex(nowMs, shardCount, 2);

  const tracker = createBudgetedFetch(opts?.fetchImpl ?? fetch, maxSubrequests);

  const provider = env.LLM_API_KEY ? env.LLM_PROVIDER || 'gemini' : 'heuristic';
  const llmConfig = {
    provider,
    apiKey: env.LLM_API_KEY,
    model: env.LLM_MODEL || 'gemini-2.5-flash',
    baseUrl: env.LLM_BASE_URL,
  };

  let discovery: ContinuousDiscoveryReport | null = null;
  let telemetry: CuratorTelemetryRecord = {
    lastRunAt: new Date(nowMs).toISOString(),
    trigger,
    ok: false,
    committed: false,
    reason: 'initializing',
    selectedPicksCount: 0,
    addedCount: 0,
    replacedCount: 0,
    scannedSources: 0,
    evaluatedCandidates: 0,
    subrequestsUsed: 0,
    shardIndex,
    shardCount,
    editionDate,
    error: null,
  };

  try {
    const baseBranch = env.GITHUB_BRANCH || 'main';
    const bundledPicks = (bundledLatestIndex.picks || []) as StoredPick[];
    let existingPicks: StoredPick[] = bundledPicks;
    let historicalUrls = new Set<string>(
      Array.isArray(bundledLatestIndex.historicalUrls)
        ? bundledLatestIndex.historicalUrls
        : bundledPicks.map((p) => p.url)
    );
    let existingEditions: string[] = Array.isArray(bundledLatestIndex.editions)
      ? [...bundledLatestIndex.editions]
      : [bundledLatestIndex.latestDate || '2026-12-06'];
    let latestRecordedDate: string = bundledLatestIndex.latestDate || bundledDailyEdition.date || '2026-12-06';
    let latestCoverDate: string =
      (bundledLatestIndex as unknown as LatestPicksIndexFile).latestCoverDate ||
      bundledDailyEdition.date ||
      latestRecordedDate;
    let latestEditionNumberRecorded: string =
      bundledLatestIndex.latestEditionNumber || formatEditionNumber(existingEditions, latestRecordedDate);
    let githubStateLoaded = false;
    let recentCoverIds: string[] = Array.isArray(bundledDailyEdition.recentCoverIds)
      ? [...bundledDailyEdition.recentCoverIds]
      : bundledDailyEdition.cover?.id
        ? [bundledDailyEdition.cover.id]
        : [];
    let lastCoverKind: CoverKind | undefined = bundledDailyEdition.cover?.kind as CoverKind | undefined;
    let coverPool: ArchivalCover[] = (coversManifestData.covers || []) as ArchivalCover[];
    let existingVinylCatalog: VinylCatalogFile = bundledVinylCatalog as unknown as VinylCatalogFile;

    // KV calibration samples (0 fetch subrequests!)
    const calibrationSamples = await readDownvotedCalibrationSamples(env.COMMUNITY_KV);

    // Stage 1: Single-fetch GitHub library state via latest-index.json (1 subrequest!)
    const isEvenShard = shardIndex % 2 === 0;
    if (env.GITHUB_REPO && env.GITHUB_TOKEN) {
      const libraryState = await fetchExistingPicksFromGitHub({
        repo: env.GITHUB_REPO,
        branch: baseBranch,
        token: env.GITHUB_TOKEN,
        fallbackPicks: bundledPicks,
        fetchImpl: tracker.fetch,
      });
      if (libraryState.filesLoaded > 0) githubStateLoaded = true;
      if (libraryState.picks.length > 0) existingPicks = libraryState.picks;
      if (libraryState.historicalUrls.size > 0) historicalUrls = libraryState.historicalUrls;
      if (libraryState.editions.length > 0) existingEditions = libraryState.editions;
      if (libraryState.latestDate) latestRecordedDate = libraryState.latestDate;
      if (libraryState.latestCoverDate) latestCoverDate = libraryState.latestCoverDate;
      if (libraryState.latestEditionNumber) latestEditionNumberRecorded = libraryState.latestEditionNumber;
      if (libraryState.recentCoverIds?.length) recentCoverIds = libraryState.recentCoverIds;
      if (libraryState.lastCoverKind) lastCoverKind = libraryState.lastCoverKind as CoverKind;

      // Only load vinyl catalog on even shards when vinyl discovery actually runs
      if (isEvenShard && !dryRun && tracker.getRemaining() > 16) {
        const remoteVinyl = await fetchRepoJsonFile<VinylCatalogFile>({
          repo: env.GITHUB_REPO,
          branch: baseBranch,
          path: 'src/data/vinyl-albums.json',
          token: env.GITHUB_TOKEN,
          fetchImpl: tracker.fetch,
        });
        if (remoteVinyl?.albums?.length) existingVinylCatalog = remoteVinyl;
      }
    }

    // Reserve at least 11 subrequests for optional 1-call HistoryRail LLM + GitHub commit + deploy hook so total stays <= 30
    const discoveryCap = Math.max(12, maxSubrequests - 11);
    const discoveryFetch = createBudgetedFetch(tracker.fetch, Math.max(1, discoveryCap - tracker.getUsed()));

    // Stage 2: Rolling shard scan (12 shards), max 4 HTML fetches, batch Gemini scoring (<= 2 calls)
    discovery = await runContinuousDiscoveryPipeline({
      sources,
      existingPicks,
      historicalUrls,
      date: editionDate,
      nowMs,
      shardIndex,
      shardCount,
      maxItemsPerFeed: 4,
      maxCandidatesToScore,
      maxHtmlFetches,
      batchSize: BATCH_SCORE_SIZE,
      threshold,
      maxPerDomain,
      minPerDomainFloor,
      concurrency: 5,
      llm: llmConfig,
      calibrationSamples,
      fetchImpl: discoveryFetch.fetch,
    });

    // Stage 2b: Vinyl discovery ONLY on even shards (`shardIndex % 2 === 0`) and capped at <= 3 subrequests
    let vinylDiscovery: VinylDiscoveryReport = {
      scannedFeeds: 0,
      fetchedItems: 0,
      extractedCandidates: 0,
      qualifiedCandidates: 0,
      verifiedCount: 0,
      added: [],
      totalAlbums: existingVinylCatalog.albums.length,
      changed: false,
      catalogJson: existingVinylCatalog,
    };

    if (isEvenShard && tracker.getRemaining() >= 11) {
      const vinylBudget = createBudgetedFetch(tracker.fetch, 3);
      try {
        vinylDiscovery = await runVinylDiscoveryPipeline({
          sources,
          existingCatalog: existingVinylCatalog,
          shardIndex,
          shardCount,
          date: editionDate,
          llm: llmConfig,
          maxAlbums: MAX_VINYL_ALBUMS,
          minScore: threshold,
          maxFeedsPerCycle: 1,
          maxVerificationsPerCycle: 1,
          skipCoverHeadCheck: true,
          fetchImpl: vinylBudget.fetch,
        });
      } catch {
        // Non-fatal: never interrupt the core essay curation cycle
      }
    }

    // Stage 3: Daily unique 4K cover rotation when crossing into a new Beijing calendar date
    const coverNeedsRotation = Boolean(opts?.forceCoverRotation) || latestCoverDate !== editionDate;
    let updatedEdition: DailyEditionData | undefined;
    const nextEditionNumber = formatEditionNumber(existingEditions, editionDate);

    if (coverNeedsRotation) {
      if (env.ENABLE_WIKIMEDIA_DISCOVERY === 'true' && tracker.getRemaining() >= 10) {
        const wikiCandidate = await discoverWikimediaCoverCandidate(undefined, tracker.fetch);
        if (wikiCandidate && !coverPool.some((c) => c.id === wikiCandidate.id)) {
          coverPool = [...coverPool, wikiCandidate];
        }
      }

      const coverSelection = selectDailyCover({
        covers: coverPool,
        date: editionDate,
        recentCoverIds,
        lastCoverKind,
      });

      updatedEdition = buildDailyEditionJson({
        date: editionDate,
        editionNumber: `${nextEditionNumber} · ${editionDate}`,
        cover: coverSelection.cover,
        recentCoverIds: coverSelection.recentCoverIds,
        mural: { panels: buildPureMuralPanels() },
      });
    }

    // Rule 5: Persist 8.5–9.2 borderline candidates into COMMUNITY_KV for /studio human confirmation
    // (0 fetch subrequests; NEVER auto-committed to GitHub)
    const queuedReviewKeys: string[] = [];
    if (!dryRun && env.COMMUNITY_KV && discovery.merge.pendingManualReview.length > 0) {
      for (const cand of discovery.merge.pendingManualReview as ScoredCandidate[]) {
        const enq = await enqueueCurationReviewItem(env.COMMUNITY_KV, {
          source: 'daily-curator',
          target: 'picks',
          kind: 'article',
          title: cand.candidate.title,
          url: canonicalizeUrl(cand.candidate.url),
          author: cand.candidate.author,
          sourceName: cand.candidate.sourceName,
          sourceDomain: extractRegistrableDomain(cand.candidate.url),
          tier: cand.candidate.tier === 'mainstream' ? 'mainstream' : 'indie',
          domain: cand.candidate.domain,
          publishedAt: cand.candidate.publishedAt,
          score: cand.score,
          breakdown: cand.breakdown,
          quotes: cand.quotes,
          capReasons: cand.capReasons,
          curatorNote: cand.curatorNote,
          excerpt: cand.excerpt,
          satireScene: cand.satireScene,
          readingMinutes: cand.readingMinutes,
          contentCharCount: cand.contentCharCount,
          providerUsed: cand.providerUsed,
          createdAt: new Date(nowMs).toISOString(),
        });
        if (enq.saved) queuedReviewKeys.push(enq.kvKey);
      }
    }

    const baseTelemetry: CuratorTelemetryRecord = {
      lastRunAt: new Date(nowMs).toISOString(),
      trigger,
      ok: true,
      committed: false,
      reason: 'dry-run',
      selectedPicksCount: discovery.merge.added.length,
      addedCount: discovery.merge.added.length,
      replacedCount: discovery.merge.replaced.length,
      queuedForReviewCount: dryRun
        ? discovery.merge.pendingManualReview.length
        : queuedReviewKeys.length,
      scannedSources: discovery.scannedSources,
      evaluatedCandidates: discovery.evaluatedCandidates,
      subrequestsUsed: tracker.getUsed(),
      shardIndex: discovery.shardIndex,
      shardCount: discovery.shardCount,
      editionDate,
      error: null,
      ...(discovery.llmErrors.length ? { llmErrors: discovery.llmErrors } : {}),
      githubStateLoaded,
    };

    if (dryRun) {
      telemetry = { ...baseTelemetry, reason: 'dry-run' };
      await writeTelemetryToKv(env.COMMUNITY_KV, telemetry);
      return {
        ok: true,
        committed: false,
        reason: 'dry-run',
        coverRotated: coverNeedsRotation,
        subrequestsUsed: tracker.getUsed(),
        queuedForReviewCount: 0,
        queuedReviewKeys,
        discovery,
        vinylDiscovery,
        dailyEdition: updatedEdition ?? (bundledDailyEdition as unknown as DailyEditionData),
        telemetry,
      };
    }

    if (!discovery.merge.changed && !coverNeedsRotation && !vinylDiscovery.changed) {
      const noCommitReason =
        queuedReviewKeys.length > 0 ? 'queued-for-studio-review' : 'no-new-qualified-picks';
      telemetry = { ...baseTelemetry, reason: noCommitReason };
      await writeTelemetryToKv(env.COMMUNITY_KV, telemetry);
      return {
        ok: true,
        committed: false,
        reason: noCommitReason,
        coverRotated: false,
        subrequestsUsed: tracker.getUsed(),
        queuedForReviewCount: queuedReviewKeys.length,
        queuedReviewKeys,
        discovery,
        vinylDiscovery,
        dailyEdition: bundledDailyEdition as unknown as DailyEditionData,
        telemetry,
      };
    }

    if (!env.GITHUB_REPO || !env.GITHUB_TOKEN) {
      throw new Error('Missing GITHUB_REPO or GITHUB_TOKEN worker secret.');
    }

    // Build daily edition JSON + latest-index.json atomically
    let dailyJsonContent: string | undefined;
    const extraFiles: ExtraCommitFile[] = [];

    if (discovery.merge.changed) {
      let todayExistingPicks: StoredPick[] = [];
      let existingHistoryRail: HistoryRailEdition | undefined;
      if (existingEditions.includes(editionDate) && tracker.getRemaining() >= 9) {
        const existingTodayFile = await fetchRepoJsonFile<{
          picks?: StoredPick[];
          historyRail?: HistoryRailEdition;
        }>({
          repo: env.GITHUB_REPO,
          branch: baseBranch,
          path: `src/data/picks/${editionDate}.json`,
          token: env.GITHUB_TOKEN,
          fetchImpl: tracker.fetch,
        });
        if (existingTodayFile?.picks?.length) {
          todayExistingPicks = existingTodayFile.picks;
        }
        if (
          existingTodayFile?.historyRail &&
          Array.isArray(existingTodayFile.historyRail.eras) &&
          existingTodayFile.historyRail.eras.length === 12
        ) {
          existingHistoryRail = existingTodayFile.historyRail;
        }
      }
      const combinedTodayMap = new Map<string, StoredPick>();
      for (const p of todayExistingPicks) combinedTodayMap.set(p.url, p);
      for (const p of discovery.merge.added) combinedTodayMap.set(p.url, p);
      const combinedTodayPicks = Array.from(combinedTodayMap.values()).sort((a, b) => b.score - a.score);

      // Auto-generate a fresh 12-era HistoryRail for every new edition (reusing existing same-day LLM/editorial rail to save subrequests)
      const needsFreshHistoryRail =
        !existingHistoryRail ||
        existingHistoryRail.date !== editionDate ||
        (String(existingHistoryRail.generatedBy || '').startsWith('fallback') &&
          combinedTodayPicks.length >= 6 &&
          tracker.getRemaining() >= 11);

      let editionHistoryRail = existingHistoryRail;
      if (needsFreshHistoryRail) {
        const railPickPool =
          combinedTodayPicks.length >= 8
            ? combinedTodayPicks
            : [...combinedTodayPicks, ...discovery.merge.mergedPicks.slice(0, 12)];
        editionHistoryRail = await generateDailyHistoryRail({
          date: editionDate,
          issueNumber: nextEditionNumber,
          picks: railPickPool,
          llm: llmConfig,
          fetchImpl: tracker.fetch,
          allowLlm: tracker.getRemaining() >= 11,
        });
      }

      const dailyIssuePayload = {
        ...discovery.issueJson,
        issueNumber: nextEditionNumber,
        editionTitle: `${nextEditionNumber} · ${editionDate} 精选新刊（${combinedTodayPicks.length} 篇）`,
        historyRail: editionHistoryRail,
        picks: combinedTodayPicks,
      };
      dailyJsonContent = JSON.stringify(dailyIssuePayload, null, 2) + '\n';
    }

    const updatedEditions = Array.from(
      new Set(discovery.merge.changed ? [editionDate, ...existingEditions] : existingEditions)
    ).sort((a, b) => b.localeCompare(a));

    const updatedHistoricalUrls = Array.from(
      new Set([
        ...Array.from(historicalUrls),
        ...discovery.merge.mergedPicks.map((p) => p.url),
      ])
    );

    const nextIndex: LatestPicksIndexFile = {
      schemaVersion: '9.0',
      latestDate: discovery.merge.changed ? editionDate : latestRecordedDate,
      latestCoverDate: coverNeedsRotation ? editionDate : latestCoverDate,
      latestEditionNumber: discovery.merge.changed ? nextEditionNumber : latestEditionNumberRecorded,
      updatedAt: new Date(nowMs).toISOString(),
      editions: updatedEditions,
      totalPicks: discovery.merge.mergedPicks.length,
      recentCoverIds: updatedEdition?.recentCoverIds ?? recentCoverIds,
      lastCoverKind: updatedEdition?.cover.kind ?? lastCoverKind,
      historicalUrls: updatedHistoricalUrls,
      picks: discovery.merge.mergedPicks,
    };

    extraFiles.push({
      path: 'src/data/picks/latest-index.json',
      content: JSON.stringify(nextIndex, null, 2) + '\n',
      encoding: 'utf-8',
    });

    if (vinylDiscovery.changed) {
      extraFiles.push({
        path: 'src/data/vinyl-albums.json',
        content: JSON.stringify(vinylDiscovery.catalogJson, null, 2) + '\n',
        encoding: 'utf-8',
      });
    }

    const commit = await commitDailyPicksToGitHub({
      repo: env.GITHUB_REPO,
      baseBranch,
      token: env.GITHUB_TOKEN,
      mode: env.CURATOR_MODE === 'pr' ? 'pr' : 'direct',
      date: editionDate,
      jsonContent: dailyJsonContent,
      pickCount: discovery.merge.mergedPicks.length,
      addedCount: discovery.merge.added.length,
      replacedCount: discovery.merge.replaced.length,
      dailyEditionJsonContent: updatedEdition
        ? JSON.stringify(updatedEdition, null, 2) + '\n'
        : undefined,
      coverTitle: updatedEdition
        ? `${updatedEdition.cover.title} (${updatedEdition.cover.kind})`
        : undefined,
      extraFiles,
      pagesDeployHookUrl: env.PAGES_DEPLOY_HOOK_URL,
      fetchImpl: tracker.fetch,
    });

    const reason = discovery.merge.changed
      ? 'library-upgraded'
      : vinylDiscovery.changed
        ? 'vinyl-catalog-updated'
        : 'daily-cover-rotated';

    telemetry = {
      ...baseTelemetry,
      committed: true,
      reason,
      subrequestsUsed: tracker.getUsed(),
    };
    await writeTelemetryToKv(env.COMMUNITY_KV, telemetry);

    return {
      ok: true,
      committed: true,
      reason,
      coverRotated: coverNeedsRotation,
      subrequestsUsed: tracker.getUsed(),
      queuedForReviewCount: queuedReviewKeys.length,
      queuedReviewKeys,
      commit,
      discovery,
      vinylDiscovery,
      dailyEdition: updatedEdition ?? (bundledDailyEdition as unknown as DailyEditionData),
      telemetry,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    telemetry = {
      ...telemetry,
      ok: false,
      committed: false,
      reason: 'error',
      scannedSources: discovery?.scannedSources ?? 0,
      evaluatedCandidates: discovery?.evaluatedCandidates ?? 0,
      selectedPicksCount: discovery?.merge.added.length ?? 0,
      addedCount: discovery?.merge.added.length ?? 0,
      replacedCount: discovery?.merge.replaced.length ?? 0,
      subrequestsUsed: tracker.getUsed(),
      error: errMsg.slice(0, 500),
      ...(discovery?.llmErrors?.length ? { llmErrors: discovery.llmErrors } : {}),
    };
    await writeTelemetryToKv(env.COMMUNITY_KV, telemetry);
    throw err;
  }
}

/**
 * 07:30 Beijing time (`30 23 * * *` UTC) daily freshness watchdog:
 * Checks whether today's Beijing edition has already been published.
 * If not, triggers a fallback curation pull; if that still fails, alerts zoggieliu@gmail.com
 * and persists alert status in COMMUNITY_KV.
 */
export async function executeWatchdogCheck(
  env: Env,
  opts?: { nowMs?: number; fetchImpl?: typeof fetch }
): Promise<CuratorTelemetryRecord> {
  const nowMs = opts?.nowMs ?? Date.now();
  const editionDate = getBeijingIsoDate(nowMs);
  const baseFetch = opts?.fetchImpl ?? fetch;
  const checkTracker = createBudgetedFetch(baseFetch, 10);

  let alreadyFresh = false;
  if (env.GITHUB_REPO && env.GITHUB_TOKEN) {
    const idx = await fetchRepoJsonFile<LatestPicksIndexFile>({
      repo: env.GITHUB_REPO,
      branch: env.GITHUB_BRANCH || 'main',
      path: 'src/data/picks/latest-index.json',
      token: env.GITHUB_TOKEN,
      fetchImpl: checkTracker.fetch,
    });
    if (idx?.latestDate === editionDate && Array.isArray(idx.editions) && idx.editions.includes(editionDate)) {
      alreadyFresh = true;
    }
  } else if (
    bundledDailyEdition.date === editionDate ||
    (Array.isArray(bundledLatestIndex.editions) && bundledLatestIndex.editions.includes(editionDate))
  ) {
    alreadyFresh = true;
  }

  if (alreadyFresh) {
    const okRecord: CuratorTelemetryRecord = {
      lastRunAt: new Date(nowMs).toISOString(),
      trigger: 'watchdog',
      ok: true,
      committed: false,
      reason: 'watchdog-fresh-ok',
      selectedPicksCount: 0,
      addedCount: 0,
      replacedCount: 0,
      scannedSources: 0,
      evaluatedCandidates: 0,
      subrequestsUsed: checkTracker.getUsed(),
      shardIndex: 0,
      shardCount: Number(env.SHARD_COUNT || String(DEFAULT_SHARD_COUNT)),
      editionDate,
      error: null,
      alertSent: false,
      alertAt: null,
    };
    await writeTelemetryToKv(env.COMMUNITY_KV, okRecord);
    return okRecord;
  }

  // Fallback pull because today's edition has not been published by 07:30 Beijing time
  try {
    const fallbackRes = await executeContinuousCuration(env, {
      dryRun: false,
      trigger: 'watchdog',
      nowMs,
      fetchImpl: baseFetch,
      forceCoverRotation: true,
    });
    if (fallbackRes.committed) {
      return fallbackRes.telemetry;
    }

    const alertSent = await sendWatchdogAlertEmail({
      env,
      editionDate,
      reason: `Fallback pull finished without committing (${fallbackRes.reason})`,
      error: fallbackRes.telemetry.error,
      subrequestsUsed: fallbackRes.subrequestsUsed + checkTracker.getUsed(),
      fetchImpl: baseFetch,
    });
    const alertAt = new Date().toISOString();
    const record: CuratorTelemetryRecord = {
      ...fallbackRes.telemetry,
      trigger: 'watchdog',
      reason: 'watchdog-fallback-no-commit',
      alertSent,
      alertAt: alertSent ? alertAt : null,
    };
    await writeTelemetryToKv(env.COMMUNITY_KV, record);
    if (env.COMMUNITY_KV) {
      await env.COMMUNITY_KV.put(CURATOR_ALERT_KEY, JSON.stringify({ editionDate, alertSent, alertAt, reason: record.reason }));
    }
    return record;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const alertSent = await sendWatchdogAlertEmail({
      env,
      editionDate,
      reason: 'Watchdog fallback curation threw an exception',
      error: errMsg,
      subrequestsUsed: checkTracker.getUsed(),
      fetchImpl: baseFetch,
    });
    const alertAt = new Date().toISOString();
    const record: CuratorTelemetryRecord = {
      lastRunAt: new Date(nowMs).toISOString(),
      trigger: 'watchdog',
      ok: false,
      committed: false,
      reason: 'watchdog-fallback-failed',
      selectedPicksCount: 0,
      addedCount: 0,
      replacedCount: 0,
      scannedSources: 0,
      evaluatedCandidates: 0,
      subrequestsUsed: checkTracker.getUsed(),
      shardIndex: 0,
      shardCount: Number(env.SHARD_COUNT || String(DEFAULT_SHARD_COUNT)),
      editionDate,
      error: errMsg.slice(0, 500),
      alertSent,
      alertAt: alertSent ? alertAt : null,
    };
    await writeTelemetryToKv(env.COMMUNITY_KV, record);
    if (env.COMMUNITY_KV) {
      await env.COMMUNITY_KV.put(CURATOR_ALERT_KEY, JSON.stringify({ editionDate, alertSent, alertAt, error: errMsg }));
    }
    return record;
  }
}

export default {
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (controller.cron === WATCHDOG_CRON) {
      ctx.waitUntil(executeWatchdogCheck(env));
      return;
    }
    ctx.waitUntil(
      executeContinuousCuration(env, { dryRun: false, trigger: 'cron' }).catch(() => {
        // Error telemetry already persisted to COMMUNITY_KV
      })
    );
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') {
      let lastRun: CuratorTelemetryRecord | null = null;
      if (env.COMMUNITY_KV) {
        try {
          const raw = await env.COMMUNITY_KV.get(CURATOR_TELEMETRY_KEY);
          if (raw) lastRun = JSON.parse(raw) as CuratorTelemetryRecord;
        } catch {}
      }
      return Response.json({
        ok: true,
        service: 'kraftwerk-daily-curator',
        siteName: '智站-Be wise up',
        version: '8.0',
        schedules: ['0 */2 * * *', WATCHDOG_CRON],
        mode: env.CURATOR_MODE || 'direct',
        continuousDiscovery: true,
        vinylDiscovery: 'even-shards-only (<= 3 subrequests)',
        vinylCatalogCount: (bundledVinylCatalog.albums || []).length,
        seedCount: seedSourcesData.sources.length,
        shardCount: Number(env.SHARD_COUNT || String(DEFAULT_SHARD_COUNT)),
        maxHtmlFetches: Number(env.MAX_HTML_FETCHES || String(DEFAULT_MAX_HTML_FETCHES)),
        maxSubrequestsPerCycle: Number(env.MAX_SUBREQUESTS_PER_CYCLE || String(DEFAULT_MAX_SUBREQUESTS)),
        batchScoreSize: BATCH_SCORE_SIZE,
        maxPicksPerDomain: Number(env.MAX_PICKS_PER_DOMAIN || String(DEFAULT_MAX_PICKS_PER_DOMAIN)),
        coverPoolCount: (coversManifestData.covers || []).length,
        llmProvider: env.LLM_PROVIDER || 'gemini',
        llmModel: env.LLM_MODEL || 'gemini-2.5-flash',
        threshold: Number(env.SCORE_THRESHOLD || String(STRICT_SCORE_THRESHOLD)),
        reviewBand: {
          min: REVIEW_BAND_MIN_SCORE,
          max: Number(env.SCORE_THRESHOLD || String(STRICT_SCORE_THRESHOLD)),
        },
        kvBound: Boolean(env.COMMUNITY_KV),
        pagesDeployHookConfigured: Boolean(env.PAGES_DEPLOY_HOOK_URL),
        lastRun,
      });
    }

    if (request.method === 'POST' && url.pathname === '/run') {
      const auth = request.headers.get('Authorization') || '';
      const expected = env.CURATOR_TRIGGER_TOKEN;
      if (!expected || auth !== `Bearer ${expected}`) {
        return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
      }
      const watchdog = url.searchParams.get('watchdog') === '1';
      if (watchdog) {
        const record = await executeWatchdogCheck(env);
        return Response.json(record);
      }
      const dryRun = url.searchParams.get('dry') === '1';
      const shardParam = url.searchParams.get('shard');
      const overrideShard = shardParam !== null ? Number(shardParam) : undefined;
      const result = await executeContinuousCuration(env, {
        dryRun,
        overrideShardIndex: overrideShard,
        trigger: dryRun ? 'dry-run' : 'manual',
      });
      return Response.json({
        ok: result.ok,
        committed: result.committed,
        reason: result.reason,
        coverRotated: result.coverRotated,
        subrequestsUsed: result.subrequestsUsed,
        shardIndex: result.discovery.shardIndex,
        shardCount: result.discovery.shardCount,
        scannedSources: result.discovery.scannedSources,
        fetchedEntries: result.discovery.fetchedEntries,
        unseenEntries: result.discovery.unseenEntries,
        evaluatedCandidates: result.discovery.evaluatedCandidates,
        selectedPicksCount: result.discovery.merge.added.length,
        addedCount: result.discovery.merge.added.length,
        replacedCount: result.discovery.merge.replaced.length,
        pendingManualReviewCount: result.discovery.merge.pendingManualReview.length,
        queuedForReviewCount: result.queuedForReviewCount ?? 0,
        totalLibraryPicks: result.discovery.merge.mergedPicks.length,
        vinylScannedFeeds: result.vinylDiscovery.scannedFeeds,
        vinylAddedCount: result.vinylDiscovery.added.length,
        vinylTotalAlbums: result.vinylDiscovery.totalAlbums,
        deployHookTriggered: 'commit' in result ? result.commit?.deployHookTriggered : false,
        telemetry: result.telemetry,
      });
    }

    return Response.json({ ok: false, error: 'Not Found' }, { status: 404 });
  },
};
