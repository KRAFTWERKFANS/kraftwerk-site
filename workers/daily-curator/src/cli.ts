#!/usr/bin/env node
/**
 * cli.ts — Local CLI runner for kraftwerk-daily-curator (`npm run curate:dry`).
 * Scans verified mainstream + independent seed sources, runs adaptive windowing (>=100),
 * deduplication + anti-SEO filters + 5-dim rubric -> 8 domains x Top 10.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCurationPipeline, type SeedSource } from './pipeline.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', '..');
const SEED_PATH = path.join(ROOT, 'data', 'seed-sources.json');

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run') || !args.includes('--commit');
  const limitArg = args.find((a) => a.startsWith('--limit='));
  const seedPayload = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
  const allSources = (seedPayload.sources || []) as SeedSource[];
  const maxSources = limitArg ? Number(limitArg.split('=')[1]) : allSources.length;

  const sampleSources = allSources.slice(0, maxSources);

  console.log(
    `[curate:dry] Mode=${dryRun ? 'DRY-RUN' : 'LIVE'} | Scanning ${sampleSources.length}/${allSources.length} seed sources...`
  );

  const report = await runCurationPipeline({
    sources: sampleSources,
    maxSourcesToScan: sampleSources.length,
    maxItemsPerFeed: 5,
    minCandidates: 100,
    maxCandidatesToScore: 160,
    picksPerDomain: 10,
    dailyMaxPicks: 80,
    fetchFullHtml: false,
    concurrency: 12,
    llm: {
      provider: process.env.LLM_API_KEY
        ? ((process.env.LLM_PROVIDER as 'openai' | 'gemini' | 'anthropic') || 'openai')
        : 'heuristic',
      apiKey: process.env.LLM_API_KEY,
      model: process.env.LLM_MODEL,
      baseUrl: process.env.LLM_BASE_URL,
    },
  });

  console.log('\n=== Daily Curator V2 Pipeline Report ===');
  console.log(`Date:                ${report.date}`);
  console.log(`Scanned sources:     ${report.scannedSources}`);
  console.log(`Fetched RSS entries: ${report.fetchedEntries}`);
  console.log(`After dedupe:        ${report.dedupedEntries}`);
  console.log(`Adaptive window:     ${report.adaptiveWindowUsed} (pool: ${report.candidatePoolSize})`);
  console.log(`Passed rule filter:  ${report.passedRuleFilter} (rejected: ${report.rejectedByRules})`);
  console.log(`Evaluated by rubric: ${report.evaluatedCandidates}`);
  console.log(`Selected (8x10 >9):  ${report.selectedPicksCount}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
