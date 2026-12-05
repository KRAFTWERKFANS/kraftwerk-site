/**
 * Cloudflare Worker entrypoint for kraftwerk-daily-curator (V4).
 * Triggered daily at UTC 23:00 (Beijing 07:00) via Cron Trigger,
 * or manually via authenticated POST /run.
 *
 * Daily 3-stage pipeline:
 *  1. Scan mainstream deep media + independent blog feeds (>= 100 candidates via adaptive window),
 *     score via 5-dim rubric, and select 8 domains x Top 10 = 80 high-score articles.
 *  2. Select ONE daily archival 4K cover (`selectDailyCover`) rotating film / music / history
 *     while strictly avoiding covers used in the last 7 days (`recentCoverIds`).
 *  3. Generate today's content-synced right-margin mural edition (`generateDailyMuralEdition`)
 *     with `themeTitle` + 12 What-If? x Monty-Python marginalia annotations linked to today's
 *     selected essays (plus optional Gemini mural image generation with graceful fallback).
 *  4. Commit `src/data/picks/YYYY-MM-DD.json` and `src/data/daily-edition.json` in ONE atomic commit.
 */

import seedSourcesData from '../../../data/seed-sources.json';
import coversManifestData from '../../../src/data/covers.json';
import bundledDailyEdition from '../../../src/data/daily-edition.json';
import {
  buildDailyEditionJson,
  discoverWikimediaCoverCandidate,
  generateDailyMuralEdition,
  selectDailyCover,
  type ArchivalCover,
  type CoverKind,
  type DailyEditionData,
  type PickSummaryForMural,
} from './edition.ts';
import { commitDailyPicksToGitHub, fetchRepoJsonFile, type ExtraCommitFile } from './github.ts';
import { runCurationPipeline, type SeedSource } from './pipeline.ts';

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
  DAILY_MAX_PICKS?: string;
  PICKS_PER_DOMAIN?: string;
  MIN_CANDIDATES?: string;
  ENABLE_DAILY_MURAL_IMAGE_GEN?: string;
  MURAL_IMAGE_MODEL?: string;
  ENABLE_WIKIMEDIA_DISCOVERY?: string;
  CURATOR_TRIGGER_TOKEN?: string;
}

