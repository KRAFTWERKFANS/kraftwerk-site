// Cloudflare Worker entrypoint for kraftwerk-daily-curator (V5).
// Triggered 24/7 every 2 hours (`0 */2 * * *`) via Cron Trigger,
// or manually via authenticated POST /run.
//
// V5 Continuous Discovery & Upgrade pipeline:
//  1. Read existing curated library (`src/data/picks/*.json`) from GitHub to preserve all
//     existing high-score essays and construct a complete historical URL deduplication set.
//  2. Scan a deterministic rolling shard of the 116 mainstream + independent blog sources
//     (6 shards across 12 cycles/day => every source scanned twice daily within CF limits).
//  3. Score unseen candidates with 5-dim Rubric (`gemini-2.5-flash`).
//  4. Merge & Upgrade: ONLY append articles scoring strictly > 9.0 AND strictly higher than
//     their domain's current minimum entry score (per-domain cap 25; replaces only the lowest).
//  5. Daily unique 4K archival cover rotation when crossing into a new calendar date
//     (pure visual 4-panel mural preserved, zero handwritten text annotations).
//  6. If neither better articles nor a new day's cover change occurred -> ZERO Git commits!
//     Otherwise commit atomically to `main` (`CURATOR_MODE=direct`) and optionally trigger
//     `PAGES_DEPLOY_HOOK_URL` if configured.

import seedSourcesData from '../../../data/seed-sources.json';
import coversManifestData from '../../../src/data/covers.json';
import bundledDailyEdition from '../../../src/data/daily-edition.json';
import bundledBasePicks from '../../../src/data/picks/2026-12-05.json';
import bundledVinylCatalog from '../../../src/data/vinyl-albums.json';
import {
  buildDailyEditionJson,
  buildPureMuralPanels,
  discoverWikimediaCoverCandidate,
  selectDailyCover,
  type ArchivalCover,
  type CoverKind,
  type DailyEditionData,
} from './edition.ts';
import {
  commitDailyPicksToGitHub,
  fetchExistingPicksFromGitHub,
  fetchRepoJsonFile,
  type ExtraCommitFile,
} from './github.ts';
import {
  computeShardIndex,
  DEFAULT_MAX_PICKS_PER_DOMAIN,
  DEFAULT_MIN_PICKS_PER_DOMAIN,
  DEFAULT_SHARD_COUNT,
  runContinuousDiscoveryPipeline,
  type SeedSource,
  type StoredPick,
} from './pipeline.ts';
import {
  MAX_VINYL_ALBUMS,
  runVinylDiscoveryPipeline,
  type VinylCatalogFile,
  type VinylDiscoveryReport,
} from './vinyl-curator.ts';

export interface Env {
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
  ENABLE_WIKIMEDIA_DISCOVERY?: string;
  CURATOR_TRIGGER_TOKEN?: string;
  PAGES_DEPLOY_HOOK_URL?: string;
}

