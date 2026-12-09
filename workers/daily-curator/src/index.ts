// Cloudflare Worker entrypoint for kraftwerk-daily-curator (V12).
// Unified Daily Publishing Schedule: 20:00 Asia/Shanghai (12:00 UTC).
//
// Triggers:
//  - `0 0,2,4,6,8,10,14,16,18,20,22 * * *` : 11 silent rolling shard runs/day -> buffer >9.0 picks into COMMUNITY_KV (0 GitHub commits)
//  - `0 12 * * *`                           : 20:00 Beijing (12:00 UTC) daily publish -> 12th shard + merge KV staging pool + atomic GitHub commit & Pages deploy
//  - `15 12 * * *`                          : 20:15 Beijing (12:15 UTC) watchdog -> safe no-op if 20:00 succeeded; fallback publish & alert email if missed
//
// Engineering Guarantees:
//  1. Hard subrequest budget tracker (`<= 30` subrequests/run, safely below CF Free's 50 limit).
//  2. Two-stage decoupled architecture: daytime shards ONLY stage to KV; GitHub + Pages rebuild fires ONCE per day at 20:00 CST.
//  3. Batch Gemini scoring (up to 6 candidates per 1 API call) + KV reader-downvote calibration loop.
//  4. Unblocked admission rule: admit any unseen >9.0 essay while domain < 25; replace lowest at cap 25.
//  5. Automatic per-edition 12-era HistoryRail generation + daily 4K cover rotation at 20:00 CST.
//  6. Structured telemetry written to `COMMUNITY_KV` (`curator:last-run` & `curator:history`) on EVERY run.

import seedSourcesData from '../../../data/seed-sources.json' with { type: 'json' };
import coversManifestData from '../../../src/data/covers.json' with { type: 'json' };
import bundledDailyEdition from '../../../src/data/daily-edition.json' with { type: 'json' };
import bundledLatestIndex from '../../../src/data/picks/latest-index.json' with { type: 'json' };
import bundledVinylCatalog from '../../../src/data/vinyl-albums.json' with { type: 'json' };
import {
  getActiveEditorialDate,
  getBeijingCalendarDate,
  getPublishTargetEditionDate,
  getStagingTargetEditionDate,
} from '../../../src/lib/editorial-date.ts';
import {
  CurationDedupIndex,
  DEFAULT_MAX_PER_SOURCE_PER_EDITION,
  type DedupReferenceItem,
} from '../../../src/lib/curation-dedup.ts';
import { buildDynamicEditorialIntro } from '../../../src/lib/edition-intro.ts';
import {
  buildDailyEditionJson,
  buildFallbackHistoryRail,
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
  applyArtworkToEditionData,
  DEFAULT_FEATURED_PICKS_COUNT,
  DEFAULT_IMAGE_TIMEOUT_MS,
  DEFAULT_WORKERS_AI_IMAGE_MODEL,
  generateDailyMoebiusArtwork,
  syncHistoryRailWithMuralState,
  type ArtworkGenerationReport,
  type DailyArtworkResult,
  type MuralStateFile,
  type WorkersAiLike,
} from './artwork.ts';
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
  mergeStoredPicksIntoLibrary,
  runContinuousDiscoveryPipeline,
  selectSourceShard,
  type ContinuousDiscoveryReport,
  type SeedSource,
  type StoredPick,
} from './pipeline.ts';
import {
  enqueueCurationReviewItem,
} from '../../../src/lib/community-core.ts';
import {
  BATCH_SCORE_SIZE,
  DAILY_MAX_PICKS,
  DEFAULT_GEMINI_MODEL,
  REVIEW_BAND_MIN_SCORE,
  STRICT_SCORE_THRESHOLD,
  type DownvotedPickSample,
  type ScoredCandidate,
} from './scorer.ts';
import { canonicalizeUrl, extractRegistrableDomain } from './filters.ts';
import {
  MAX_VINYL_ALBUMS,
  runVinylDiscoveryPipeline,
  type VinylAlbumEntry,
  type VinylCatalogFile,
  type VinylDiscoveryReport,
} from './vinyl-curator.ts';

export {
  getActiveEditorialDate,
  getBeijingCalendarDate,
  getPublishTargetEditionDate,
  getStagingTargetEditionDate,
};

export const DEFAULT_MAX_SUBREQUESTS = 30;
export const DEFAULT_MAX_PUBLISH_SUBREQUESTS = 44;
export const CURATOR_TELEMETRY_KEY = 'curator:last-run';
export const CURATOR_HISTORY_KEY = 'curator:history';
export const CURATOR_ALERT_KEY = 'curator:last-alert';
export const MURAL_STATE_KV_KEY = 'curator:mural-state';
export const STAGING_KEY_PREFIX = 'curator:staging:';
export const PUBLISHED_KEY_PREFIX = 'curator:published:';
export const STAGING_TTL_SECONDS = 48 * 3600;
export const PUBLISHED_TTL_SECONDS = 14 * 86_400;
export const MAX_STAGED_CANDIDATES = 20;
export { DAILY_MAX_PICKS };
export const PICK_FEEDBACK_PREFIX = 'pick-feedback:';
export const DEFAULT_ALERT_RECIPIENT = 'zoggieliu@gmail.com';

export const STAGE_CRON = '0 0,2,4,6,8,10,14,16,18,20,22 * * *';
export const PUBLISH_CRON = '0 12 * * *';
export const WATCHDOG_CRON = '15 12 * * *';

export type CuratorRunMode = 'stage' | 'publish';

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
  AI?: WorkersAiLike;
  COMMUNITY_KV?: KVNamespaceLike;
  GITHUB_REPO?: string;
  GITHUB_BRANCH?: string;
  GITHUB_TOKEN?: string;
  CURATOR_MODE?: 'pr' | 'direct';
  LLM_PROVIDER?: 'openai' | 'gemini' | 'anthropic' | 'heuristic';
  LLM_API_KEY?: string;
  LLM_MODEL?: string;
  LLM_BASE_URL?: string;
  WORKERS_AI_IMAGE_MODEL?: string;
  ENABLE_WORKERS_AI_ARTWORK?: string;
  /** Legacy opt-in alias for ENABLE_WORKERS_AI_ARTWORK (both default to false). */
  ENABLE_DAILY_ARTWORK?: string;
  ARTWORK_TIMEOUT_MS?: string;
  SCORE_THRESHOLD?: string;
  SHARD_COUNT?: string;
  MAX_DAILY_PICKS?: string;
  MAX_PICKS_PER_DOMAIN?: string;
  MIN_PICKS_PER_DOMAIN?: string;
  MAX_CANDIDATES_PER_CYCLE?: string;
  MAX_HTML_FETCHES?: string;
  MAX_SUBREQUESTS_PER_CYCLE?: string;
  MAX_PUBLISH_SUBREQUESTS?: string;
  ENABLE_WIKIMEDIA_DISCOVERY?: string;
  CURATOR_TRIGGER_TOKEN?: string;
  PAGES_DEPLOY_HOOK_URL?: string;
  RESEND_API_KEY?: string;
  FEEDBACK_FROM_EMAIL?: string;
  ALERT_RECIPIENT?: string;
}

export interface StagingPoolRecord {
  editionDate: string;
  updatedAt: string;
  shardsScanned: number[];
  totalScannedSources: number;
  totalEvaluatedCandidates: number;
  candidates: StoredPick[];
  vinylAdded?: VinylAlbumEntry[];
}

export interface PublishedMarkerRecord {
  editionDate: string;
  publishedAt: string;
  issueNumber: string;
  picksCount: number;
  stagedMergedCount: number;
  liveAddedCount: number;
  commitUrl?: string;
}

export interface CuratorTelemetryRecord {
  lastRunAt: string;
  trigger: 'cron' | 'watchdog' | 'manual' | 'dry-run';
  mode: 'stage' | 'publish' | 'watchdog' | 'dry-run';
  ok: boolean;
  committed: boolean;
  reason: string;
  selectedPicksCount: number;
  addedCount: number;
  replacedCount: number;
  queuedForReviewCount?: number;
  stagedCount?: number;
  stagedMergedCount?: number;
  nextPublishAt?: string;
  publishedEditionDate?: string | null;
  publishedAt?: string | null;
  scannedSources: number;
  evaluatedCandidates: number;
  subrequestsUsed: number;
  shardIndex: number;
  shardCount: number;
  editionDate: string;
  error: string | null;
  llmErrors?: string[];
  githubStateLoaded?: boolean;
  artwork?: ArtworkGenerationReport;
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
  return getBeijingCalendarDate(nowMs);
}

export function getStagingKvKey(editionDate: string): string {
  return `${STAGING_KEY_PREFIX}${editionDate.slice(0, 10)}`;
}

