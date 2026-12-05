#!/usr/bin/env node
/**
 * cli.ts — Local CLI runner for kraftwerk-daily-curator (`npm run curate:dry`).
 * Samples verified seed sources, runs deduplication + anti-SEO filters + 5-dim rubric,
 * and prints a clean dry-run summary without pushing anything to GitHub.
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
  const maxSources = limitArg ? Number(limitArg.split('=')[1]) : 6;

  const seedPayload = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
  const allSources = (seedPayload.sources || []) as SeedSource[];

  // Pick a balanced slice across domains for quick dry-run
  const seenDomains = new Set<string>();
  const sampleSources: SeedSource[] = [];
  for (const s of allSources) {
    if (sampleSources.length >= maxSources) break;
    if (!seenDomains.has(s.domain)) {
      sampleSources.push(s);
      seenDomains.add(s.domain);
    }
  }

  console.log(`[curate:dry] Mode=${dryRun ? 'DRY-RUN' : 'LIVE'} | Scanning ${sampleSources.length}/${allSources.length} seed sources...`);

  const report = await runCurationPipeline({
    sources: sampleSources,
    maxSourcesToScan: sampleSources.length,
    maxItemsPerFeed: 1,
    maxCandidatesToScore: 8,
    llm: {
      provider: process.env.LLM_API_KEY ? ((process.env.LLM_PROVIDER as 'openai' | 'gemini' | 'anthropic') || 'openai') : 'heuristic',
      apiKey: process.env.LLM_API_KEY,
      model: process.env.LLM_MODEL,
      baseUrl: process.env.LLM_BASE_URL,
    },
  });

  console.log('\n=== Daily Curator Pipeline Report ===');
  console.log(`Date:                ${report.date}`);
  console.log(`Scanned sources:     ${report.scannedSources}`);
  console.log(`Fetched RSS entries: ${report.fetchedEntries}`);
  console.log(`After dedupe:        ${report.dedupedEntries}`);
  console.log(`Passed rule filter:  ${report.passedRuleFilter} (rejected: ${report.rejectedByRules})`);
  console.log(`Evaluated by rubric: ${report.evaluatedCandidates}`);
  console.log(`Selected (>9.0):     ${report.selectedPicksCount}`);

  if (report.allScored.length > 0) {
    console.log('\nTop evaluated candidates:');
    for (const s of report.allScored.sort((a, b) => b.score - a.score)) {
      const flag = s.passedThreshold ? '[PASS >9.0]' : '[DROP <=9.0]';
      console.log(`  ${flag} ${s.score.toFixed(2)}/10 | ${s.candidate.sourceName} — ${s.candidate.title}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
