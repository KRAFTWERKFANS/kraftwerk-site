#!/usr/bin/env node
/**
 * cli.ts — Local CLI runner for kraftwerk-daily-curator V5 (`npm run curate:dry`).
 * Exercises rolling shard discovery, historical deduplication, 5-dim Rubric scoring,
 * and continuous Merge & Upgrade logic against the current local curated library.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeShardIndex,
  DEFAULT_MAX_PICKS_PER_DOMAIN,
  DEFAULT_SHARD_COUNT,
  runContinuousDiscoveryPipeline,
  type SeedSource,
  type StoredPick,
} from './pipeline.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', '..');
const SEED_PATH = path.join(ROOT, 'data', 'seed-sources.json');
const PICKS_DIR = path.join(ROOT, 'src', 'data', 'picks');

async function main() {
  const args = process.argv.slice(2);
  const shardArg = args.find((a) => a.startsWith('--shard='));
  const seedPayload = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
  const allSources = (seedPayload.sources || []) as SeedSource[];
  const shardCount = DEFAULT_SHARD_COUNT;
  const shardIndex = shardArg ? Number(shardArg.split('=')[1]) : computeShardIndex(Date.now(), shardCount, 2);

  // Load local picks snapshots
  const pickFiles = fs
    .readdirSync(PICKS_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .reverse();
  const historicalUrls = new Set<string>();
  let existingPicks: StoredPick[] = [];
  for (let i = 0; i < pickFiles.length; i++) {
    const payload = JSON.parse(fs.readFileSync(path.join(PICKS_DIR, pickFiles[i]), 'utf8'));
    const picks = (payload.picks || []) as StoredPick[];
    for (const p of picks) historicalUrls.add(p.url);
    if (i === 0) existingPicks = picks;
  }

  console.log(
    `[curate:dry] V5 Continuous Discovery | Shard ${shardIndex + 1}/${shardCount} | Existing picks=${existingPicks.length} | Historical URLs=${historicalUrls.size}`
  );

  const report = await runContinuousDiscoveryPipeline({
    sources: allSources,
    existingPicks,
    historicalUrls,
    shardIndex,
    shardCount,
    maxPerDomain: DEFAULT_MAX_PICKS_PER_DOMAIN,
    llm: {
      provider: process.env.LLM_API_KEY
        ? ((process.env.LLM_PROVIDER as 'openai' | 'gemini' | 'anthropic') || 'gemini')
        : 'heuristic',
      apiKey: process.env.LLM_API_KEY,
      model: process.env.LLM_MODEL,
      baseUrl: process.env.LLM_BASE_URL,
    },
  });

  console.log('\n=== 智站-Be wise up · V5 Continuous Discovery Report ===');
  console.log(`Date:                ${report.date}`);
  console.log(`Shard:               ${report.shardIndex + 1}/${report.shardCount} (${report.scannedSources}/${report.totalSeedSources} sources)`);
  console.log(`Fetched entries:     ${report.fetchedEntries}`);
  console.log(`Unseen entries:      ${report.unseenEntries}`);
  console.log(`Passed rule filter:  ${report.passedRuleFilter} (rejected: ${report.rejectedByRules})`);
  console.log(`Evaluated by rubric: ${report.evaluatedCandidates}`);
  console.log(`Added better picks:  ${report.merge.added.length} (replaced: ${report.merge.replaced.length})`);
  console.log(`Library total:       ${report.merge.mergedPicks.length}`);
  console.log(`Would commit:        ${report.merge.changed ? 'YES' : 'NO (silent no-op)'}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