async function executeContinuousCuration(
  env: Env,
  dryRun = false,
  overrideShardIndex?: number
) {
  const nowMs = Date.now();
  const todayDate = new Date(nowMs).toISOString().slice(0, 10);
  const sources = (seedSourcesData.sources || []) as SeedSource[];
  const threshold = Number(env.SCORE_THRESHOLD || '9.0');
  const shardCount = Number(env.SHARD_COUNT || String(DEFAULT_SHARD_COUNT));
  const maxPerDomain = Number(env.MAX_PICKS_PER_DOMAIN || String(DEFAULT_MAX_PICKS_PER_DOMAIN));
  const minPerDomainFloor = Number(env.MIN_PICKS_PER_DOMAIN || String(DEFAULT_MIN_PICKS_PER_DOMAIN));
  const maxCandidatesToScore = Number(env.MAX_CANDIDATES_PER_CYCLE || '12');
  const shardIndex =
    typeof overrideShardIndex === 'number' && Number.isFinite(overrideShardIndex)
      ? overrideShardIndex
      : computeShardIndex(nowMs, shardCount, 2);

  const provider = env.LLM_API_KEY ? env.LLM_PROVIDER || 'gemini' : 'heuristic';
  const llmConfig = {
    provider,
    apiKey: env.LLM_API_KEY,
    model: env.LLM_MODEL,
    baseUrl: env.LLM_BASE_URL,
  };

  const baseBranch = env.GITHUB_BRANCH || 'main';
  const bundledPicks = (bundledBasePicks.picks || []) as StoredPick[];
  let existingPicks: StoredPick[] = bundledPicks;
  let historicalUrls = new Set<string>(bundledPicks.map((p) => p.url));
  let prevEdition: Partial<DailyEditionData> = bundledDailyEdition as unknown as DailyEditionData;
  let coverPool: ArchivalCover[] = (coversManifestData.covers || []) as ArchivalCover[];
  let existingVinylCatalog: VinylCatalogFile = bundledVinylCatalog as unknown as VinylCatalogFile;

  // Stage 1: Load live library state + previous edition + vinyl catalog from GitHub
  if (env.GITHUB_REPO && env.GITHUB_TOKEN) {
    const [libraryState, remoteEdition, remoteCovers, remoteVinyl] = await Promise.all([
      fetchExistingPicksFromGitHub({
        repo: env.GITHUB_REPO,
        branch: baseBranch,
        token: env.GITHUB_TOKEN,
        fallbackPicks: bundledPicks,
      }),
      fetchRepoJsonFile<DailyEditionData>({
        repo: env.GITHUB_REPO,
        branch: baseBranch,
        path: 'src/data/daily-edition.json',
        token: env.GITHUB_TOKEN,
      }),
      fetchRepoJsonFile<{ covers?: ArchivalCover[] }>({
        repo: env.GITHUB_REPO,
        branch: baseBranch,
        path: 'src/data/covers.json',
        token: env.GITHUB_TOKEN,
      }),
      fetchRepoJsonFile<VinylCatalogFile>({
        repo: env.GITHUB_REPO,
        branch: baseBranch,
        path: 'src/data/vinyl-albums.json',
        token: env.GITHUB_TOKEN,
      }),
    ]);
    if (libraryState.picks.length > 0) existingPicks = libraryState.picks;
    if (libraryState.historicalUrls.size > 0) historicalUrls = libraryState.historicalUrls;
    if (remoteEdition) prevEdition = remoteEdition;
    if (remoteCovers?.covers?.length) coverPool = remoteCovers.covers;
    if (remoteVinyl?.albums?.length) existingVinylCatalog = remoteVinyl;
  }

  // Stage 2: Rolling shard scan, strict dedupe, 5-dim scoring & merge-upgrade
  const discovery = await runContinuousDiscoveryPipeline({
    sources,
    existingPicks,
    historicalUrls,
    date: todayDate,
    nowMs,
    shardIndex,
    shardCount,
    maxItemsPerFeed: 4,
    maxCandidatesToScore,
    maxHtmlFetches: 8,
    threshold,
    maxPerDomain,
    minPerDomainFloor,
    concurrency: 6,
    llm: llmConfig,
  });

  // Stage 2b: Compliant indie/cult vinyl discovery via music journalism RSS + MusicBrainz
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
  try {
    vinylDiscovery = await runVinylDiscoveryPipeline({
      sources,
      existingCatalog: existingVinylCatalog,
      shardIndex,
      shardCount,
      date: todayDate,
      llm: llmConfig,
      maxAlbums: MAX_VINYL_ALBUMS,
      minScore: threshold,
      maxFeedsPerCycle: 2,
      maxVerificationsPerCycle: 2,
    });
  } catch {
    // Non-fatal: never interrupt the core essay curation cycle
  }

  // Stage 3: Daily unique 4K cover rotation ONLY when crossing into a new calendar date
  const coverNeedsRotation = prevEdition.date !== todayDate;
  let updatedEdition: DailyEditionData | undefined;

  if (coverNeedsRotation) {
    if (env.ENABLE_WIKIMEDIA_DISCOVERY === 'true') {
      const wikiCandidate = await discoverWikimediaCoverCandidate();
      if (wikiCandidate && !coverPool.some((c) => c.id === wikiCandidate.id)) {
        coverPool = [...coverPool, wikiCandidate];
      }
    }

    const recentCoverIds = Array.isArray(prevEdition.recentCoverIds)
      ? prevEdition.recentCoverIds
      : prevEdition.cover?.id
        ? [prevEdition.cover.id]
        : [];
    const lastCoverKind = prevEdition.cover?.kind as CoverKind | undefined;
    const coverSelection = selectDailyCover({
      covers: coverPool,
      date: todayDate,
      recentCoverIds,
      lastCoverKind,
    });

    updatedEdition = buildDailyEditionJson({
      date: todayDate,
      editionNumber: `EDITION ${todayDate}`,
      cover: coverSelection.cover,
      recentCoverIds: coverSelection.recentCoverIds,
      mural: { panels: buildPureMuralPanels() },
    });
  }

  // Stage 4: Zero-waste commit guard — silent exit when no better articles, no new vinyl & cover already today
  if (dryRun) {
    return {
      committed: false,
      reason: 'dry-run',
      coverRotated: coverNeedsRotation,
      discovery,
      vinylDiscovery,
      dailyEdition: updatedEdition ?? (prevEdition as DailyEditionData),
    };
  }

  if (!discovery.merge.changed && !coverNeedsRotation && !vinylDiscovery.changed) {
    return {
      committed: false,
      reason: 'no-better-articles',
      coverRotated: false,
      discovery,
      vinylDiscovery,
      dailyEdition: prevEdition as DailyEditionData,
    };
  }

  if (!env.GITHUB_REPO || !env.GITHUB_TOKEN) {
    throw new Error('Missing GITHUB_REPO or GITHUB_TOKEN worker secret.');
  }

  const extraFiles: ExtraCommitFile[] = [];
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
    date: todayDate,
    jsonContent: discovery.merge.changed
      ? JSON.stringify(discovery.issueJson, null, 2) + '\n'
      : undefined,
    pickCount: discovery.merge.mergedPicks.length,
    addedCount: discovery.merge.added.length,
    replacedCount: discovery.merge.replaced.length,
    dailyEditionJsonContent: updatedEdition
      ? JSON.stringify(updatedEdition, null, 2) + '\n'
      : undefined,
    coverTitle: updatedEdition
      ? `${updatedEdition.cover.title} (${updatedEdition.cover.kind})`
      : undefined,
    extraFiles: extraFiles.length > 0 ? extraFiles : undefined,
    pagesDeployHookUrl: env.PAGES_DEPLOY_HOOK_URL,
  });

  const reason = discovery.merge.changed
    ? 'library-upgraded'
    : vinylDiscovery.changed
      ? 'vinyl-catalog-updated'
      : 'daily-cover-rotated';

  return {
    committed: true,
    reason,
    coverRotated: coverNeedsRotation,
    commit,
    discovery,
    vinylDiscovery,
    dailyEdition: updatedEdition ?? (prevEdition as DailyEditionData),
  };
}