async function executeScheduledCuration(env: Env, dryRun = false) {
  const sources = (seedSourcesData.sources || []) as SeedSource[];
  const threshold = Number(env.SCORE_THRESHOLD || '9.0');
  const dailyMaxPicks = Number(env.DAILY_MAX_PICKS || '80');
  const picksPerDomain = Number(env.PICKS_PER_DOMAIN || '10');
  const minCandidates = Number(env.MIN_CANDIDATES || '100');
  const provider = env.LLM_API_KEY
    ? (env.LLM_PROVIDER || 'gemini')
    : 'heuristic';
  const llmConfig = {
    provider,
    apiKey: env.LLM_API_KEY,
    model: env.LLM_MODEL,
    baseUrl: env.LLM_BASE_URL,
  };

  // Stage 1: Fetch >= 100 candidates and select 8 domains x Top 10 high-score essays
  const report = await runCurationPipeline({
    sources,
    maxItemsPerFeed: 5,
    minCandidates,
    maxCandidatesToScore: Math.max(minCandidates, 160),
    threshold,
    dailyMaxPicks,
    picksPerDomain,
    fetchFullHtml: false,
    concurrency: 10,
    llm: llmConfig,
  });

  // Load previous edition & cover pool from GitHub (fallback to bundled JSON)
  const baseBranch = env.GITHUB_BRANCH || 'main';
  let prevEdition: Partial<DailyEditionData> = bundledDailyEdition as unknown as DailyEditionData;
  let coverPool: ArchivalCover[] = (coversManifestData.covers || []) as ArchivalCover[];

  if (!dryRun && env.GITHUB_REPO && env.GITHUB_TOKEN) {
    const [remoteEdition, remoteCovers] = await Promise.all([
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
    ]);
    if (remoteEdition) prevEdition = remoteEdition;
    if (remoteCovers?.covers?.length) coverPool = remoteCovers.covers;
  }

  // Optional Wikimedia Commons discovery (HTTP 200 validated, non-blocking)
  if (env.ENABLE_WIKIMEDIA_DISCOVERY === 'true') {
    const wikiCandidate = await discoverWikimediaCoverCandidate();
    if (wikiCandidate && !coverPool.some((c) => c.id === wikiCandidate.id)) {
      coverPool = [...coverPool, wikiCandidate];
    }
  }

  // Stage 2: Daily single archival cover selector (category rotation + 7-day deduplication)
  const recentCoverIds = Array.isArray(prevEdition.recentCoverIds)
    ? prevEdition.recentCoverIds
    : prevEdition.cover?.id
      ? [prevEdition.cover.id]
      : [];
  const lastCoverKind = prevEdition.cover?.kind as CoverKind | undefined;

  const coverSelection = selectDailyCover({
    covers: coverPool,
    date: report.date,
    recentCoverIds,
    lastCoverKind,
  });

  // Stage 3: Daily content-synced right-margin mural edition generator
  const picksForMural = ((report.issueJson.picks || []) as PickSummaryForMural[]);
  const enableImageGen = env.ENABLE_DAILY_MURAL_IMAGE_GEN === 'true';
  const muralResult = await generateDailyMuralEdition({
    date: report.date,
    picks: picksForMural,
    llm: llmConfig,
    enableImageGen,
    imageModel: env.MURAL_IMAGE_MODEL,
  });

  const dailyEdition = buildDailyEditionJson({
    date: report.date,
    editionNumber: `EDITION ${report.date}`,
    cover: coverSelection.cover,
    recentCoverIds: coverSelection.recentCoverIds,
    mural: muralResult.mural,
  });

  if (dryRun || report.selectedPicksCount === 0) {
    return {
      committed: false,
      reason: dryRun ? 'dry-run' : 'no-picks-above-threshold',
      report,
      dailyEdition,
    };
  }

  if (!env.GITHUB_REPO || !env.GITHUB_TOKEN) {
    throw new Error('Missing GITHUB_REPO or GITHUB_TOKEN worker secret.');
  }

  const extraFiles: ExtraCommitFile[] = muralResult.generatedAssets.map((a) => ({
    path: a.path,
    content: a.contentBase64,
    encoding: 'base64',
  }));

  // Stage 4: Single atomic commit updating picks JSON + daily-edition.json (+ optional daily mural art)
  const commit = await commitDailyPicksToGitHub({
    repo: env.GITHUB_REPO,
    baseBranch,
    token: env.GITHUB_TOKEN,
    mode: env.CURATOR_MODE === 'direct' ? 'direct' : 'pr',
    date: report.date,
    jsonContent: JSON.stringify(report.issueJson, null, 2) + '\n',
    dailyEditionJsonContent: JSON.stringify(dailyEdition, null, 2) + '\n',
    pickCount: report.selectedPicksCount,
    coverTitle: `${dailyEdition.cover.title} (${dailyEdition.cover.kind})`,
    muralThemeTitle: dailyEdition.mural.themeTitle,
    extraFiles,
  });

  return {
    committed: true,
    commit,
    report,
    dailyEdition,
  };
}

export default {
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(executeScheduledCuration(env, false));
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') {
      return Response.json({
        ok: true,
        service: 'kraftwerk-daily-curator',
        version: '4.0',
        seedCount: seedSourcesData.sources.length,
        coverPoolCount: (coversManifestData.covers || []).length,
        dailyEditionEnabled: true,
        muralImageGenEnabled: env.ENABLE_DAILY_MURAL_IMAGE_GEN === 'true',
        mode: env.CURATOR_MODE || 'pr',
        llmProvider: env.LLM_PROVIDER || 'gemini',
        llmModel: env.LLM_MODEL || 'gemini-2.5-flash',
        threshold: Number(env.SCORE_THRESHOLD || '9.0'),
        minCandidates: Number(env.MIN_CANDIDATES || '100'),
        picksPerDomain: Number(env.PICKS_PER_DOMAIN || '10'),
        dailyMaxPicks: Number(env.DAILY_MAX_PICKS || '80'),
      });
    }

    if (request.method === 'POST' && url.pathname === '/run') {
      const auth = request.headers.get('Authorization') || '';
      const expected = env.CURATOR_TRIGGER_TOKEN;
      if (!expected || auth !== `Bearer ${expected}`) {
        return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
      }
      const dryRun = url.searchParams.get('dry') === '1';
      const result = await executeScheduledCuration(env, dryRun);
      return Response.json({
        ok: true,
        committed: result.committed,
        adaptiveWindow: result.report.adaptiveWindowUsed,
        selectedPicksCount: result.report.selectedPicksCount,
        scannedSources: result.report.scannedSources,
        candidatePoolSize: result.report.candidatePoolSize,
        evaluatedCandidates: result.report.evaluatedCandidates,
        dailyCoverId: result.dailyEdition.cover.id,
        dailyCoverKind: result.dailyEdition.cover.kind,
        muralThemeTitle: result.dailyEdition.mural.themeTitle,
        muralGeneratedBy: result.dailyEdition.mural.generatedBy,
      });
    }

    return Response.json({ ok: false, error: 'Not Found' }, { status: 404 });
  },
};