export function getPublishedKvKey(editionDate: string): string {
  return `${PUBLISHED_KEY_PREFIX}${editionDate.slice(0, 10)}`;
}

function normalizeTitleKey(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
    .trim();
}

export function mergeStagingCandidates(
  existingStaged: readonly StoredPick[],
  incoming: readonly StoredPick[],
  historicalUrls?: ReadonlySet<string>,
  threshold = 9.0,
  maxCandidates = MAX_STAGED_CANDIDATES,
  opts?: {
    historicalItems?: readonly DedupReferenceItem[];
    maxPerSourcePerEdition?: number;
  }
): StoredPick[] {
  const dedupIndex = new CurationDedupIndex();
  if (historicalUrls) {
    for (const u of historicalUrls) {
      if (u) dedupIndex.addHistoricalUrl(canonicalizeUrl(u));
    }
  }
  if (opts?.historicalItems) {
    for (const h of opts.historicalItems) {
      dedupIndex.addHistorical(h);
    }
  }

  const maxPerSource =
    typeof opts?.maxPerSourcePerEdition === 'number' && opts.maxPerSourcePerEdition > 0
      ? opts.maxPerSourcePerEdition
      : DEFAULT_MAX_PER_SOURCE_PER_EDITION;

  // Sort combined candidates score-descending first so highest-scoring pick wins dedup & source cap
  const combined = [...existingStaged, ...incoming]
    .filter((p) => Boolean(p && p.url && Number(p.score) > threshold))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return String(b.publishedAt || '').localeCompare(String(a.publishedAt || ''));
    });

  const accepted: StoredPick[] = [];
  for (const pick of combined) {
    if (accepted.length >= maxCandidates) break;
    const canon = canonicalizeUrl(pick.url);
    const ref: DedupReferenceItem = {
      url: canon,
      title: pick.title,
      sourceName: pick.sourceName,
      sourceDomain: pick.sourceDomain || extractRegistrableDomain(canon),
      excerpt: pick.excerpt,
      curatorNote: pick.curatorNote,
    };
    const match = dedupIndex.check(ref, { maxPerSource });
    if (match.isDuplicate) continue;
    dedupIndex.recordAdmitted(ref, { countTowardsSourceCap: true });
    accepted.push({ ...pick, url: canon });
  }

  return accepted;
}

function mergeVinylEntries(
  existingCatalog: VinylCatalogFile,
  incomingAlbums: readonly VinylAlbumEntry[],
  nowIso: string
): { catalogJson: VinylCatalogFile; added: VinylAlbumEntry[]; changed: boolean } {
  if (!incomingAlbums.length) {
    return { catalogJson: existingCatalog, added: [], changed: false };
  }
  const existingAlbums = Array.isArray(existingCatalog.albums) ? existingCatalog.albums : [];
  const seenKeys = new Set<string>(
    existingAlbums.map((a) => `${a.artist.toLowerCase()}::${a.album.toLowerCase()}`)
  );
  const seenIds = new Set<string>(existingAlbums.map((a) => a.id));
  const added: VinylAlbumEntry[] = [];

  for (const cand of incomingAlbums) {
    if (!cand || !cand.artist || !cand.album) continue;
    const key = `${cand.artist.toLowerCase()}::${cand.album.toLowerCase()}`;
    if (seenKeys.has(key) || seenIds.has(cand.id)) continue;
    if (existingAlbums.length + added.length >= MAX_VINYL_ALBUMS) break;
    seenKeys.add(key);
    seenIds.add(cand.id);
    added.push(cand);
  }

  if (added.length === 0) {
    return { catalogJson: existingCatalog, added: [], changed: false };
  }

  return {
    catalogJson: {
      ...existingCatalog,
      updatedAt: nowIso,
      albums: [...existingAlbums, ...added].slice(0, MAX_VINYL_ALBUMS),
    },
    added,
    changed: true,
  };
}

async function readStagingPoolFromKv(
  kv: KVNamespaceLike | undefined,
  editionDate: string
): Promise<StagingPoolRecord | null> {
  if (!kv) return null;
  try {
    const raw = await kv.get(getStagingKvKey(editionDate));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StagingPoolRecord>;
    if (!parsed || !Array.isArray(parsed.candidates)) return null;
    return {
      editionDate: parsed.editionDate || editionDate,
      updatedAt: parsed.updatedAt || new Date().toISOString(),
      shardsScanned: Array.isArray(parsed.shardsScanned) ? parsed.shardsScanned : [],
      totalScannedSources: Number(parsed.totalScannedSources || 0),
      totalEvaluatedCandidates: Number(parsed.totalEvaluatedCandidates || 0),
      candidates: parsed.candidates as StoredPick[],
      vinylAdded: Array.isArray(parsed.vinylAdded) ? (parsed.vinylAdded as VinylAlbumEntry[]) : [],
    };
  } catch {
    return null;
  }
}

async function readPublishedMarkerFromKv(
  kv: KVNamespaceLike | undefined,
  editionDate: string
): Promise<PublishedMarkerRecord | null> {
  if (!kv) return null;
  try {
    const raw = await kv.get(getPublishedKvKey(editionDate));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PublishedMarkerRecord>;
    if (parsed && parsed.editionDate === editionDate) {
      return parsed as PublishedMarkerRecord;
    }
    return null;
  } catch {
    return null;
  }
}