export default {
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(executeContinuousCuration(env, false));
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') {
      return Response.json({
        ok: true,
        service: 'kraftwerk-daily-curator',
        siteName: '智站-Be wise up',
        version: '5.1',
        schedule: '0 */2 * * *',
        mode: env.CURATOR_MODE || 'direct',
        continuousDiscovery: true,
        vinylDiscovery: true,
        vinylCatalogCount: (bundledVinylCatalog.albums || []).length,
        seedCount: seedSourcesData.sources.length,
        shardCount: Number(env.SHARD_COUNT || String(DEFAULT_SHARD_COUNT)),
        maxPicksPerDomain: Number(env.MAX_PICKS_PER_DOMAIN || String(DEFAULT_MAX_PICKS_PER_DOMAIN)),
        coverPoolCount: (coversManifestData.covers || []).length,
        llmProvider: env.LLM_PROVIDER || 'gemini',
        llmModel: env.LLM_MODEL || 'gemini-2.5-flash',
        threshold: Number(env.SCORE_THRESHOLD || '9.0'),
        pagesDeployHookConfigured: Boolean(env.PAGES_DEPLOY_HOOK_URL),
      });
    }

    if (request.method === 'POST' && url.pathname === '/run') {
      const auth = request.headers.get('Authorization') || '';
      const expected = env.CURATOR_TRIGGER_TOKEN;
      if (!expected || auth !== `Bearer ${expected}`) {
        return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
      }
      const dryRun = url.searchParams.get('dry') === '1';
      const shardParam = url.searchParams.get('shard');
      const overrideShard = shardParam !== null ? Number(shardParam) : undefined;
      const result = await executeContinuousCuration(env, dryRun, overrideShard);
      return Response.json({
        ok: true,
        committed: result.committed,
        reason: result.reason,
        coverRotated: result.coverRotated,
        shardIndex: result.discovery.shardIndex,
        shardCount: result.discovery.shardCount,
        scannedSources: result.discovery.scannedSources,
        fetchedEntries: result.discovery.fetchedEntries,
        unseenEntries: result.discovery.unseenEntries,
        evaluatedCandidates: result.discovery.evaluatedCandidates,
        addedCount: result.discovery.merge.added.length,
        replacedCount: result.discovery.merge.replaced.length,
        totalLibraryPicks: result.discovery.merge.mergedPicks.length,
        vinylScannedFeeds: result.vinylDiscovery.scannedFeeds,
        vinylAddedCount: result.vinylDiscovery.added.length,
        vinylTotalAlbums: result.vinylDiscovery.totalAlbums,
        deployHookTriggered: 'commit' in result ? result.commit?.deployHookTriggered : false,
      });
    }

    return Response.json({ ok: false, error: 'Not Found' }, { status: 404 });
  },
};
