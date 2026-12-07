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
import { mergeStagingCandidates } from '../workers/daily-curator/src/index.ts';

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

  console.log(`\nAll ${passed} curation pipeline & data fix tests passed!`);
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
