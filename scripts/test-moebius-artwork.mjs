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
  findUnillustratedMuralPanels,
  generateDailyMoebiusArtwork,
  hasDailyMuralArtwork,
  isLegacyMuralFallbackSrc,
  isQuotaOrRateLimitError,
  planMuralRotation,
  slugifyPickId,
  syncHistoryRailWithMuralState,
} from '../workers/daily-curator/src/artwork.ts';
import { buildFallbackHistoryRail } from '../workers/daily-curator/src/edition.ts';
import workerEntry, {
  executePublishCuration,
  executeStageCuration,
  executeWatchdogCheck,
  getStagingKvKey,
  isWorkersAiArtworkEnabled,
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
    `wrangler.toml must configure default ${DEFAULT_WORKERS_AI_IMAGE_MODEL} model`
  );
  assert.match(
    wranglerToml,
    /ENABLE_WORKERS_AI_ARTWORK\s*=\s*"false"/,
    'wrangler.toml must disable automatic daily Workers AI artwork by default (ENABLE_WORKERS_AI_ARTWORK = "false")'
  );
  assert.ok(
    !/ENABLE_DAILY_ARTWORK\s*=\s*"true"/.test(wranglerToml),
    'wrangler.toml must not leave legacy ENABLE_DAILY_ARTWORK = "true" enabled'
  );
  // Verify opt-in switch helper precedence
  assert.equal(isWorkersAiArtworkEnabled({}), false, 'Omitted artwork flag must default to false');
  assert.equal(
    isWorkersAiArtworkEnabled({ ENABLE_WORKERS_AI_ARTWORK: 'false' }),
    false,
    'ENABLE_WORKERS_AI_ARTWORK=false must disable artwork'
  );
  assert.equal(
    isWorkersAiArtworkEnabled({ ENABLE_WORKERS_AI_ARTWORK: 'false' }, true),
    true,
    'Explicit ?artwork=1 override must enable artwork even when env is false'
  );
  assert.equal(
    isWorkersAiArtworkEnabled({ ENABLE_WORKERS_AI_ARTWORK: 'true' }),
    true,
    'ENABLE_WORKERS_AI_ARTWORK=true must enable artwork'
  );
  assert.equal(
    isWorkersAiArtworkEnabled({ ENABLE_WORKERS_AI_ARTWORK: 'true' }, false),
    false,
    'Explicit ?artwork=0 override must disable artwork even when env is true'
  );
  assert.equal(
    isWorkersAiArtworkEnabled({ ENABLE_DAILY_ARTWORK: 'true' }),
    true,
    'Legacy ENABLE_DAILY_ARTWORK=true still works as opt-in'
  );
  assert.equal(
    isWorkersAiArtworkEnabled({ ENABLE_WORKERS_AI_ARTWORK: 'false', ENABLE_DAILY_ARTWORK: 'true' }),
    false,
    'Primary ENABLE_WORKERS_AI_ARTWORK=false takes precedence over legacy flag'
  );
  ok(`wrangler.toml defaults ENABLE_WORKERS_AI_ARTWORK="false" & opt-in switch precedence verified`);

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

  // Regression (2026-12-08 bug): same-day retry AFTER failed rotation must retry targetRotatePanel=3, NEVER regress to prevLast=2!
  const sameDayFailedRetryPlan = planMuralRotation(partialFailState, '2026-12-14');
  assert.equal(sameDayFailedRetryPlan.sameDayRetry, false, 'Failed rotation must NOT be misclassified as same-day completed retry');
  assert.equal(sameDayFailedRetryPlan.targetRotatePanel, 3, 'Same-day retry after failure must stay on Panel 3, not regress to Panel 2');

  // Regression (2026-12-08 bug): legacy state corrupted to lastRotatedPanel=1 & nextRotatePanel=1 self-heals to Panel 2 next day
  const regressedDiskState = {
    updatedAt: '2026-12-08',
    issueDate: '2026-12-07',
    lastRotatedPanel: 1,
    nextRotatePanel: 1,
    nowPanel: 12,
    panels: {
      '1': {
        src: '/daily/2026-12-07/mural-panel-01.png',
        updatedAt: '2026-12-08',
        seed: 20260001,
        caption: 'Panel 1',
      },
    },
  };
  const selfHealedPlan = planMuralRotation(regressedDiskState, '2026-12-08');
  assert.equal(selfHealedPlan.targetRotatePanel, 2, 'Corrupted nextRotatePanel==lastRotatedPanel must self-heal to Panel 2');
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
  assert.equal(flux1Payload.steps, 4);
  assert.equal('seed' in flux1Payload, false, 'flux-1-schnell payload must omit unsupported seed field (CF 5006)');
  const flux1Clamped = buildWorkersAiImageInputs('@cf/black-forest-labs/flux-1-schnell', {
    prompt: 'Moebius owl',
    width: 768,
    height: 576,
    steps: 20,
    seed: 42,
  });
  assert.equal(flux1Clamped.steps, 4, 'flux-1-schnell must normalize >8 steps to native 4-step distilled count');
  assert.equal('width' in flux1Clamped, false, 'flux-1-schnell payload must omit unsupported width field');
  assert.equal('height' in flux1Clamped, false, 'flux-1-schnell payload must omit unsupported height field');
  assert.equal('seed' in flux1Clamped, false, 'flux-1-schnell payload must omit unsupported seed field');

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
  assert.equal(
    isQuotaOrRateLimitError(new Error('4006: you have used up your daily free allocation of 10,000 neurons')),
    true,
    'Workers AI error 4006 daily neuron exhaustion must be recognized as quota error'
  );
  assert.equal(isQuotaOrRateLimitError(new Error('Invalid JSON')), false);
  ok('Workers AI FLUX.2 multipart serialization, response base64 normalization, and 429/4006 detection verified');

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
  assert.equal(unboundRes.historyRailPanels[0].imageUrl, '/data/mural-panel-01.svg');
  assert.equal(unboundRes.muralState.nextRotatePanel, 1, 'Unbound AI must not advance mural rotation');
  assert.ok(unboundLog.warns.length >= 1, 'Unbound AI must log a warning');

  // Verify syncHistoryRailWithMuralState preserves existing /daily/... paths without hardcoding legacy /mural/era-XX.webp
  const syncedRail = syncHistoryRailWithMuralState({
    historyRail: fallbackRail,
    existingMuralState: {
      updatedAt: '2026-12-08',
      issueDate: '2026-12-07',
      lastRotatedPanel: 1,
      lastRotatedDate: '2026-12-07',
      nextRotatePanel: 2,
      nowPanel: 12,
      panels: {
        '1': {
          src: '/daily/2026-12-07/mural-panel-01.png',
          updatedAt: '2026-12-08',
          seed: 20260001,
          caption: '3000 BC · 青金石与光学之蓝',
        },
        '2': {
          src: '/mural/era-02.webp',
          updatedAt: '2026-12-05',
          seed: 20260002,
          caption: 'Legacy fallback entry',
        },
        '12': {
          src: '/daily/2026-12-07/mural-panel-12-now.png',
          updatedAt: '2026-12-08',
          seed: 20261208,
          caption: 'NOW · 无聊彼岸、公域与图书馆',
        },
      },
    },
    issueDate: '2026-12-09',
    nowIso: '2026-12-09T12:00:00.000Z',
  });
  assert.equal(isLegacyMuralFallbackSrc('/mural/era-02.webp'), true);
  assert.equal(isLegacyMuralFallbackSrc('/data/mural-panel-02.svg'), true);
  assert.equal(isLegacyMuralFallbackSrc('/daily/2026-12-07/mural-panel-01.png'), false);
  assert.equal(syncedRail.eras[0].image, '/daily/2026-12-07/mural-panel-01.png');
  assert.equal(syncedRail.eras[0].imageUrl, '/daily/2026-12-07/mural-panel-01.png');
  assert.equal(syncedRail.eras[11].image, '/daily/2026-12-07/mural-panel-12-now.png');
  assert.equal(syncedRail.eras[11].imageUrl, '/daily/2026-12-07/mural-panel-12-now.png');
  for (let i = 1; i <= 10; i += 1) {
    assert.equal(syncedRail.eras[i].image, undefined, `Unillustrated era-${i + 1} must not hardcode legacy image`);
    assert.equal(syncedRail.eras[i].imageUrl, undefined, `Unillustrated era-${i + 1} must not hardcode legacy imageUrl`);
    assert.equal(syncedRail.panels[i].imageUrl, `/data/mural-panel-${String(i + 1).padStart(2, '0')}.svg`);
  }
  assert.equal(syncedRail.panels[0].imageUrl, '/daily/2026-12-07/mural-panel-01.png');
  assert.equal(syncedRail.panels[11].imageUrl, '/daily/2026-12-07/mural-panel-12-now.png');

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
    featuredPicks: samplePicks.slice(0, 2), // Hero + 2 Mural + 2 Picks = 5 total (backfill off)
    historyRail: fallbackRail,
    backfillUnillustratedMural: false,
    timeoutMs: 40,
    concurrency: 1,
    logger: timeoutLog.logger,
  });
  assert.equal(timeoutRes.report.generatedCount, 4, 'Should succeed on 4/5 images when 1 times out');
  assert.equal(timeoutRes.report.failedCount, 1);
  assert.equal(timeoutRes.report.heroGenerated, true);
  assert.equal(timeoutRes.report.muralNowUpdated, false, 'Timed-out Panel 12 must not be marked updated');
  assert.equal(timeoutRes.report.muralRotatedUpdated, true, 'Panel 1 must still succeed after Panel 12 timeout');
  assert.equal(timeoutRes.muralState.panels['12'].src, '/data/mural-panel-12.svg', 'Timed-out Panel 12 must keep valid fallback src');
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
    backfillUnillustratedMural: false,
    concurrency: 1,
    logger: quotaLog.logger,
  });
  assert.equal(quotaCalls, 2, 'Must stop immediately after 429 instead of hammering remaining images');
  assert.equal(quotaRes.report.quotaExhausted, true);
  assert.equal(quotaRes.report.reason, 'partial-quota-429');
  assert.equal(quotaRes.report.heroGenerated, true, 'Already-generated Hero must be preserved');
  assert.equal(quotaRes.report.generatedCount, 1);
  assert.equal(quotaRes.report.skippedCount, 6);
  assert.equal(quotaRes.muralState.nextRotatePanel, 1, '429 abort must leave mural rotation pointer intact');

  // 4d) Subrequest budget cap prioritizes Hero -> Panel 12 NOW -> Rotated Panel -> Featured Picks (capped at 5) -> Mural Backfill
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
  assert.equal(budgetRes.report.muralBackfillGenerated, 0, 'Mural backfill must yield to higher-priority picks');
  assert.equal(budgetRes.report.skippedCount, 14, 'Remaining 4 capped picks + 10 unillustrated mural panels should be skipped');

  // 4e) Full featured picks (>8) + unillustrated history mural backfill without hard 8-pick truncation
  const twelvePicks = Array.from({ length: 12 }, (_, i) =>
    makePick(i, { id: `2026-12-08-full-${String(i + 1).padStart(2, '0')}` })
  );
  const partialMuralState = {
    updatedAt: '2026-12-07T12:00:00.000Z',
    issueDate: '2026-12-07',
    lastRotatedPanel: 1,
    nextRotatePanel: 2,
    nowPanel: 12,
    panels: {
      '1': {
        src: '/daily/2026-12-07/mural-panel-01.webp',
        updatedAt: '2026-12-07T12:00:00.000Z',
        seed: 20260001,
        caption: 'Panel 1',
      },
      '12': {
        src: '/daily/2026-12-07/mural-panel-12-now.webp',
        updatedAt: '2026-12-07T12:00:00.000Z',
        seed: 20261207,
        caption: 'NOW',
      },
    },
  };
  assert.equal(hasDailyMuralArtwork(partialMuralState.panels['1']), true);
  assert.equal(hasDailyMuralArtwork(partialMuralState.panels['2']), false);
  assert.deepEqual(
    findUnillustratedMuralPanels(partialMuralState, 2),
    [3, 4, 5, 6, 7, 8, 9, 10, 11],
    'Unillustrated panels should exclude already-illustrated panel 1 and targetRotatePanel 2'
  );

  const fullCovLog = makeSilentLogger();
  const fullCovRes = await generateDailyMoebiusArtwork({
    ai: {
      async run() {
        return { image: MOCK_PNG_BASE64 };
      },
    },
    issueDate,
    nowIso: '2026-12-08T12:00:00.000Z',
    topPick: twelvePicks[0],
    featuredPicks: twelvePicks, // 12 picks (>8!)
    historyRail: fallbackRail,
    existingMuralState: partialMuralState,
    logger: fullCovLog.logger,
  });
  assert.equal(fullCovRes.report.picksRequested, 5, 'Default artwork pipeline must cap featured picks to 5/day');
  assert.equal(fullCovRes.report.picksGenerated, 5, 'All 5 capped featured picks must receive Moebius artwork');
  assert.equal(fullCovRes.report.muralRotatedUpdated, true);
  assert.equal(fullCovRes.report.muralBackfillRequested, 9);
  assert.equal(fullCovRes.report.muralBackfillGenerated, 9);
  assert.deepEqual(fullCovRes.report.muralBackfilledPanels, [3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(fullCovRes.report.generatedCount, 1 + 1 + 1 + 5 + 9, '1 hero + 1 NOW + 1 rotated + 5 picks + 9 mural backfills = 17');
  for (let p = 1; p <= 12; p += 1) {
    assert.ok(
      fullCovRes.muralState.panels[String(p)].src.startsWith('/daily/'),
      `Panel ${p} must have /daily/ artwork after backfill`
    );
  }
  // Steady-state next day: all 11 historical panels are already illustrated -> 0 mural backfills requested
  const steadyStateRes = await generateDailyMoebiusArtwork({
    ai: {
      async run() {
        return { image: MOCK_PNG_BASE64 };
      },
    },
    issueDate: '2026-12-09',
    nowIso: '2026-12-09T12:00:00.000Z',
    topPick: twelvePicks[0],
    featuredPicks: twelvePicks,
    historyRail: fallbackRail,
    existingMuralState: fullCovRes.muralState,
    logger: fullCovLog.logger,
  });
  assert.equal(steadyStateRes.report.muralBackfillRequested, 0, 'Steady-state mural should not backfill already-illustrated panels');
  assert.equal(steadyStateRes.report.generatedCount, 1 + 1 + 1 + 5, 'Steady-state generates Hero + NOW + 1 rotated + 5 capped picks');
  ok('Fault tolerance, 5-pick/day artwork cap, and unillustrated history mural backfill verified');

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
  const latestIdxParsed = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'src', 'data', 'picks', 'latest-index.json'), 'utf8')
  );
  // Pin mock pre-publish GitHub fixture to 2026-12-07 so E2E 2026-12-08 publish tests stay hermetic after real 2026-12-08 publication
  const latestIdxFixture = {
    ...latestIdxParsed,
    latestDate: '2026-12-07',
    latestCoverDate: '2026-12-07',
    editions: (latestIdxParsed.editions || []).filter((d) => d !== issueDate),
  };
  const latestIdxB64 = Buffer.from(JSON.stringify(latestIdxFixture), 'utf8').toString('base64');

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

  // 5a-default) Verify DEFAULT 20:00 CST PUBLISH (ENABLE_WORKERS_AI_ARTWORK="false" or omitted, even with AI bound)
  // NEVER invokes Workers AI, NEVER touches public/daily/latest.json, public/daily/mural-state.json, PNGs, or KV curator:mural-state,
  // and preserves existing /daily/... mural-state paths on historyRail without hardcoding legacy /mural/era-XX.webp!
  const defaultKvMap = new Map();
  let defaultMuralKvPuts = 0;
  const sentinelKvMural = JSON.stringify({ sentinel: 'preserve-me', panels: {} });
  defaultKvMap.set(MURAL_STATE_KV_KEY, sentinelKvMural);
  defaultKvMap.set(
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
  const defaultMockKv = {
    async get(k) {
      return defaultKvMap.has(k) ? defaultKvMap.get(k) : null;
    },
    async put(k, v) {
      if (k === MURAL_STATE_KV_KEY) defaultMuralKvPuts += 1;
      defaultKvMap.set(k, v);
    },
    async delete(k) {
      defaultKvMap.delete(k);
    },
    async list({ prefix = '' } = {}) {
      return {
        keys: Array.from(defaultKvMap.keys())
          .filter((k) => k.startsWith(prefix))
          .map((name) => ({ name })),
      };
    },
  };
  const liveStyleMuralState = {
    updatedAt: '2026-12-08',
    issueDate: '2026-12-07',
    lastRotatedPanel: 1,
    lastRotatedDate: '2026-12-07',
    nextRotatePanel: 2,
    nowPanel: 12,
    panels: {
      '1': {
        src: '/daily/2026-12-07/mural-panel-01.png',
        updatedAt: '2026-12-08',
        seed: 20260001,
        caption: '3000 BC · 青金石与光学之蓝',
      },
      '12': {
        src: '/daily/2026-12-07/mural-panel-12-now.png',
        updatedAt: '2026-12-08',
        seed: 20261208,
        caption: 'NOW · 无聊彼岸、公域与图书馆',
      },
    },
  };
  const liveStyleMuralB64 = Buffer.from(JSON.stringify(liveStyleMuralState), 'utf8').toString('base64');
  let defaultAiCalls = 0;
  const defaultBlobs = [];
  let defaultTreeEntries = [];
  const defaultPublishRes = await executePublishCuration(
    {
      AI: {
        async run() {
          defaultAiCalls += 1;
          return { image: MOCK_PNG_BASE64 };
        },
      },
      COMMUNITY_KV: defaultMockKv,
      GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
      GITHUB_BRANCH: 'main',
      GITHUB_TOKEN: 'ghp_test_token',
      CURATOR_MODE: 'direct',
      LLM_PROVIDER: 'heuristic',
      WORKERS_AI_IMAGE_MODEL: DEFAULT_WORKERS_AI_IMAGE_MODEL,
      ENABLE_WORKERS_AI_ARTWORK: 'false',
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
            return new Response(JSON.stringify({ content: liveStyleMuralB64, encoding: 'base64' }), { status: 200 });
          }
          if (u.includes('/git/ref/heads/main') && method === 'GET') {
            return new Response(JSON.stringify({ object: { sha: 'base-sha-def' } }), { status: 200 });
          }
          if (u.includes('/git/commits/base-sha-def') && method === 'GET') {
            return new Response(JSON.stringify({ tree: { sha: 'base-tree-def' } }), { status: 200 });
          }
          if (u.includes('/git/blobs') && method === 'POST') {
            const payload = JSON.parse(String(init?.body || '{}'));
            const sha = `blob-def-${defaultBlobs.length + 1}`;
            defaultBlobs.push({ sha, encoding: payload.encoding, content: payload.content });
            return new Response(JSON.stringify({ sha }), { status: 201 });
          }
          if (u.includes('/git/trees') && method === 'POST') {
            const payload = JSON.parse(String(init?.body || '{}'));
            defaultTreeEntries = payload.tree || [];
            return new Response(JSON.stringify({ sha: 'new-tree-def' }), { status: 201 });
          }
          if (u.includes('/git/commits') && method === 'POST') {
            return new Response(
              JSON.stringify({ sha: 'new-commit-def', html_url: 'https://github.com/test/commit/def' }),
              { status: 201 }
            );
          }
          if (u.includes('/git/refs/heads/main') && method === 'PATCH') {
            return new Response(JSON.stringify({ object: { sha: 'new-commit-def' } }), { status: 200 });
          }
          return new Response('{}', { status: 404 });
        }
        return new Response('<rss version="2.0"><channel></channel></rss>', { status: 200 });
      },
    }
  );
  assert.equal(defaultPublishRes.ok, true);
  assert.equal(defaultPublishRes.committed, true);
  assert.equal(defaultPublishRes.reason, 'daily-edition-published');
  assert.equal(defaultAiCalls, 0, 'Default 20:00 publish must NEVER invoke Workers AI');
  assert.equal(defaultPublishRes.artwork?.enabled, false);
  assert.equal(defaultPublishRes.artwork?.reason, 'disabled-by-config');
  assert.equal(defaultPublishRes.artwork?.generatedCount, 0);
  assert.equal(defaultMuralKvPuts, 0, 'Default 20:00 publish must NEVER overwrite KV curator:mural-state');
  assert.equal(defaultKvMap.get(MURAL_STATE_KV_KEY), sentinelKvMural, 'KV curator:mural-state must remain intact');
  const defaultPaths = new Set(defaultTreeEntries.map((e) => e.path));
  assert.ok(defaultPaths.has('src/data/picks/2026-12-08.json'), 'Default publish must commit daily picks JSON');
  assert.ok(defaultPaths.has('src/data/picks/latest-index.json'), 'Default publish must commit latest-index.json');
  assert.ok(!defaultPaths.has('public/daily/latest.json'), 'Default publish must NOT touch public/daily/latest.json');
  assert.ok(!defaultPaths.has('public/daily/mural-state.json'), 'Default publish must NOT touch public/daily/mural-state.json');
  assert.ok(
    !Array.from(defaultPaths).some((p) => p.startsWith('public/daily/')),
    `Default publish must NOT commit any public/daily/* files, got: ${Array.from(defaultPaths).join(', ')}`
  );
  const defaultPicksTreeEntry = defaultTreeEntries.find((e) => e.path === 'src/data/picks/2026-12-08.json');
  const defaultPicksBlob = defaultBlobs.find((b) => b.sha === defaultPicksTreeEntry?.sha);
  assert.ok(defaultPicksBlob, 'Default publish picks JSON blob must exist');
  const defaultPublishedIssue = JSON.parse(defaultPicksBlob.content);
  assert.equal(defaultPublishedIssue.picks.length, 5, 'Default publish must emit 5 daily picks');
  assert.equal(defaultPublishedIssue.heroImage, undefined, 'Default publish must not emit new heroImage');
  assert.equal(defaultPublishedIssue.historyRail.eras.length, 12);
  assert.equal(defaultPublishedIssue.historyRail.panels.length, 12);
  assert.equal(defaultPublishedIssue.historyRail.eras[0].image, '/daily/2026-12-07/mural-panel-01.png');
  assert.equal(defaultPublishedIssue.historyRail.eras[0].imageUrl, '/daily/2026-12-07/mural-panel-01.png');
  assert.equal(defaultPublishedIssue.historyRail.eras[11].image, '/daily/2026-12-07/mural-panel-12-now.png');
  assert.equal(defaultPublishedIssue.historyRail.eras[11].imageUrl, '/daily/2026-12-07/mural-panel-12-now.png');
  assert.equal(defaultPublishedIssue.historyRail.panels[0].imageUrl, '/daily/2026-12-07/mural-panel-01.png');
  assert.equal(defaultPublishedIssue.historyRail.panels[11].imageUrl, '/daily/2026-12-07/mural-panel-12-now.png');
  for (let idx = 1; idx <= 10; idx += 1) {
    assert.equal(
      defaultPublishedIssue.historyRail.eras[idx].image,
      undefined,
      `Era ${idx + 1} without mural-state artwork must not hardcode legacy path`
    );
    assert.equal(
      defaultPublishedIssue.historyRail.eras[idx].imageUrl,
      undefined,
      `Era ${idx + 1} without mural-state artwork must not hardcode legacy imageUrl`
    );
    assert.equal(
      defaultPublishedIssue.historyRail.panels[idx].imageUrl,
      `/data/mural-panel-${String(idx + 1).padStart(2, '0')}.svg`
    );
  }
  // Verify GET /health reports workersAiArtworkEnabled: false by default
  const healthResp = await workerEntry.fetch(new Request('https://curator.local/health'), {
    ENABLE_WORKERS_AI_ARTWORK: 'false',
    AI: { async run() { return { image: MOCK_PNG_BASE64 }; } },
  });
  const healthJson = await healthResp.json();
  assert.equal(healthJson.workersAiArtworkEnabled, false);
  assert.equal(healthJson.dailyArtworkEnabled, false);

  // Verify HTTP POST /run?mode=publish (default OFF) vs POST /run?mode=publish&artwork=1 (explicit ON)
  const origGlobalFetch = globalThis.fetch;
  try {
    let httpDefaultAiCalls = 0;
    let httpArtwork1AiCalls = 0;
    const makeHttpRunFetch = (muralB64) => async (url, init) => {
      const u = String(url);
      const method = (init?.method || 'GET').toUpperCase();
      if (u.includes('api.github.com')) {
        if (u.includes('/contents/src/data/picks/latest-index.json')) {
          return new Response(JSON.stringify({ content: latestIdxB64, encoding: 'base64' }), { status: 200 });
        }
        if (u.includes('/contents/public/daily/mural-state.json')) {
          return new Response(JSON.stringify({ content: muralB64, encoding: 'base64' }), { status: 200 });
        }
        if (u.includes('/git/ref/heads/main') && method === 'GET') {
          return new Response(JSON.stringify({ object: { sha: 'base-sha-http' } }), { status: 200 });
        }
        if (u.includes('/git/commits/base-sha-http') && method === 'GET') {
          return new Response(JSON.stringify({ tree: { sha: 'base-tree-http' } }), { status: 200 });
        }
        if (u.includes('/git/blobs') && method === 'POST') {
          return new Response(JSON.stringify({ sha: 'blob-http-1' }), { status: 201 });
        }
        if (u.includes('/git/trees') && method === 'POST') {
          return new Response(JSON.stringify({ sha: 'new-tree-http' }), { status: 201 });
        }
        if (u.includes('/git/commits') && method === 'POST') {
          return new Response(JSON.stringify({ sha: 'new-commit-http', html_url: 'https://github.com/test/commit/http' }), { status: 201 });
        }
        if (u.includes('/git/refs/heads/main') && method === 'PATCH') {
          return new Response(JSON.stringify({ object: { sha: 'new-commit-http' } }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
      }
      return new Response('<rss version="2.0"><channel></channel></rss>', { status: 200 });
    };

    const httpKvMap = new Map();
    const httpKv = {
      async get(k) { return httpKvMap.has(k) ? httpKvMap.get(k) : null; },
      async put(k, v) { httpKvMap.set(k, v); },
      async delete(k) { httpKvMap.delete(k); },
      async list({ prefix = '' } = {}) {
        return { keys: Array.from(httpKvMap.keys()).filter((k) => k.startsWith(prefix)).map((name) => ({ name })) };
      },
    };
    httpKvMap.set(
      getStagingKvKey('2026-12-14'),
      JSON.stringify({
        editionDate: '2026-12-14',
        updatedAt: '2026-12-14T10:00:00.000Z',
        shardsScanned: [0, 1],
        totalScannedSources: 30,
        totalEvaluatedCandidates: 12,
        candidates: [makePick(0, { id: '2026-12-14-http-default', url: 'https://http-def.example.org/1', sourceDomain: 'http-def.example.org' })],
      })
    );
    globalThis.fetch = makeHttpRunFetch(liveStyleMuralB64);
    const httpDefResp = await workerEntry.fetch(
      new Request('https://curator.local/run?mode=publish&date=2026-12-14&shard=1&force=1', {
        method: 'POST',
        headers: { Authorization: 'Bearer test-secret' },
      }),
      {
        AI: { async run() { httpDefaultAiCalls += 1; return { image: MOCK_PNG_BASE64 }; } },
        COMMUNITY_KV: httpKv,
        GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
        GITHUB_BRANCH: 'main',
        GITHUB_TOKEN: 'ghp_test_token',
        CURATOR_TRIGGER_TOKEN: 'test-secret',
        CURATOR_MODE: 'direct',
        LLM_PROVIDER: 'heuristic',
        ENABLE_WORKERS_AI_ARTWORK: 'false',
        SHARD_COUNT: '12',
        MAX_HTML_FETCHES: '0',
        MAX_PUBLISH_SUBREQUESTS: '44',
        SCORE_THRESHOLD: '9.2',
      }
    );
    const httpDefJson = await httpDefResp.json();
    assert.equal(httpDefResp.status, 200);
    assert.equal(httpDefJson.committed, true);
    assert.equal(httpDefaultAiCalls, 0, 'POST /run?mode=publish without ?artwork=1 must NOT invoke Workers AI');
    assert.equal(httpDefJson.artwork?.enabled, false);

    httpKvMap.set(
      getStagingKvKey('2026-12-15'),
      JSON.stringify({
        editionDate: '2026-12-15',
        updatedAt: '2026-12-15T10:00:00.000Z',
        shardsScanned: [0, 1],
        totalScannedSources: 30,
        totalEvaluatedCandidates: 12,
        candidates: [makePick(1, { id: '2026-12-15-http-art', url: 'https://http-art.example.org/1', sourceDomain: 'http-art.example.org' })],
      })
    );
    const httpArtResp = await workerEntry.fetch(
      new Request('https://curator.local/run?mode=publish&date=2026-12-15&shard=1&force=1&artwork=1', {
        method: 'POST',
        headers: { Authorization: 'Bearer test-secret' },
      }),
      {
        AI: { async run() { httpArtwork1AiCalls += 1; return { image: MOCK_PNG_BASE64 }; } },
        COMMUNITY_KV: httpKv,
        GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
        GITHUB_BRANCH: 'main',
        GITHUB_TOKEN: 'ghp_test_token',
        CURATOR_TRIGGER_TOKEN: 'test-secret',
        CURATOR_MODE: 'direct',
        LLM_PROVIDER: 'heuristic',
        ENABLE_WORKERS_AI_ARTWORK: 'false',
        SHARD_COUNT: '12',
        MAX_HTML_FETCHES: '0',
        MAX_PUBLISH_SUBREQUESTS: '44',
        SCORE_THRESHOLD: '9.2',
      }
    );
    const httpArtJson = await httpArtResp.json();
    assert.equal(httpArtResp.status, 200);
    assert.equal(httpArtJson.committed, true);
    assert.ok(httpArtwork1AiCalls > 0, 'POST /run?mode=publish&artwork=1 must invoke Workers AI even when env is false');
    assert.equal(httpArtJson.artwork?.enabled, true);
  } finally {
    globalThis.fetch = origGlobalFetch;
  }

  // Verify 20:15 Watchdog fallback publish also disables Workers AI by default & never touches public/daily/* or KV mural-state
  const wdKvMap = new Map();
  let wdMuralKvPuts = 0;
  wdKvMap.set(MURAL_STATE_KV_KEY, sentinelKvMural);
  wdKvMap.set(
    getStagingKvKey('2026-12-12'),
    JSON.stringify({
      editionDate: '2026-12-12',
      updatedAt: '2026-12-12T10:00:00.000Z',
      shardsScanned: [0, 1, 2],
      totalScannedSources: 40,
      totalEvaluatedCandidates: 18,
      candidates: staged8.slice(0, 5).map((p, i) => ({
        ...p,
        id: `2026-12-12-wd-${i + 1}`,
        url: `https://watchdog-default-${i + 1}.example.org/essay-${i + 1}`,
        sourceDomain: `watchdog-default-${i + 1}.example.org`,
      })),
    })
  );
  const wdKv = {
    async get(k) { return wdKvMap.has(k) ? wdKvMap.get(k) : null; },
    async put(k, v) {
      if (k === MURAL_STATE_KV_KEY) wdMuralKvPuts += 1;
      wdKvMap.set(k, v);
    },
    async delete(k) { wdKvMap.delete(k); },
    async list({ prefix = '' } = {}) {
      return { keys: Array.from(wdKvMap.keys()).filter((k) => k.startsWith(prefix)).map((name) => ({ name })) };
    },
  };
  let wdAiCalls = 0;
  let wdTreeEntries = [];
  const wdRecord = await executeWatchdogCheck(
    {
      AI: {
        async run() {
          wdAiCalls += 1;
          return { image: MOCK_PNG_BASE64 };
        },
      },
      COMMUNITY_KV: wdKv,
      GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
      GITHUB_BRANCH: 'main',
      GITHUB_TOKEN: 'ghp_test_token',
      CURATOR_MODE: 'direct',
      LLM_PROVIDER: 'heuristic',
      ENABLE_WORKERS_AI_ARTWORK: 'false',
      SHARD_COUNT: '12',
      MAX_HTML_FETCHES: '0',
      MAX_PUBLISH_SUBREQUESTS: '44',
      SCORE_THRESHOLD: '9.2',
    },
    {
      nowMs: Date.parse('2026-12-12T12:15:00Z'), // 20:15 CST
      fetchImpl: async (url, init) => {
        const u = String(url);
        const method = (init?.method || 'GET').toUpperCase();
        if (u.includes('api.github.com')) {
          if (u.includes('/contents/src/data/picks/latest-index.json')) {
            return new Response(JSON.stringify({ content: latestIdxB64, encoding: 'base64' }), { status: 200 });
          }
          if (u.includes('/contents/public/daily/mural-state.json')) {
            return new Response(JSON.stringify({ content: liveStyleMuralB64, encoding: 'base64' }), { status: 200 });
          }
          if (u.includes('/git/ref/heads/main') && method === 'GET') {
            return new Response(JSON.stringify({ object: { sha: 'base-sha-wd' } }), { status: 200 });
          }
          if (u.includes('/git/commits/base-sha-wd') && method === 'GET') {
            return new Response(JSON.stringify({ tree: { sha: 'base-tree-wd' } }), { status: 200 });
          }
          if (u.includes('/git/blobs') && method === 'POST') {
            return new Response(JSON.stringify({ sha: 'blob-wd-1' }), { status: 201 });
          }
          if (u.includes('/git/trees') && method === 'POST') {
            const payload = JSON.parse(String(init?.body || '{}'));
            wdTreeEntries = payload.tree || [];
            return new Response(JSON.stringify({ sha: 'new-tree-wd' }), { status: 201 });
          }
          if (u.includes('/git/commits') && method === 'POST') {
            return new Response(JSON.stringify({ sha: 'new-commit-wd', html_url: 'https://github.com/test/commit/wd' }), { status: 201 });
          }
          if (u.includes('/git/refs/heads/main') && method === 'PATCH') {
            return new Response(JSON.stringify({ object: { sha: 'new-commit-wd' } }), { status: 200 });
          }
          return new Response('{}', { status: 404 });
        }
        return new Response('<rss version="2.0"><channel></channel></rss>', { status: 200 });
      },
    }
  );
  assert.equal(wdRecord.ok, true);
  assert.equal(wdRecord.committed, true);
  assert.equal(wdRecord.reason, 'daily-edition-published');
  assert.equal(wdAiCalls, 0, '20:15 Watchdog fallback publish must NEVER invoke Workers AI by default');
  assert.equal(wdMuralKvPuts, 0, '20:15 Watchdog fallback publish must NEVER overwrite KV curator:mural-state');
  const wdPaths = new Set(wdTreeEntries.map((e) => e.path));
  assert.ok(wdPaths.has('src/data/picks/2026-12-12.json'));
  assert.ok(wdPaths.has('src/data/picks/latest-index.json'));
  assert.ok(!Array.from(wdPaths).some((p) => p.startsWith('public/daily/')), 'Watchdog must NOT touch public/daily/*');
  ok('Default 20:00 CST publish & 20:15 watchdog disable Workers AI, preserve public/daily/* & KV mural-state, and carry forward existing mural-state paths');

  // 5b) Verify explicit opt-in 20:00 CST PUBLISH (ENABLE_WORKERS_AI_ARTWORK="true") generates Moebius PNGs & writes full static data contract in ONE atomic GitHub commit
  const aiCalls = [];
  const committedBlobs = [];
  let committedTreeEntries = [];
  let ghCommitMessage = '';

  const mockAi = {
    async run(model, inputs) {
      const fields = inputs && 'multipart' in inputs ? await parseMultipartFields(inputs) : inputs;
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
      ENABLE_WORKERS_AI_ARTWORK: 'true',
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
  assert.equal(aiCalls.length, 17, '20:00 publish must generate 1 Hero + 2 Mural + 5 capped Picks + 9 unillustrated Mural backfills = 17 images within budget');
  assert.ok(
    aiCalls.every((c) => c.model === DEFAULT_WORKERS_AI_IMAGE_MODEL),
    `All AI calls must use ${DEFAULT_WORKERS_AI_IMAGE_MODEL}`
  );
  assert.ok(ghCommitMessage.includes('17 Moebius artworks'), `Commit message should note artworks: ${ghCommitMessage}`);

  // Verify exact file paths committed in GitHub Tree API
  const committedPaths = new Set(committedTreeEntries.map((e) => e.path));
  assert.ok(committedPaths.has('public/daily/2026-12-08/hero.png'), 'Must commit hero.png');
  assert.ok(committedPaths.has('public/daily/2026-12-08/mural-panel-12.png'), 'Must commit Panel 12 NOW');
  assert.ok(committedPaths.has('public/daily/2026-12-08/mural-panel-04.png'), 'Must carry over nextRotatePanel=4 and commit mural-panel-04.png');
  assert.ok(committedPaths.has('public/daily/2026-12-08/mural-panel-05.png'), 'Must backfill unillustrated mural-panel-05.png');
  assert.ok(committedPaths.has('public/daily/mural-state.json'), 'Must commit public/daily/mural-state.json');
  assert.ok(committedPaths.has('public/daily/latest.json'), 'Must commit public/daily/latest.json');
  assert.ok(committedPaths.has('src/data/picks/2026-12-08.json'), 'Must commit src/data/picks/2026-12-08.json');

  for (const p of staged8.slice(0, 5)) {
    assert.ok(
      committedPaths.has(`public/daily/2026-12-08/pick-${p.id}.png`),
      `Must commit pick PNG for top-5 pick ${p.id}`
    );
  }
  for (const p of staged8.slice(5)) {
    assert.ok(
      !committedPaths.has(`public/daily/2026-12-08/pick-${p.id}.png`),
      `Must NOT commit pick PNG beyond daily 5-pick cap for ${p.id}`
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
  for (let p = 1; p <= 12; p += 1) {
    assert.ok(
      muralStateOut.panels[String(p)].src.startsWith('/daily/'),
      `All 12 mural panels should have /daily/ artwork after publish backfill (panel ${p})`
    );
  }

  // Verify KV cached mural-state matches
  assert.ok(kvMap.has(MURAL_STATE_KV_KEY), 'Updated mural-state should be cached in KV');

  // Verify `public/daily/latest.json` schema
  const latestOut = JSON.parse(latestJsonEntry.content);
  assert.equal(latestOut.issueDate, '2026-12-08');
  assert.ok(latestOut.updatedAt);
  assert.equal(latestOut.hero.src, '/daily/2026-12-08/hero.png');
  assert.equal(latestOut.hero.pickId, staged8[0].id, 'Hero must be themed after highest-scoring article');
  assert.ok(latestOut.hero.alt && latestOut.hero.caption);
  assert.equal(Object.keys(latestOut.picks).length, 5);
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
  assert.equal(publishedIssue.picks.length, 5);
  for (const p of publishedIssue.picks) {
    assert.equal(p.illustrationUrl, `/daily/2026-12-08/pick-${p.id}.png`, `Pick ${p.id} must have illustrationUrl`);
    assert.ok(p.illustrationAlt && p.illustrationAlt.includes('墨比斯'), `Pick ${p.id} must have illustrationAlt`);
  }
  assert.equal(publishedIssue.historyRail.panels.length, 12, 'historyRail.panels must have 12 entries');
  assert.equal(publishedIssue.historyRail.panels[2].imageUrl, '/daily/2026-12-07/mural-panel-03.png');
  assert.equal(publishedIssue.historyRail.panels[3].imageUrl, '/daily/2026-12-08/mural-panel-04.png');
  assert.equal(publishedIssue.historyRail.panels[4].imageUrl, '/daily/2026-12-08/mural-panel-05.png');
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
    `20:00 CST Publish E2E + atomic GitHub Tree commit verified (17 PNGs including 5 capped picks + 9 mural backfills + mural-state.json + latest.json + picks JSON, subrequests=${publishRes.subrequestsUsed}/44)`
  );

  // 5c) Verify 20:00 CST PUBLISH with 12 staged picks (>8!) covers ALL 12 picks without hard 8-pick truncation
  const full12Themes = [
    { domain: 'consciousness', title: 'Husserlian Time Consciousness and Retentional Horizon', excerpt: 'Detailed phenomenological reading of inner temporal synthesis and perceptual retention.', note: '从胡塞尔内时间意识现象学出发分析滞留视域结构。' },
    { domain: 'politics', title: 'Alpine Cantonal Referenda and Fiscal Federalism', excerpt: 'Comparative archival treatise on Swiss municipal tax autonomy and direct ballots.', note: '梳理瑞士高山州财政联邦制与基层公投制度演变。' },
    { domain: 'history', title: 'Sogdian Caravan Ledgers Along the Pamir Passes', excerpt: 'Epigraphic reconstruction of eighth-century merchant contracts in Samarkand.', note: '借助粟特文商队账册重绘帕米尔古道贸易网络。' },
    { domain: 'finance', title: 'Amsterdam Grain Futures and Seventeenth Century Clearing', excerpt: 'Archival ledger study of Baltic rye contracts and Amsterdam Wisselbank settlements.', note: '复原十七世纪阿姆斯特丹谷物期货清算账本与信用机制。' },
    { domain: 'tech', title: 'Photonic Waveguide Routers in Cryogenic Silicon Chips', excerpt: 'Silicon nitride optical interconnect design achieving picosecond switching latency.', note: '解析氮化硅光子波导路由器在极低温片上互连中的工程突破。' },
    { domain: 'science', title: 'Subglacial Antarctic Lakes and Ancient Microbial Genomes', excerpt: 'Metagenomic sequencing of Lake Vostok ice-core microbes isolated for millennia.', note: '追踪南极冰下湖泊万年隔绝微生物群落的宏基因组演化。' },
    { domain: 'psychology', title: 'Bilingual Lexical Switching and Prefrontal Inhibitory Control', excerpt: 'Neuroimaging investigation of executive language switching costs across lifespans.', note: '通过神经影像实验剖析双语词汇切换与前额叶抑制控制机制。' },
    { domain: 'art-music', title: 'Gamelan Pelog Tuning Intervals and Bronze Resonance', excerpt: 'Acoustic spectral measurements of Javanese metallophone beating harmonics.', note: '实测爪哇甘美兰佩洛格音律青铜敲击乐器的声学拍频。' },
    { domain: 'film', title: 'Technicolor Three-Strip Dye Transfer Laboratory Workflows', excerpt: 'Technical monograph on imbibition matrix printing and archival nitrate restoration.', note: '还原三色染印法特艺彩色暗房工艺与硝酸胶片修复流程。' },
    { domain: 'tech', title: 'Formal Verification of Byzantine Raft Consensus Protocols', excerpt: 'Machine-checked TLA+ safety proofs for distributed replicated state machines.', note: '基于形式化定理证明检验拜占庭容错分布式共识协议安全性。' },
    { domain: 'science', title: 'Paleomagnetism of Mid-Ocean Basalt Ridges and Polar Reversals', excerpt: 'Magnetostratigraphic core survey mapping geomagnetic polarity reversals over epochs.', note: '利用洋中脊玄武岩古地磁条带重构地球磁极倒转编年史。' },
    { domain: 'history', title: 'Ottoman Guild Price Registers and Anatolian Silk Looms', excerpt: 'Quantitative analysis of Bursa silk weaver narh edicts and guild apprenticeships.', note: '依据布尔萨丝绸行会限价册考察奥斯曼手工业学徒秩序。' },
  ];
  const staged12 = full12Themes.map((t, i) =>
    makePick(i, {
      id: `2026-12-10-p${String(i + 1).padStart(2, '0')}-fullcov`,
      domain: t.domain,
      title: t.title,
      excerpt: t.excerpt,
      curatorNote: t.note,
      url: `https://unique-fullcov-${i + 1}.org/2026/essay-${i + 1}`,
      sourceName: `Unique FullCov Journal ${i + 1}`,
      sourceDomain: `unique-fullcov-${i + 1}.org`,
      publishedAt: '2026-12-10',
      score: Number((9.82 - i * 0.03).toFixed(2)),
    })
  );
  kvMap.set(
    getStagingKvKey('2026-12-10'),
    JSON.stringify({
      editionDate: '2026-12-10',
      updatedAt: '2026-12-10T10:00:00.000Z',
      shardsScanned: [0, 1, 2, 3, 4, 5],
      totalScannedSources: 80,
      totalEvaluatedCandidates: 42,
      candidates: staged12,
    })
  );
  const fullMuralB64 = Buffer.from(JSON.stringify(muralStateOut), 'utf8').toString('base64');
  let full12AiCalls = 0;
  const publish12Res = await executePublishCuration(
    {
      AI: {
        async run() {
          full12AiCalls += 1;
          return { image: MOCK_PNG_BASE64 };
        },
      },
      COMMUNITY_KV: mockKv,
      GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
      GITHUB_BRANCH: 'main',
      GITHUB_TOKEN: 'ghp_test_token',
      CURATOR_MODE: 'direct',
      LLM_PROVIDER: 'heuristic',
      WORKERS_AI_IMAGE_MODEL: DEFAULT_WORKERS_AI_IMAGE_MODEL,
      ENABLE_WORKERS_AI_ARTWORK: 'false',
      SHARD_COUNT: '12',
      MAX_HTML_FETCHES: '1',
      MAX_PUBLISH_SUBREQUESTS: '44',
      SCORE_THRESHOLD: '9.2',
    },
    {
      overrideShardIndex: 3,
      nowMs: Date.parse('2026-12-10T12:00:00Z'),
      enableArtwork: true, // Simulates explicit manual `POST /run?mode=publish&artwork=1` override!
      fetchImpl: async (url, init) => {
        const u = String(url);
        const method = (init?.method || 'GET').toUpperCase();
        if (u.includes('api.github.com')) {
          if (u.includes('/contents/src/data/picks/latest-index.json')) {
            return new Response(JSON.stringify({ content: latestIdxB64, encoding: 'base64' }), { status: 200 });
          }
          if (u.includes('/contents/public/daily/mural-state.json')) {
            return new Response(JSON.stringify({ content: fullMuralB64, encoding: 'base64' }), { status: 200 });
          }
          if (u.includes('/git/ref/heads/main') && method === 'GET') {
            return new Response(JSON.stringify({ object: { sha: 'base-sha-12' } }), { status: 200 });
          }
          if (u.includes('/git/commits/base-sha-12') && method === 'GET') {
            return new Response(JSON.stringify({ tree: { sha: 'base-tree-12' } }), { status: 200 });
          }
          if (u.includes('/git/blobs') && method === 'POST') {
            return new Response(JSON.stringify({ sha: `blob-12-${full12AiCalls}` }), { status: 201 });
          }
          if (u.includes('/git/trees') && method === 'POST') {
            return new Response(JSON.stringify({ sha: 'new-tree-12' }), { status: 201 });
          }
          if (u.includes('/git/commits') && method === 'POST') {
            return new Response(
              JSON.stringify({ sha: 'new-commit-12', html_url: 'https://github.com/test/commit/12' }),
              { status: 201 }
            );
          }
          if (u.includes('/git/refs/heads/main') && method === 'PATCH') {
            return new Response(JSON.stringify({ object: { sha: 'new-commit-12' } }), { status: 200 });
          }
          return new Response('{}', { status: 404 });
        }
        return new Response('<rss version="2.0"><channel></channel></rss>', { status: 200 });
      },
    }
  );
  assert.equal(publish12Res.ok, true);
  assert.equal(publish12Res.committed, true);
  assert.ok(publish12Res.subrequestsUsed <= 44, `Capped publish subrequests (${publish12Res.subrequestsUsed}) must stay <= 44`);
  assert.equal(publish12Res.discovery.merge.added.length, 5, 'executePublishCuration must cap daily publish merge at 5 picks/day');
  assert.equal(publish12Res.artwork?.picksRequested, 5, 'executePublishCuration must cap pick artwork at 5/day');
  assert.equal(publish12Res.artwork?.picksGenerated, 5, 'All 5 published picks must get illustrations');
  assert.equal(publish12Res.artwork?.muralBackfillRequested, 0, 'Steady-state fully illustrated mural needs 0 backfills');
  assert.equal(full12AiCalls, 8, '1 Hero + 2 Mural + 5 Picks = 8 images');
  ok(
    `20:00 CST Publish E2E (12 staged -> 5/day cap) enforced merge + artwork cap cleanly (subrequests=${publish12Res.subrequestsUsed}/44)`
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

  let degradedTreeEntries = [];
  const degradedPublish = await executePublishCuration(
    {
      AI: {
        async run() {
          throw new Error('4006: you have used up your daily free allocation of 10,000 neurons');
        },
      },
      COMMUNITY_KV: mockKv,
      GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
      GITHUB_BRANCH: 'main',
      GITHUB_TOKEN: 'ghp_test_token',
      CURATOR_MODE: 'direct',
      LLM_PROVIDER: 'heuristic',
      ENABLE_WORKERS_AI_ARTWORK: 'true',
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
            const payload = JSON.parse(String(init?.body || '{}'));
            degradedTreeEntries = payload.tree || [];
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
  assert.equal(degradedPublish.committed, true, '4006/429 Workers AI failure must NEVER block daily publish commit');
  assert.equal(degradedPublish.artwork?.quotaExhausted, true);
  assert.equal(degradedPublish.artwork?.generatedCount, 0);
  const degradedPaths = new Set(degradedTreeEntries.map((e) => e.path));
  assert.ok(degradedPaths.has('src/data/picks/2026-12-09.json'), 'Daily picks JSON must still commit on 4006 outage');
  assert.ok(
    !degradedPaths.has('public/daily/latest.json'),
    'Zero-artwork 4006 outage must NOT overwrite public/daily/latest.json with empty hero/picks'
  );
  assert.ok(
    !degradedPaths.has('public/daily/mural-state.json'),
    'Zero-artwork 4006 outage must NOT overwrite public/daily/mural-state.json'
  );

  // (7) Cover-only publish (0 new picks) must NEVER call Workers AI or touch latest.json / mural-state.json
  let coverOnlyAiCalls = 0;
  let coverOnlyTreeEntries = [];
  const coverOnlyPublish = await executePublishCuration(
    {
      AI: {
        async run() {
          coverOnlyAiCalls += 1;
          return { image: MOCK_PNG_BASE64 };
        },
      },
      COMMUNITY_KV: mockKv,
      GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
      GITHUB_BRANCH: 'main',
      GITHUB_TOKEN: 'ghp_test_token',
      CURATOR_MODE: 'direct',
      LLM_PROVIDER: 'heuristic',
      ENABLE_WORKERS_AI_ARTWORK: 'true',
      SHARD_COUNT: '12',
      MAX_HTML_FETCHES: '0',
      MAX_PUBLISH_SUBREQUESTS: '44',
      SCORE_THRESHOLD: '9.2',
    },
    {
      overrideShardIndex: 2,
      nowMs: Date.parse('2026-12-11T12:00:00Z'),
      fetchImpl: async (url, init) => {
        const u = String(url);
        const method = (init?.method || 'GET').toUpperCase();
        if (u.includes('api.github.com')) {
          if (u.includes('/contents/src/data/picks/latest-index.json')) {
            return new Response(JSON.stringify({ content: latestIdxB64, encoding: 'base64' }), { status: 200 });
          }
          if (u.includes('/git/ref/heads/main') && method === 'GET') {
            return new Response(JSON.stringify({ object: { sha: 'base-sha-cov' } }), { status: 200 });
          }
          if (u.includes('/git/commits/base-sha-cov') && method === 'GET') {
            return new Response(JSON.stringify({ tree: { sha: 'base-tree-cov' } }), { status: 200 });
          }
          if (u.includes('/git/trees') && method === 'POST') {
            const payload = JSON.parse(String(init?.body || '{}'));
            coverOnlyTreeEntries = payload.tree || [];
            return new Response(JSON.stringify({ sha: 'new-tree-cov' }), { status: 201 });
          }
          if (u.includes('/git/commits') && method === 'POST') {
            return new Response(JSON.stringify({ sha: 'new-commit-cov', html_url: 'https://github.com/test/commit/cov' }), { status: 201 });
          }
          if (u.includes('/git/refs/heads/main') && method === 'PATCH') {
            return new Response(JSON.stringify({ object: { sha: 'new-commit-cov' } }), { status: 200 });
          }
          return new Response('{}', { status: 404 });
        }
        return new Response('<rss version="2.0"><channel></channel></rss>', { status: 200 });
      },
    }
  );
  assert.equal(coverOnlyPublish.committed, true);
  assert.equal(coverOnlyPublish.reason, 'daily-cover-rotated');
  assert.equal(coverOnlyAiCalls, 0, 'Cover-only commit with 0 new picks must NOT waste Workers AI neurons');
  const coverOnlyPaths = new Set(coverOnlyTreeEntries.map((e) => e.path));
  assert.ok(!coverOnlyPaths.has('public/daily/latest.json'), 'Cover-only commit must NOT overwrite latest.json');
  assert.ok(!coverOnlyPaths.has('public/daily/mural-state.json'), 'Cover-only commit must NOT overwrite mural-state.json');
  ok('Full-4006/429 Workers AI outage & cover-only publish safely preserve latest.json and mural-state.json');

  console.log(`\nAll ${passed} daily Moebius artwork & mural rotation tests passed!`);
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
