#!/usr/bin/env node
/**
 * cli.ts — Local CLI runner for kraftwerk-daily-curator V8 (`npm run curate:dry`).
 * Exercises 12-shard rolling discovery, <= 30 subrequest cap tracking, batch scoring,
 * historical deduplication, and V8 admission/upgrade logic against the local library.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeShardIndex,
  DEFAULT_MAX_HTML_FETCHES,
  DEFAULT_MAX_PICKS_PER_DOMAIN,
  DEFAULT_SHARD_COUNT,
  runContinuousDiscoveryPipeline,
  type SeedSource,
  type StoredPick,
} from './pipeline.ts';
import {
  createBudgetedFetch,
  DEFAULT_MAX_SUBREQUESTS,
  getStagingTargetEditionDate,
} from './index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', '..');
const SEED_PATH = path.join(ROOT, 'data', 'seed-sources.json');
const PICKS_DIR = path.join(ROOT, 'src', 'data', 'picks');
const DATE_JSON_RE = /^\d{4}-\d{2}-\d{2}\.json$/;

async function main() {
  const args = process.argv.slice(2);
  const shardArg = args.find((a) => a.startsWith('--shard='));
  const jsonOut = args.includes('--json');
  const seedPayload = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
  const allSources = (seedPayload.sources || []) as SeedSource[];
  const shardCount = DEFAULT_SHARD_COUNT;
  const shardIndex = shardArg
    ? Number(shardArg.split('=')[1])
    : computeShardIndex(Date.now(), shardCount, 2);

  // Load local dated picks snapshots (excluding latest-index.json)
  const pickFiles = fs
    .readdirSync(PICKS_DIR)
    .filter((f) => DATE_JSON_RE.test(f))
    .sort()
    .reverse();
  const historicalUrls = new Set<string>();
  const existingMap = new Map<string, StoredPick>();
  for (const file of pickFiles) {
    const payload = JSON.parse(fs.readFileSync(path.join(PICKS_DIR, file), 'utf8'));
    const picks = (payload.picks || []) as StoredPick[];
    for (const p of picks) {
      historicalUrls.add(p.url);
      if (!existingMap.has(p.url)) existingMap.set(p.url, p);
    }
  }
  const existingPicks = Array.from(existingMap.values());

  const tracker = createBudgetedFetch(fetch, DEFAULT_MAX_SUBREQUESTS);
  const editionDate = getStagingTargetEditionDate();

  if (!jsonOut) {
    console.log(
      `[curate:dry] V8 Discovery | Shard ${shardIndex + 1}/${shardCount} | Existing picks=${existingPicks.length} | Historical URLs=${historicalUrls.size}`
    );
  }

  const report = await runContinuousDiscoveryPipeline({
    sources: allSources,
    existingPicks,
    historicalUrls,
    date: editionDate,
    shardIndex,
    shardCount,
    maxHtmlFetches: DEFAULT_MAX_HTML_FETCHES,
    maxPerDomain: DEFAULT_MAX_PICKS_PER_DOMAIN,
    fetchImpl: tracker.fetch,
    llm: {
      provider: process.env.LLM_API_KEY
        ? ((process.env.LLM_PROVIDER as 'openai' | 'gemini' | 'anthropic') || 'gemini')
        : 'heuristic',
      apiKey: process.env.LLM_API_KEY,
      model: process.env.LLM_MODEL || 'gemini-3.5-flash-lite',
      baseUrl: process.env.LLM_BASE_URL,
    },
  });

  const summary = {
    ok: true,
    committed: false,
    reason: 'dry-run',
    editionDate,
    shardIndex: report.shardIndex,
    shardCount: report.shardCount,
    scannedSources: report.scannedSources,
    fetchedEntries: report.fetchedEntries,
    unseenEntries: report.unseenEntries,
    evaluatedCandidates: report.evaluatedCandidates,
    selectedPicksCount: report.merge.added.length,
    replacedCount: report.merge.replaced.length,
    totalLibraryPicks: report.merge.mergedPicks.length,
    subrequestsUsed: tracker.getUsed(),
    maxSubrequests: tracker.maxSubrequests,
  };

  if (jsonOut) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  console.log('\n=== 智站-Be wise up · V8 Continuous Discovery Dry-Run Report ===');
  console.log(`Edition Date:        ${summary.editionDate}`);
  console.log(`Shard:               ${summary.shardIndex + 1}/${summary.shardCount} (${summary.scannedSources}/${report.totalSeedSources} sources)`);
  console.log(`Fetched entries:     ${summary.fetchedEntries}`);
  console.log(`Unseen entries:      ${summary.unseenEntries}`);
  console.log(`Passed rule filter:  ${report.passedRuleFilter} (rejected: ${report.rejectedByRules})`);
  console.log(`Evaluated by rubric: ${summary.evaluatedCandidates} (LLM batch calls: ${report.llmApiCalls})`);
  console.log(`Selected new picks:  ${summary.selectedPicksCount} (replaced: ${summary.replacedCount})`);
  console.log(`Subrequests used:    ${summary.subrequestsUsed} / ${summary.maxSubrequests}`);
  console.log(`Library total:       ${summary.totalLibraryPicks}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
