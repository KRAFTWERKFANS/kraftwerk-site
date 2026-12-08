#!/usr/bin/env node
/**
 * Unit & E2E tests for daily Moebius artwork generation, history mural rotation state machine,
 * Cloudflare Workers AI (@cf/black-forest-labs/flux-2-dev) fault tolerance, and static data contracts.
 *
 * Covers:
 *  (1) Prompt builders: Hero (top-scored pick theme), top-8 picks (absurdist single-subject Moebius),
 *      and History Mural panels (Panel 12 NOW seed=YYYYMMDD + rotating Panel 1..11 seed=20260000+panel)
 *  (2) History mural rotation state machine: cold start, 12-day full cycle rollover (1..11 -> 1),
 *      same-day idempotency, corrupted state recovery, and non-advancing pointer on panel failure
 *  (3) Workers AI payload formatting (FLUX.2 multipart FormData + classic JSON fallback) & response
 *      base64 normalization (`{ image }`, `Uint8Array`, `ReadableStream`, data URL)
 *  (4) Quota & error tolerance: unbound AI, single-image timeout, HTTP 429 quota short-circuit,
 *      tight subrequest budget cap — never blocks daily publish or emits dangling 404 URLs
 *  (5) Full 20:00 CST `executePublishCuration` E2E mock verifying atomic GitHub Tree API commit of:
 *      - `public/daily/<issueDate>/hero.png`
 *      - `public/daily/<issueDate>/pick-<slug>.png` (8 featured picks)
 *      - `public/daily/<issueDate>/mural-panel-12.png` & rotated `mural-panel-01..11.png`
 *      - `public/daily/mural-state.json`
 *      - `public/daily/latest.json`
 *      - `src/data/picks/<issueDate>.json` (`heroImage`, `picks[].illustrationUrl/Alt`, `historyRail.panels[i].imageUrl`)
 *      - Daytime `executeStageCuration` never invokes Workers AI
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  applyArtworkToEditionData,
  buildHeroArtworkPrompt,
  buildHistoryRailPanels,
  buildMuralPanelPrompt,
  buildPickArtworkPrompt,
  buildWorkersAiImageInputs,
  computeNowPanelSeed,
  computeRotatedPanelSeed,
  DEFAULT_WORKERS_AI_IMAGE_MODEL,
  extractImageBase64,
  finalizeMuralState,
  generateDailyMoebiusArtwork,
  isQuotaOrRateLimitError,
  planMuralRotation,
  slugifyPickId,
} from '../workers/daily-curator/src/artwork.ts';
import { buildFallbackHistoryRail } from '../workers/daily-curator/src/edition.ts';
import {
  executePublishCuration,
  executeStageCuration,
  getStagingKvKey,
  MURAL_STATE_KV_KEY,
} from '../workers/daily-curator/src/index.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// Valid 1x1 transparent PNG base64 fixture
const MOCK_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const MOCK_PNG_BYTES = Uint8Array.from(Buffer.from(MOCK_PNG_BASE64, 'base64'));

let passed = 0;
function ok(label) {
  passed += 1;
  console.log(`  [PASS] ${label}`);
}

const DISTINCT_FIXTURE_TOPICS = [
  {
    domain: 'consciousness',
    slug: 'phenomenology-quiet-attention',
    title: 'Phenomenology of Quiet Attention and Temporal Presence',
    excerpt: 'An exploration of meditative perception, boredom, and inner clarity across classic philosophy.',
    curatorNote: '从意识现象学与专注体验出发，细读日常觉察如何穿越浅层刺激。',
    satireScene: 'philosopher:hourglass:clouds',
  },
  {
    domain: 'politics',
    slug: 'municipal-water-charters',
    title: 'Municipal Water Charters and Sovereign Civic Accountability',
    excerpt: 'Archival investigation of regional utility governance, open ledgers, and democratic oversight.',
    curatorNote: '梳理公共水务特许经营与市政预算透明度改革的制度档案。',
    satireScene: 'bureaucrat:scales:curtain',
  },
  {
    domain: 'history',
    slug: 'maritime-chronometers-longitude',
    title: 'Maritime Chronometers and Eighteenth Century Longitude Voyages',
    excerpt: 'How clockmakers solved oceanic navigation through marine escapements and astronomical tables.',
    curatorNote: '重访十八世纪航海钟工艺革命与大洋经度测定的百年攻关史。',
    satireScene: 'captain:clipper:birds',
  },
  {
    domain: 'finance',
    slug: 'venetian-double-entry-ledgers',
    title: 'Double-Entry Venetian Ledgers and Merchant Credit Networks',
    excerpt: 'Historical reconstruction of Mediterranean clearing houses, bills of exchange, and sovereign debt.',
    curatorNote: '追踪威尼斯复式记账法如何重塑跨地中海商业票据与清算信用。',
    satireScene: 'banker:scales:clockwork',
  },
  {
    domain: 'tech',
    slug: 'cryogenic-radio-amplifiers',
    title: 'Cryogenic Vacuum Amplifiers and Low-Noise Radio Telescopes',
    excerpt: 'Engineering blueprint of superconducting receiver arrays operating near absolute zero.',
    curatorNote: '解析深空射电望远镜极低温低噪声放大器的硬件物理极限。',
    satireScene: 'robot:gramophone:bubbles',
  },
  {
    domain: 'science',
    slug: 'abyssal-hydrothermal-ecology',
    title: 'Deep Ocean Hydrothermal Vents and Chemosynthetic Ecology',
    excerpt: 'Field report on abyssal sulfur ecosystems thriving along tectonic ridge chimneys.',
    curatorNote: '记录深海热液喷口化能合成群落与极端生物地球化学循环。',
    satireScene: 'physicist:telescope:orbit',
  },
  {
    domain: 'psychology',
    slug: 'spatial-memory-palaces-grid',
    title: 'Spatial Memory Palaces and Wayfinding Cognitive Maps',
    excerpt: 'Experimental neuroscience of hippocampal grid cells and architectural mnemonic traditions.',
    curatorNote: '连接海马体网格细胞实验与古典空间记忆宫殿的认知地图机制。',
    satireScene: 'detective:labyrinth:rain-umbrella',
  },
  {
    domain: 'art-music',
    slug: 'microtonal-cathedral-pipe-organs',
    title: 'Microtonal Pipe Organs and Just Intonation Acoustic Geometry',
    excerpt: 'Acoustical study of Renaissance cathedral tuning systems and harmonic overtone architecture.',
    curatorNote: '考察文艺复兴管风琴纯律调音体系与大教堂泛音列声学几何。',
    satireScene: 'musician:gramophone:stars',
  },
  {
    domain: 'film',
    slug: 'glass-matte-silent-cinema',
    title: 'Hand-Painted Glass Matte Shots in Silent Expressionist Cinema',
    excerpt: 'Craft analysis of early optical compositing, miniature cityscapes, and tungsten stage lighting.',
    curatorNote: '还原默片表现主义时期手工玻璃绘景与实景微缩光学合成技艺。',
    satireScene: 'director:miniature:spotlight',
  },
];

function makePick(idx, overrides = {}) {
  const fixture = DISTINCT_FIXTURE_TOPICS[idx % DISTINCT_FIXTURE_TOPICS.length];
  const domain = overrides.domain || fixture.domain;
  const score = overrides.score ?? Number((9.75 - idx * 0.04).toFixed(2));
  return {
    id: overrides.id || `2026-12-08-c${idx + 1}-${fixture.slug}`,
    title: overrides.title || fixture.title,
    author: `Author ${idx + 1}`,
    sourceName: `Journal ${idx + 1}`,
    sourceDomain: `journal-${fixture.slug.split('-')[0]}.org`,
    tier: idx % 2 === 0 ? 'indie' : 'mainstream',
    url: `https://journal-${fixture.slug.split('-')[0]}.org/2026/${fixture.slug}`,
    publishedAt: '2026-12-08',
    domain,
    score,
    breakdown: {
      originality: 9.5,
      evidence: 9.4,
      precision: 9.6,
      interdisciplinary: 9.2,
      longevity: 9.4,
    },
    curatorNote: overrides.curatorNote || fixture.curatorNote,
    excerpt: overrides.excerpt || fixture.excerpt,
    satireScene: overrides.satireScene || fixture.satireScene,
    readingMinutes: 16,
    ...overrides,
  };
}

function makeSilentLogger() {
  const infos = [];
  const warns = [];
  return {
    infos,
    warns,
    logger: {
      info: (...args) => infos.push(args.join(' ')),
      warn: (...args) => warns.push(args.join(' ')),
    },
  };
}

async function parseMultipartFields(inputs) {
  assert.ok(inputs?.multipart?.body, 'FLUX.2 inputs must include multipart.body');
  assert.ok(
    String(inputs.multipart.contentType || '').startsWith('multipart/form-data'),
    'FLUX.2 inputs must carry multipart/form-data contentType'
  );
  const req = new Request('https://workers-ai.local/run', {
    method: 'POST',
    headers: { 'Content-Type': inputs.multipart.contentType },
    body: inputs.multipart.body,
    duplex: 'half',
  });
  const fd = await req.formData();
  const out = {};
  for (const [k, v] of fd.entries()) {
    out[k] = String(v);
  }
  return out;
}

async function runTests() {
  console.log('Running Daily Moebius Artwork & Mural Rotation Tests...\n');

  // -------------------------------------------------------------------------
  // (1) wrangler.toml AI binding & default model verification
  // -------------------------------------------------------------------------
  const wranglerToml = fs.readFileSync(
    path.join(ROOT, 'workers', 'daily-curator', 'wrangler.toml'),
    'utf8'
  );
  assert.match(wranglerToml, /\[ai\]\s+binding\s*=\s*"AI"/, 'wrangler.toml must bind Workers AI as AI');
  assert.ok(
    wranglerToml.includes(`WORKERS_AI_IMAGE_MODEL = "${DEFAULT_WORKERS_AI_IMAGE_MODEL}"`),
    'wrangler.toml must configure default @cf/black-forest-labs/flux-2-dev model'
  );
  ok('wrangler.toml binds Workers AI (`[ai] binding = "AI"`) with default @cf/black-forest-labs/flux-2-dev');

  // -------------------------------------------------------------------------
  // (2) Prompt builders (Hero, Top-8 Picks, Mural Panels)
  // -------------------------------------------------------------------------
  const samplePicks = Array.from({ length: 10 }, (_, i) => makePick(i));
  const topPick = samplePicks[0];
  const issueDate = '2026-12-08';

  const heroSpec = buildHeroArtworkPrompt(topPick, issueDate);
  assert.equal(heroSpec.seed, 20261208, 'Hero seed must match YYYYMMDD');
  assert.equal(heroSpec.pickId, topPick.id);
  assert.match(heroSpec.prompt, /Moebius.*ligne claire/i, 'Hero prompt must enforce Moebius ligne claire style');
  assert.ok(heroSpec.prompt.includes(topPick.title.slice(0, 40)), 'Hero prompt must reference top-scoring article title');
  assert.match(heroSpec.prompt, /zero text|no letters/i, 'Hero prompt must forbid embedded text');
  assert.ok(heroSpec.alt.includes('墨比斯'), 'Hero alt must be Chinese editorial description');

  const usedSlugs = new Set();
  const pickSpecA = buildPickArtworkPrompt(samplePicks[0], issueDate, usedSlugs);
  const pickSpecDup = buildPickArtworkPrompt(
    { ...samplePicks[0] },
    issueDate,
    usedSlugs
  );
  assert.equal(pickSpecA.slug, samplePicks[0].id);
  assert.equal(pickSpecDup.slug, `${samplePicks[0].id}-2`, 'Duplicate pick slugs must be disambiguated');
  assert.match(pickSpecA.prompt, /single-subject Moebius/i, 'Pick prompt must enforce single-subject Moebius style');
  assert.match(pickSpecA.prompt, /absurdist|whimsical/i, 'Pick prompt must enforce whimsical/absurdist tone');
  assert.match(pickSpecA.prompt, /no border|no frame/i, 'Pick prompt must forbid frames/borders');
  assert.ok(pickSpecA.alt.includes('墨比斯'), 'Pick alt must describe Moebius illustration');
  assert.equal(
    slugifyPickId({ id: '2026-12-08_Weird ID!!', title: 'Fallback' }),
    '2026-12-08-weird-id',
    'slugifyPickId must sanitize non-alphanumeric characters'
  );

  const fallbackRail = buildFallbackHistoryRail({
    date: issueDate,
    issueNumber: 'NO. 004',
    picks: samplePicks,
  });
  const muralPanel01 = buildMuralPanelPrompt(1, fallbackRail.eras[0], issueDate, topPick);
  const muralPanel12 = buildMuralPanelPrompt(12, fallbackRail.eras[11], issueDate, topPick);
  assert.equal(muralPanel01.seed, 20260001, 'Panel 1 seed must be 20260000 + 1');
  assert.equal(muralPanel12.seed, 20261208, 'Panel 12 NOW seed must be YYYYMMDD');
  assert.equal(computeNowPanelSeed('2027-01-05'), 20270105);
  assert.equal(computeRotatedPanelSeed(11), 20260011);
  assert.ok(muralPanel12.caption.startsWith('NOW ·'), 'Panel 12 caption must start with NOW');
  assert.match(muralPanel12.prompt, /NOW milestone for 2026-12-08/, 'Panel 12 prompt must reflect today NOW date');
  assert.match(muralPanel01.prompt, /Moebius.*scroll panel/i, 'Mural panel prompt must use cohesive Moebius scroll style');
  ok('Prompt builders (Hero top-pick theme, absurd single-subject Moebius picks, Mural 1..11 & NOW 12) verified');

  // -------------------------------------------------------------------------
  // (3) History mural rotation state machine (cold start, 12-day wrap, retry, partial failure)
  // -------------------------------------------------------------------------
  let state = null;
  const observedRotatedSequence = [];
  for (let day = 1; day <= 13; day += 1) {
    const dateStr = `2026-12-${String(day).padStart(2, '0')}`;
    const plan = planMuralRotation(state, dateStr);
    observedRotatedSequence.push(plan.targetRotatePanel);
    assert.equal(plan.nowPanel, 12);
    assert.equal(plan.nowSeed, Number(`202612${String(day).padStart(2, '0')}`));
    assert.equal(plan.rotatedSeed, 20260000 + plan.targetRotatePanel);

    state = finalizeMuralState({
      existingState: state,
      plan,
      eras: fallbackRail.eras,
      updatedAt: `${dateStr}T12:00:00.000Z`,
      rotatedUpdate: {
        src: `/daily/${dateStr}/mural-panel-${String(plan.targetRotatePanel).padStart(2, '0')}.png`,
        caption: `Day ${day} Panel ${plan.targetRotatePanel}`,
        seed: plan.rotatedSeed,
      },
      nowUpdate: {
        src: `/daily/${dateStr}/mural-panel-12.png`,
        caption: `NOW · ${dateStr}`,
        seed: plan.nowSeed,
      },
    });

    assert.equal(Object.keys(state.panels).length, 12, 'mural-state.json must always contain all 12 panels');
    assert.equal(state.panels['12'].src, `/daily/${dateStr}/mural-panel-12.png`, 'Panel 12 NOW must update every day');
    assert.equal(state.panels['12'].seed, plan.nowSeed);
  }
  assert.deepEqual(
    observedRotatedSequence,
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 1, 2],
    'Rotation sequence must advance 1..11 and wrap back to 1, 2 without ever colliding with Panel 12'
  );
  assert.equal(state.lastRotatedPanel, 2);
  assert.equal(state.nextRotatePanel, 3);

  // Same-day idempotency: re-running 2026-12-13 reuses panel 2 instead of skipping to 3
  const sameDayPlan = planMuralRotation(state, '2026-12-13');
  assert.equal(sameDayPlan.sameDayRetry, true);
  assert.equal(sameDayPlan.targetRotatePanel, 2);
  assert.equal(sameDayPlan.nextAfterSuccess, 3);

  // Corrupted/out-of-range state self-heals safely
  const healedPlan = planMuralRotation(
    {
      updatedAt: '2026-12-07T12:00:00Z',
      issueDate: '2026-12-07',
      lastRotatedPanel: 11,
      nextRotatePanel: 99,
      nowPanel: 12,
      panels: {},
    },
    '2026-12-08'
  );
  assert.equal(healedPlan.targetRotatePanel, 1, 'Out-of-range nextRotatePanel must self-heal from lastRotatedPanel=11 -> 1');

  // Partial failure: Panel 3 fails, Panel 12 succeeds -> pointer MUST stay on 3, Panel 3 keeps prior valid src
  const day14Plan = planMuralRotation(state, '2026-12-14');
  assert.equal(day14Plan.targetRotatePanel, 3);
  const prevPanel3Src = state.panels['3'].src;
  const partialFailState = finalizeMuralState({
    existingState: state,
    plan: day14Plan,
    eras: fallbackRail.eras,
    updatedAt: '2026-12-14T12:00:00.000Z',
    rotatedUpdate: null,
    nowUpdate: {
      src: '/daily/2026-12-14/mural-panel-12.png',
      caption: 'NOW · 2026-12-14',
      seed: 20261214,
    },
  });
  assert.equal(partialFailState.lastRotatedPanel, 2, 'Failed rotated panel must NOT advance lastRotatedPanel');
  assert.equal(partialFailState.nextRotatePanel, 3, 'Failed rotated panel must keep nextRotatePanel=3 for retry');
  assert.equal(partialFailState.panels['3'].src, prevPanel3Src, 'Failed panel must retain prior valid image src');
  assert.equal(partialFailState.panels['12'].src, '/daily/2026-12-14/mural-panel-12.png', 'Successful Panel 12 must still update');
  ok('Mural rotation state machine (1..11 wrap, NOW daily seed, same-day idempotency, self-heal, partial-failure safety) verified');

  // -------------------------------------------------------------------------
  // (4) Workers AI FLUX.2 multipart input + base64 extraction + fault tolerance
  // -------------------------------------------------------------------------
  const flux2Payload = buildWorkersAiImageInputs('@cf/black-forest-labs/flux-2-dev', {
    prompt: 'Moebius desert observatory',
    width: 1024,
    height: 576,
    steps: 20,
    seed: 20261208,
  });
  const parsedForm = await parseMultipartFields(flux2Payload);
  assert.equal(parsedForm.prompt, 'Moebius desert observatory');
  assert.equal(parsedForm.width, '1024');
  assert.equal(parsedForm.height, '576');
  assert.equal(parsedForm.steps, '20');
  assert.equal(parsedForm.seed, '20261208');

  const flux1Payload = buildWorkersAiImageInputs('@cf/black-forest-labs/flux-1-schnell', {
    prompt: 'Moebius owl',
    width: 768,
    height: 576,
    steps: 4,
    seed: 42,
  });
  assert.equal(flux1Payload.prompt, 'Moebius owl');
  assert.equal(flux1Payload.seed, 42);

  assert.equal(await extractImageBase64({ image: MOCK_PNG_BASE64 }), MOCK_PNG_BASE64);
  assert.equal(await extractImageBase64(`data:image/png;base64,${MOCK_PNG_BASE64}`), MOCK_PNG_BASE64);
  assert.equal(await extractImageBase64(MOCK_PNG_BYTES), MOCK_PNG_BASE64);
  const streamResult = new ReadableStream({
    start(controller) {
      controller.enqueue(MOCK_PNG_BYTES);
      controller.close();
    },
  });
  assert.equal(await extractImageBase64(streamResult), MOCK_PNG_BASE64);
  assert.equal(isQuotaOrRateLimitError(new Error('HTTP 429 Too Many Requests')), true);
  assert.equal(isQuotaOrRateLimitError({ status: 429, message: 'daily free allocation exceeded' }), true);
  assert.equal(isQuotaOrRateLimitError(new Error('Invalid JSON')), false);
  ok('Workers AI FLUX.2 multipart serialization, response base64 normalization, and 429 detection verified');

  // 4a) Unbound AI graceful degradation
  const unboundLog = makeSilentLogger();
  const unboundRes = await generateDailyMoebiusArtwork({
    ai: undefined,
    issueDate,
    nowIso: '2026-12-08T12:00:00.000Z',
    topPick,
    featuredPicks: samplePicks.slice(0, 8),
    historyRail: fallbackRail,
    logger: unboundLog.logger,
  });
  assert.equal(unboundRes.assets.length, 0);
  assert.equal(unboundRes.report.reason, 'ai-unbound');
  assert.equal(unboundRes.heroImageUrl, undefined);
  assert.equal(unboundRes.latestJson.hero.src, '');
  assert.equal(Object.keys(unboundRes.latestJson.picks).length, 0);
  assert.equal(unboundRes.historyRailPanels.length, 12);
  assert.equal(unboundRes.historyRailPanels[0].imageUrl, '/mural/era-01.webp');
  assert.equal(unboundRes.muralState.nextRotatePanel, 1, 'Unbound AI must not advance mural rotation');
  assert.ok(unboundLog.warns.length >= 1, 'Unbound AI must log a warning');

  // 4b) Single-image timeout degrades gracefully & continues remaining images
  let timeoutCallNum = 0;
  const timeoutLog = makeSilentLogger();
  const timeoutRes = await generateDailyMoebiusArtwork({
    ai: {
      async run() {
        timeoutCallNum += 1;
        if (timeoutCallNum === 2) {
          // Hang longer than timeoutMs on 2nd image (Panel 12 NOW)
          await new Promise((resolve) => setTimeout(resolve, 250));
          return { image: MOCK_PNG_BASE64 };
        }
        return { image: MOCK_PNG_BASE64 };
      },
    },
    issueDate,
    nowIso: '2026-12-08T12:00:00.000Z',
    topPick,
    featuredPicks: samplePicks.slice(0, 2), // Hero + 2 Mural + 2 Picks = 5 total
    historyRail: fallbackRail,
    timeoutMs: 40,
    concurrency: 1,
    logger: timeoutLog.logger,
  });
  assert.equal(timeoutRes.report.generatedCount, 4, 'Should succeed on 4/5 images when 1 times out');
  assert.equal(timeoutRes.report.failedCount, 1);
  assert.equal(timeoutRes.report.heroGenerated, true);
  assert.equal(timeoutRes.report.muralNowUpdated, false, 'Timed-out Panel 12 must not be marked updated');
  assert.equal(timeoutRes.report.muralRotatedUpdated, true, 'Panel 1 must still succeed after Panel 12 timeout');
  assert.equal(timeoutRes.muralState.panels['12'].src, '/mural/era-12.webp', 'Timed-out Panel 12 must keep valid fallback src');
  assert.equal(timeoutRes.muralState.panels['1'].src, `/daily/${issueDate}/mural-panel-01.png`);

  // 4c) HTTP 429 quota exhaustion short-circuits remaining AI calls immediately
  let quotaCalls = 0;
  const quotaLog = makeSilentLogger();
  const quotaRes = await generateDailyMoebiusArtwork({
    ai: {
      async run() {
        quotaCalls += 1;
        if (quotaCalls === 1) return { image: MOCK_PNG_BASE64 }; // Hero succeeds
        throw new Error('Workers AI 429: daily free allocation of 10,000 neurons exhausted');
      },
    },
    issueDate,
    nowIso: '2026-12-08T12:00:00.000Z',
    topPick,
    featuredPicks: samplePicks.slice(0, 8),
    historyRail: fallbackRail,
    concurrency: 1,
    logger: quotaLog.logger,
  });
  assert.equal(quotaCalls, 2, 'Must stop immediately after 429 instead of hammering remaining 9 images');
  assert.equal(quotaRes.report.quotaExhausted, true);
  assert.equal(quotaRes.report.reason, 'partial-quota-429');
  assert.equal(quotaRes.report.heroGenerated, true, 'Already-generated Hero must be preserved');
  assert.equal(quotaRes.report.generatedCount, 1);
  assert.equal(quotaRes.report.skippedCount, 9);
  assert.equal(quotaRes.muralState.nextRotatePanel, 1, '429 abort must leave mural rotation pointer intact');

  // 4d) Subrequest budget cap prioritizes Hero -> Panel 12 NOW -> Rotated Panel -> Top Picks
  let budgetCalls = 0;
  const budgetLog = makeSilentLogger();
  const budgetRes = await generateDailyMoebiusArtwork({
    ai: {
      async run() {
        budgetCalls += 1;
        return { image: MOCK_PNG_BASE64 };
      },
    },
    issueDate,
    nowIso: '2026-12-08T12:00:00.000Z',
    topPick,
    featuredPicks: samplePicks.slice(0, 8),
    historyRail: fallbackRail,
    maxImages: 4, // Room for Hero + Panel 12 + Panel 1 + Top 1 Pick only
    logger: budgetLog.logger,
  });
  assert.equal(budgetCalls, 4, 'Must cap Workers AI calls to maxImages=4');
  assert.equal(budgetRes.report.reason, 'partial-subrequest-budget');
  assert.equal(budgetRes.report.heroGenerated, true);
  assert.equal(budgetRes.report.muralNowUpdated, true);
  assert.equal(budgetRes.report.muralRotatedUpdated, true);
  assert.equal(budgetRes.report.picksGenerated, 1, 'Only top-1 pick should be generated under maxImages=4');
  assert.equal(budgetRes.report.skippedCount, 7);
  ok('Fault tolerance (AI unbound, single-image timeout, 429 quota short-circuit, subrequest priority cap) verified');

  // -------------------------------------------------------------------------
  // (5) End-to-End 20:00 CST Publish + Daytime Stage Isolation + Data Contracts
  // -------------------------------------------------------------------------
  const kvMap = new Map();
  const mockKv = {
    async get(k) {
      return kvMap.has(k) ? kvMap.get(k) : null;
    },
    async put(k, v) {
      kvMap.set(k, v);
    },
    async delete(k) {
      kvMap.delete(k);
    },
    async list({ prefix = '' } = {}) {
      return {
        keys: Array.from(kvMap.keys())
          .filter((k) => k.startsWith(prefix))
          .map((name) => ({ name })),
      };
    },
  };

  // Seed 8 qualified picks into today's KV staging pool (simulating daytime 11 shard runs)
  const staged8 = Array.from({ length: 8 }, (_, i) =>
    makePick(i, {
      score: Number((9.78 - i * 0.05).toFixed(2)),
    })
  );
  kvMap.set(
    getStagingKvKey(issueDate),
    JSON.stringify({
      editionDate: issueDate,
      updatedAt: '2026-12-08T10:00:00.000Z',
      shardsScanned: [0, 1, 2, 3, 4],
      totalScannedSources: 70,
      totalEvaluatedCandidates: 36,
      candidates: staged8,
    })
  );

  // Seed a prior mural-state.json on GitHub with nextRotatePanel = 4 to verify sequential carry-over!
  const priorMuralState = finalizeMuralState({
    existingState: null,
    plan: {
      issueDate: '2026-12-07',
      targetRotatePanel: 3,
      nowPanel: 12,
      rotatedSeed: 20260003,
      nowSeed: 20261207,
      nextAfterSuccess: 4,
      previousLastRotated: 2,
      sameDayRetry: false,
    },
    eras: fallbackRail.eras,
    updatedAt: '2026-12-07T12:00:00.000Z',
    rotatedUpdate: {
      src: '/daily/2026-12-07/mural-panel-03.png',
      caption: '1850 · 飞剪船与风帆极速',
      seed: 20260003,
    },
    nowUpdate: {
      src: '/daily/2026-12-07/mural-panel-12.png',
      caption: 'NOW · 昨日长卷',
      seed: 20261207,
    },
  });
  const priorMuralB64 = Buffer.from(JSON.stringify(priorMuralState), 'utf8').toString('base64');
  const latestIdxDisk = fs.readFileSync(
    path.join(ROOT, 'src', 'data', 'picks', 'latest-index.json'),
    'utf8'
  );
  const latestIdxB64 = Buffer.from(latestIdxDisk, 'utf8').toString('base64');

  // 5a) Verify daytime STAGE mode NEVER invokes Workers AI
  let stageAiCalls = 0;
  const stageRes = await executeStageCuration(
    {
      AI: {
        async run() {
          stageAiCalls += 1;
          return { image: MOCK_PNG_BASE64 };
        },
      },
      COMMUNITY_KV: mockKv,
      SHARD_COUNT: '12',
      MAX_HTML_FETCHES: '1',
      MAX_SUBREQUESTS_PER_CYCLE: '30',
    },
    {
      dryRun: true,
      overrideShardIndex: 2,
      nowMs: Date.parse('2026-12-08T04:00:00Z'), // 12:00 CST (stage)
      fetchImpl: async () => new Response('<rss version="2.0"><channel></channel></rss>', { status: 200 }),
    }
  );
  assert.equal(stageRes.ok, true);
  assert.equal(stageAiCalls, 0, 'Daytime stage runs must NEVER invoke Workers AI');

  // 5b) Verify 20:00 CST PUBLISH mode generates 11 Moebius PNGs & writes full static data contract in ONE atomic GitHub commit
  const aiCalls = [];
  const committedBlobs = [];
  let committedTreeEntries = [];
  let ghCommitMessage = '';

  const mockAi = {
    async run(model, inputs) {
      const fields = await parseMultipartFields(inputs);
      aiCalls.push({ model, fields });
      return { image: MOCK_PNG_BASE64 };
    },
  };

  const publishRes = await executePublishCuration(
    {
      AI: mockAi,
      COMMUNITY_KV: mockKv,
      GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
      GITHUB_BRANCH: 'main',
      GITHUB_TOKEN: 'ghp_test_token',
      CURATOR_MODE: 'direct',
      LLM_PROVIDER: 'heuristic',
      WORKERS_AI_IMAGE_MODEL: DEFAULT_WORKERS_AI_IMAGE_MODEL,
      ENABLE_DAILY_ARTWORK: 'true',
      SHARD_COUNT: '12',
      MAX_HTML_FETCHES: '1',
      MAX_PUBLISH_SUBREQUESTS: '44',
      SCORE_THRESHOLD: '9.2',
    },
    {
      overrideShardIndex: 6,
      nowMs: Date.parse('2026-12-08T12:00:00Z'), // 20:00 CST
      fetchImpl: async (url, init) => {
        const u = String(url);
        const method = (init?.method || 'GET').toUpperCase();
        if (u.includes('api.github.com')) {
          if (u.includes('/contents/src/data/picks/latest-index.json')) {
            return new Response(JSON.stringify({ content: latestIdxB64, encoding: 'base64' }), { status: 200 });
          }
          if (u.includes('/contents/public/daily/mural-state.json')) {
            return new Response(JSON.stringify({ content: priorMuralB64, encoding: 'base64' }), { status: 200 });
          }
          if (u.includes('/git/ref/heads/main') && method === 'GET') {
            return new Response(JSON.stringify({ object: { sha: 'base-sha-moebius' } }), { status: 200 });
          }
          if (u.includes('/git/commits/base-sha-moebius') && method === 'GET') {
            return new Response(JSON.stringify({ tree: { sha: 'base-tree-moebius' } }), { status: 200 });
          }
          if (u.includes('/git/blobs') && method === 'POST') {
            const payload = JSON.parse(String(init?.body || '{}'));
            const sha = `blob-sha-${committedBlobs.length + 1}`;
            committedBlobs.push({ sha, encoding: payload.encoding, content: payload.content });
            return new Response(JSON.stringify({ sha }), { status: 201 });
          }
          if (u.includes('/git/trees') && method === 'POST') {
            const payload = JSON.parse(String(init?.body || '{}'));
            committedTreeEntries = payload.tree || [];
            return new Response(JSON.stringify({ sha: 'new-tree-moebius' }), { status: 201 });
          }
          if (u.includes('/git/commits') && method === 'POST') {
            const payload = JSON.parse(String(init?.body || '{}'));
            ghCommitMessage = payload.message || '';
            return new Response(
              JSON.stringify({
                sha: 'new-commit-moebius',
                html_url: 'https://github.com/KRAFTWERKFANS/kraftwerk-site/commit/new-commit-moebius',
              }),
              { status: 201 }
            );
          }
          if (u.includes('/git/refs/heads/main') && method === 'PATCH') {
            return new Response(JSON.stringify({ object: { sha: 'new-commit-moebius' } }), { status: 200 });
          }
          return new Response('{}', { status: 404 });
        }
        return new Response('<rss version="2.0"><channel></channel></rss>', { status: 200 });
      },
    }
  );

  assert.equal(publishRes.ok, true);
  assert.equal(publishRes.committed, true);
  assert.equal(publishRes.reason, 'daily-edition-published');
  assert.ok(publishRes.subrequestsUsed <= 44, `Publish subrequests (${publishRes.subrequestsUsed}) must stay <= 44 (< CF 50 limit)`);
  assert.equal(aiCalls.length, 11, '20:00 publish must generate 1 Hero + 2 Mural + 8 Picks = 11 images');
  assert.ok(
    aiCalls.every((c) => c.model === '@cf/black-forest-labs/flux-2-dev'),
    'All AI calls must use @cf/black-forest-labs/flux-2-dev'
  );
  assert.ok(ghCommitMessage.includes('11 Moebius artworks'), `Commit message should note artworks: ${ghCommitMessage}`);

  // Verify exact file paths committed in GitHub Tree API
  const committedPaths = new Set(committedTreeEntries.map((e) => e.path));
  assert.ok(committedPaths.has('public/daily/2026-12-08/hero.png'), 'Must commit hero.png');
  assert.ok(committedPaths.has('public/daily/2026-12-08/mural-panel-12.png'), 'Must commit Panel 12 NOW');
  assert.ok(committedPaths.has('public/daily/2026-12-08/mural-panel-04.png'), 'Must carry over nextRotatePanel=4 and commit mural-panel-04.png');
  assert.ok(committedPaths.has('public/daily/mural-state.json'), 'Must commit public/daily/mural-state.json');
  assert.ok(committedPaths.has('public/daily/latest.json'), 'Must commit public/daily/latest.json');
  assert.ok(committedPaths.has('src/data/picks/2026-12-08.json'), 'Must commit src/data/picks/2026-12-08.json');

  for (const p of staged8) {
    assert.ok(
      committedPaths.has(`public/daily/2026-12-08/pick-${p.id}.png`),
      `Must commit pick PNG for ${p.id}`
    );
  }

  // Verify UTF-8 extra JSON files were inlined directly into `POST /git/trees` (saving /git/blobs subrequests!)
  const muralStateEntry = committedTreeEntries.find((e) => e.path === 'public/daily/mural-state.json');
  const latestJsonEntry = committedTreeEntries.find((e) => e.path === 'public/daily/latest.json');
  assert.ok(muralStateEntry?.content, 'mural-state.json should be inlined in GitHub tree');
  assert.ok(latestJsonEntry?.content, 'latest.json should be inlined in GitHub tree');

  // Verify `public/daily/mural-state.json` schema
  const muralStateOut = JSON.parse(muralStateEntry.content);
  assert.equal(muralStateOut.issueDate, '2026-12-08');
  assert.equal(muralStateOut.lastRotatedPanel, 4);
  assert.equal(muralStateOut.nextRotatePanel, 5);
  assert.equal(muralStateOut.nowPanel, 12);
  assert.equal(Object.keys(muralStateOut.panels).length, 12);
  assert.equal(muralStateOut.panels['3'].src, '/daily/2026-12-07/mural-panel-03.png', 'Previous day panel 3 must persist');
  assert.equal(muralStateOut.panels['4'].src, '/daily/2026-12-08/mural-panel-04.png');
  assert.equal(muralStateOut.panels['4'].seed, 20260004);
  assert.equal(muralStateOut.panels['12'].src, '/daily/2026-12-08/mural-panel-12.png');
  assert.equal(muralStateOut.panels['12'].seed, 20261208);

  // Verify KV cached mural-state matches
  assert.ok(kvMap.has(MURAL_STATE_KV_KEY), 'Updated mural-state should be cached in KV');

  // Verify `public/daily/latest.json` schema
  const latestOut = JSON.parse(latestJsonEntry.content);
  assert.equal(latestOut.issueDate, '2026-12-08');
  assert.ok(latestOut.updatedAt);
  assert.equal(latestOut.hero.src, '/daily/2026-12-08/hero.png');
  assert.equal(latestOut.hero.pickId, staged8[0].id, 'Hero must be themed after highest-scoring article');
  assert.ok(latestOut.hero.alt && latestOut.hero.caption);
  assert.equal(Object.keys(latestOut.picks).length, 8);
  assert.equal(latestOut.picks[staged8[0].id].src, `/daily/2026-12-08/pick-${staged8[0].id}.png`);
  assert.ok(latestOut.picks[staged8[0].id].alt);
  assert.equal(latestOut.mural.rotatedPanel, 4);
  assert.equal(latestOut.mural.nowPanel, 12);
  assert.equal(Object.keys(latestOut.mural.panels).length, 12);

  // Verify `src/data/picks/2026-12-08.json` contract fields
  const picksTreeEntry = committedTreeEntries.find((e) => e.path === 'src/data/picks/2026-12-08.json');
  const picksBlob = committedBlobs.find((b) => b.sha === picksTreeEntry.sha);
  assert.ok(picksBlob, 'src/data/picks/2026-12-08.json blob must exist');
  const publishedIssue = JSON.parse(picksBlob.content);
  assert.equal(publishedIssue.heroImage, '/daily/2026-12-08/hero.png', 'Top-level heroImage must be written');
  assert.equal(publishedIssue.picks.length, 8);
  for (const p of publishedIssue.picks) {
    assert.equal(p.illustrationUrl, `/daily/2026-12-08/pick-${p.id}.png`, `Pick ${p.id} must have illustrationUrl`);
    assert.ok(p.illustrationAlt && p.illustrationAlt.includes('墨比斯'), `Pick ${p.id} must have illustrationAlt`);
  }
  assert.equal(publishedIssue.historyRail.panels.length, 12, 'historyRail.panels must have 12 entries');
  assert.equal(publishedIssue.historyRail.panels[2].imageUrl, '/daily/2026-12-07/mural-panel-03.png');
  assert.equal(publishedIssue.historyRail.panels[3].imageUrl, '/daily/2026-12-08/mural-panel-04.png');
  assert.equal(publishedIssue.historyRail.panels[11].imageUrl, '/daily/2026-12-08/mural-panel-12.png');
  assert.equal(publishedIssue.historyRail.eras[3].image, '/daily/2026-12-08/mural-panel-04.png');
  assert.equal(publishedIssue.historyRail.eras[11].imageUrl, '/daily/2026-12-08/mural-panel-12.png');

  // Verify pure helper `applyArtworkToEditionData` + `buildHistoryRailPanels` consistency
  const directPanels = buildHistoryRailPanels(fallbackRail.eras, muralStateOut);
  assert.equal(directPanels[3].imageUrl, '/daily/2026-12-08/mural-panel-04.png');
  const applied = applyArtworkToEditionData({
    historyRail: fallbackRail,
    picks: staged8,
    artwork: {
      assets: [],
      muralState: muralStateOut,
      latestJson: latestOut,
      heroImageUrl: '/daily/2026-12-08/hero.png',
      heroImageAlt: latestOut.hero.alt,
      pickIllustrations: {
        [staged8[0].id]: {
          url: `/daily/2026-12-08/pick-${staged8[0].id}.png`,
          alt: latestOut.picks[staged8[0].id].alt,
          slug: staged8[0].id,
        },
      },
      historyRailPanels: directPanels,
      report: publishRes.artwork,
    },
  });
  assert.equal(applied.heroImage, '/daily/2026-12-08/hero.png');
  assert.equal(applied.picks[0].illustrationUrl, `/daily/2026-12-08/pick-${staged8[0].id}.png`);
  assert.equal(applied.picks[1].illustrationUrl, undefined);

  ok(
    `20:00 CST Publish E2E + atomic GitHub Tree commit verified (11 PNGs + mural-state.json + latest.json + picks JSON, subrequests=${publishRes.subrequestsUsed}/44)`
  );

  // -------------------------------------------------------------------------
  // (6) Verify publish NEVER blocks when Workers AI throws 429 on EVERY call
  // -------------------------------------------------------------------------
  kvMap.delete('curator:published:2026-12-09');
  kvMap.set(
    getStagingKvKey('2026-12-09'),
    JSON.stringify({
      editionDate: '2026-12-09',
      updatedAt: '2026-12-09T10:00:00.000Z',
      shardsScanned: [0, 1],
      totalScannedSources: 26,
      totalEvaluatedCandidates: 12,
      candidates: [
        makePick(0, {
          id: '2026-12-09-s1-resilient-org',
          url: 'https://resilient.org/2026/never-block-publish',
          sourceDomain: 'resilient.org',
          score: 9.65,
        }),
      ],
    })
  );

  const degradedPublish = await executePublishCuration(
    {
      AI: {
        async run() {
          throw new Error('429 Too Many Requests: Workers AI daily quota exceeded');
        },
      },
      COMMUNITY_KV: mockKv,
      GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
      GITHUB_BRANCH: 'main',
      GITHUB_TOKEN: 'ghp_test_token',
      CURATOR_MODE: 'direct',
      LLM_PROVIDER: 'heuristic',
      SHARD_COUNT: '12',
      MAX_HTML_FETCHES: '0',
      MAX_PUBLISH_SUBREQUESTS: '44',
      SCORE_THRESHOLD: '9.2',
    },
    {
      overrideShardIndex: 1,
      nowMs: Date.parse('2026-12-09T12:00:00Z'),
      fetchImpl: async (url, init) => {
        const u = String(url);
        const method = (init?.method || 'GET').toUpperCase();
        if (u.includes('api.github.com')) {
          if (u.includes('/contents/src/data/picks/latest-index.json')) {
            return new Response(JSON.stringify({ content: latestIdxB64, encoding: 'base64' }), { status: 200 });
          }
          if (u.includes('/contents/public/daily/mural-state.json')) {
            return new Response('{}', { status: 404 });
          }
          if (u.includes('/git/ref/heads/main') && method === 'GET') {
            return new Response(JSON.stringify({ object: { sha: 'base-sha-deg' } }), { status: 200 });
          }
          if (u.includes('/git/commits/base-sha-deg') && method === 'GET') {
            return new Response(JSON.stringify({ tree: { sha: 'base-tree-deg' } }), { status: 200 });
          }
          if (u.includes('/git/blobs') && method === 'POST') {
            return new Response(JSON.stringify({ sha: 'blob-sha-deg' }), { status: 201 });
          }
          if (u.includes('/git/trees') && method === 'POST') {
            return new Response(JSON.stringify({ sha: 'new-tree-deg' }), { status: 201 });
          }
          if (u.includes('/git/commits') && method === 'POST') {
            return new Response(JSON.stringify({ sha: 'new-commit-deg', html_url: 'https://github.com/test/commit/deg' }), { status: 201 });
          }
          if (u.includes('/git/refs/heads/main') && method === 'PATCH') {
            return new Response(JSON.stringify({ object: { sha: 'new-commit-deg' } }), { status: 200 });
          }
          return new Response('{}', { status: 404 });
        }
        return new Response('<rss version="2.0"><channel></channel></rss>', { status: 200 });
      },
    }
  );
  assert.equal(degradedPublish.ok, true);
  assert.equal(degradedPublish.committed, true, '429 Workers AI failure must NEVER block daily publish commit');
  assert.equal(degradedPublish.artwork?.quotaExhausted, true);
  assert.equal(degradedPublish.artwork?.generatedCount, 0);
  ok('Full-429 Workers AI outage degrades gracefully without blocking daily publish or GitHub commit');

  console.log(`\nAll ${passed} daily Moebius artwork & mural rotation tests passed!`);
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