async function readMuralStateFromKv(
  kv: KVNamespaceLike | undefined
): Promise<MuralStateFile | null> {
  if (!kv) return null;
  try {
    const raw = await kv.get(MURAL_STATE_KV_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MuralStateFile;
    if (parsed && typeof parsed === 'object' && parsed.panels && typeof parsed.panels === 'object') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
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
    const nextHistory = [record, ...history].slice(0, 16);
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
  const subject = `[智站-Be wise up 告警] ${opts.editionDate} 20:15 巡检未产出新一期`;
  const text = [
    '智站-Be wise up (kraftwerk.site) 20:15 北京时间（UTC 12:15）发刊兜底巡检告警',
    `目标刊期：${opts.editionDate}（每日 20:00 CST 发刊）`,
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

function parseBooleanFlag(value: string | undefined): boolean | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') {
    return false;
  }
  return undefined;
}

/**
 * Workers AI daily artwork generation is strictly OPT-IN (disabled by default) so automated
 * 20:00 BJT publishes and 20:15 watchdog runs never overwrite curated Moebius assets in
 * `public/daily/latest.json`, `public/daily/mural-state.json`, `public/daily/<date>/*.png`,
 * or KV `curator:mural-state`.
 */
export function isWorkersAiArtworkEnabled(
  env: Pick<Env, 'ENABLE_WORKERS_AI_ARTWORK' | 'ENABLE_DAILY_ARTWORK'>,
  override?: boolean
): boolean {
  if (typeof override === 'boolean') return override;
  const primary = parseBooleanFlag(env.ENABLE_WORKERS_AI_ARTWORK);
  if (typeof primary === 'boolean') return primary;
  const legacy = parseBooleanFlag(env.ENABLE_DAILY_ARTWORK);
  if (typeof legacy === 'boolean') return legacy;
  return false;
}

export async function executeContinuousCuration(
  env: Env,
  opts?: {
    dryRun?: boolean;
    mode?: CuratorRunMode;
    overrideShardIndex?: number;
    overrideEditionDate?: string;
    trigger?: 'cron' | 'watchdog' | 'manual' | 'dry-run';
    nowMs?: number;
    fetchImpl?: typeof fetch;
    forceCoverRotation?: boolean;
    forcePublish?: boolean;
    /** Explicit per-run override (e.g. manual `POST /run?mode=publish&artwork=1`). */
    enableArtwork?: boolean;
  }
) {
  const dryRun = Boolean(opts?.dryRun);
  const mode: CuratorRunMode = opts?.mode ?? (opts?.trigger === 'watchdog' ? 'publish' : 'stage');
  const trigger = opts?.trigger ?? (dryRun ? 'dry-run' : 'cron');
  const nowMs = opts?.nowMs ?? Date.now();
  const explicitDate =
    opts?.overrideEditionDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.overrideEditionDate.trim())
      ? opts.overrideEditionDate.trim()
      : undefined;
  const editionDate =
    explicitDate ??
    (mode === 'stage' ? getStagingTargetEditionDate(nowMs) : getPublishTargetEditionDate(nowMs));
  const nextPublishAt =
    mode === 'stage'
      ? `${editionDate} 20:00 CST`
      : `${getStagingTargetEditionDate(nowMs)} 20:00 CST`;

  const sources = (seedSourcesData.sources || []) as SeedSource[];
  const threshold = Number(env.SCORE_THRESHOLD || String(STRICT_SCORE_THRESHOLD));
  const shardCount = Math.max(1, Number(env.SHARD_COUNT || String(DEFAULT_SHARD_COUNT)));
  const parsedMaxDailyPicks = Number(env.MAX_DAILY_PICKS);
  const maxDailyPicks =
    Number.isFinite(parsedMaxDailyPicks) && parsedMaxDailyPicks > 0
      ? Math.floor(parsedMaxDailyPicks)
      : DAILY_MAX_PICKS;
  const maxPerDomain = Number(env.MAX_PICKS_PER_DOMAIN || String(DEFAULT_MAX_PICKS_PER_DOMAIN));
  const minPerDomainFloor = Number(env.MIN_PICKS_PER_DOMAIN || String(DEFAULT_MIN_PICKS_PER_DOMAIN));
  const maxCandidatesToScore = Number(env.MAX_CANDIDATES_PER_CYCLE || '12');
  const maxHtmlFetches = Number(env.MAX_HTML_FETCHES || String(DEFAULT_MAX_HTML_FETCHES));
  const artworkRequestedForRun =
    mode === 'publish' && isWorkersAiArtworkEnabled(env, opts?.enableArtwork);
  const artworkEnabledForRun = artworkRequestedForRun && Boolean(env.AI);
  const configuredSubrequestCap =
    mode === 'publish'
      ? env.MAX_PUBLISH_SUBREQUESTS
        ? Number(env.MAX_PUBLISH_SUBREQUESTS)
        : artworkEnabledForRun && !env.MAX_SUBREQUESTS_PER_CYCLE
          ? DEFAULT_MAX_PUBLISH_SUBREQUESTS
          : Number(env.MAX_SUBREQUESTS_PER_CYCLE || String(DEFAULT_MAX_SUBREQUESTS))
      : Number(env.MAX_SUBREQUESTS_PER_CYCLE || String(DEFAULT_MAX_SUBREQUESTS));
  const maxSubrequests = Math.min(45, Math.max(10, configuredSubrequestCap));
  const shardIndex =
    typeof opts?.overrideShardIndex === 'number' && Number.isFinite(opts.overrideShardIndex)
      ? ((Math.floor(opts.overrideShardIndex) % shardCount) + shardCount) % shardCount
      : computeShardIndex(nowMs, shardCount, 2);

  const tracker = createBudgetedFetch(opts?.fetchImpl ?? fetch, maxSubrequests);

  const provider = env.LLM_API_KEY ? env.LLM_PROVIDER || 'gemini' : 'heuristic';
  const llmConfig = {
    provider,
    apiKey: env.LLM_API_KEY,
    model: env.LLM_MODEL || DEFAULT_GEMINI_MODEL,
    baseUrl: env.LLM_BASE_URL,
  };

  let discovery: ContinuousDiscoveryReport | null = null;
  let telemetry: CuratorTelemetryRecord = {
    lastRunAt: new Date(nowMs).toISOString(),
    trigger,
    mode: dryRun ? 'dry-run' : mode,
    ok: false,
    committed: false,
    reason: 'initializing',
    selectedPicksCount: 0,
    addedCount: 0,
    replacedCount: 0,
    stagedCount: 0,
    stagedMergedCount: 0,
    nextPublishAt,
    publishedEditionDate: null,
    publishedAt: null,
    scannedSources: 0,
    evaluatedCandidates: 0,
    subrequestsUsed: 0,
    shardIndex,
    shardCount,
    editionDate,
    error: null,
  };

  try {
    // Fast idempotency check for publish mode: if KV already recorded today's edition as published, exit with 0 fetch subrequests!
    if (mode === 'publish' && !dryRun && !opts?.forcePublish) {
      const kvPublished = await readPublishedMarkerFromKv(env.COMMUNITY_KV, editionDate);
      if (kvPublished) {
        const emptyDiscovery: ContinuousDiscoveryReport = {
          date: editionDate,
          shardIndex,
          shardCount,
          totalSeedSources: sources.length,
          scannedSources: 0,
          fetchedEntries: 0,
          unseenEntries: 0,
          passedRuleFilter: 0,
          rejectedByRules: 0,
          skippedInsufficientBody: 0,
          evaluatedCandidates: 0,
          htmlFetchesUsed: 0,
          llmApiCalls: 0,
          llmErrors: [],
          pipelineSubrequests: 0,
          merge: {
            mergedPicks: (bundledLatestIndex.picks || []) as StoredPick[],
            added: [],
            replaced: [],
            pendingManualReview: [],
            skippedDuplicate: 0,
            skippedTopicDuplicate: 0,
            skippedSameSourceCap: 0,
            skippedBelowThreshold: 0,
            rejectedBelowReviewFloor: 0,
            skippedNotBetterThanDomainFloor: 0,
            changed: false,
          },
          issueJson: {},
        };
        telemetry = {
          ...telemetry,
          ok: true,
          committed: false,
          reason: 'already-published',
          publishedEditionDate: editionDate,
          publishedAt: kvPublished.publishedAt,
          stagedMergedCount: kvPublished.stagedMergedCount,
          subrequestsUsed: tracker.getUsed(),
        };
        await writeTelemetryToKv(env.COMMUNITY_KV, telemetry);
        return {
          ok: true,
          mode,
          editionDate,
          committed: false,
          reason: 'already-published',
          coverRotated: false,
          stagedCount: 0,
          stagedMergedCount: 0,
          subrequestsUsed: tracker.getUsed(),
          queuedForReviewCount: 0,
          queuedReviewKeys: [] as string[],
          discovery: emptyDiscovery,
          vinylDiscovery: {
            scannedFeeds: 0,
            fetchedItems: 0,
            extractedCandidates: 0,
            qualifiedCandidates: 0,
            verifiedCount: 0,
            added: [],
            totalAlbums: (bundledVinylCatalog.albums || []).length,
            changed: false,
            catalogJson: bundledVinylCatalog as unknown as VinylCatalogFile,
          } satisfies VinylDiscoveryReport,
          dailyEdition: bundledDailyEdition as unknown as DailyEditionData,
          telemetry,
        };
      }
    }

    const baseBranch = env.GITHUB_BRANCH || 'main';
    const bundledPicks = (bundledLatestIndex.picks || []) as StoredPick[];
    let existingPicks: StoredPick[] = bundledPicks;
    let historicalUrls = new Set<string>(
      (Array.isArray(bundledLatestIndex.historicalUrls)
        ? bundledLatestIndex.historicalUrls
        : bundledPicks.map((p) => p.url)
      ).map((u) => canonicalizeUrl(u))
    );
    let existingEditions: string[] = Array.isArray(bundledLatestIndex.editions)
      ? [...bundledLatestIndex.editions]
      : [bundledLatestIndex.latestDate || '2026-12-07'];
    let latestRecordedDate: string = bundledLatestIndex.latestDate || bundledDailyEdition.date || '2026-12-07';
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

    // Zero-subrequest KV reads: calibration samples + staging pool for target editionDate
    const [calibrationSamples, existingStagingPool] = await Promise.all([
      readDownvotedCalibrationSamples(env.COMMUNITY_KV),
      readStagingPoolFromKv(env.COMMUNITY_KV, editionDate),
    ]);
    const stagedCandidates: StoredPick[] = existingStagingPool?.candidates ?? [];
    const stagedVinylAdded: VinylAlbumEntry[] = existingStagingPool?.vinylAdded ?? [];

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

      // In publish mode, double-check GitHub state to guarantee zero duplicate commits for the same Beijing date
      if (
        mode === 'publish' &&
        !dryRun &&
        !opts?.forcePublish &&
        libraryState.filesLoaded > 0 &&
        latestRecordedDate === editionDate &&
        existingEditions.includes(editionDate)
      ) {
        if (env.COMMUNITY_KV) {
          await env.COMMUNITY_KV.put(
            getPublishedKvKey(editionDate),
            JSON.stringify({
              editionDate,
              publishedAt: new Date(nowMs).toISOString(),
              issueNumber: latestEditionNumberRecorded,
              picksCount: 0,
              stagedMergedCount: 0,
              liveAddedCount: 0,
            } satisfies PublishedMarkerRecord),
            { expirationTtl: PUBLISHED_TTL_SECONDS }
          );
        }
        const emptyDiscovery: ContinuousDiscoveryReport = {
          date: editionDate,
          shardIndex,
          shardCount,
          totalSeedSources: sources.length,
          scannedSources: 0,
          fetchedEntries: 0,
          unseenEntries: 0,
          passedRuleFilter: 0,
          rejectedByRules: 0,
          skippedInsufficientBody: 0,
          evaluatedCandidates: 0,
          htmlFetchesUsed: 0,
          llmApiCalls: 0,
          llmErrors: [],
          pipelineSubrequests: 0,
          merge: {
            mergedPicks: existingPicks,
            added: [],
            replaced: [],
            pendingManualReview: [],
            skippedDuplicate: 0,
            skippedTopicDuplicate: 0,
            skippedSameSourceCap: 0,
            skippedBelowThreshold: 0,
            rejectedBelowReviewFloor: 0,
            skippedNotBetterThanDomainFloor: 0,
            changed: false,
          },
          issueJson: {},
        };
        telemetry = {
          ...telemetry,
          ok: true,
          committed: false,
          reason: 'already-published',
          publishedEditionDate: editionDate,
          publishedAt: new Date(nowMs).toISOString(),
          subrequestsUsed: tracker.getUsed(),
          githubStateLoaded,
        };
        await writeTelemetryToKv(env.COMMUNITY_KV, telemetry);
        return {
          ok: true,
          mode,
          editionDate,
          committed: false,
          reason: 'already-published',
          coverRotated: false,
          stagedCount: stagedCandidates.length,
          stagedMergedCount: 0,
          subrequestsUsed: tracker.getUsed(),
          queuedForReviewCount: 0,
          queuedReviewKeys: [] as string[],
          discovery: emptyDiscovery,
          vinylDiscovery: {
            scannedFeeds: 0,
            fetchedItems: 0,
            extractedCandidates: 0,
            qualifiedCandidates: 0,
            verifiedCount: 0,
            added: [],
            totalAlbums: existingVinylCatalog.albums.length,
            changed: false,
            catalogJson: existingVinylCatalog,
          } satisfies VinylDiscoveryReport,
          dailyEdition: bundledDailyEdition as unknown as DailyEditionData,
          telemetry,
        };
      }

      // Only load remote vinyl catalog when actually needed (stage even shard or publish with staged vinyl)
      const needsRemoteVinyl =
        !dryRun &&
        ((mode === 'stage' && isEvenShard && tracker.getRemaining() > 18) ||
          (mode === 'publish' && stagedVinylAdded.length > 0 && tracker.getRemaining() > 14));
      if (needsRemoteVinyl) {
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

    // Exclude already-staged URLs from the live shard scan so daytime shards don't re-score duplicates
    const scanHistoricalUrls = new Set<string>(historicalUrls);
    for (const st of stagedCandidates) {
      if (st.url) scanHistoricalUrls.add(canonicalizeUrl(st.url));
    }

    // Reserve strict subrequest headroom:
    // - stage mode: no GitHub commit needed (only optional 3-req vinyl on even shards), keep total <= 30
    // - publish mode (no AI): reserve >= 11 subrequests for HistoryRail LLM + atomic GitHub commit + deploy hook
    // - publish mode (with Workers AI): dynamically reserve headroom for baseCommitReqs + reads + Hero/Mural
    //   + all staged picks (plus mural backfill when budget permits) while ALWAYS protecting feeds + 2 LLM calls
    const actualShardSize = selectSourceShard(sources, shardIndex, shardCount).length;
    const minDiscoveryNeed = tracker.getUsed() + actualShardSize + 2;
    const desiredPostDiscovery = Math.min(stagedCandidates.length, maxDailyPicks) + 11;
    const reservedAfterDiscovery =
      mode === 'publish'
        ? artworkEnabledForRun
          ? Math.min(
              Math.max(20, desiredPostDiscovery),
              Math.max(11, maxSubrequests - Math.max(15, minDiscoveryNeed))
            )
          : 11
        : isEvenShard
          ? 4
          : 1;
    const discoveryCap = Math.max(10, maxSubrequests - reservedAfterDiscovery);
    const discoveryBudget = Math.max(1, discoveryCap - tracker.getUsed());
    const discoveryFetch = createBudgetedFetch(tracker.fetch, discoveryBudget);
    // Always reserve >= 2 subrequests inside discoveryBudget for Gemini batch scoring so HTML fetches never starve LLM calls
    const maxHtmlWithinBudget = Math.max(0, discoveryBudget - actualShardSize - 2);
    const effectiveMaxHtmlFetches = Math.min(
      maxHtmlFetches,
      mode === 'publish'
        ? Math.min(stagedCandidates.length >= maxDailyPicks ? 1 : 2, maxHtmlWithinBudget)
        : maxHtmlWithinBudget
    );

    // Stage 2: Rolling shard scan (12 shards), HTML extraction, batch Gemini 5D scoring (<= 2 calls)
    discovery = await runContinuousDiscoveryPipeline({
      sources,
      existingPicks,
      historicalUrls: scanHistoricalUrls,
      date: editionDate,
      nowMs,
      shardIndex,
      shardCount,
      maxItemsPerFeed: 4,
      maxCandidatesToScore,
      maxHtmlFetches: effectiveMaxHtmlFetches,
      batchSize: BATCH_SCORE_SIZE,
      threshold,
      maxPerDomain,
      minPerDomainFloor,
      concurrency: 5,
      llm: llmConfig,
      calibrationSamples,
      fetchImpl: discoveryFetch.fetch,
    });

    // Stage 2b: Vinyl discovery ONLY during silent stage mode on even shards (`<= 3` subrequests)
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

    if (mode === 'stage' && isEvenShard && tracker.getRemaining() >= 4) {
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
        // Non-fatal: never interrupt core essay curation
      }
    }

    // Rule 5: Persist 8.5–9.2 borderline candidates into COMMUNITY_KV for /studio human confirmation
    // (0 fetch subrequests; NEVER auto-committed to GitHub; runs in BOTH stage & publish passes)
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

    const llmScoringFailedAll =
      discovery.passedRuleFilter > 0 &&
      discovery.evaluatedCandidates === 0 &&
      discovery.llmErrors.length > 0;

    // ==================== PHASE A: SILENT SHARD STAGING (ZERO GITHUB COMMITS) ====================
    if (mode === 'stage') {
      const nextStagedCandidates = mergeStagingCandidates(
        stagedCandidates,
        discovery.merge.added,
        historicalUrls,
        threshold,
        MAX_STAGED_CANDIDATES,
        { historicalItems: existingPicks }
      );
      const nextStagedVinylMap = new Map<string, VinylAlbumEntry>();
      for (const a of stagedVinylAdded) nextStagedVinylMap.set(a.id, a);
      for (const a of vinylDiscovery.added) nextStagedVinylMap.set(a.id, a);
      const nextStagedVinyl = Array.from(nextStagedVinylMap.values());

      const shardsScanned = Array.from(
        new Set([...(existingStagingPool?.shardsScanned ?? []), shardIndex])
      ).sort((a, b) => a - b);

      const nextPoolRecord: StagingPoolRecord = {
        editionDate,
        updatedAt: new Date(nowMs).toISOString(),
        shardsScanned,
        totalScannedSources:
          (existingStagingPool?.totalScannedSources ?? 0) + discovery.scannedSources,
        totalEvaluatedCandidates:
          (existingStagingPool?.totalEvaluatedCandidates ?? 0) + discovery.evaluatedCandidates,
        candidates: nextStagedCandidates,
        ...(nextStagedVinyl.length ? { vinylAdded: nextStagedVinyl } : {}),
      };

      if (!dryRun && env.COMMUNITY_KV) {
        await env.COMMUNITY_KV.put(getStagingKvKey(editionDate), JSON.stringify(nextPoolRecord), {
          expirationTtl: STAGING_TTL_SECONDS,
        });
      }

      const stageReason = dryRun
        ? 'dry-run'
        : llmScoringFailedAll
          ? 'llm-scoring-failed'
          : discovery.merge.added.length > 0 || vinylDiscovery.added.length > 0
            ? 'staged-to-kv'
            : queuedReviewKeys.length > 0
              ? 'queued-for-studio-review'
              : 'staged-no-new-picks';

      telemetry = {
        lastRunAt: new Date(nowMs).toISOString(),
        trigger,
        mode: dryRun ? 'dry-run' : 'stage',
        ok: !llmScoringFailedAll,
        committed: false,
        reason: stageReason,
        selectedPicksCount: discovery.merge.added.length,
        addedCount: discovery.merge.added.length,
        replacedCount: 0,
        queuedForReviewCount: dryRun
          ? discovery.merge.pendingManualReview.length
          : queuedReviewKeys.length,
        stagedCount: nextStagedCandidates.length,
        stagedMergedCount: 0,
        nextPublishAt,
        publishedEditionDate: null,
        publishedAt: null,
        scannedSources: discovery.scannedSources,
        evaluatedCandidates: discovery.evaluatedCandidates,
        subrequestsUsed: tracker.getUsed(),
        shardIndex: discovery.shardIndex,
        shardCount: discovery.shardCount,
        editionDate,
        error: llmScoringFailedAll ? discovery.llmErrors[0].slice(0, 500) : null,
        ...(discovery.llmErrors.length ? { llmErrors: discovery.llmErrors } : {}),
        githubStateLoaded,
      };
      await writeTelemetryToKv(env.COMMUNITY_KV, telemetry);

      return {
        ok: !llmScoringFailedAll,
        mode,
        editionDate,
        committed: false,
        reason: stageReason,
        coverRotated: false,
        stagedCount: nextStagedCandidates.length,
        stagedMergedCount: 0,
        subrequestsUsed: tracker.getUsed(),
        queuedForReviewCount: dryRun
          ? discovery.merge.pendingManualReview.length
          : queuedReviewKeys.length,
        queuedReviewKeys,
        discovery,
        vinylDiscovery,
        dailyEdition: bundledDailyEdition as unknown as DailyEditionData,
        telemetry,
      };
    }

    // ==================== PHASE B: 20:00 CST DAILY PUBLISH (ATOMIC COMMIT) ====================
    // Merge KV staging pool + final 12th-shard qualified picks against live GitHub library
    const stagedUrlSet = new Set<string>(stagedCandidates.map((p) => canonicalizeUrl(p.url)));
    const combinedIncoming: StoredPick[] = [...stagedCandidates, ...discovery.merge.added];
    const finalMerge = mergeStoredPicksIntoLibrary({
      existingPicks,
      incomingPicks: combinedIncoming,
      historicalUrls,
      historicalItems: existingPicks,
      threshold,
      maxPerDomain,
      maxDailyPicks,
    });
    const stagedMergedCount = finalMerge.added.filter((p) =>
      stagedUrlSet.has(canonicalizeUrl(p.url))
    ).length;
    const liveAddedCount = finalMerge.added.length - stagedMergedCount;

    // Merge any buffered vinyl albums discovered during daytime shards
    const finalVinyl = mergeVinylEntries(
      existingVinylCatalog,
      stagedVinylAdded,
      new Date(nowMs).toISOString()
    );
    vinylDiscovery = {
      ...vinylDiscovery,
      added: finalVinyl.added,
      totalAlbums: finalVinyl.catalogJson.albums.length,
      changed: finalVinyl.changed,
      catalogJson: finalVinyl.catalogJson,
    };

    // Daily unique 4K cover rotation for this 20:00 CST edition date
    const coverNeedsRotation = Boolean(opts?.forceCoverRotation) || latestCoverDate !== editionDate;
    let updatedEdition: DailyEditionData | undefined;
    const nextEditionNumber = formatEditionNumber(existingEditions, editionDate);

    if (coverNeedsRotation) {
      if (env.ENABLE_WIKIMEDIA_DISCOVERY === 'true' && tracker.getRemaining() >= 12) {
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

    const publishLlmFailedWithoutEdition = llmScoringFailedAll && !finalMerge.changed;
    const basePublishTelemetry: CuratorTelemetryRecord = {
      lastRunAt: new Date(nowMs).toISOString(),
      trigger,
      mode: dryRun ? 'dry-run' : 'publish',
      ok: !publishLlmFailedWithoutEdition,
      committed: false,
      reason: 'dry-run',
      selectedPicksCount: finalMerge.added.length,
      addedCount: finalMerge.added.length,
      replacedCount: finalMerge.replaced.length,
      queuedForReviewCount: dryRun
        ? discovery.merge.pendingManualReview.length
        : queuedReviewKeys.length,
      stagedCount: stagedCandidates.length,
      stagedMergedCount,
      nextPublishAt,
      publishedEditionDate: null,
      publishedAt: null,
      scannedSources:
        (existingStagingPool?.totalScannedSources ?? 0) + discovery.scannedSources,
      evaluatedCandidates:
        (existingStagingPool?.totalEvaluatedCandidates ?? 0) + discovery.evaluatedCandidates,
      subrequestsUsed: tracker.getUsed(),
      shardIndex: discovery.shardIndex,
      shardCount: discovery.shardCount,
      editionDate,
      error: publishLlmFailedWithoutEdition ? discovery.llmErrors[0].slice(0, 500) : null,
      ...(discovery.llmErrors.length ? { llmErrors: discovery.llmErrors } : {}),
      githubStateLoaded,
    };

    const mergedDiscoveryReport: ContinuousDiscoveryReport = {
      ...discovery,
      merge: {
        ...finalMerge,
        pendingManualReview: discovery.merge.pendingManualReview,
        rejectedBelowReviewFloor: discovery.merge.rejectedBelowReviewFloor,
      },
    };

    if (dryRun) {
      telemetry = { ...basePublishTelemetry, reason: 'dry-run' };
      await writeTelemetryToKv(env.COMMUNITY_KV, telemetry);
      return {
        ok: !publishLlmFailedWithoutEdition,
        mode,
        editionDate,
        committed: false,
        reason: 'dry-run',
        coverRotated: coverNeedsRotation,
        stagedCount: stagedCandidates.length,
        stagedMergedCount,
        subrequestsUsed: tracker.getUsed(),
        queuedForReviewCount: 0,
        queuedReviewKeys,
        discovery: mergedDiscoveryReport,
        vinylDiscovery,
        dailyEdition: updatedEdition ?? (bundledDailyEdition as unknown as DailyEditionData),
        telemetry,
      };
    }

    if (!finalMerge.changed && !coverNeedsRotation && !vinylDiscovery.changed) {
      const noCommitReason = publishLlmFailedWithoutEdition
        ? 'llm-scoring-failed'
        : queuedReviewKeys.length > 0
          ? 'queued-for-studio-review'
          : 'no-new-qualified-picks';
      telemetry = { ...basePublishTelemetry, reason: noCommitReason };
      await writeTelemetryToKv(env.COMMUNITY_KV, telemetry);
      return {
        ok: !publishLlmFailedWithoutEdition,
        mode,
        editionDate,
        committed: false,
        reason: noCommitReason,
        coverRotated: false,
        stagedCount: stagedCandidates.length,
        stagedMergedCount: 0,
        subrequestsUsed: tracker.getUsed(),
        queuedForReviewCount: queuedReviewKeys.length,
        queuedReviewKeys,
        discovery: mergedDiscoveryReport,
        vinylDiscovery,
        dailyEdition: bundledDailyEdition as unknown as DailyEditionData,
        telemetry,
      };
    }

    if (!env.GITHUB_REPO || !env.GITHUB_TOKEN) {
      throw new Error('Missing GITHUB_REPO or GITHUB_TOKEN worker secret.');
    }

    // Build daily edition JSON (`src/data/picks/<editionDate>.json`) + daily Moebius artwork + `latest-index.json` atomically
    let dailyJsonContent: string | undefined;
    const extraFiles: ExtraCommitFile[] = [];

    // Exact non-binary GitHub commit subrequests (UTF-8 extra files are inlined in `POST /git/trees`!):
    // ref(1) + commitInfo(1) + optional prBranch(1) + primaryPicksBlob(0|1) + tree(1) + newCommit(1) + patchRef(1) + optional pr(1) + optional deployHook(1)
    const isPrMode = env.CURATOR_MODE === 'pr';
    const baseCommitReqs =
      5 +
      (finalMerge.changed ? 1 : 0) +
      (isPrMode ? 2 : 0) +
      (env.PAGES_DEPLOY_HOOK_URL ? 1 : 0);

    const combinedTodayPicks = [...finalMerge.added]
      .sort((a, b) => b.score - a.score)
      .slice(0, maxDailyPicks);
    const railPickPool =
      combinedTodayPicks.length >= 8
        ? combinedTodayPicks
        : [...combinedTodayPicks, ...finalMerge.mergedPicks.slice(0, 12)];

    let editionHistoryRail: HistoryRailEdition | undefined;
    if (finalMerge.changed) {
      const allowRailLlm =
        tracker.getRemaining() >= baseCommitReqs + (artworkEnabledForRun ? 2 : 1);
      editionHistoryRail = await generateDailyHistoryRail({
        date: editionDate,
        issueNumber: nextEditionNumber,
        picks: railPickPool,
        llm: llmConfig,
        fetchImpl: tracker.fetch,
        allowLlm: allowRailLlm,
      });
    } else if (artworkEnabledForRun || coverNeedsRotation) {
      editionHistoryRail = buildFallbackHistoryRail({
        date: editionDate,
        issueNumber: nextEditionNumber,
        picks: railPickPool,
      });
    }

    // Load persisted mural state (`public/daily/mural-state.json` on GitHub or KV fallback) read-only.
    // Even when Workers AI artwork is disabled, we read existing `mural-state.json` so the newly
    // published edition's `historyRail` carries forward existing `/daily/...` Moebius panel paths
    // without modifying `mural-state.json`, `latest.json`, PNGs, or KV `curator:mural-state`.
    let existingMuralState: MuralStateFile | null = await readMuralStateFromKv(env.COMMUNITY_KV);
    if (
      (artworkEnabledForRun || finalMerge.changed) &&
      env.GITHUB_REPO &&
      env.GITHUB_TOKEN &&
      tracker.getRemaining() >= baseCommitReqs + 1
    ) {
      const remoteMuralState = await fetchRepoJsonFile<MuralStateFile>({
        repo: env.GITHUB_REPO,
        branch: baseBranch,
        path: 'public/daily/mural-state.json',
        token: env.GITHUB_TOKEN,
        fetchImpl: tracker.fetch,
      });
      if (remoteMuralState?.panels && typeof remoteMuralState.panels === 'object') {
        existingMuralState = remoteMuralState;
      }
    }

    // Generate daily Moebius-style artwork ONLY when explicitly enabled (`ENABLE_WORKERS_AI_ARTWORK=true`
    // or manual `?artwork=1`) AND a new daily edition is being published (`finalMerge.changed`).
    // Default daily 20:00 BJT publish & 20:15 watchdog skip Workers AI entirely and never touch
    // `public/daily/latest.json`, `public/daily/mural-state.json`, `public/daily/<date>/*.png`, or KV.
    let artworkResult: DailyArtworkResult | undefined;
    let artworkReport: ArtworkGenerationReport | undefined;
    const shouldRunWorkersAiArtwork = Boolean(
      artworkRequestedForRun && finalMerge.changed && editionHistoryRail
    );
    if (shouldRunWorkersAiArtwork && editionHistoryRail) {
      const maxPickIllustrations = Math.min(maxDailyPicks, DEFAULT_FEATURED_PICKS_COUNT);
      const featuredPicksForArt =
        combinedTodayPicks.length > 0
          ? combinedTodayPicks.slice(0, maxPickIllustrations)
          : finalMerge.mergedPicks.slice(0, maxPickIllustrations);
      const topPickForArt = featuredPicksForArt[0] ?? finalMerge.mergedPicks[0];
      const maxBinaryBlobsByBudget = Math.max(0, tracker.getRemaining() - baseCommitReqs);
      const artworkTimeoutMs = Number(env.ARTWORK_TIMEOUT_MS || String(DEFAULT_IMAGE_TIMEOUT_MS));

      try {
        artworkResult = await generateDailyMoebiusArtwork({
          ai: env.AI,
          enabled: true,
          model: env.WORKERS_AI_IMAGE_MODEL || DEFAULT_WORKERS_AI_IMAGE_MODEL,
          issueDate: editionDate,
          nowIso: new Date(nowMs).toISOString(),
          topPick: topPickForArt,
          featuredPicks: featuredPicksForArt,
          historyRail: editionHistoryRail,
          existingMuralState,
          maxFeaturedPicks: maxPickIllustrations,
          maxImages: maxBinaryBlobsByBudget,
          backfillUnillustratedMural: true,
          timeoutMs: Number.isFinite(artworkTimeoutMs) && artworkTimeoutMs > 0
            ? artworkTimeoutMs
            : DEFAULT_IMAGE_TIMEOUT_MS,
        });
        artworkReport = artworkResult.report;
      } catch (artErr) {
        const msg = artErr instanceof Error ? artErr.message : String(artErr);
        console.warn(
          `[daily-curator][artwork] Unexpected artwork pipeline error for ${editionDate}; continuing publish without artwork: ${msg}`
        );
      }
    } else if (finalMerge.changed && editionHistoryRail) {
      artworkReport = {
        enabled: false,
        model: env.WORKERS_AI_IMAGE_MODEL || DEFAULT_WORKERS_AI_IMAGE_MODEL,
        reason: 'disabled-by-config',
        heroGenerated: false,
        picksRequested: 0,
        picksGenerated: 0,
        muralTargetPanel: 0,
        muralRotatedUpdated: false,
        muralNowUpdated: false,
        muralBackfillRequested: 0,
        muralBackfillGenerated: 0,
        muralBackfilledPanels: [],
        generatedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        quotaExhausted: false,
        errors: [],
        durationMs: 0,
      };
    }

    let finalTodayPicks: StoredPick[] = combinedTodayPicks;
    let finalHistoryRail: HistoryRailEdition | undefined = editionHistoryRail;
    let topHeroImageUrl: string | undefined;
    let muralStateActuallyUpdated = false;

    if (artworkResult && editionHistoryRail) {
      const decorated = applyArtworkToEditionData({
        historyRail: editionHistoryRail,
        picks: combinedTodayPicks,
        artwork: artworkResult,
      });
      topHeroImageUrl = decorated.heroImage;
      finalHistoryRail = decorated.historyRail;
      finalTodayPicks = decorated.picks;

      // Binary PNGs (base64 -> `/git/blobs`) + static contract JSONs (inline UTF-8 tree entries -> 0 extra blob subrequests).
      // Guard: NEVER overwrite `public/daily/latest.json` when 0 artworks were generated (e.g. Workers AI 4006/429),
      // and NEVER overwrite `public/daily/mural-state.json` when 0 mural panels updated, so existing live assets remain intact.
      for (const asset of artworkResult.assets) {
        extraFiles.push(asset);
      }
      muralStateActuallyUpdated =
        artworkResult.report.muralRotatedUpdated ||
        artworkResult.report.muralNowUpdated ||
        artworkResult.report.muralBackfillGenerated > 0;
      if (muralStateActuallyUpdated) {
        extraFiles.push({
          path: 'public/daily/mural-state.json',
          content: JSON.stringify(artworkResult.muralState, null, 2) + '\n',
          encoding: 'utf-8',
          inlineTree: true,
        });
      }
      if (artworkResult.report.generatedCount > 0) {
        extraFiles.push({
          path: 'public/daily/latest.json',
          content: JSON.stringify(artworkResult.latestJson, null, 2) + '\n',
          encoding: 'utf-8',
          inlineTree: true,
        });
      }
    } else if (finalMerge.changed && editionHistoryRail) {
      finalHistoryRail = syncHistoryRailWithMuralState({
        historyRail: editionHistoryRail,
        existingMuralState,
        issueDate: editionDate,
        nowIso: new Date(nowMs).toISOString(),
      });
    }

    if (finalMerge.changed && finalHistoryRail) {
      const tierDistribution = { mainstream: 0, indie: 0 };
      const domainDistribution: Record<string, number> = {};
      for (const p of finalTodayPicks) {
        const t = p.tier === 'mainstream' ? 'mainstream' : 'indie';
        tierDistribution[t] += 1;
        domainDistribution[p.domain] = (domainDistribution[p.domain] || 0) + 1;
      }

      const totalShardsCovered = new Set([
        ...(existingStagingPool?.shardsScanned ?? []),
        shardIndex,
      ]).size;

      const dailyEditorialNote = `每日北京时间 20:00 准时定稿发刊：本刊由后台自动策展引擎全天 ${totalShardsCovered}/${shardCount} 轮分片静默巡检（汇集暂存池 ${stagedMergedCount} 篇 + 终轮新增 ${liveAddedCount} 篇），经跨期主题去重、同站限流与 5 维加权 Rubric 评分定稿。`;
      const dailyIssuePayload = {
        date: editionDate,
        mode: 'daily',
        issueNumber: nextEditionNumber,
        editionTitle: `${nextEditionNumber} · ${editionDate} 精选新刊（${finalTodayPicks.length} 篇）`,
        editorialNote: dailyEditorialNote,
        editorialIntro: buildDynamicEditorialIntro({
          picks: finalTodayPicks,
          referenceDate: editionDate,
          totalSources: sources.length,
          threshold,
          editorialNote: dailyEditorialNote,
        }),
        generatedAt: new Date(nowMs).toISOString(),
        ...(topHeroImageUrl ? { heroImage: topHeroImageUrl } : {}),
        scannedSources:
          (existingStagingPool?.totalScannedSources ?? 0) + discovery.scannedSources,
        evaluatedCandidates:
          (existingStagingPool?.totalEvaluatedCandidates ?? 0) + discovery.evaluatedCandidates,
        shardIndex,
        shardCount,
        stagedMergedCount,
        liveAddedCount,
        addedCount: finalTodayPicks.length,
        replacedCount: finalMerge.replaced.length,
        tierDistribution,
        domainDistribution,
        historyRail: finalHistoryRail,
        picks: finalTodayPicks,
      };
      dailyJsonContent = JSON.stringify(dailyIssuePayload, null, 2) + '\n';
    }

    const updatedEditions = Array.from(
      new Set(finalMerge.changed ? [editionDate, ...existingEditions] : existingEditions)
    ).sort((a, b) => b.localeCompare(a));

    const enrichedMergedPicks: StoredPick[] = artworkResult
      ? finalMerge.mergedPicks.map((p) => {
          const art = artworkResult!.pickIllustrations[p.id];
          return art ? { ...p, illustrationUrl: art.url, illustrationAlt: art.alt } : p;
        })
      : finalMerge.mergedPicks;

    const updatedHistoricalUrls = Array.from(
      new Set([
        ...Array.from(historicalUrls).map((u) => canonicalizeUrl(u)),
        ...enrichedMergedPicks.map((p) => canonicalizeUrl(p.url)),
      ])
    );

    const nextIndex: LatestPicksIndexFile = {
      schemaVersion: '9.0',
      latestDate: finalMerge.changed ? editionDate : latestRecordedDate,
      latestCoverDate: coverNeedsRotation ? editionDate : latestCoverDate,
      latestEditionNumber: finalMerge.changed ? nextEditionNumber : latestEditionNumberRecorded,
      updatedAt: new Date(nowMs).toISOString(),
      editions: updatedEditions,
      totalPicks: enrichedMergedPicks.length,
      recentCoverIds: updatedEdition?.recentCoverIds ?? recentCoverIds,
      lastCoverKind: updatedEdition?.cover.kind ?? lastCoverKind,
      historicalUrls: updatedHistoricalUrls,
      picks: enrichedMergedPicks,
    };

    extraFiles.push({
      path: 'src/data/picks/latest-index.json',
      content: JSON.stringify(nextIndex, null, 2) + '\n',
      encoding: 'utf-8',
      inlineTree: true,
    });

    if (vinylDiscovery.changed) {
      extraFiles.push({
        path: 'src/data/vinyl-albums.json',
        content: JSON.stringify(vinylDiscovery.catalogJson, null, 2) + '\n',
        encoding: 'utf-8',
        inlineTree: true,
      });
    }

    const totalCommitReqsNeeded = baseCommitReqs + (artworkResult?.assets.length ?? 0);
    const commit = await commitDailyPicksToGitHub({
      repo: env.GITHUB_REPO,
      baseBranch,
      token: env.GITHUB_TOKEN,
      mode: isPrMode ? 'pr' : 'direct',
      date: editionDate,
      jsonContent: dailyJsonContent,
      pickCount: enrichedMergedPicks.length,
      addedCount: finalMerge.added.length,
      replacedCount: finalMerge.replaced.length,
      dailyEditionJsonContent: updatedEdition
        ? JSON.stringify(updatedEdition, null, 2) + '\n'
        : undefined,
      coverTitle: updatedEdition
        ? `${updatedEdition.cover.title} (${updatedEdition.cover.kind})`
        : undefined,
      extraFiles,
      pagesDeployHookUrl:
        tracker.getRemaining() >= totalCommitReqsNeeded ? env.PAGES_DEPLOY_HOOK_URL : undefined,
      fetchImpl: tracker.fetch,
    });

    const publishedAt = new Date().toISOString();
    const reason = finalMerge.changed
      ? 'daily-edition-published'
      : vinylDiscovery.changed
        ? 'vinyl-catalog-updated'
        : 'daily-cover-rotated';

    // Persist published marker, mural state cache & clear consumed staging buffer in KV
    if (env.COMMUNITY_KV) {
      if (finalMerge.changed) {
        await env.COMMUNITY_KV.put(
          getPublishedKvKey(editionDate),
          JSON.stringify({
            editionDate,
            publishedAt,
            issueNumber: nextEditionNumber,
            picksCount: finalMerge.added.length,
            stagedMergedCount,
            liveAddedCount,
            commitUrl: commit.commitUrl,
          } satisfies PublishedMarkerRecord),
          { expirationTtl: PUBLISHED_TTL_SECONDS }
        );
        await env.COMMUNITY_KV.delete(getStagingKvKey(editionDate)).catch(() => {});
      }
      if (artworkResult && muralStateActuallyUpdated) {
        await env.COMMUNITY_KV.put(
          MURAL_STATE_KV_KEY,
          JSON.stringify(artworkResult.muralState)
        ).catch(() => {});
      }
    }

    telemetry = {
      ...basePublishTelemetry,
      committed: true,
      reason,
      stagedCount: finalMerge.changed ? 0 : stagedCandidates.length,
      stagedMergedCount,
      publishedEditionDate: finalMerge.changed ? editionDate : null,
      publishedAt: finalMerge.changed ? publishedAt : null,
      subrequestsUsed: tracker.getUsed(),
      ...(artworkReport ? { artwork: artworkReport } : {}),
    };
    await writeTelemetryToKv(env.COMMUNITY_KV, telemetry);

    return {
      ok: !publishLlmFailedWithoutEdition,
      mode,
      editionDate,
      committed: true,
      reason,
      coverRotated: coverNeedsRotation,
      stagedCount: finalMerge.changed ? 0 : stagedCandidates.length,
      stagedMergedCount,
      subrequestsUsed: tracker.getUsed(),
      queuedForReviewCount: queuedReviewKeys.length,
      queuedReviewKeys,
      commit,
      discovery: mergedDiscoveryReport,
      vinylDiscovery,
      dailyEdition: updatedEdition ?? (bundledDailyEdition as unknown as DailyEditionData),
      ...(artworkReport ? { artwork: artworkReport } : {}),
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

export function executeStageCuration(
  env: Env,
  opts?: Omit<Parameters<typeof executeContinuousCuration>[1], 'mode'>
) {
  return executeContinuousCuration(env, { ...opts, mode: 'stage' });
}

export function executePublishCuration(
  env: Env,
  opts?: Omit<Parameters<typeof executeContinuousCuration>[1], 'mode'>
) {
  return executeContinuousCuration(env, { ...opts, mode: 'publish' });
}

/**
 * 20:15 Beijing time (`15 12 * * *` UTC) daily publish watchdog:
 * Checks whether today's 20:00 Beijing edition has already been published (via KV marker or GitHub).
 * - If already published -> safe silent no-op (zero duplicate commits).
 * - If missed -> immediately triggers fallback publish consuming `curator:staging:<todayCST>`.
 * - If fallback still fails -> alerts zoggieliu@gmail.com and persists alert telemetry in KV.
 */
export async function executeWatchdogCheck(
  env: Env,
  opts?: { nowMs?: number; fetchImpl?: typeof fetch }
): Promise<CuratorTelemetryRecord> {
  const nowMs = opts?.nowMs ?? Date.now();
  const editionDate = getPublishTargetEditionDate(nowMs);
  const baseFetch = opts?.fetchImpl ?? fetch;
  const checkTracker = createBudgetedFetch(baseFetch, 10);

  let alreadyFresh = false;
  let publishedAt: string | null = null;

  // 1. Check KV published marker first (0 subrequests)
  const kvMarker = await readPublishedMarkerFromKv(env.COMMUNITY_KV, editionDate);
  if (kvMarker) {
    alreadyFresh = true;
    publishedAt = kvMarker.publishedAt;
  }

  // 2. Otherwise verify against GitHub latest-index.json (or bundled state in offline tests)
  if (!alreadyFresh) {
    if (env.GITHUB_REPO && env.GITHUB_TOKEN) {
      const idx = await fetchRepoJsonFile<LatestPicksIndexFile>({
        repo: env.GITHUB_REPO,
        branch: env.GITHUB_BRANCH || 'main',
        path: 'src/data/picks/latest-index.json',
        token: env.GITHUB_TOKEN,
        fetchImpl: checkTracker.fetch,
      });
      if (
        idx?.latestDate === editionDate &&
        Array.isArray(idx.editions) &&
        idx.editions.includes(editionDate)
      ) {
        alreadyFresh = true;
        publishedAt = idx.updatedAt || null;
      }
    } else if (
      bundledDailyEdition.date === editionDate ||
      (Array.isArray(bundledLatestIndex.editions) && bundledLatestIndex.editions.includes(editionDate))
    ) {
      alreadyFresh = true;
      publishedAt = bundledDailyEdition.generatedAt || null;
    }
  }

  if (alreadyFresh) {
    const okRecord: CuratorTelemetryRecord = {
      lastRunAt: new Date(nowMs).toISOString(),
      trigger: 'watchdog',
      mode: 'watchdog',
      ok: true,
      committed: false,
      reason: 'watchdog-fresh-ok',
      selectedPicksCount: 0,
      addedCount: 0,
      replacedCount: 0,
      stagedCount: 0,
      stagedMergedCount: 0,
      nextPublishAt: `${getStagingTargetEditionDate(nowMs)} 20:00 CST`,
      publishedEditionDate: editionDate,
      publishedAt,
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

  // Fallback publish because today's edition was not published at 20:00 Beijing time.
  // Never force a duplicate cover rotation when today's cover already rotated at 20:00 CST.
  try {
    const fallbackRes = await executeContinuousCuration(env, {
      dryRun: false,
      mode: 'publish',
      trigger: 'watchdog',
      nowMs,
      fetchImpl: baseFetch,
      forceCoverRotation: false,
    });
    const editionPublished =
      fallbackRes.committed &&
      (fallbackRes.reason === 'daily-edition-published' ||
        fallbackRes.telemetry.publishedEditionDate === editionDate);
    if (editionPublished) {
      return fallbackRes.telemetry;
    }

    const detailError =
      fallbackRes.telemetry.error ||
      fallbackRes.telemetry.llmErrors?.[0] ||
      null;
    const watchdogReason = fallbackRes.committed
      ? 'watchdog-fallback-no-edition'
      : 'watchdog-fallback-no-commit';
    const alertSent = await sendWatchdogAlertEmail({
      env,
      editionDate,
      reason: fallbackRes.committed
        ? `20:15 fallback committed (${fallbackRes.reason}) without publishing today's daily edition`
        : `20:15 fallback publish finished without committing (${fallbackRes.reason})`,
      error: detailError,
      subrequestsUsed: fallbackRes.subrequestsUsed + checkTracker.getUsed(),
      fetchImpl: baseFetch,
    });
    const alertAt = new Date().toISOString();
    const record: CuratorTelemetryRecord = {
      ...fallbackRes.telemetry,
      ok: false,
      trigger: 'watchdog',
      mode: 'watchdog',
      reason: watchdogReason,
      error: detailError ? detailError.slice(0, 500) : fallbackRes.telemetry.error,
      alertSent,
      alertAt: alertSent ? alertAt : null,
    };
    await writeTelemetryToKv(env.COMMUNITY_KV, record);
    if (env.COMMUNITY_KV) {
      await env.COMMUNITY_KV.put(
        CURATOR_ALERT_KEY,
        JSON.stringify({
          editionDate,
          alertSent,
          alertAt,
          reason: record.reason,
          ...(detailError ? { error: detailError.slice(0, 500) } : {}),
        })
      );
    }
    return record;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const alertSent = await sendWatchdogAlertEmail({
      env,
      editionDate,
      reason: '20:15 watchdog fallback publish threw an exception',
      error: errMsg,
      subrequestsUsed: checkTracker.getUsed(),
      fetchImpl: baseFetch,
    });
    const alertAt = new Date().toISOString();
    const record: CuratorTelemetryRecord = {
      lastRunAt: new Date(nowMs).toISOString(),
      trigger: 'watchdog',
      mode: 'watchdog',
      ok: false,
      committed: false,
      reason: 'watchdog-fallback-failed',
      selectedPicksCount: 0,
      addedCount: 0,
      replacedCount: 0,
      stagedCount: 0,
      stagedMergedCount: 0,
      nextPublishAt: `${getStagingTargetEditionDate(nowMs)} 20:00 CST`,
      publishedEditionDate: null,
      publishedAt: null,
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
      await env.COMMUNITY_KV.put(
        CURATOR_ALERT_KEY,
        JSON.stringify({ editionDate, alertSent, alertAt, error: errMsg })
      );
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
    if (controller.cron === PUBLISH_CRON) {
      ctx.waitUntil(
        executeContinuousCuration(env, {
          dryRun: false,
          mode: 'publish',
          trigger: 'cron',
        }).catch(() => {
          // Error telemetry already persisted to COMMUNITY_KV
        })
      );
      return;
    }
    // Silent shard staging run (`STAGE_CRON`) -> buffers qualified picks into KV only, never commits GitHub
    ctx.waitUntil(
      executeContinuousCuration(env, {
        dryRun: false,
        mode: 'stage',
        trigger: 'cron',
      }).catch(() => {
        // Error telemetry already persisted to COMMUNITY_KV
      })
    );
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') {
      const nowMs = Date.now();
      const activeEditorialDate = getActiveEditorialDate(nowMs);
      const stagingTargetDate = getStagingTargetEditionDate(nowMs);
      let lastRun: CuratorTelemetryRecord | null = null;
      let stagedCount = 0;
      if (env.COMMUNITY_KV) {
        try {
          const [rawLast, stagingPool] = await Promise.all([
            env.COMMUNITY_KV.get(CURATOR_TELEMETRY_KEY),
            readStagingPoolFromKv(env.COMMUNITY_KV, stagingTargetDate),
          ]);
          if (rawLast) lastRun = JSON.parse(rawLast) as CuratorTelemetryRecord;
          if (stagingPool) stagedCount = stagingPool.candidates.length;
        } catch {}
      }
      return Response.json({
        ok: true,
        service: 'kraftwerk-daily-curator',
        siteName: '智站-Be wise up',
        version: '12.0',
        publishSchedule: '每日北京时间 20:00 (UTC 12:00)',
        watchdogSchedule: '每日北京时间 20:15 (UTC 12:15)',
        schedules: [STAGE_CRON, PUBLISH_CRON, WATCHDOG_CRON],
        activeEditorialDate,
        stagingTargetDate,
        stagedCount,
        mode: env.CURATOR_MODE || 'direct',
        twoStagePipeline: true,
        vinylDiscovery: 'stage-even-shards-only (<= 3 subrequests)',
        vinylCatalogCount: (bundledVinylCatalog.albums || []).length,
        seedCount: seedSourcesData.sources.length,
        shardCount: Number(env.SHARD_COUNT || String(DEFAULT_SHARD_COUNT)),
        maxHtmlFetches: Number(env.MAX_HTML_FETCHES || String(DEFAULT_MAX_HTML_FETCHES)),
        maxSubrequestsPerCycle: Number(env.MAX_SUBREQUESTS_PER_CYCLE || String(DEFAULT_MAX_SUBREQUESTS)),
        batchScoreSize: BATCH_SCORE_SIZE,
        maxDailyPicks: Number(env.MAX_DAILY_PICKS || String(DAILY_MAX_PICKS)),
        maxFeaturedPickArtworks: DEFAULT_FEATURED_PICKS_COUNT,
        maxPicksPerDomain: Number(env.MAX_PICKS_PER_DOMAIN || String(DEFAULT_MAX_PICKS_PER_DOMAIN)),
        coverPoolCount: (coversManifestData.covers || []).length,
        llmProvider: env.LLM_PROVIDER || 'gemini',
        llmModel: env.LLM_MODEL || DEFAULT_GEMINI_MODEL,
        threshold: Number(env.SCORE_THRESHOLD || String(STRICT_SCORE_THRESHOLD)),
        reviewBand: {
          min: REVIEW_BAND_MIN_SCORE,
          max: Number(env.SCORE_THRESHOLD || String(STRICT_SCORE_THRESHOLD)),
        },
        kvBound: Boolean(env.COMMUNITY_KV),
        aiBound: Boolean(env.AI),
        workersAiArtworkEnabled: isWorkersAiArtworkEnabled(env),
        dailyArtworkEnabled: isWorkersAiArtworkEnabled(env),
        workersAiImageModel: env.WORKERS_AI_IMAGE_MODEL || DEFAULT_WORKERS_AI_IMAGE_MODEL,
        maxPublishSubrequests: Number(
          env.MAX_PUBLISH_SUBREQUESTS || String(DEFAULT_MAX_PUBLISH_SUBREQUESTS)
        ),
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
      const modeParam = (url.searchParams.get('mode') || '').toLowerCase();
      const mode: CuratorRunMode =
        modeParam === 'publish' ? 'publish' : modeParam === 'stage' ? 'stage' : 'stage';
      const shardParam = url.searchParams.get('shard');
      const overrideShard = shardParam !== null ? Number(shardParam) : undefined;
      const dateParam = url.searchParams.get('date');
      if (dateParam !== null && !/^\d{4}-\d{2}-\d{2}$/.test(dateParam.trim())) {
        return Response.json(
          { ok: false, error: 'Invalid date parameter (expected YYYY-MM-DD)' },
          { status: 400 }
        );
      }
      const overrideEditionDate = dateParam !== null ? dateParam.trim() : undefined;
      const forcePublish = url.searchParams.get('force') === '1';
      const forceCoverRotation = url.searchParams.get('forceCover') === '1';
      const artworkParam = url.searchParams.get('artwork');
      const enableArtwork = parseBooleanFlag(artworkParam ?? undefined);
      const result = await executeContinuousCuration(env, {
        dryRun,
        mode,
        overrideShardIndex: overrideShard,
        overrideEditionDate,
        trigger: dryRun ? 'dry-run' : 'manual',
        forcePublish,
        forceCoverRotation,
        ...(typeof enableArtwork === 'boolean' ? { enableArtwork } : {}),
      });
      return Response.json({
        ok: result.ok,
        mode: result.mode,
        editionDate: result.editionDate,
        committed: result.committed,
        reason: result.reason,
        coverRotated: result.coverRotated,
        stagedCount: result.stagedCount,
        stagedMergedCount: result.stagedMergedCount,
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
        llmErrors: result.discovery.llmErrors,
        deployHookTriggered: 'commit' in result ? result.commit?.deployHookTriggered : false,
        artwork: 'artwork' in result ? result.artwork : undefined,
        telemetry: result.telemetry,
      });
    }

    return Response.json({ ok: false, error: 'Not Found' }, { status: 404 });
  },
};
