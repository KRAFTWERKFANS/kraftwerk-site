#!/usr/bin/env node
/**
 * Regression test suite covering all 4 backend curation & data fixes:
 *  (1) P0 Strength tag descending top-2 ranking across SSR, client, and NO.001/002/003 data
 *  (2) P0 Dynamic single-source-of-truth edition intro counts (new, classic reread, seed sources)
 *  (3) P1 Guestbook API KV diagnostic (`kvBound`, 503 `KV_UNBOUND`) & hydration ordering
 *  (4) P2 Cross-edition topic dedup & single-edition same-source/same-site cap across
 *         both Tavily+Gemini research pipeline and daily-curator Worker
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildScoreBars, buildScoreProfileTag, rankScoreBarsDesc } from '../src/lib/score-profile.ts';
import {
  buildDynamicEditorialIntro,
  computeIssueStats,
  isClassicPickForDate,
} from '../src/lib/edition-intro.ts';
import { CurationDedupIndex } from '../src/lib/curation-dedup.ts';
import { searchResearchMaterials } from '../src/lib/tavily-research.ts';
import { curateResearchDeterministic, runResearchToDraft } from '../src/lib/research-curator.ts';
import {
  handleGuestbookNotesGet,
  handleGuestbookNotesPost,
} from '../functions/api/guestbook/notes.ts';
import { deduplicateCandidates } from '../workers/daily-curator/src/filters.ts';
import {
  mergeAndUpgradeLibrary,
  mergeStoredPicksIntoLibrary,
} from '../workers/daily-curator/src/pipeline.ts';
import {
  DEFAULT_GEMINI_MODEL,
  scoreArticlesBatch,
} from '../workers/daily-curator/src/scorer.ts';
import { generateDailyHistoryRail } from '../workers/daily-curator/src/edition.ts';
import {
  CURATOR_ALERT_KEY,
  executeStageCuration,
  executeWatchdogCheck,
  getStagingKvKey,
  mergeStagingCandidates,
} from '../workers/daily-curator/src/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let passed = 0;
function ok(label) {
  passed += 1;
  console.log(`  [PASS] ${label}`);
}

function padBody(lead, tag) {
  let out = lead;
  const filler = ` Empirical archival analysis (${tag}) with primary source mechanism benchmarks, longitudinal cohort evidence, and structural framework trade-offs.`;
  while (out.length < 2300) out += filler;
  return out;
}

async function runTests() {
  console.log('Running Curation Pipeline & Data Fixes Regression Tests...\n');

  const seedData = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'seed-sources.json'), 'utf8'));
  const totalSources = seedData.sources.length;
  assert.equal(totalSources, 159, 'seed-sources.json should contain 159 sources');

  const issue001 = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'picks', '2026-12-05.json'), 'utf8'));
  const issue002 = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'picks', '2026-12-06.json'), 'utf8'));
  const issue003 = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'picks', '2026-12-07.json'), 'utf8'));

  // -------------------------------------------------------------------------
  // (1) P0 Strength tag strictly picks descending top-2 dimensions
  // -------------------------------------------------------------------------
  const wipSupermarket = issue003.picks.find((p) => p.id === '2026-12-07-07-worksinprogress-news');
  assert.ok(wipSupermarket, 'NO.003 Works in Progress supermarket pick must exist');
  const wipTag = buildScoreProfileTag(wipSupermarket.breakdown, wipSupermarket.score, false);
  assert.equal(wipTag.text, '强项：写作 9.6 · 原创 9.5', 'Must pick top-2 (写作 9.6, 原创 9.5), never 时效 8.6');

  const sciDaily = issue001.picks.find((p) => p.id === '2026-12-05-49-sciencedaily-com');
  assert.ok(sciDaily, 'NO.001 ScienceDaily pick must exist');
  const sciTag = buildScoreProfileTag(sciDaily.breakdown, sciDaily.score, false);
  assert.equal(sciTag.text, '强项：可读 9.6 · 深度 9.5', 'Must pick top-2 (可读 9.6, 深度 9.5), never 原创 8.6');

  // Exhaustive check across all 120 picks in NO.001, NO.002, NO.003
  let checkedStrengthTags = 0;
  for (const issue of [issue001, issue002, issue003]) {
    for (const pick of issue.picks) {
      const isClassic = isClassicPickForDate(pick.publishedAt, issue.date);
      const bars = buildScoreBars(pick.breakdown, pick.score);
      const ranked = rankScoreBarsDesc(bars);
      const tag = buildScoreProfileTag(pick.breakdown, pick.score, isClassic);
      if (tag.text.startsWith('强项：')) {
        checkedStrengthTags += 1;
        const expected = `强项：${ranked[0].shortLabel} ${ranked[0].value.toFixed(1)} · ${ranked[1].shortLabel} ${ranked[1].value.toFixed(1)}`;
        assert.equal(tag.text, expected, `Strength tag mismatch for ${pick.id}`);
        assert.ok(ranked[0].value >= ranked[1].value, `Top-1 must be >= Top-2 for ${pick.id}`);
        assert.ok(ranked[1].value >= ranked[2].value, `Top-2 must be >= Top-3 for ${pick.id}`);
      }
    }
  }
  assert.ok(checkedStrengthTags >= 60, `Expected >=60 strength tags audited, got ${checkedStrengthTags}`);

  // Verify BaseLayout.astro client-side archive renderer uses descending top-2 too
  const baseLayoutSrc = fs.readFileSync(path.join(ROOT, 'src', 'layouts', 'BaseLayout.astro'), 'utf8');
  assert.ok(
    baseLayoutSrc.includes('secondStrongest') && !baseLayoutSrc.includes("'强项：' + strongest.s + ' ' + strongest.v.toFixed(1) + ' · ' + weakest.s"),
    'BaseLayout.astro client buildProfileTag must use secondStrongest instead of weakest'
  );
  ok(`(P0) Strength tag top-2 descending logic verified across all 120 picks (${checkedStrengthTags} strength tags) & client JS`);

  // -------------------------------------------------------------------------
  // (2) P0 Dynamic single-source-of-truth edition intro counts
  // -------------------------------------------------------------------------
  const stats001 = computeIssueStats(issue001.picks, issue001.date, totalSources);
  assert.deepEqual(
    { total: stats001.totalPicks, fresh: stats001.freshCount, classic: stats001.classicCount, sources: stats001.totalSources },
    { total: 80, fresh: 66, classic: 14, sources: 159 }
  );
  const stats002 = computeIssueStats(issue002.picks, issue002.date, totalSources);
  assert.deepEqual(
    { total: stats002.totalPicks, fresh: stats002.freshCount, classic: stats002.classicCount, sources: stats002.totalSources },
    { total: 23, fresh: 19, classic: 4, sources: 159 }
  );
  const stats003 = computeIssueStats(issue003.picks, issue003.date, totalSources);
  assert.deepEqual(
    { total: stats003.totalPicks, fresh: stats003.freshCount, classic: stats003.classicCount, sources: stats003.totalSources },
    { total: 17, fresh: 17, classic: 0, sources: 159 }
  );

  for (const issue of [issue001, issue002, issue003]) {
    const expectedIntro = buildDynamicEditorialIntro({
      picks: issue.picks,
      referenceDate: issue.date,
      totalSources,
      threshold: 9.0,
      editorialNote: issue.editorialNote,
    });
    assert.equal(issue.editorialIntro, expectedIntro, `${issue.issueNumber} JSON editorialIntro must match dynamic generator`);
  }
  assert.ok(!issue002.editorialIntro.includes('200 信源'), 'NO.002 must not mention stale 200 sources');
  assert.ok(!issue002.editorialIntro.includes('15 篇'), 'NO.002 must not mention stale 15 picks');
  assert.ok(issue002.editorialIntro.includes('159 个信源'), 'NO.002 must display 159 sources');
  assert.ok(issue002.editorialIntro.includes('新篇 19 篇 · 经典重读 4 篇'), 'NO.002 must display 19 fresh + 4 classic');

  // Verify dynamic reactivity when underlying data changes
  const dynamicMutated = buildDynamicEditorialIntro({
    picks: [
      { publishedAt: '2026-12-08', tier: 'mainstream', domain: 'tech' },
      { publishedAt: '2025-01-01', tier: 'indie', domain: 'history' },
    ],
    referenceDate: '2026-12-08',
    totalSources: 162,
  });
  assert.ok(dynamicMutated.includes('162 个信源'));
  assert.ok(dynamicMutated.includes('共收录 2 篇（新篇 1 篇 · 经典重读 1 篇'));

  // Verify built HTML output if dist exists
  const dist002Path = path.join(ROOT, 'dist', 'editions', '2026-12-06', 'index.html');
  if (fs.existsSync(dist002Path)) {
    const html002 = fs.readFileSync(dist002Path, 'utf8');
    assert.ok(html002.includes('全站实测 159 个信源'), 'Built NO.002 page must render 159 sources');
    assert.ok(html002.includes('新篇 19 篇 · 经典重读 4 篇'), 'Built NO.002 page must render 19 fresh + 4 classic');
    assert.ok(!html002.includes('实测 200 信源'), 'Built NO.002 page must not contain stale 200 sources');
    assert.ok(!html002.includes('严选 15 篇高分新篇'), 'Built NO.002 page must not contain stale 15 picks');
  }
  ok('(P0) Dynamic edition summary counts (new/classic/sources) verified in library, JSON, and built HTML');

  // -------------------------------------------------------------------------
  // (3) P1 Guestbook API KV binding diagnostics & hydration order
  // -------------------------------------------------------------------------
  const gbUnboundGet = await handleGuestbookNotesGet(
    new Request('https://kraftwerk.site/api/guestbook/notes'),
    {}
  );
  assert.equal(gbUnboundGet.status, 200);
  const gbUnboundJson = await gbUnboundGet.json();
  assert.equal(gbUnboundJson.ok, true);
  assert.equal(gbUnboundJson.kvBound, false);
  assert.equal(gbUnboundJson.approvedCount, 0);
  assert.deepEqual(gbUnboundJson.notes, []);

  const gbUnboundPost = await handleGuestbookNotesPost(
    new Request('https://kraftwerk.site/api/guestbook/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://kraftwerk.site' },
      body: JSON.stringify({
        email: 'reader@example.com',
        nickname: '读者',
        content: '测试 KV 未绑定时返回准确 503',
        color: 'yellow',
      }),
    }),
    {}
  );
  assert.equal(gbUnboundPost.status, 503);
  const gbUnboundPostJson = await gbUnboundPost.json();
  assert.equal(gbUnboundPostJson.code, 'KV_UNBOUND');

  const gbWallSrc = fs.readFileSync(path.join(ROOT, 'src', 'components', 'GuestbookWall.astro'), 'utf8');
  assert.ok(
    gbWallSrc.includes('grid.prepend(el)') && !gbWallSrc.includes('grid.insertBefore(el, firstSeed)'),
    'GuestbookWall.astro must prepend live notes at grid start so newest notes stay on top'
  );
  ok('(P1) Guestbook API kvBound/503 diagnostics & newest-first hydration verified');

  // -------------------------------------------------------------------------
  // (4) P2 Cross-edition topic dedup & single-edition same-source/same-site cap
  // -------------------------------------------------------------------------
  const smallpoxNo001 = issue001.picks.find((p) => p.id === '2026-12-05-32-worksinprogress-news');
  const smallpoxNo002 = issue002.picks.find((p) => p.id === '2026-12-06-01-worksinprogress-co');
  const sepSchutz = issue003.picks.find((p) => p.id === '2026-12-07-09-plato-stanford-edu');
  const sepArt = issue003.picks.find((p) => p.id === '2026-12-07-08-plato-stanford-edu');
  assert.ok(smallpoxNo001 && smallpoxNo002 && sepSchutz && sepArt);

  // 4a. Direct CurationDedupIndex check on real NO.001 vs NO.002 smallpox mirror/topic
  const idx = new CurationDedupIndex();
  idx.addHistorical(smallpoxNo001);
  const smallpoxCheck = idx.check(smallpoxNo002, { maxPerSource: 1 });
  assert.equal(smallpoxCheck.isDuplicate, true, 'NO.002 Works in Progress smallpox must be blocked against NO.001');
  assert.ok(
    smallpoxCheck.reasonKind === 'slug' || smallpoxCheck.reasonKind === 'topic',
    `Expected slug or topic reason, got ${smallpoxCheck.reasonKind}`
  );

  // Even with a completely different URL/slug and title, same smallpox eradication topic is blocked!
  const rephrasedSmallpox = idx.check(
    {
      url: 'https://worksinprogress.co/archive/public-health-miracle-1977',
      title: 'Ring Vaccination and Eradicating the Ancient Scourge',
      sourceName: 'Works in Progress',
      excerpt: 'Global smallpox eradication succeeded via freeze-dried vaccines, bifurcated needles, and ring vaccination.',
      curatorNote: '人类如何通过冻干疫苗、分叉针与环形免疫策略彻底根除天花的公共卫生史。',
    },
    { maxPerSource: 1 }
  );
  assert.equal(rephrasedSmallpox.isDuplicate, true, 'Rephrased same-topic smallpox essay must be blocked');
  assert.equal(rephrasedSmallpox.reasonKind, 'topic');

  // Distinct topic from Works in Progress in a later edition MUST NOT be blocked!
  const supermarketCheck = idx.check(wipSupermarket, { maxPerSource: 1 });
  assert.equal(supermarketCheck.isDuplicate, false, 'Distinct Works in Progress essay in a later edition must pass');

  // 4b. Daily curator Worker: deduplicateCandidates + mergeAndUpgradeLibrary + mergeStoredPicksIntoLibrary + mergeStagingCandidates
  const rssDeduped = deduplicateCandidates(
    [
      {
        url: smallpoxNo002.url,
        title: smallpoxNo002.title,
        sourceName: smallpoxNo002.sourceName,
        summary: smallpoxNo002.excerpt,
      },
      {
        url: wipSupermarket.url,
        title: wipSupermarket.title,
        sourceName: wipSupermarket.sourceName,
        summary: wipSupermarket.excerpt,
      },
    ],
    new Set([smallpoxNo001.url]),
    { historicalItems: [smallpoxNo001] }
  );
  assert.equal(rssDeduped.length, 1);
  assert.equal(rssDeduped[0].url, wipSupermarket.url);

  const mkCandidate = (pick) => ({
    candidate: {
      url: pick.url,
      title: pick.title,
      author: pick.author,
      sourceName: pick.sourceName,
      domain: pick.domain,
      tier: pick.tier,
      publishedAt: pick.publishedAt,
      text: padBody(pick.excerpt, pick.id),
    },
    score: pick.score,
    breakdown: pick.breakdown,
    quotes: {
      originality: pick.excerpt,
      evidence: pick.excerpt,
      precision: pick.excerpt,
      interdisciplinary: pick.excerpt,
      longevity: pick.excerpt,
    },
    decisionTier: 'auto_admit',
    needsManualReview: false,
    curatorNote: pick.curatorNote,
    excerpt: pick.excerpt,
    readingMinutes: pick.readingMinutes || 12,
    passedThreshold: true,
    providerUsed: 'test',
  });

  // Single-edition same-source cap (SEP appears twice in NO.003 -> only highest-scoring 9.32 admitted)
  const workerMergeRes = mergeAndUpgradeLibrary({
    existingPicks: [smallpoxNo001],
    candidates: [mkCandidate(smallpoxNo002), mkCandidate(sepSchutz), mkCandidate(sepArt)],
    date: '2026-12-07',
    threshold: 9.2,
  });
  assert.equal(workerMergeRes.added.length, 1, 'Only 1 SEP pick should be admitted; smallpox dup + 2nd SEP blocked');
  assert.equal(workerMergeRes.added[0].url, 'https://plato.stanford.edu/entries/schutz');
  assert.equal(workerMergeRes.skippedTopicDuplicate, 1, 'Works in Progress smallpox should count as topic/slug dup');
  assert.equal(workerMergeRes.skippedSameSourceCap, 1, '2nd SEP entry should count as same-source-cap');

  // 20:00 CST publish merger (mergeStoredPicksIntoLibrary) enforces the same safeguards
  const publishMergeRes = mergeStoredPicksIntoLibrary({
    existingPicks: [smallpoxNo001],
    incomingPicks: [smallpoxNo002, sepArt, sepSchutz],
    threshold: 9.2,
  });
  assert.equal(publishMergeRes.added.length, 1);
  assert.equal(publishMergeRes.added[0].title, 'Alfred Schutz', 'Higher-scoring SEP entry (9.32) must beat 9.29');
  assert.equal(publishMergeRes.skippedTopicDuplicate, 1);
  assert.equal(publishMergeRes.skippedSameSourceCap, 1);

  // KV staging pool merger (mergeStagingCandidates) also keeps only highest-scoring 1 per source & blocks cross-edition topics
  const stagedPool = mergeStagingCandidates(
    [sepArt],
    [smallpoxNo002, sepSchutz],
    new Set([smallpoxNo001.url]),
    9.0,
    40,
    { historicalItems: [smallpoxNo001] }
  );
  assert.equal(stagedPool.length, 1);
  assert.equal(stagedPool[0].title, 'Alfred Schutz');

  // 4c. Tavily + Gemini research pipeline: cross-edition topic dedup & single-batch same-source cap
  const tavilyFiltered = await searchResearchMaterials({
    query: 'smallpox eradication and phenomenology',
    apiKey: 'tvly-mock',
    articleLimit: 5,
    videoLimit: 2,
    historicalItems: [smallpoxNo001],
    maxPerSource: 1,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      if (Array.isArray(body.include_domains)) {
        return new Response(
          JSON.stringify({
            results: [
              {
                title: 'MIT Lecture on Phenomenology',
                url: 'https://www.youtube.com/watch?v=phenom001',
                content: 'Deep university lecture on Husserl and Schutz lifeworld.',
                raw_content: padBody('Deep university lecture on Husserl and Schutz lifeworld.', 'vid-a'),
                score: 0.94,
              },
              {
                title: 'Oxford Seminar on Ethics and Aesthetics',
                url: 'https://www.youtube.com/watch?v=ethics002',
                content: 'Philosophy colloquium examining moral and aesthetic evaluation.',
                raw_content: padBody('Philosophy colloquium examining moral and aesthetic evaluation.', 'vid-b'),
                score: 0.91,
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              title: smallpoxNo002.title,
              url: smallpoxNo002.url,
              content: smallpoxNo002.excerpt,
              raw_content: padBody(smallpoxNo002.excerpt, 'smallpox-dup'),
              score: 0.98,
            },
            {
              title: sepSchutz.title,
              url: sepSchutz.url,
              content: sepSchutz.excerpt,
              raw_content: padBody(sepSchutz.excerpt, 'sep-1'),
              score: 0.96,
            },
            {
              title: sepArt.title,
              url: sepArt.url,
              content: sepArt.excerpt,
              raw_content: padBody(sepArt.excerpt, 'sep-2'),
              score: 0.95,
            },
            {
              title: wipSupermarket.title,
              url: wipSupermarket.url,
              content: wipSupermarket.excerpt,
              raw_content: padBody(wipSupermarket.excerpt, 'wip-new'),
              score: 0.93,
            },
          ],
        }),
        { status: 200 }
      );
    },
  });
  assert.equal(tavilyFiltered.articles.length, 2, 'Should keep 1 SEP + 1 distinct WIP article (blocking smallpox dup & 2nd SEP)');
  assert.equal(tavilyFiltered.videos.length, 2, 'Video hosts (YouTube) must not be falsely capped by same-site article limit');
  assert.ok(tavilyFiltered.warnings.some((w) => w.includes('去重/限流已拦截')));

  // Research curator post-scoring dedup & same-source cap (even when called directly without Tavily pre-filter)
  const curatedDirect = curateResearchDeterministic({
    query: 'philosophy and public health',
    historicalItems: [smallpoxNo001],
    maxPerSource: 1,
    threshold: 8.8,
    reviewMinThreshold: 8.0,
    materials: [
      {
        kind: 'article',
        title: smallpoxNo002.title,
        url: smallpoxNo002.url,
        snippet: smallpoxNo002.excerpt,
        rawContent: padBody('Empirical archive paper and longitudinal benchmark mechanism of smallpox eradication and ring vaccination.', 'sm'),
        contentCharCount: 2400,
        source: 'worksinprogress.co',
        tavilyScore: 0.98,
      },
      {
        kind: 'article',
        title: 'Alfred Schutz Phenomenology Paradox and Methodology',
        url: 'https://plato.stanford.edu/entries/schutz',
        snippet: sepSchutz.excerpt,
        rawContent: padBody('Stanford primary source paper monograph on phenomenology paradox taxonomy methodology and empirical critique.', 'sep1'),
        contentCharCount: 2400,
        source: 'plato.stanford.edu',
        tavilyScore: 0.96,
      },
      {
        kind: 'article',
        title: 'Art and Ethical Value Epistemology Framework',
        url: 'https://plato.stanford.edu/entries/art-ethical-value',
        snippet: sepArt.excerpt,
        rawContent: padBody('Stanford archive paper on aesthetic critique paradox framework and primary source methodology.', 'sep2'),
        contentCharCount: 2400,
        source: 'plato.stanford.edu',
        tavilyScore: 0.92,
      },
    ],
  });
  const keptSep = [...curatedDirect.selectedMaterials, ...curatedDirect.reviewMaterials].filter(
    (m) => m.material.source === 'plato.stanford.edu'
  );
  assert.equal(keptSep.length, 1, 'Research curator must cap plato.stanford.edu to 1 article per batch');
  assert.ok(
    curatedDirect.dedupedMaterials.some((d) => d.material.url === smallpoxNo002.url),
    'Research curator must intercept cross-edition smallpox duplicate'
  );
  assert.ok(
    curatedDirect.dedupedMaterials.some((d) => d.reason.includes('same-source-cap:plato.stanford.edu')),
    'Research curator must log same-source-cap for 2nd SEP entry'
  );

  // End-to-end runResearchToDraft auto-fetches published /data/archive.json when historicalItems omitted
  const e2eDraft = await runResearchToDraft({
    query: 'smallpox eradication history',
    tavilyApiKey: 'tvly-mock',
    fetchImpl: async (url, init) => {
      if (String(url).includes('/data/archive.json')) {
        return new Response(JSON.stringify({ items: [smallpoxNo001] }), { status: 200 });
      }
      const body = JSON.parse(String(init?.body || '{}'));
      if (Array.isArray(body.include_domains)) {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              title: 'How the World Wiped Out Smallpox (Mirror)',
              url: 'https://worksinprogress.co/issue/how-the-world-wiped-out-smallpox/',
              content: smallpoxNo002.excerpt,
              raw_content: padBody(smallpoxNo002.excerpt, 'e2e-sm'),
              score: 0.97,
            },
          ],
        }),
        { status: 200 }
      );
    },
  });
  assert.equal(e2eDraft.search.articles.length, 0, 'runResearchToDraft must auto-check published /data/archive.json');
  ok('(P2) Cross-edition topic dedup & single-edition same-source cap verified across Tavily+Gemini and daily-curator Worker');

  // -------------------------------------------------------------------------
  // (5) 2026-12-08 Outage Regression: Gemini 404 model fallback, thought filtering,
  //     honest LLM outage telemetry, watchdog anti-double-cover + alert, & date override
  // -------------------------------------------------------------------------
  const workerWrangler = fs.readFileSync(
    path.join(ROOT, 'workers', 'daily-curator', 'wrangler.toml'),
    'utf8'
  );
  assert.ok(
    workerWrangler.includes(`LLM_MODEL = "${DEFAULT_GEMINI_MODEL}"`),
    `workers/daily-curator/wrangler.toml must configure active default LLM_MODEL = "${DEFAULT_GEMINI_MODEL}"`
  );

  // 5a. scoreArticlesBatch automatically falls back from deprecated gemini-2.5-flash (HTTP 404) -> gemini-3.5-flash-lite
  const fallbackQuote =
    'Empirical archival analysis (fallback-test) with primary source mechanism benchmarks, longitudinal cohort evidence, and structural framework trade-offs.';
  const fallbackCandidate = {
    url: 'https://indie-fallback-journal.org/2026/gemini-fallback-monograph',
    title: 'Longitudinal Calibration of Archival Telemetry Systems',
    author: 'E. Vance',
    sourceName: 'Indie Fallback Journal',
    domain: 'tech',
    tier: 'indie',
    publishedAt: '2026-12-08',
    text: padBody(fallbackQuote, 'fallback-test'),
    linkCount: 2,
  };
  const requestedModels = [];
  const fallbackBatchRes = await scoreArticlesBatch(
    [fallbackCandidate],
    { provider: 'gemini', apiKey: 'mock-gemini-key', model: 'gemini-2.5-flash' },
    {
      fetchImpl: async (url) => {
        const m = String(url).match(/\/models\/([^:]+):generateContent/);
        const modelName = m ? decodeURIComponent(m[1]) : 'unknown';
        requestedModels.push(modelName);
        if (modelName === 'gemini-2.5-flash') {
          return new Response(
            JSON.stringify({
              error: {
                code: 404,
                message: 'This model models/gemini-2.5-flash is no longer available to new users.',
              },
            }),
            { status: 404 }
          );
        }
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { thought: true, text: 'Internal reasoning step...' },
                    {
                      text: JSON.stringify([
                        {
                          index: 0,
                          domain: 'tech',
                          breakdown: {
                            originality: { score: 9.5, quote: fallbackQuote },
                            evidence: { score: 9.6, quote: fallbackQuote },
                            precision: { score: 9.4, quote: fallbackQuote },
                            interdisciplinary: { score: 9.2, quote: fallbackQuote },
                            longevity: { score: 9.5, quote: fallbackQuote },
                          },
                          curatorNote: '自动降级至活跃模型后的高分实证长文。',
                          excerpt: fallbackQuote,
                          satireScene: 'robot:prism:orbit',
                        },
                      ]),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      },
    }
  );
  assert.deepEqual(
    requestedModels,
    ['gemini-2.5-flash', DEFAULT_GEMINI_MODEL],
    'scoreArticlesBatch must automatically retry with active fallback model on Gemini 404'
  );
  assert.equal(fallbackBatchRes.errors.length, 0);
  assert.equal(fallbackBatchRes.scored.length, 1);
  assert.equal(fallbackBatchRes.scored[0].providerUsed, `gemini:${DEFAULT_GEMINI_MODEL}:batch`);

  // 5a-2. scoreArticlesBatch also falls back from gemini-3.5-flash-lite (HTTP 503 high demand) -> gemini-3.6-flash
  const spikeModels = [];
  const spikeBatchRes = await scoreArticlesBatch(
    [fallbackCandidate],
    { provider: 'gemini', apiKey: 'mock-gemini-key', model: 'gemini-3.5-flash-lite' },
    {
      fetchImpl: async (url) => {
        const m = String(url).match(/\/models\/([^:]+):generateContent/);
        const modelName = m ? decodeURIComponent(m[1]) : 'unknown';
        spikeModels.push(modelName);
        if (modelName === 'gemini-3.5-flash-lite') {
          return new Response(
            JSON.stringify({
              error: { code: 503, message: 'This model is currently experiencing high demand.', status: 'UNAVAILABLE' },
            }),
            { status: 503 }
          );
        }
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify([
                        {
                          index: 0,
                          domain: 'tech',
                          breakdown: {
                            originality: { score: 9.5, quote: fallbackQuote },
                            evidence: { score: 9.6, quote: fallbackQuote },
                            precision: { score: 9.4, quote: fallbackQuote },
                            interdisciplinary: { score: 9.2, quote: fallbackQuote },
                            longevity: { score: 9.5, quote: fallbackQuote },
                          },
                          curatorNote: '503 高峰期自动切至 3.6 Flash 完成评分。',
                          excerpt: fallbackQuote,
                          satireScene: 'robot:prism:orbit',
                        },
                      ]),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      },
    }
  );
  assert.deepEqual(spikeModels, ['gemini-3.5-flash-lite', 'gemini-3.6-flash']);
  assert.equal(spikeBatchRes.errors.length, 0);
  assert.equal(spikeBatchRes.scored.length, 1);
  assert.equal(spikeBatchRes.scored[0].providerUsed, 'gemini:gemini-3.6-flash:batch');

  // 5b. generateDailyHistoryRail also falls back on 404 and skips thought parts
  const railModels = [];
  const railPayload = {
    themeTitle: '星盘与档案',
    subtitle: '跨时代观测长卷',
    eras: Array.from({ length: 12 }, (_, idx) => ({
      id: `era-${String(idx + 1).padStart(2, '0')}`,
      year: idx === 11 ? 'NOW' : String(1000 + idx * 90),
      title: `纪元${idx + 1}`,
      description: '这是一段足够完整的历史长卷描述用于验证自动回退模型与思考片段过滤。',
      scene: 'philosopher:prism:clouds',
      alt: '钢笔水彩插画：观测者手持棱镜记录星图。',
      relatedDomain: 'science',
    })),
  };
  const railRes = await generateDailyHistoryRail({
    date: '2026-12-08',
    issueNumber: 'NO. 004',
    picks: issue003.picks.slice(0, 6),
    llm: { provider: 'gemini', apiKey: 'mock-gemini-key', model: 'gemini-2.5-flash' },
    allowLlm: true,
    fetchImpl: async (url) => {
      const m = String(url).match(/\/models\/([^:]+):generateContent/);
      const modelName = m ? decodeURIComponent(m[1]) : 'unknown';
      railModels.push(modelName);
      if (modelName === 'gemini-2.5-flash') {
        return new Response('model not found', { status: 404 });
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { thought: true, text: 'Drafting 12 eras...' },
                  { text: JSON.stringify(railPayload) },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    },
  });
  assert.deepEqual(railModels, ['gemini-2.5-flash', DEFAULT_GEMINI_MODEL]);
  assert.equal(railRes.generatedBy, `gemini:${DEFAULT_GEMINI_MODEL}`);
  assert.equal(railRes.themeTitle, '星盘与档案');

  // 5c. Watchdog never double-rotates an already-rotated cover and alerts when today's edition is still missing
  const outageKvMap = new Map();
  const outageKv = {
    async get(k) {
      return outageKvMap.has(k) ? outageKvMap.get(k) : null;
    },
    async put(k, v) {
      outageKvMap.set(k, v);
    },
    async delete(k) {
      outageKvMap.delete(k);
    },
    async list({ prefix = '' } = {}) {
      return {
        keys: Array.from(outageKvMap.keys())
          .filter((k) => k.startsWith(prefix))
          .map((name) => ({ name })),
      };
    },
  };
  const coverAlreadyRotatedIndex = {
    schemaVersion: '9.0',
    latestDate: '2026-12-07',
    latestCoverDate: '2026-12-08',
    latestEditionNumber: 'NO. 003',
    updatedAt: '2026-12-08T12:00:43.000Z',
    editions: ['2026-12-07', '2026-12-06', '2026-12-05'],
    totalPicks: issue003.picks.length,
    recentCoverIds: ['paris-texas'],
    lastCoverKind: 'film',
    historicalUrls: issue003.picks.map((p) => p.url),
    picks: issue003.picks,
  };
  const coverRotatedIdxB64 = Buffer.from(JSON.stringify(coverAlreadyRotatedIndex), 'utf8').toString('base64');
  let watchdogGhWrites = 0;
  let watchdogAlerts = 0;
  const outageRssBody = padBody(
    'Empirical archive manuscript dataset experiment ledger benchmark latency paradox counterintuitive hypothesis.',
    'outage'
  );
  const watchdogOutageRecord = await executeWatchdogCheck(
    {
      COMMUNITY_KV: outageKv,
      GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
      GITHUB_BRANCH: 'main',
      GITHUB_TOKEN: 'ghp_mock_token',
      LLM_PROVIDER: 'gemini',
      LLM_API_KEY: 'mock-bad-key',
      LLM_MODEL: 'gemini-3.5-flash-lite',
      SHARD_COUNT: '12',
      MAX_HTML_FETCHES: '0',
      MAX_SUBREQUESTS_PER_CYCLE: '30',
    },
    {
      nowMs: Date.parse('2026-12-08T12:15:00Z'), // 20:15 CST
      fetchImpl: async (url, init) => {
        const u = String(url);
        const method = (init?.method || 'GET').toUpperCase();
        if (u.includes('api.github.com')) {
          if (method !== 'GET') watchdogGhWrites += 1;
          if (u.includes('/contents/src/data/picks/latest-index.json')) {
            return new Response(JSON.stringify({ content: coverRotatedIdxB64, encoding: 'base64' }), { status: 200 });
          }
          return new Response('{}', { status: 404 });
        }
        if (u.includes('generativelanguage.googleapis.com')) {
          return new Response('service unavailable', { status: 503 });
        }
        if (u.includes('formsubmit.co') || u.includes('api.resend.com')) {
          watchdogAlerts += 1;
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(
          `<?xml version="1.0"?><rss version="2.0"><channel><title>Outage Feed</title><item><title>Empirical Monograph on Distributed Telemetry</title><link>https://outage-feed.example.org/monograph-2026</link><pubDate>Tue, 08 Dec 2026 08:00:00 GMT</pubDate><description>${outageRssBody}</description></item></channel></rss>`,
          { status: 200 }
        );
      },
    }
  );
  assert.equal(watchdogGhWrites, 0, 'Watchdog must NOT force a duplicate cover commit when cover already rotated today');
  assert.equal(watchdogOutageRecord.ok, false, 'Watchdog must report ok=false when fallback fails to publish edition');
  assert.equal(watchdogOutageRecord.committed, false);
  assert.equal(watchdogOutageRecord.reason, 'watchdog-fallback-no-commit');
  assert.equal(watchdogAlerts, 1, 'Watchdog must trigger alert email when 20:15 fallback publishes no edition');
  assert.ok(outageKvMap.has(CURATOR_ALERT_KEY), 'Watchdog must persist curator:last-alert in KV');

  // 5d. Post-20:00 CST manual backfill date override targets the requested editionDate in stage mode
  const backfillStage = await executeStageCuration(
    {
      COMMUNITY_KV: outageKv,
      LLM_PROVIDER: 'heuristic',
      SHARD_COUNT: '12',
      MAX_HTML_FETCHES: '0',
      MAX_SUBREQUESTS_PER_CYCLE: '30',
    },
    {
      overrideShardIndex: 0,
      overrideEditionDate: '2026-12-08',
      nowMs: Date.parse('2026-12-08T13:30:00Z'), // 21:30 CST (normally stages 2026-12-09!)
      fetchImpl: async () => new Response('<rss version="2.0"><channel></channel></rss>', { status: 200 }),
    }
  );
  assert.equal(backfillStage.editionDate, '2026-12-08', 'overrideEditionDate must pin stage target to 2026-12-08 even after 20:00 CST');
  assert.ok(outageKvMap.has(getStagingKvKey('2026-12-08')), 'Backfill stage must write to curator:staging:2026-12-08');
  ok('(2026-12-08 regression) Gemini 404 auto-fallback, thought filtering, watchdog anti-double-cover/alert & backfill date override verified');

  console.log(`\nAll ${passed} curation pipeline & data fix tests passed!`);
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
