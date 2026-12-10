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

import { buildScoreBars, buildScoreProfileTag, formatCardSummary, rankScoreBarsDesc } from '../src/lib/score-profile.ts';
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
  DAILY_MAX_PICKS,
  executePublishCuration,
  executeStageCuration,
  executeWatchdogCheck,
  getStagingKvKey,
  mergeStagingCandidates,
  MURAL_STATE_KV_KEY,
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
  const issue004 = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'picks', '2026-12-08.json'), 'utf8'));
  const allIssues = [issue001, issue002, issue003, issue004];

  // -------------------------------------------------------------------------
  // (1) P0 Strength tag strictly picks descending top-2 dimensions
  // -------------------------------------------------------------------------
  const wipSupermarketFixture = {
    id: '2026-12-07-07-worksinprogress-news',
    title: 'The invention of the supermarket',
    author: 'Works in Progress',
    sourceName: 'Works in Progress',
    sourceDomain: 'worksinprogress.news',
    tier: 'mainstream',
    url: 'https://www.worksinprogress.news/p/the-invention-of-the-supermarket',
    publishedAt: '2026-12-05',
    domain: 'history',
    score: 9.25,
    breakdown: { originality: 9.5, evidence: 9.2, precision: 9.6, interdisciplinary: 9.1, longevity: 8.6 },
    curatorNote: '梳理现代自助超市如何重塑零售供应链与消费者日常习惯。',
    excerpt: 'Supermarkets transformed food distribution by pairing self-service shelving with high-turnover logistics.',
    readingMinutes: 14,
  };
  const wipTag = buildScoreProfileTag(wipSupermarketFixture.breakdown, wipSupermarketFixture.score, false);
  assert.equal(wipTag.text, '强项：精确 9.6 · 原创 9.5', 'Must pick top-2 true dimensions (精确 9.6, 原创 9.5), never 耐久 8.6 or legacy 写作/时效');

  const sciDailyTag = buildScoreProfileTag(
    { originality: 8.6, evidence: 9.5, precision: 9.0, interdisciplinary: 9.6, longevity: 9.1 },
    9.16,
    false
  );
  assert.equal(sciDailyTag.text, '强项：跨界 9.6 · 证据 9.5', 'Must pick top-2 true dimensions (跨界 9.6, 证据 9.5), never legacy 可读/深度');

  // Verify NO.005 (2026-12-09) exact 5 today cards & smallpox archive card use true dimension names
  const issue005 = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'picks', '2026-12-09.json'), 'utf8'));
  const expectedNo005Tags = [
    ['Age of Invention: Salt Syndicate, Part I', '强项：证据 9.7 · 耐久 9.6'],
    ['Michael Taylor on Combined Arms Operations, a Transhistorical Primer', '强项：证据 9.6 · 原创 9.5'],
    ['Trying to Cure My Cystic Fibrosis', '强项：证据 9.5 · 耐久 9.5'],
    ['Confiscating property is back', '强项：耐久 9.5 · 原创 9.4'],
    ['BQP lives another day!', '强项：精确 9.5 · 原创 9.4'],
  ];
  for (const [title, expTag] of expectedNo005Tags) {
    const p = issue005.picks.find((x) => x.title === title);
    assert.ok(p, `NO.005 pick missing: ${title}`);
    const tag = buildScoreProfileTag(p.breakdown, p.score, isClassicPickForDate(p.publishedAt, issue005.date));
    assert.equal(tag.text, expTag, `NO.005 strength tag mismatch for "${title}"`);
  }
  const smallpox001Tag = buildScoreProfileTag(
    issue001.picks.find((p) => p.title.includes('smallpox')).breakdown,
    9.62,
    false
  );
  assert.equal(smallpox001Tag.text, '全维神作 · 证据 9.9', 'Smallpox must display 证据 9.9, never 深度 9.9');

  // Verify formatCardSummary never clips inside unclosed parentheses and terminates cleanly
  const cfPick = issue005.picks.find((x) => x.title === 'Trying to Cure My Cystic Fibrosis');
  const cfSummary = formatCardSummary(cfPick.curatorNote);
  assert.ok(/[。！？…]$/.test(cfSummary), `Summary must end cleanly at sentence/ellipsis: "${cfSummary}"`);
  assert.equal((cfSummary.match(/（/g) || []).length, (cfSummary.match(/）/g) || []).length, 'Summary must never leave unclosed Chinese parens');
  const longSingleSentence = '这是一段超过一百二十个字符且中间包含未闭合括号（汗液盐分、胰管堵塞、粘液纤毛清除机制失效以及各种复杂的跨膜通道调节障碍）的长单句用于验证截断器绝对不会断在括号内部或半个英文单词中间并且必须统一以省略号收尾';
  const clippedSingle = formatCardSummary(longSingleSentence, 70);
  assert.ok(clippedSingle.endsWith('…'), `Truncated single sentence must end with …: "${clippedSingle}"`);
  assert.equal((clippedSingle.match(/（/g) || []).length, (clippedSingle.match(/）/g) || []).length, 'Truncated summary must never split inside parentheses');

  // Exhaustive check across all 25 picks in NO.001..NO.005 (5 per edition)
  let checkedStrengthTags = 0;
  let totalAuditedPicks = 0;
  for (const issue of [...allIssues, issue005]) {
    assert.equal(issue.picks.length, 5, `${issue.issueNumber} must contain exactly 5 picks`);
    for (const pick of issue.picks) {
      totalAuditedPicks += 1;
      const isClassic = isClassicPickForDate(pick.publishedAt, issue.date);
      const bars = buildScoreBars(pick.breakdown, pick.score);
      assert.deepEqual(
        bars.map((b) => b.label),
        ['原创', '证据', '精确', '跨界', '耐久'],
        `Dimension labels must strictly be the 5 true names for ${pick.id}`
      );
      const ranked = rankScoreBarsDesc(bars);
      const tag = buildScoreProfileTag(pick.breakdown, pick.score, isClassic);
      assert.ok(!/深度|时效|写作|可读/.test(tag.text), `Legacy wrong dimension vocabulary leaked in ${pick.id}: "${tag.text}"`);
      if (tag.text.startsWith('强项：')) {
        checkedStrengthTags += 1;
        const expected = `强项：${ranked[0].shortLabel} ${ranked[0].value.toFixed(1)} · ${ranked[1].shortLabel} ${ranked[1].value.toFixed(1)}`;
        assert.equal(tag.text, expected, `Strength tag mismatch for ${pick.id}`);
        assert.ok(ranked[0].value >= ranked[1].value, `Top-1 must be >= Top-2 for ${pick.id}`);
        assert.ok(ranked[1].value >= ranked[2].value, `Top-2 must be >= Top-3 for ${pick.id}`);
      }
    }
  }
  assert.equal(totalAuditedPicks, 25, 'Should audit all 25 condensed picks across 5 editions');
  assert.ok(checkedStrengthTags >= 12, `Expected >=12 strength tags audited, got ${checkedStrengthTags}`);

  // Verify BaseLayout.astro client-side archive renderer uses descending top-2 & true dimension names too
  const baseLayoutSrc = fs.readFileSync(path.join(ROOT, 'src', 'layouts', 'BaseLayout.astro'), 'utf8');
  assert.ok(
    baseLayoutSrc.includes('secondStrongest') &&
      !baseLayoutSrc.includes("l: '深度'") &&
      !baseLayoutSrc.includes("l: '时效'") &&
      !baseLayoutSrc.includes("l: '写作'") &&
      !baseLayoutSrc.includes("l: '可读性'"),
    'BaseLayout.astro client buildProfileTag/bars must use true 5D names and secondStrongest'
  );
  ok(`(P0) Strength tag top-2 descending logic verified across all ${totalAuditedPicks} picks (${checkedStrengthTags} strength tags) & client JS`);

  // -------------------------------------------------------------------------
  // (2) P0 Dynamic single-source-of-truth edition intro counts
  // -------------------------------------------------------------------------
  const stats001 = computeIssueStats(issue001.picks, issue001.date, totalSources);
  assert.deepEqual(
    { total: stats001.totalPicks, fresh: stats001.freshCount, classic: stats001.classicCount, sources: stats001.totalSources },
    { total: 5, fresh: 5, classic: 0, sources: 159 }
  );
  const stats002 = computeIssueStats(issue002.picks, issue002.date, totalSources);
  assert.deepEqual(
    { total: stats002.totalPicks, fresh: stats002.freshCount, classic: stats002.classicCount, sources: stats002.totalSources },
    { total: 5, fresh: 5, classic: 0, sources: 159 }
  );
  const stats003 = computeIssueStats(issue003.picks, issue003.date, totalSources);
  assert.deepEqual(
    { total: stats003.totalPicks, fresh: stats003.freshCount, classic: stats003.classicCount, sources: stats003.totalSources },
    { total: 5, fresh: 5, classic: 0, sources: 159 }
  );
  const stats004 = computeIssueStats(issue004.picks, issue004.date, totalSources);
  assert.deepEqual(
    { total: stats004.totalPicks, fresh: stats004.freshCount, classic: stats004.classicCount, sources: stats004.totalSources },
    { total: 5, fresh: 3, classic: 2, sources: 159 }
  );

  for (const issue of allIssues) {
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
  assert.ok(!issue002.editorialIntro.includes('23 篇'), 'NO.002 must not mention stale 23 picks');
  assert.ok(issue002.editorialIntro.includes('159 个信源'), 'NO.002 must display 159 sources');
  assert.ok(issue002.editorialIntro.includes('新篇 5 篇 · 经典重读 0 篇'), 'NO.002 must display 5 fresh + 0 classic');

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
    assert.ok(html002.includes('新篇 5 篇 · 经典重读 0 篇'), 'Built NO.002 page must render 5 fresh + 0 classic');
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
  const sepArt = {
    id: '2026-12-07-08-plato-stanford-edu',
    title: 'Art and Ethical Value',
    author: 'Alessandro Giovannelli',
    sourceName: 'Stanford Encyclopedia of Philosophy',
    sourceDomain: 'plato.stanford.edu',
    tier: 'mainstream',
    url: 'https://plato.stanford.edu/entries/art-ethical-value',
    publishedAt: '2026-12-06',
    domain: 'art-music',
    score: 9.29,
    breakdown: { originality: 9.2, evidence: 9.4, precision: 9.5, interdisciplinary: 9.1, longevity: 9.2 },
    curatorNote: '斯坦福哲学百科梳理艺术审美价值与伦理评价之间的当代哲学生成脉络。',
    excerpt: 'Whether ethical flaws in artworks affect their aesthetic value has long divided autonomists and moralists.',
    readingMinutes: 18,
  };
  const wipSupermarket = wipSupermarketFixture;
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

  // 4b-cap. Daily publish merger enforces DAILY_MAX_PICKS = 5 by score descending
  assert.equal(DAILY_MAX_PICKS, 5, 'DAILY_MAX_PICKS must be tightened to 5 picks/day');
  const distinctTopics = [
    { domain: 'science', title: 'Paleoclimatology of Holocene Monsoon Cycles', excerpt: 'Speleothem isotope records reveal abrupt rainfall shifts across ancient agrarian valleys.' },
    { domain: 'history', title: 'Venetian Arsenal Timber Logistics and Naval Arsenals', excerpt: 'Archival shipyard ledgers trace oak forest management for Renaissance Mediterranean galleys.' },
    { domain: 'consciousness', title: 'Husserlian Intersubjectivity and Embodied Perception', excerpt: 'Phenomenological analysis of mutual attunement and shared perceptual horizons.' },
    { domain: 'tech', title: 'Cryogenic Photonic Interconnects for Wafer-Scale Compute', excerpt: 'Silicon nitride waveguides cut optical switching latency under superconducting cooling.' },
    { domain: 'finance', title: 'Sovereign Debt Restructuring Clauses in Nineteenth-Century London', excerpt: 'Bondholder committees negotiated fiscal covenants long before modern multilateral treaties.' },
    { domain: 'film', title: 'Three-Strip Technicolor Dye Transfer Restoration Craft', excerpt: 'Laboratory registration techniques preserve archival silver-separation nitrate matrices.' },
    { domain: 'politics', title: 'Municipal Water Commons and Alpine Irrigation Charters', excerpt: 'Centuries-old valley bylaws govern seasonal meltwater allocation through peer arbitration.' },
    { domain: 'psychology', title: 'Auditory Memory Consolidation During Slow-Wave Sleep', excerpt: 'Acoustic cueing experiments isolate hippocampal replay windows during deep slumber.' },
  ];
  const eightDistinctIncoming = distinctTopics.map((item, idx) => ({
    id: `2026-12-09-cap-${idx + 1}`,
    title: item.title,
    author: `Author ${idx + 1}`,
    sourceName: `Distinct Journal ${idx + 1}`,
    sourceDomain: `distinct-journal-${idx + 1}.example.org`,
    tier: idx % 2 === 0 ? 'mainstream' : 'indie',
    url: `https://distinct-journal-${idx + 1}.example.org/essay-${idx + 1}`,
    publishedAt: '2026-12-09',
    domain: item.domain,
    score: Number((9.85 - idx * 0.05).toFixed(2)),
    breakdown: { originality: 9.5, evidence: 9.5, precision: 9.5, interdisciplinary: 9.4, longevity: 9.5 },
    curatorNote: `独立专题测试文章 ${idx + 1}：${item.title}。`,
    excerpt: item.excerpt,
    readingMinutes: 10,
  }));
  const cappedPublishMerge = mergeStoredPicksIntoLibrary({
    existingPicks: [],
    incomingPicks: eightDistinctIncoming,
    threshold: 9.2,
  });
  assert.equal(cappedPublishMerge.added.length, 5, 'mergeStoredPicksIntoLibrary must default-cap daily publish to 5 picks');
  assert.deepEqual(
    cappedPublishMerge.added.map((p) => p.score),
    [9.85, 9.8, 9.75, 9.7, 9.65],
    'Daily publish 5-pick cap must retain strictly the top-5 highest scores'
  );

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

  // 5e. Default 20:00 publish disables Workers AI artwork, preserves public/daily/* & KV mural-state,
  // and keeps existing mural-state.json paths on historyRail without hardcoding legacy /mural/era-XX.webp
  const noArtKvMap = new Map();
  let noArtMuralKvWrites = 0;
  noArtKvMap.set(MURAL_STATE_KV_KEY, '{"sentinel":"unchanged"}');
  noArtKvMap.set(
    getStagingKvKey('2026-12-13'),
    JSON.stringify({
      editionDate: '2026-12-13',
      updatedAt: '2026-12-13T10:00:00.000Z',
      shardsScanned: [0, 1, 2],
      totalScannedSources: 40,
      totalEvaluatedCandidates: 20,
      candidates: [
        {
          id: '2026-12-13-p1-noart',
          title: 'Phenomenology of Quiet Attention and Inner Time Consciousness',
          author: 'Author 1',
          sourceName: 'Journal 1',
          sourceDomain: 'noart-journal-1.example.org',
          tier: 'indie',
          url: 'https://noart-journal-1.example.org/2026/attention-phenomenology',
          publishedAt: '2026-12-13',
          domain: 'consciousness',
          score: 9.65,
          breakdown: { originality: 9.5, evidence: 9.6, precision: 9.5, interdisciplinary: 9.2, longevity: 9.4 },
          curatorNote: '从内时间意识现象学视角辨析静默觉察的认知边界。',
          excerpt: 'Phenomenological analysis of inner temporal horizons and meditative attention.',
          satireScene: 'philosopher:hourglass:clouds',
          readingMinutes: 14,
        },
        {
          id: '2026-12-13-p2-noart',
          title: 'Hanseatic Salt Ledgers and Baltic Maritime Credit Networks',
          author: 'Author 2',
          sourceName: 'Journal 2',
          sourceDomain: 'noart-journal-2.example.org',
          tier: 'mainstream',
          url: 'https://noart-journal-2.example.org/2026/hanseatic-salt-ledgers',
          publishedAt: '2026-12-13',
          domain: 'history',
          score: 9.6,
          breakdown: { originality: 9.5, evidence: 9.6, precision: 9.5, interdisciplinary: 9.2, longevity: 9.4 },
          curatorNote: '依据吕贝克商贸账册重绘中世纪波罗的海食盐信用网络。',
          excerpt: 'Archival reconstruction of medieval Baltic shipping credit and guild contracts.',
          satireScene: 'captain:clipper:birds',
          readingMinutes: 18,
        },
        {
          id: '2026-12-13-p3-noart',
          title: 'Cryogenic Superconducting Cavities for Axion Dark Matter Searches',
          author: 'Author 3',
          sourceName: 'Journal 3',
          sourceDomain: 'noart-journal-3.example.org',
          tier: 'indie',
          url: 'https://noart-journal-3.example.org/2026/cryogenic-axion-cavities',
          publishedAt: '2026-12-13',
          domain: 'science',
          score: 9.55,
          breakdown: { originality: 9.5, evidence: 9.6, precision: 9.5, interdisciplinary: 9.2, longevity: 9.4 },
          curatorNote: '解析极低温超导谐振腔在轴子暗物质精密探测中的实验突破。',
          excerpt: 'Quantum-limited microwave cavity resonators probing ultralight axion fields.',
          satireScene: 'physicist:telescope:orbit',
          readingMinutes: 16,
        },
        {
          id: '2026-12-13-p4-noart',
          title: 'Swiss Cantonal Referenda and Municipal Infrastructure Audits',
          author: 'Author 4',
          sourceName: 'Journal 4',
          sourceDomain: 'noart-journal-4.example.org',
          tier: 'mainstream',
          url: 'https://noart-journal-4.example.org/2026/swiss-cantonal-audits',
          publishedAt: '2026-12-13',
          domain: 'politics',
          score: 9.5,
          breakdown: { originality: 9.5, evidence: 9.6, precision: 9.5, interdisciplinary: 9.2, longevity: 9.4 },
          curatorNote: '考察瑞士州级公投预算审计如何约束公共工程成本膨胀。',
          excerpt: 'Comparative fiscal study of municipal direct ballots and public works oversight.',
          satireScene: 'bureaucrat:scales:curtain',
          readingMinutes: 15,
        },
        {
          id: '2026-12-13-p5-noart',
          title: 'Silicon Nitride Photonic Switches in Cryogenic Data Links',
          author: 'Author 5',
          sourceName: 'Journal 5',
          sourceDomain: 'noart-journal-5.example.org',
          tier: 'indie',
          url: 'https://noart-journal-5.example.org/2026/photonic-cryogenic-switches',
          publishedAt: '2026-12-13',
          domain: 'tech',
          score: 9.45,
          breakdown: { originality: 9.5, evidence: 9.6, precision: 9.5, interdisciplinary: 9.2, longevity: 9.4 },
          curatorNote: '评测氮化硅片上光子互连在超导低温机柜中的低功耗表现。',
          excerpt: 'Integrated optical waveguides enabling picosecond cryogenic interconnect switching.',
          satireScene: 'robot:gramophone:bubbles',
          readingMinutes: 13,
        },
      ],
    })
  );
  const noArtKv = {
    async get(k) { return noArtKvMap.has(k) ? noArtKvMap.get(k) : null; },
    async put(k, v) {
      if (k === MURAL_STATE_KV_KEY) noArtMuralKvWrites += 1;
      noArtKvMap.set(k, v);
    },
    async delete(k) { noArtKvMap.delete(k); },
    async list({ prefix = '' } = {}) {
      return { keys: Array.from(noArtKvMap.keys()).filter((k) => k.startsWith(prefix)).map((name) => ({ name })) };
    },
  };
  const existingMuralB64 = Buffer.from(
    JSON.stringify({
      updatedAt: '2026-12-08',
      issueDate: '2026-12-07',
      lastRotatedPanel: 1,
      nextRotatePanel: 2,
      nowPanel: 12,
      panels: {
        '1': { src: '/daily/2026-12-07/mural-panel-01.png', updatedAt: '2026-12-08', seed: 20260001, caption: '3000 BC · 青金石与光学之蓝' },
        '12': { src: '/daily/2026-12-07/mural-panel-12-now.png', updatedAt: '2026-12-08', seed: 20261208, caption: 'NOW · 无聊彼岸、公域与图书馆' },
      },
    }),
    'utf8'
  ).toString('base64');
  let noArtAiInvocations = 0;
  let noArtTreeEntries = [];
  const noArtBlobs = [];
  const noArtPublish = await executePublishCuration(
    {
      AI: {
        async run() {
          noArtAiInvocations += 1;
          return { image: '' };
        },
      },
      COMMUNITY_KV: noArtKv,
      GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
      GITHUB_BRANCH: 'main',
      GITHUB_TOKEN: 'ghp_mock_token',
      CURATOR_MODE: 'direct',
      LLM_PROVIDER: 'heuristic',
      SHARD_COUNT: '12',
      MAX_HTML_FETCHES: '0',
      MAX_PUBLISH_SUBREQUESTS: '44',
      SCORE_THRESHOLD: '9.2',
    },
    {
      overrideShardIndex: 4,
      nowMs: Date.parse('2026-12-13T12:00:00Z'), // 20:00 CST
      fetchImpl: async (url, init) => {
        const u = String(url);
        const method = (init?.method || 'GET').toUpperCase();
        if (u.includes('api.github.com')) {
          if (u.includes('/contents/src/data/picks/latest-index.json')) {
            return new Response(JSON.stringify({ content: coverRotatedIdxB64, encoding: 'base64' }), { status: 200 });
          }
          if (u.includes('/contents/public/daily/mural-state.json')) {
            return new Response(JSON.stringify({ content: existingMuralB64, encoding: 'base64' }), { status: 200 });
          }
          if (u.includes('/git/ref/heads/main') && method === 'GET') {
            return new Response(JSON.stringify({ object: { sha: 'base-sha-noart' } }), { status: 200 });
          }
          if (u.includes('/git/commits/base-sha-noart') && method === 'GET') {
            return new Response(JSON.stringify({ tree: { sha: 'base-tree-noart' } }), { status: 200 });
          }
          if (u.includes('/git/blobs') && method === 'POST') {
            const payload = JSON.parse(String(init?.body || '{}'));
            const sha = `blob-noart-${noArtBlobs.length + 1}`;
            noArtBlobs.push({ sha, content: payload.content });
            return new Response(JSON.stringify({ sha }), { status: 201 });
          }
          if (u.includes('/git/trees') && method === 'POST') {
            const payload = JSON.parse(String(init?.body || '{}'));
            noArtTreeEntries = payload.tree || [];
            return new Response(JSON.stringify({ sha: 'new-tree-noart' }), { status: 201 });
          }
          if (u.includes('/git/commits') && method === 'POST') {
            return new Response(JSON.stringify({ sha: 'new-commit-noart', html_url: 'https://github.com/test/commit/noart' }), { status: 201 });
          }
          if (u.includes('/git/refs/heads/main') && method === 'PATCH') {
            return new Response(JSON.stringify({ object: { sha: 'new-commit-noart' } }), { status: 200 });
          }
          return new Response('{}', { status: 404 });
        }
        return new Response('<rss version="2.0"><channel></channel></rss>', { status: 200 });
      },
    }
  );
  assert.equal(noArtPublish.ok, true);
  assert.equal(noArtPublish.committed, true);
  assert.equal(noArtPublish.reason, 'daily-edition-published');
  assert.equal(noArtAiInvocations, 0, 'Omitted ENABLE_WORKERS_AI_ARTWORK must default to OFF and never call Workers AI');
  assert.equal(noArtMuralKvWrites, 0, 'Default publish must never write KV curator:mural-state');
  const noArtPaths = new Set(noArtTreeEntries.map((e) => e.path));
  assert.ok(noArtPaths.has('src/data/picks/2026-12-13.json'));
  assert.ok(noArtPaths.has('src/data/picks/latest-index.json'));
  assert.ok(!noArtPaths.has('public/daily/latest.json'));
  assert.ok(!noArtPaths.has('public/daily/mural-state.json'));
  assert.ok(!Array.from(noArtPaths).some((p) => p.startsWith('public/daily/')));
  const noArtIssueEntry = noArtTreeEntries.find((e) => e.path === 'src/data/picks/2026-12-13.json');
  const noArtIssueJson = JSON.parse(noArtBlobs.find((b) => b.sha === noArtIssueEntry?.sha).content);
  assert.equal(noArtIssueJson.picks.length, 5);
  assert.equal(noArtIssueJson.historyRail.eras[0].imageUrl, '/daily/2026-12-07/mural-panel-01.png');
  assert.equal(noArtIssueJson.historyRail.eras[11].imageUrl, '/daily/2026-12-07/mural-panel-12-now.png');
  assert.equal(noArtIssueJson.historyRail.eras[1].imageUrl, undefined);
  assert.equal(noArtIssueJson.historyRail.panels[1].imageUrl, '/data/mural-panel-02.svg');

  ok('(2026-12-08 regression) Gemini 404 auto-fallback, thought filtering, watchdog anti-double-cover/alert, backfill date override & default-off Workers AI artwork verified');

  console.log(`\nAll ${passed} curation pipeline & data fix tests passed!`);
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
