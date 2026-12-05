/**
 * Cloudflare Worker entrypoint for kraftwerk-daily-curator.
 * Triggered daily at UTC 23:00 (Beijing 07:00) via Cron Trigger,
 * or manually via authenticated POST /run.
 */

import seedSourcesData from '../../../data/seed-sources.json';
import { commitDailyPicksToGitHub } from './github.ts';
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
  CURATOR_TRIGGER_TOKEN?: string;
}

async function executeScheduledCuration(env: Env, dryRun = false) {
  const sources = (seedSourcesData.sources || []) as SeedSource[];
  const threshold = Number(env.SCORE_THRESHOLD || '9.0');
  const dailyMaxPicks = Number(env.DAILY_MAX_PICKS || '5');
  const provider = env.LLM_API_KEY
    ? (env.LLM_PROVIDER || 'openai')
    : 'heuristic';

  const report = await runCurationPipeline({
    sources,
    maxItemsPerFeed: 2,
    maxCandidatesToScore: 20,
    threshold,
    dailyMaxPicks,
    llm: {
      provider,
      apiKey: env.LLM_API_KEY,
      model: env.LLM_MODEL,
      baseUrl: env.LLM_BASE_URL,
    },
  });

  if (dryRun || report.selectedPicksCount === 0) {
    return {
      committed: false,
      reason: dryRun ? 'dry-run' : 'no-picks-above-threshold',
      report,
    };
  }

  if (!env.GITHUB_REPO || !env.GITHUB_TOKEN) {
    throw new Error('Missing GITHUB_REPO or GITHUB_TOKEN worker secret.');
  }

  const commit = await commitDailyPicksToGitHub({
    repo: env.GITHUB_REPO,
    baseBranch: env.GITHUB_BRANCH || 'main',
    token: env.GITHUB_TOKEN,
    mode: env.CURATOR_MODE === 'direct' ? 'direct' : 'pr',
    date: report.date,
    jsonContent: JSON.stringify(report.issueJson, null, 2) + '\n',
    pickCount: report.selectedPicksCount,
  });

  return {
    committed: true,
    commit,
    report,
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
        seedCount: seedSourcesData.sources.length,
        mode: env.CURATOR_MODE || 'pr',
        threshold: Number(env.SCORE_THRESHOLD || '9.0'),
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
        selectedPicksCount: result.report.selectedPicksCount,
        scannedSources: result.report.scannedSources,
        evaluatedCandidates: result.report.evaluatedCandidates,
      });
    }

    return Response.json({ ok: false, error: 'Not Found' }, { status: 404 });
  },
};
