#!/usr/bin/env node
/**
 * Unit & integration test suite for R2 daily artwork integration (`src/lib/daily-art.ts`,
 * `src/lib/daily-manifest-adapter.ts`, `src/lib/daily-art-client.ts`, and `public/daily/r2-overrides.json`).
 *
 * Covers:
 *  1. `adaptR2Manifest()` — Mode A (full 8 images: hero, 01..05, panel-01, panel-NOW)
 *     including missing `url` fallback, short issue (<5 picks) bounds safety, and legacy format compat.
 *  2. `adaptR2Manifest()` — Mode B (`r2-overrides.json`: releases all 8 NO. 005 images with zero skips,
 *     applies `cacheBustByDate` (`?v=20261209-1453` on hero/01/04, `?v=20261209-1322` on 02/03, none on 05),
 *     keeps 01..05 pinned strictly to their exact picks, and sets `trimBorder: true` ONLY on panel-NOW).
 *  3. `toDailyArt()` — keeps R2 `https://...` URLs verbatim (never prepends `/daily/` or calls `fs.readFileSync`),
 *     preserves `?v=<sha256_8>` on local `/daily/...` files.
 *  4. Full 4-level fallback chain (`loadDailyManifest`, `resolveDailyHero`, `resolvePickIllustration`,
 *     `resolveDailyMuralPanel`):
 *     - Level 1: R2 HTTP 200 wins over carried-forward local `panel.imageUrl` and `latest.json`
 *     - Level 2: R2 404/timeout -> local `public/daily/<date>/manifest.json`
 *     - Level 3: R2 404 + no local `<date>` -> `public/daily/latest.json` -> scans newest valid local `<date>/manifest.json`
 *       even when `latest.json` points to a date with no local files on disk
 *     - Level 4: R2 404 + empty `public/daily/` -> returns null cleanly so static fallback takes over
 *  5. Browser auto-swap helpers (`computeCandidateDates`, `fetchManifestWithCorsDefense`):
 *     - Pinned archived edition page never swaps to today
 *     - Homepage checks newer Beijing 20:00 date then SSR date, never downgrades
 *     - CORS defense tries `/api/daily-manifest?date=...` first, skips direct R2 if proxy succeeds,
 *       falls back to direct R2 on 404, and returns null silently when both fail.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  adaptR2Manifest,
  clearDailyManifestCache,
  DEFAULT_ENTRY_COVER_R2_DATE,
  DEFAULT_ENTRY_COVER_R2_URL,
  getR2Overrides,
  getR2PublicBase,
  loadDailyManifest,
  resolveDailyEntryCover,
  resolveDailyHero,
  resolveDailyMuralPanel,
  resolvePickIllustration,
  toDailyArt,
} from '../src/lib/daily-art.ts';
import { applyCacheBustVersion } from '../src/lib/daily-manifest-adapter.ts';
import {
  computeCandidateDates,
  fetchManifestWithCorsDefense,
  shouldReplaceAssetSrc,
  swapEntryCover,
  swapMuralPanels,
} from '../src/lib/daily-art-client.ts';
import { optimizeR2Images } from './optimize-r2-images.mjs';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

const LIVE_NO005_RAW = {
  date: '2026-12-09',
  issue: 'NO. 005',
  images: [
    { file: 'hero.webp', kind: 'hero', url: 'https://images.kraftwerk.site/daily/2026-12-09/hero.webp' },
    { file: '01.webp', kind: 'article', url: 'https://images.kraftwerk.site/daily/2026-12-09/01.webp' },
    { file: '02.webp', kind: 'article', url: 'https://images.kraftwerk.site/daily/2026-12-09/02.webp' },
    { file: '03.webp', kind: 'article', url: 'https://images.kraftwerk.site/daily/2026-12-09/03.webp' },
    { file: '04.webp', kind: 'article', url: 'https://images.kraftwerk.site/daily/2026-12-09/04.webp' },
    { file: '05.webp', kind: 'article', url: 'https://images.kraftwerk.site/daily/2026-12-09/05.webp' },
    { file: 'panel-NOW.webp', kind: 'panel', url: 'https://images.kraftwerk.site/daily/2026-12-09/panel-NOW.webp' },
    { file: 'panel-01.webp', kind: 'panel', url: 'https://images.kraftwerk.site/daily/2026-12-09/panel-01.webp' },
  ],
};

const NO005_ISSUE = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'src', 'data', 'picks', '2026-12-09.json'), 'utf8')
);
const NO005_PICKS = [...NO005_ISSUE.picks].sort((a, b) => b.score - a.score);

const REPO_OVERRIDES = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'public', 'daily', 'r2-overrides.json'), 'utf8')
);

console.log('=== Daily Art R2 Integration & 4-Level Fallback Unit Tests ===');

await test('1. adaptR2Manifest Mode A (ignoreOverrides) maps all 8 NO. 005 R2 images accurately', () => {
  const adapted = adaptR2Manifest(LIVE_NO005_RAW, {
    date: '2026-12-09',
    picks: NO005_PICKS,
    overrides: REPO_OVERRIDES,
    ignoreOverrides: true,
    source: 'r2',
  });
  assert.ok(adapted, 'adapted manifest should not be null');
  assert.equal(adapted.issueDate, '2026-12-09');
  assert.equal(adapted.issue, 'NO. 005');
  assert.equal(adapted.hero?.src, 'https://images.kraftwerk.site/daily/2026-12-09/hero.webp');
  assert.equal(adapted.articleImages?.length, 5);
  assert.equal(adapted.picks?.[NO005_PICKS[0].id]?.src, 'https://images.kraftwerk.site/daily/2026-12-09/01.webp');
  assert.equal(adapted.picks?.[NO005_PICKS[1].id]?.src, 'https://images.kraftwerk.site/daily/2026-12-09/02.webp');
  assert.equal(adapted.picks?.[NO005_PICKS[2].id]?.src, 'https://images.kraftwerk.site/daily/2026-12-09/03.webp');
  assert.equal(adapted.picks?.[NO005_PICKS[3].id]?.src, 'https://images.kraftwerk.site/daily/2026-12-09/04.webp');
  assert.equal(adapted.picks?.['2026-12-09-c1-scottaaronson-blog']?.src, 'https://images.kraftwerk.site/daily/2026-12-09/05.webp');
  assert.equal(adapted.mural?.panels?.['1']?.src, 'https://images.kraftwerk.site/daily/2026-12-09/panel-01.webp');
  assert.equal(adapted.mural?.panels?.['12']?.src, 'https://images.kraftwerk.site/daily/2026-12-09/panel-NOW.webp');
  assert.equal(adapted.mural?.nowPanel, 12);
  assert.equal(adapted.mural?.rotatedPanel, 1);
  assert.equal(Boolean(adapted.mural?.panels?.['12']?.trimBorder), false);
});

await test('2. adaptR2Manifest Mode B (repo r2-overrides.json) releases all 8 NO.005 images, busts cache on hero/01/02/03/04 & trims panel-NOW only', () => {
  const adapted = adaptR2Manifest(LIVE_NO005_RAW, {
    date: '2026-12-09',
    picks: NO005_PICKS,
    overrides: REPO_OVERRIDES,
    source: 'r2',
  });
  assert.ok(adapted, 'adapted manifest should not be null');
  assert.equal(
    adapted.hero?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/hero.webp?v=20261209-1453',
    'hero.webp must be released with ?v=20261209-1453'
  );
  assert.equal(
    adapted.picks?.['2026-12-09-c1-ageofinvention-xyz']?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/01.webp?v=20261209-1453',
    '01.webp must map strictly to 1st pick 2026-12-09-c1-ageofinvention-xyz with ?v=20261209-1453'
  );
  assert.equal(
    adapted.picks?.['2026-12-09-c1-acoup-blog']?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/02.webp?v=20261209-1322',
    '02.webp must map strictly to 2nd pick 2026-12-09-c1-acoup-blog with ?v=20261209-1322'
  );
  assert.equal(
    adapted.picks?.['2026-12-09-c1-asimov-press']?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/03.webp?v=20261209-1322',
    '03.webp must map strictly to 3rd pick 2026-12-09-c1-asimov-press with ?v=20261209-1322'
  );
  assert.equal(
    adapted.picks?.['2026-12-09-c2-programmablemutter-com']?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/04.webp?v=20261209-1453',
    '04.webp must map strictly to 4th pick 2026-12-09-c2-programmablemutter-com with ?v=20261209-1453'
  );
  assert.equal(
    adapted.picks?.['2026-12-09-c1-scottaaronson-blog']?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/05.webp',
    '05.webp must map strictly to 5th pick 2026-12-09-c1-scottaaronson-blog without unsolicited ?v='
  );
  assert.equal(
    adapted.articleImages?.[0]?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/01.webp?v=20261209-1453'
  );
  assert.equal(
    adapted.articleImages?.[1]?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/02.webp?v=20261209-1322'
  );
  assert.equal(
    adapted.articleImages?.[2]?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/03.webp?v=20261209-1322'
  );
  assert.equal(
    adapted.articleImages?.[3]?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/04.webp?v=20261209-1453'
  );
  assert.equal(adapted.articleImages?.[4]?.src, 'https://images.kraftwerk.site/daily/2026-12-09/05.webp');
  assert.equal(adapted.mural?.panels?.['1']?.src, 'https://images.kraftwerk.site/daily/2026-12-09/panel-01.webp');
  assert.equal(Boolean(adapted.mural?.panels?.['1']?.trimBorder), false, 'panel-01 must NOT be border-trimmed');
  assert.equal(adapted.mural?.panels?.['12']?.src, 'https://images.kraftwerk.site/daily/2026-12-09/panel-NOW.webp');
  assert.equal(adapted.mural?.panels?.['12']?.trimBorder, true, 'panel-NOW must have trimBorder: true');
});

await test('2b. applyCacheBustVersion & cacheBustByDate handle overwrite, case-insensitive basename, query/hash preservation & no duplicate ?v=', () => {
  assert.equal(
    applyCacheBustVersion('https://images.kraftwerk.site/daily/2026-12-09/02.webp', '20261209-1322'),
    'https://images.kraftwerk.site/daily/2026-12-09/02.webp?v=20261209-1322'
  );
  assert.equal(
    applyCacheBustVersion('https://images.kraftwerk.site/daily/2026-12-09/02.webp?v=old-1215', '20261209-1322'),
    'https://images.kraftwerk.site/daily/2026-12-09/02.webp?v=20261209-1322',
    'existing ?v= must be overwritten without duplicating v='
  );
  assert.equal(
    applyCacheBustVersion('https://images.kraftwerk.site/daily/2026-12-09/02.webp?foo=1&v=a&v=b#sec', '20261209-1322'),
    'https://images.kraftwerk.site/daily/2026-12-09/02.webp?foo=1&v=20261209-1322#sec'
  );

  // Case-insensitive basename matching across hero, article, and mural panels, plus pre-existing ?v= in manifest URL
  const mixedCaseRaw = {
    date: '2026-12-09',
    issue: 'NO. 005',
    images: [
      { file: 'HERO.WEBP', kind: 'hero', url: 'https://images.kraftwerk.site/daily/2026-12-09/hero.webp?v=stale' },
      { file: '02.WEBP', kind: 'article', url: 'https://images.kraftwerk.site/daily/2026-12-09/02.webp?v=20261209-1215' },
      { file: 'panel-now.webp', kind: 'panel', url: 'https://images.kraftwerk.site/daily/2026-12-09/panel-NOW.webp' },
    ],
  };
  const customOverrides = {
    cacheBustByDate: {
      '2026-12-09': {
        'hero.webp': 'v-hero-1',
        '02.webp': '20261209-1322',
        'PANEL-NOW.WEBP': 'v-now-2',
      },
    },
  };
  const adaptedCustom = adaptR2Manifest(mixedCaseRaw, {
    date: '2026-12-09',
    picks: NO005_PICKS,
    overrides: customOverrides,
    source: 'r2',
  });
  assert.equal(adaptedCustom?.hero?.src, 'https://images.kraftwerk.site/daily/2026-12-09/hero.webp?v=v-hero-1');
  assert.equal(
    adaptedCustom?.picks?.['2026-12-09-c1-acoup-blog']?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/02.webp?v=20261209-1322'
  );
  assert.equal(
    adaptedCustom?.mural?.panels?.['12']?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/panel-NOW.webp?v=v-now-2'
  );

  // Idempotent / non-duplicating client swap checks
  assert.equal(
    shouldReplaceAssetSrc(
      'https://images.kraftwerk.site/daily/2026-12-09/02.webp?v=20261209-1322',
      'https://images.kraftwerk.site/daily/2026-12-09/02.webp?v=20261209-1322'
    ),
    false,
    'identical ?v= URLs must not trigger redundant swap'
  );
  assert.equal(
    shouldReplaceAssetSrc(
      'https://images.kraftwerk.site/daily/2026-12-09/02.webp',
      'https://images.kraftwerk.site/daily/2026-12-09/02.webp?v=20261209-1322'
    ),
    true,
    'unversioned URL must upgrade to cache-busted ?v= URL'
  );
  assert.equal(
    shouldReplaceAssetSrc(
      'https://images.kraftwerk.site/daily/2026-12-09/02.webp?v=20261209-1215',
      'https://images.kraftwerk.site/daily/2026-12-09/02.webp?v=20261209-1322'
    ),
    true,
    'older ?v= URL must upgrade to newer ?v= URL'
  );
});

await test('3. adaptR2Manifest handles missing url field, <5 picks without out-of-bounds, and legacy 2026-12-07 format', () => {
  const noUrlRaw = {
    date: '2026-12-10',
    issue: 'NO. 006',
    images: [
      { file: 'hero.webp', kind: 'hero' },
      { file: '01.webp', kind: 'article' },
      { file: '02.webp', kind: 'article' },
      { file: '05.webp', kind: 'article' },
      { file: 'panel-NOW.webp', kind: 'panel' },
      { file: 'panel-02.webp', kind: 'panel' },
    ],
  };
  const shortPicks = [
    { id: 'pick-a', title: 'Article A' },
    { id: 'pick-b', title: 'Article B' },
  ];
  const adapted = adaptR2Manifest(noUrlRaw, {
    r2Base: 'https://cdn.example.com/',
    picks: shortPicks,
    fallbackMuralPanels: {
      '1': { src: '/daily/2026-12-07/mural-panel-01.png' },
      '2': { src: '/daily/2026-12-07/mural-panel-02.png' },
    },
    source: 'r2',
  });
  assert.equal(adapted?.hero?.src, 'https://cdn.example.com/daily/2026-12-10/hero.webp');
  assert.equal(adapted?.picks?.['pick-a']?.src, 'https://cdn.example.com/daily/2026-12-10/01.webp');
  assert.equal(adapted?.picks?.['pick-b']?.src, 'https://cdn.example.com/daily/2026-12-10/02.webp');
  assert.equal(Object.keys(adapted?.picks || {}).length, 2, 'extra article images beyond issue picks length must not crash or create undefined keys');
  assert.equal(adapted?.mural?.panels?.['2']?.src, 'https://cdn.example.com/daily/2026-12-10/panel-02.webp');
  assert.equal(adapted?.mural?.panels?.['1']?.src, '/daily/2026-12-07/mural-panel-01.png', 'untouched panels keep fallback');
  assert.equal(adapted?.mural?.panels?.['12']?.src, 'https://cdn.example.com/daily/2026-12-10/panel-NOW.webp');

  const legacyRaw = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'public', 'daily', '2026-12-07', 'manifest.json'), 'utf8')
  );
  const legacyAdapted = adaptR2Manifest(legacyRaw, { date: '2026-12-07', source: 'local' });
  assert.equal(legacyAdapted?.issueDate, '2026-12-07');
  assert.equal(legacyAdapted?.hero?.src, '/daily/2026-12-07/hero.png');
  assert.equal(
    legacyAdapted?.picks?.['2026-12-07-01-henrikkarlsson-xyz']?.src,
    '/daily/2026-12-07/pick-01-bliss-beyond-boredom.png'
  );
  assert.equal(legacyAdapted?.mural?.panels?.['1']?.src, '/daily/2026-12-07/mural-panel-01.png');
  assert.equal(legacyAdapted?.mural?.panels?.['12']?.src, '/daily/2026-12-07/mural-panel-12-now.png');
});

await test('4. toDailyArt preserves R2 https URLs verbatim and hashes local /daily/ files', () => {
  const remote = toDailyArt('https://images.kraftwerk.site/daily/2026-12-09/hero.webp');
  assert.equal(remote, 'https://images.kraftwerk.site/daily/2026-12-09/hero.webp');
  assert.ok(!remote.includes('?v='), 'remote URL must never get local sha256 ?v= hash');
  assert.ok(!remote.startsWith('/daily/'), 'remote URL must never get /daily/ prepended');

  const localHashed = toDailyArt('/daily/2026-12-07/hero.png');
  assert.match(localHashed, /^\/daily\/2026-12-07\/hero\.png\?v=[0-9a-f]{8}$/);
});

await test('5. R2_PUBLIC_BASE env & repo r2-overrides.json loader work cleanly', () => {
  assert.equal(getR2PublicBase('https://images.kraftwerk.site///'), 'https://images.kraftwerk.site');
  const loadedOverrides = getR2Overrides();
  assert.deepEqual(loadedOverrides?.skipByDate?.['2026-12-09'] ?? [], []);
  assert.deepEqual(loadedOverrides?.trimBorderByDate?.['2026-12-09'], ['panel-NOW.webp']);
  assert.deepEqual(loadedOverrides?.cacheBustByDate?.['2026-12-09'], {
    'hero.webp': '20261209-1453',
    '01.webp': '20261209-1453',
    '02.webp': '20261209-1322',
    '03.webp': '20261209-1322',
    '04.webp': '20261209-1453',
  });
});

await test('6. 4-Level Fallback Chain: Level 1 (R2 200) -> Level 2 (local date) -> Level 3 (latest + scan) -> Level 4 (null)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kw-daily-art-'));
  try {
    const pubDir = path.join(tmpDir, 'public');
    const daily07 = path.join(pubDir, 'daily', '2026-12-07');
    fs.mkdirSync(daily07, { recursive: true });
    fs.writeFileSync(path.join(daily07, 'hero.png'), Buffer.from('fake-png-hero-07'));
    fs.writeFileSync(path.join(daily07, 'pick-01.png'), Buffer.from('fake-png-pick-01'));
    fs.writeFileSync(path.join(daily07, 'mural-01.png'), Buffer.from('fake-png-mural-01'));
    fs.writeFileSync(path.join(daily07, 'mural-12.png'), Buffer.from('fake-png-mural-12'));

    const manifest07 = {
      issueDate: '2026-12-07',
      hero: { src: '/daily/2026-12-07/hero.png', alt: 'Local 07 Hero' },
      picks: { 'p-07-1': { src: '/daily/2026-12-07/pick-01.png', alt: 'Local 07 Pick' } },
      mural: {
        rotatedPanel: 1,
        nowPanel: 12,
        panels: {
          '1': { src: '/daily/2026-12-07/mural-01.png', alt: 'Local Panel 1' },
          '12': { src: '/daily/2026-12-07/mural-12.png', alt: 'Local Panel 12' },
        },
      },
    };
    fs.writeFileSync(path.join(daily07, 'manifest.json'), JSON.stringify(manifest07));
    // Intentionally point latest.json to 2026-12-09 (which has NO local PNG files!) to test Level 3 dir scan!
    fs.writeFileSync(
      path.join(pubDir, 'daily', 'latest.json'),
      JSON.stringify({
        issueDate: '2026-12-09',
        hero: { src: '/daily/2026-12-09/missing-hero.png', alt: 'Missing' },
      })
    );

    const mockFetchOk = async (url) => {
      if (String(url).includes('/daily/2026-12-09/manifest.json')) {
        return new Response(JSON.stringify(LIVE_NO005_RAW), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    };
    const mockFetch404 = async () => new Response('Not Found', { status: 404 });

    // Level 1 (Mode A: full R2 overrides carried-forward panel.imageUrl)
    clearDailyManifestCache();
    const heroL1 = await resolveDailyHero(NO005_ISSUE, true, {
      publicDir: pubDir,
      fetchImpl: mockFetchOk,
      ignoreOverrides: true,
    });
    assert.equal(heroL1?.src, 'https://images.kraftwerk.site/daily/2026-12-09/hero.webp');

    const panel12L1 = await resolveDailyMuralPanel(
      { imageUrl: '/daily/2026-12-07/mural-12.png', alt: 'Stale carried forward' },
      11,
      '2026-12-09',
      true,
      { publicDir: pubDir, fetchImpl: mockFetchOk, overrides: REPO_OVERRIDES }
    );
    assert.equal(panel12L1?.src, 'https://images.kraftwerk.site/daily/2026-12-09/panel-NOW.webp');
    assert.equal(panel12L1?.trimBorder, true);

    // Level 1 -> Level 3 (synthetic skipByDate: hero.webp skipped on 2026-12-09 -> scans down to usable local 2026-12-07!)
    const heroModeB = await resolveDailyHero(NO005_ISSUE, true, {
      publicDir: pubDir,
      fetchImpl: mockFetchOk,
      overrides: { skipByDate: { '2026-12-09': ['hero.webp'] } },
    });
    assert.match(heroModeB?.src || '', /^\/daily\/2026-12-07\/hero\.png\?v=[0-9a-f]{8}$/);

    // Level 2 (R2 404 for 2026-12-07 -> falls back to local public/daily/2026-12-07/manifest.json)
    const m07 = await loadDailyManifest('2026-12-07', {
      publicDir: pubDir,
      fetchImpl: mockFetch404,
    });
    assert.match(m07?.hero?.src || '', /^\/daily\/2026-12-07\/hero\.png\?v=[0-9a-f]{8}$/);
    const p07 = await resolvePickIllustration(
      { id: 'p-07-1', title: 'Local Pick' },
      '2026-12-07',
      false,
      { publicDir: pubDir, fetchImpl: mockFetch404 }
    );
    assert.match(p07?.src || '', /^\/daily\/2026-12-07\/pick-01\.png\?v=[0-9a-f]{8}$/);

    // Level 3 (R2 404 for 2026-12-09 + latest.json points to missing files -> scans newest valid local dir 2026-12-07)
    const heroL3 = await resolveDailyHero(NO005_ISSUE, true, {
      publicDir: pubDir,
      fetchImpl: mockFetch404,
    });
    assert.match(heroL3?.src || '', /^\/daily\/2026-12-07\/hero\.png\?v=[0-9a-f]{8}$/);

    const panel12L3 = await resolveDailyMuralPanel(undefined, 11, '2026-12-09', true, {
      publicDir: pubDir,
      fetchImpl: mockFetch404,
    });
    assert.match(panel12L3?.src || '', /^\/daily\/2026-12-07\/mural-12\.png\?v=[0-9a-f]{8}$/);
    assert.equal(Boolean(panel12L3?.trimBorder), false);

    // Level 4 (R2 404 + empty public/daily/ -> returns null cleanly so static hero-stills / SVG fallbacks take over)
    const emptyPub = path.join(tmpDir, 'empty-public');
    fs.mkdirSync(emptyPub, { recursive: true });
    const heroL4 = await resolveDailyHero(NO005_ISSUE, true, {
      publicDir: emptyPub,
      fetchImpl: mockFetch404,
    });
    assert.equal(heroL4, null, 'Level 4 hero must return null so caller falls back to hero-stills.json');
    const panelL4 = await resolveDailyMuralPanel(undefined, 11, '2026-12-09', true, {
      publicDir: emptyPub,
      fetchImpl: mockFetch404,
    });
    assert.equal(panelL4, null, 'Level 4 mural must return null so caller falls back to /data/mural-panel-12.svg');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await test('7. Browser client candidate dates & CORS-defense fetch chain work as specified', async () => {
  // Pinned archived edition page only ever requests its own date
  assert.deepEqual(
    computeCandidateDates({
      pageDate: '2026-12-07',
      isPinned: true,
      nowMs: Date.parse('2026-12-10T13:00:00Z'),
    }),
    ['2026-12-07']
  );

  // Homepage after 20:00 Beijing next day checks new date first, then falls back to SSR date
  assert.deepEqual(
    computeCandidateDates({
      pageDate: '2026-12-09',
      isPinned: false,
      nowMs: Date.parse('2026-12-10T13:00:00Z'), // 21:00 CST on 2026-12-10
    }),
    ['2026-12-10', '2026-12-09']
  );

  // Homepage before 20:00 Beijing never downgrades a newer SSR edition
  assert.deepEqual(
    computeCandidateDates({
      pageDate: '2026-12-09',
      isPinned: false,
      nowMs: Date.parse('2026-12-09T06:00:00Z'), // 14:00 CST -> editorial date 2026-12-08 < pageDate 2026-12-09
    }),
    ['2026-12-09']
  );

  // CORS defense: proxy succeeds -> direct R2 is NOT even called, overrides respected
  const calledUrls1 = [];
  const proxyOkFetch = async (url) => {
    calledUrls1.push(String(url));
    if (String(url).startsWith('/api/daily-manifest?date=2026-12-09')) {
      return new Response(JSON.stringify(LIVE_NO005_RAW), { status: 200 });
    }
    return new Response('nope', { status: 500 });
  };
  const mProxy = await fetchManifestWithCorsDefense('2026-12-09', {
    overrides: REPO_OVERRIDES,
    fetchImpl: proxyOkFetch,
  });
  assert.equal(calledUrls1.length, 1, 'When same-origin proxy succeeds, direct R2 must not be called');
  assert.equal(calledUrls1[0], '/api/daily-manifest?date=2026-12-09');
  assert.equal(
    mProxy?.hero?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/hero.webp?v=20261209-1453',
    'Client proxy path must release hero.webp with cacheBustByDate'
  );
  assert.equal(
    mProxy?.articleImages?.[0]?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/01.webp?v=20261209-1453',
    'Client proxy path must release 01.webp with cacheBustByDate'
  );
  assert.equal(
    mProxy?.articleImages?.[1]?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/02.webp?v=20261209-1322',
    'Client proxy path must apply cacheBustByDate to 02.webp'
  );
  assert.equal(
    mProxy?.articleImages?.[2]?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/03.webp?v=20261209-1322',
    'Client proxy path must apply cacheBustByDate to 03.webp'
  );
  assert.equal(
    mProxy?.articleImages?.[3]?.src,
    'https://images.kraftwerk.site/daily/2026-12-09/04.webp?v=20261209-1453',
    'Client proxy path must release 04.webp with cacheBustByDate'
  );
  assert.equal(mProxy?.articleImages?.[4]?.src, 'https://images.kraftwerk.site/daily/2026-12-09/05.webp');
  assert.equal(mProxy?.mural?.panels?.['12']?.trimBorder, true);

  // CORS defense: proxy 404 -> falls back to direct R2
  const calledUrls2 = [];
  const proxy404R2OkFetch = async (url) => {
    calledUrls2.push(String(url));
    if (String(url).startsWith('/api/daily-manifest')) {
      return new Response('Not Found', { status: 404 });
    }
    if (String(url) === 'https://images.kraftwerk.site/daily/2026-12-09/manifest.json') {
      return new Response(JSON.stringify(LIVE_NO005_RAW), { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  };
  const mDirect = await fetchManifestWithCorsDefense('2026-12-09', {
    overrides: REPO_OVERRIDES,
    fetchImpl: proxy404R2OkFetch,
  });
  assert.deepEqual(calledUrls2, [
    '/api/daily-manifest?date=2026-12-09',
    'https://images.kraftwerk.site/daily/2026-12-09/manifest.json',
  ]);
  assert.equal(mDirect?.mural?.panels?.['1']?.src, 'https://images.kraftwerk.site/daily/2026-12-09/panel-01.webp');

  // CORS defense: both fail (CORS TypeError + 404) -> returns null silently, never throws
  const bothFailFetch = async () => {
    throw new TypeError('Failed to fetch (CORS blocked)');
  };
  const mFail = await fetchManifestWithCorsDefense('2026-12-09', {
    fetchImpl: bothFailFetch,
  });
  assert.equal(mFail, null);
});

await test('8. _r2opt same-origin mirror lookup, originSrc preservation, anti-downgrade client guard & new-image hot-swap', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kw-r2opt-test-'));
  try {
    const pubDir = path.join(tmpDir, 'public');
    const optDir = path.join(pubDir, '_r2opt', '2026-12-09');
    fs.mkdirSync(optDir, { recursive: true });
    fs.writeFileSync(path.join(optDir, 'hero-11223344.webp'), Buffer.from('fake-opt-hero'));
    fs.writeFileSync(path.join(optDir, '01-aabbccdd.webp'), Buffer.from('fake-opt-01'));
    fs.writeFileSync(path.join(optDir, 'panel-NOW-deadbeef.webp'), Buffer.from('fake-opt-now'));
    // Intentionally omit 02-missing.webp from disk to verify broken manifest entry gracefully falls back to R2 URL

    const heroOrigin = 'https://images.kraftwerk.site/daily/2026-12-09/hero.webp?v=20261209-1453';
    const pick01Origin = 'https://images.kraftwerk.site/daily/2026-12-09/01.webp?v=20261209-1453';
    const pick02Origin = 'https://images.kraftwerk.site/daily/2026-12-09/02.webp?v=20261209-1322';
    const panelNowOrigin = 'https://images.kraftwerk.site/daily/2026-12-09/panel-NOW.webp';

    fs.writeFileSync(
      path.join(pubDir, '_r2opt', 'manifest.json'),
      JSON.stringify({
        version: 1,
        entries: {
          [heroOrigin]: {
            src: '/_r2opt/2026-12-09/hero-11223344.webp',
            kind: 'hero',
            width: 1600,
            height: 686,
            bytes: 98000,
            originalBytes: 510000,
          },
          [pick01Origin]: {
            src: '/_r2opt/2026-12-09/01-aabbccdd.webp',
            kind: 'article',
            width: 760,
            height: 507,
            bytes: 52000,
            originalBytes: 620000,
          },
          [pick02Origin]: {
            src: '/_r2opt/2026-12-09/02-00000000.webp',
            kind: 'article',
            width: 760,
            height: 507,
            bytes: 49000,
            originalBytes: 590000,
          },
          [panelNowOrigin]: {
            src: '/_r2opt/2026-12-09/panel-NOW-deadbeef.webp',
            kind: 'panel',
            width: 760,
            height: 507,
            bytes: 47000,
            originalBytes: 540000,
          },
        },
      })
    );

    const mockFetchR2 = async (url) => {
      if (String(url).includes('/daily/2026-12-09/manifest.json')) {
        return new Response(JSON.stringify(LIVE_NO005_RAW), { status: 200 });
      }
      if (String(url).includes('/daily/2026-12-05/manifest.json')) {
        return new Response(
          JSON.stringify({
            date: '2026-12-05',
            issue: 'NO. 001',
            images: [
              { file: 'hero.webp', kind: 'hero', url: 'https://images.kraftwerk.site/daily/2026-12-05/hero.webp' },
              { file: '01.webp', kind: 'article', url: 'https://images.kraftwerk.site/daily/2026-12-05/01.webp' },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('Not Found', { status: 404 });
    };

    clearDailyManifestCache();
    const heroOpt = await resolveDailyHero(NO005_ISSUE, true, {
      publicDir: pubDir,
      fetchImpl: mockFetchR2,
      overrides: REPO_OVERRIDES,
    });
    assert.equal(heroOpt?.src, '/_r2opt/2026-12-09/hero-11223344.webp');
    assert.equal(heroOpt?.originSrc, heroOrigin);
    assert.equal(heroOpt?.width, 1600);
    assert.equal(heroOpt?.height, 686);

    const pick01Opt = await resolvePickIllustration(NO005_PICKS[0], '2026-12-09', true, {
      publicDir: pubDir,
      fetchImpl: mockFetchR2,
      overrides: REPO_OVERRIDES,
    });
    assert.equal(pick01Opt?.src, '/_r2opt/2026-12-09/01-aabbccdd.webp');
    assert.equal(pick01Opt?.originSrc, pick01Origin);

    // Missing _r2opt file on disk gracefully falls back to canonical R2 URL
    const pick02Fallback = await resolvePickIllustration(NO005_PICKS[1], '2026-12-09', true, {
      publicDir: pubDir,
      fetchImpl: mockFetchR2,
      overrides: REPO_OVERRIDES,
    });
    assert.equal(pick02Fallback?.src, pick02Origin);
    assert.equal(pick02Fallback?.originSrc, pick02Origin);

    // Past edition (2026-12-05) without own panel-* inherits latest (2026-12-09) R2 panel + _r2opt + trimBorder
    const inheritedPanel12 = await resolveDailyMuralPanel(undefined, 11, '2026-12-05', false, {
      publicDir: pubDir,
      latestIssueDate: '2026-12-09',
      fetchImpl: mockFetchR2,
      overrides: REPO_OVERRIDES,
    });
    assert.equal(inheritedPanel12?.src, '/_r2opt/2026-12-09/panel-NOW-deadbeef.webp');
    assert.equal(inheritedPanel12?.originSrc, panelNowOrigin);
    assert.equal(inheritedPanel12?.trimBorder, true);
    assert.equal(inheritedPanel12?.source, 'r2-manifest');

    // Client anti-downgrade guard: same canonical R2 URL skips overwriting fast _r2opt WebP
    assert.equal(
      shouldReplaceAssetSrc('/_r2opt/2026-12-09/01-aabbccdd.webp', pick01Origin, pick01Origin),
      false,
      'must skip replacing same-origin _r2opt image when data-r2-origin-src === targetR2Url'
    );
    assert.equal(
      shouldReplaceAssetSrc(
        '/_r2opt/2026-12-09/01-aabbccdd.webp',
        'https://images.kraftwerk.site/daily/2026-12-09/01.webp',
        pick01Origin
      ),
      false,
      'must not downgrade versioned _r2opt image to unversioned R2 URL'
    );
    // New ?v= or new date from Muse still triggers instant hot-swap
    assert.equal(
      shouldReplaceAssetSrc(
        '/_r2opt/2026-12-09/01-aabbccdd.webp',
        'https://images.kraftwerk.site/daily/2026-12-09/01.webp?v=20261209-2100',
        pick01Origin
      ),
      true,
      'newer ?v= URL must trigger hot-swap over stale _r2opt image'
    );
    assert.equal(
      shouldReplaceAssetSrc(
        '/_r2opt/2026-12-09/hero-11223344.webp',
        'https://images.kraftwerk.site/daily/2026-12-10/hero.webp',
        heroOrigin
      ),
      true,
      'new edition date URL must trigger hot-swap over previous day _r2opt image'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    clearDailyManifestCache();
  }
});

await test('9. optimizeR2Images resizes hero (1600w) & article/panel (760w), reuses ETag cache, and degrades gracefully offline (Mode C)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kw-r2opt-build-'));
  try {
    const pubDir = path.join(tmpDir, 'public');
    const picksDir = path.join(tmpDir, 'picks');
    const cacheDir = path.join(tmpDir, 'cache');
    fs.mkdirSync(path.join(pubDir, 'daily'), { recursive: true });
    fs.mkdirSync(picksDir, { recursive: true });
    fs.writeFileSync(path.join(picksDir, '2026-12-09.json'), JSON.stringify({ date: '2026-12-09', picks: [] }));
    fs.writeFileSync(path.join(pubDir, 'daily', 'r2-overrides.json'), JSON.stringify(REPO_OVERRIDES));

    const bigHero = await sharp({
      create: { width: 2352, height: 1008, channels: 3, background: { r: 240, g: 230, b: 210 } },
    })
      .webp({ quality: 95 })
      .toBuffer();
    const bigCard = await sharp({
      create: { width: 1920, height: 1280, channels: 3, background: { r: 200, g: 220, b: 235 } },
    })
      .webp({ quality: 95 })
      .toBuffer();

    let imageDownloads = 0;
    const mockFetch = async (url, init = {}) => {
      const u = String(url);
      if (u.endsWith('/daily/2026-12-09/manifest.json')) {
        return new Response(
          JSON.stringify({
            date: '2026-12-09',
            issue: 'NO. 005',
            images: [
              { file: 'hero.webp', kind: 'hero', url: 'https://r2.test/daily/2026-12-09/hero.webp' },
              { file: '01.webp', kind: 'article', url: 'https://r2.test/daily/2026-12-09/01.webp' },
              { file: 'panel-NOW.webp', kind: 'panel', url: 'https://r2.test/daily/2026-12-09/panel-NOW.webp' },
            ],
          }),
          { status: 200 }
        );
      }
      const inm = init?.headers?.['If-None-Match'];
      if (inm === '"etag-hero"' || inm === '"etag-card"') {
        return new Response(null, { status: 304 });
      }
      imageDownloads += 1;
      if (u.includes('hero.webp')) {
        return new Response(bigHero, { status: 200, headers: { etag: '"etag-hero"' } });
      }
      return new Response(bigCard, { status: 200, headers: { etag: '"etag-card"' } });
    };

    const run1 = await optimizeR2Images({
      rootDir: tmpDir,
      publicDir: pubDir,
      picksDir,
      cacheDir,
      r2Base: 'https://r2.test',
      fetchImpl: mockFetch,
      silent: true,
    });
    assert.equal(run1.stats.optimizedCount, 3);
    assert.equal(run1.stats.cacheHits, 0);
    assert.equal(imageDownloads, 3);
    const heroEntry = run1.entries['https://r2.test/daily/2026-12-09/hero.webp?v=20261209-1453'];
    const cardEntry = run1.entries['https://r2.test/daily/2026-12-09/01.webp?v=20261209-1453'];
    const panelEntry = run1.entries['https://r2.test/daily/2026-12-09/panel-NOW.webp'];
    assert.ok(heroEntry && heroEntry.width === 1600 && heroEntry.height === 686, 'hero must resize to 1600x686');
    assert.ok(cardEntry && cardEntry.width === 760 && cardEntry.height === 507, 'article card must resize to 760x507');
    assert.ok(panelEntry && panelEntry.width === 760 && panelEntry.height === 507, 'mural panel must resize to 760x507');
    assert.ok(fs.existsSync(path.join(pubDir, heroEntry.src.slice(1))));

    // Second run with ETag 304 must hit local cache with zero new full downloads
    const run2 = await optimizeR2Images({
      rootDir: tmpDir,
      publicDir: pubDir,
      picksDir,
      cacheDir,
      r2Base: 'https://r2.test',
      fetchImpl: mockFetch,
      silent: true,
    });
    assert.equal(run2.stats.optimizedCount, 3);
    assert.equal(run2.stats.cacheHits, 3);
    assert.equal(imageDownloads, 3);

    // Offline Mode C (fetch throws ECONNREFUSED) must degrade cleanly with empty entries and remove stale WebPs
    const runOffline = await optimizeR2Images({
      rootDir: tmpDir,
      publicDir: pubDir,
      picksDir,
      cacheDir,
      r2Base: 'http://127.0.0.1:1',
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:1');
      },
      silent: true,
    });
    assert.equal(runOffline.stats.optimizedCount, 0);
    assert.deepEqual(runOffline.entries, {});
    assert.equal(
      fs.existsSync(path.join(pubDir, heroEntry.src.slice(1))),
      false,
      'offline Mode C must purge stale _r2opt WebP files'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

await test('10. adaptR2Manifest formats Hero captions strictly as NO. xxx · YYYY-MM-DD — <poem> without mechanical suffixes', () => {
  const no005 = adaptR2Manifest(LIVE_NO005_RAW, { date: '2026-12-09', issue: 'NO. 005', source: 'r2' });
  assert.match(no005?.hero?.caption || '', /^NO\. 005 · 2026-12-09 — .+/);
  assert.equal((no005?.hero?.caption || '').includes('墨比斯清线每日全景横幅'), false);

  const legacy003 = adaptR2Manifest(
    {
      issueDate: '2026-12-07',
      hero: {
        src: '/daily/2026-12-07/hero.png',
        alt: 'Aqueduct',
        caption: 'NO. 003 · 寂静觉察、精密观测与公共契约 — 21:9 Ligne Claire Aqueduct & Crystal Panorama',
      },
    },
    { date: '2026-12-07', issue: 'NO. 003', source: 'local' }
  );
  assert.match(legacy003?.hero?.caption || '', /^NO\. 003 · 2026-12-07 — .+/);
  assert.equal((legacy003?.hero?.caption || '').includes('21:9 Ligne Claire'), false);

  const future006 = adaptR2Manifest(
    {
      date: '2026-12-10',
      images: [{ file: 'hero.webp', kind: 'hero', url: 'https://images.kraftwerk.site/daily/2026-12-10/hero.webp' }],
    },
    { date: '2026-12-10', source: 'r2' }
  );
  assert.match(future006?.hero?.caption || '', /^NO\. 006 · 2026-12-10 — .+/);
  assert.equal((future006?.hero?.caption || '').includes('墨比斯清线'), false);
});

await test('11. Edifice position-based merge: 2026-12-10 (02/NOW) + 2026-12-09 backfill (01/03..11) beats local 12-07 PNG & SVG, and scales to 2026-12-11', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kw-edifice-merge-'));
  try {
    const pubDir = path.join(tmpDir, 'public');
    const picksDir = path.join(tmpDir, 'picks');
    const daily07 = path.join(pubDir, 'daily', '2026-12-07');
    const opt09 = path.join(pubDir, '_r2opt', '2026-12-09');
    const opt10 = path.join(pubDir, '_r2opt', '2026-12-10');
    const opt11 = path.join(pubDir, '_r2opt', '2026-12-11');
    fs.mkdirSync(daily07, { recursive: true });
    fs.mkdirSync(picksDir, { recursive: true });
    fs.mkdirSync(opt09, { recursive: true });
    fs.mkdirSync(opt10, { recursive: true });
    fs.mkdirSync(opt11, { recursive: true });

    // Local legacy 2026-12-07 panel-01 PNG + mural-state.json (must NOT preempt 2026-12-09 R2 panel-01)
    fs.writeFileSync(path.join(daily07, 'mural-panel-01.png'), Buffer.from('legacy-12-07-panel-01'));
    fs.writeFileSync(
      path.join(pubDir, 'daily', 'mural-state.json'),
      JSON.stringify({
        issueDate: '2026-12-07',
        panels: { '1': { src: '/daily/2026-12-07/mural-panel-01.png' } },
      })
    );
    fs.writeFileSync(path.join(picksDir, '2026-12-09.json'), JSON.stringify({ date: '2026-12-09', picks: [] }));
    fs.writeFileSync(path.join(picksDir, '2026-12-10.json'), JSON.stringify({ date: '2026-12-10', picks: [] }));

    const r2OptEntries = {};
    const full09Images = [];
    for (let i = 1; i <= 11; i += 1) {
      const p = String(i).padStart(2, '0');
      const file = `panel-${p}.webp`;
      const url = `https://images.kraftwerk.site/daily/2026-12-09/${file}`;
      const optSrc = `/_r2opt/2026-12-09/panel-${p}-090909${p}.webp`;
      fs.writeFileSync(path.join(opt09, `panel-${p}-090909${p}.webp`), Buffer.from(`opt-09-${p}`));
      r2OptEntries[url] = { src: optSrc, kind: 'panel', width: 760, height: 507 };
      full09Images.push({ file, kind: 'panel', url });
    }
    const now09Url = 'https://images.kraftwerk.site/daily/2026-12-09/panel-NOW.webp';
    fs.writeFileSync(path.join(opt09, 'panel-NOW-09090912.webp'), Buffer.from('opt-09-now'));
    r2OptEntries[now09Url] = { src: '/_r2opt/2026-12-09/panel-NOW-09090912.webp', kind: 'panel', width: 760, height: 507 };
    full09Images.push({ file: 'panel-NOW.webp', kind: 'panel', url: now09Url });

    const p02_10Url = 'https://images.kraftwerk.site/daily/2026-12-10/panel-02.webp';
    const now_10Url = 'https://images.kraftwerk.site/daily/2026-12-10/panel-NOW.webp';
    fs.writeFileSync(path.join(opt10, 'panel-02-10101002.webp'), Buffer.from('opt-10-02'));
    fs.writeFileSync(path.join(opt10, 'panel-NOW-10101012.webp'), Buffer.from('opt-10-now'));
    r2OptEntries[p02_10Url] = { src: '/_r2opt/2026-12-10/panel-02-10101002.webp', kind: 'panel', width: 760, height: 507 };
    r2OptEntries[now_10Url] = { src: '/_r2opt/2026-12-10/panel-NOW-10101012.webp', kind: 'panel', width: 760, height: 507 };

    const p03_11Url = 'https://images.kraftwerk.site/daily/2026-12-11/panel-03.webp';
    const now_11Url = 'https://images.kraftwerk.site/daily/2026-12-11/panel-NOW.webp';
    fs.writeFileSync(path.join(opt11, 'panel-03-11111103.webp'), Buffer.from('opt-11-03'));
    fs.writeFileSync(path.join(opt11, 'panel-NOW-11111112.webp'), Buffer.from('opt-11-now'));
    r2OptEntries[p03_11Url] = { src: '/_r2opt/2026-12-11/panel-03-11111103.webp', kind: 'panel', width: 760, height: 507 };
    r2OptEntries[now_11Url] = { src: '/_r2opt/2026-12-11/panel-NOW-11111112.webp', kind: 'panel', width: 760, height: 507 };

    fs.writeFileSync(
      path.join(pubDir, '_r2opt', 'manifest.json'),
      JSON.stringify({ version: 1, entries: r2OptEntries })
    );

    const manifest09 = { date: '2026-12-09', issue: 'NO. 005', images: full09Images };
    const manifest10 = {
      date: '2026-12-10',
      issue: 'NO. 006',
      images: [
        { file: 'panel-02.webp', kind: 'panel', url: p02_10Url },
        { file: 'panel-NOW.webp', kind: 'panel', url: now_10Url },
      ],
    };
    const manifest11 = {
      date: '2026-12-11',
      issue: 'NO. 007',
      images: [
        { file: 'panel-03.webp', kind: 'panel', url: p03_11Url },
        { file: 'panel-NOW.webp', kind: 'panel', url: now_11Url },
      ],
    };

    const mockFetch10 = async (url) => {
      const u = String(url);
      if (u.endsWith('/daily/2026-12-10/manifest.json')) return new Response(JSON.stringify(manifest10), { status: 200 });
      if (u.endsWith('/daily/2026-12-09/manifest.json')) return new Response(JSON.stringify(manifest09), { status: 200 });
      return new Response('Not Found', { status: 404 });
    };

    clearDailyManifestCache();
    for (let idx = 0; idx < 12; idx += 1) {
      const eraInput = {
        imageUrl: idx === 0 ? '/daily/2026-12-07/mural-panel-01.png' : undefined,
        alt: `Preserved Alt #${idx + 1}`,
      };
      const res = await resolveDailyMuralPanel(eraInput, idx, '2026-12-10', true, {
        publicDir: pubDir,
        picksDir,
        latestIssueDate: '2026-12-10',
        fetchImpl: mockFetch10,
      });
      assert.ok(res, `panel ${idx + 1} must resolve to an R2 image (never null/SVG)`);
      assert.equal(res.source, 'r2-manifest', `panel ${idx + 1} must come from r2-manifest`);
      assert.equal(res.alt, `Preserved Alt #${idx + 1}`, `panel ${idx + 1} alt must never be altered`);
      assert.ok(!res.src.includes('/daily/2026-12-07/'), `panel ${idx + 1} must not fall back to legacy 12-07 PNG`);
      if (idx === 1) {
        assert.equal(res.src, '/_r2opt/2026-12-10/panel-02-10101002.webp');
        assert.equal(res.originSrc, p02_10Url);
      } else if (idx === 11) {
        assert.equal(res.src, '/_r2opt/2026-12-10/panel-NOW-10101012.webp');
        assert.equal(res.originSrc, now_10Url);
      } else {
        const p = String(idx + 1).padStart(2, '0');
        assert.equal(res.src, `/_r2opt/2026-12-09/panel-${p}-090909${p}.webp`);
        assert.equal(res.originSrc, `https://images.kraftwerk.site/daily/2026-12-09/panel-${p}.webp`);
      }
    }

    // Future date 2026-12-11 after publishing panel-03 + panel-NOW: 03 & NOW win from 12-11, 02 from 12-10, rest from 12-09
    fs.writeFileSync(path.join(picksDir, '2026-12-11.json'), JSON.stringify({ date: '2026-12-11', picks: [] }));
    const mockFetch11 = async (url) => {
      const u = String(url);
      if (u.endsWith('/daily/2026-12-11/manifest.json')) return new Response(JSON.stringify(manifest11), { status: 200 });
      return mockFetch10(url);
    };
    clearDailyManifestCache();
    const p01_11 = await resolveDailyMuralPanel(undefined, 0, '2026-12-11', true, {
      publicDir: pubDir,
      picksDir,
      latestIssueDate: '2026-12-11',
      fetchImpl: mockFetch11,
    });
    const p02_11 = await resolveDailyMuralPanel(undefined, 1, '2026-12-11', true, {
      publicDir: pubDir,
      picksDir,
      latestIssueDate: '2026-12-11',
      fetchImpl: mockFetch11,
    });
    const p03_11 = await resolveDailyMuralPanel(undefined, 2, '2026-12-11', true, {
      publicDir: pubDir,
      picksDir,
      latestIssueDate: '2026-12-11',
      fetchImpl: mockFetch11,
    });
    const pNow_11 = await resolveDailyMuralPanel(undefined, 11, '2026-12-11', true, {
      publicDir: pubDir,
      picksDir,
      latestIssueDate: '2026-12-11',
      fetchImpl: mockFetch11,
    });
    assert.equal(p01_11?.src, '/_r2opt/2026-12-09/panel-01-09090901.webp');
    assert.equal(p02_11?.src, '/_r2opt/2026-12-10/panel-02-10101002.webp');
    assert.equal(p03_11?.src, '/_r2opt/2026-12-11/panel-03-11111103.webp');
    assert.equal(pNow_11?.src, '/_r2opt/2026-12-11/panel-NOW-11111112.webp');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    clearDailyManifestCache();
  }
});

await test('12. Same-day 2026-12-11 404 falls back to 2026-12-10 + 2026-12-09; Mode C offline safely falls back to local/SVG', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kw-edifice-404-'));
  try {
    const pubDir = path.join(tmpDir, 'public');
    const picksDir = path.join(tmpDir, 'picks');
    const daily07 = path.join(pubDir, 'daily', '2026-12-07');
    fs.mkdirSync(daily07, { recursive: true });
    fs.mkdirSync(picksDir, { recursive: true });
    fs.writeFileSync(path.join(daily07, 'mural-panel-01.png'), Buffer.from('local-offline-panel-01'));
    fs.writeFileSync(
      path.join(pubDir, 'daily', 'mural-state.json'),
      JSON.stringify({
        issueDate: '2026-12-07',
        panels: { '1': { src: '/daily/2026-12-07/mural-panel-01.png' } },
      })
    );
    fs.writeFileSync(path.join(picksDir, '2026-12-09.json'), JSON.stringify({ date: '2026-12-09', picks: [] }));
    fs.writeFileSync(path.join(picksDir, '2026-12-10.json'), JSON.stringify({ date: '2026-12-10', picks: [] }));

    const manifest09 = {
      date: '2026-12-09',
      issue: 'NO. 005',
      images: [
        ...Array.from({ length: 11 }, (_, i) => {
          const p = String(i + 1).padStart(2, '0');
          return { file: `panel-${p}.webp`, kind: 'panel', url: `https://images.kraftwerk.site/daily/2026-12-09/panel-${p}.webp` };
        }),
        { file: 'panel-NOW.webp', kind: 'panel', url: 'https://images.kraftwerk.site/daily/2026-12-09/panel-NOW.webp' },
      ],
    };
    const manifest10 = {
      date: '2026-12-10',
      issue: 'NO. 006',
      images: [
        { file: 'panel-02.webp', kind: 'panel', url: 'https://images.kraftwerk.site/daily/2026-12-10/panel-02.webp' },
        { file: 'panel-NOW.webp', kind: 'panel', url: 'https://images.kraftwerk.site/daily/2026-12-10/panel-NOW.webp' },
      ],
    };

    const mockFetch11Missing = async (url) => {
      const u = String(url);
      if (u.endsWith('/daily/2026-12-11/manifest.json')) return new Response('Not Found', { status: 404 });
      if (u.endsWith('/daily/2026-12-10/manifest.json')) return new Response(JSON.stringify(manifest10), { status: 200 });
      if (u.endsWith('/daily/2026-12-09/manifest.json')) return new Response(JSON.stringify(manifest09), { status: 200 });
      return new Response('Not Found', { status: 404 });
    };

    clearDailyManifestCache();
    // 2026-12-11 before 20:00 CST returns 404 -> seamlessly merges 2026-12-10 (02/NOW) + 2026-12-09 (01/03..11)
    for (let idx = 0; idx < 12; idx += 1) {
      const res = await resolveDailyMuralPanel(undefined, idx, '2026-12-11', true, {
        publicDir: pubDir,
        picksDir,
        latestIssueDate: '2026-12-11',
        fetchImpl: mockFetch11Missing,
      });
      assert.ok(res, `panel ${idx + 1} must still resolve when 2026-12-11 returns 404`);
      if (idx === 1) {
        assert.equal(res.src, 'https://images.kraftwerk.site/daily/2026-12-10/panel-02.webp');
      } else if (idx === 11) {
        assert.equal(res.src, 'https://images.kraftwerk.site/daily/2026-12-10/panel-NOW.webp');
      } else {
        const p = String(idx + 1).padStart(2, '0');
        assert.equal(res.src, `https://images.kraftwerk.site/daily/2026-12-09/panel-${p}.webp`);
      }
    }

    // Mode C offline (disableR2: true or all 404): falls back safely to local mural-state / null (SVG)
    const offlinePanel1 = await resolveDailyMuralPanel(
      { imageUrl: '/daily/2026-12-07/mural-panel-01.png', alt: 'Offline P1' },
      0,
      '2026-12-10',
      true,
      { publicDir: pubDir, picksDir, disableR2: true }
    );
    assert.match(offlinePanel1?.src || '', /^\/daily\/2026-12-07\/mural-panel-01\.png\?v=[0-9a-f]{8}$/);

    const offlinePanel3 = await resolveDailyMuralPanel(undefined, 2, '2026-12-10', true, {
      publicDir: pubDir,
      picksDir,
      fetchImpl: async () => new Response('Not Found', { status: 404 }),
    });
    assert.equal(offlinePanel3, null, 'Mode C offline with no local panel-03 must return null for SVG fallback');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    clearDailyManifestCache();
  }
});

await test('13. Client swapMuralPanels preserves 10 backfill 2026-12-09 panels when 2026-12-10 returns 2 panels & hot-swaps only matched slots on 2026-12-11', async () => {
  const makeMockEl = (attrs = {}) => {
    const map = new Map(Object.entries(attrs));
    const classes = new Set();
    return {
      width: 1200,
      height: 896,
      loading: 'lazy',
      decoding: 'async',
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
      },
      getAttribute: (k) => (map.has(k) ? map.get(k) : null),
      setAttribute: (k, v) => map.set(k, String(v)),
      removeAttribute: (k) => map.delete(k),
    };
  };

  const figures = new Map();
  for (let i = 1; i <= 12; i += 1) {
    const is10 = i === 2 || i === 12;
    const date = is10 ? '2026-12-10' : '2026-12-09';
    const stem = i === 12 ? 'panel-NOW' : `panel-${String(i).padStart(2, '0')}`;
    const img = makeMockEl({
      src: `/_r2opt/${date}/${stem}-aabbccdd.webp`,
      'data-r2-origin-src': `https://images.kraftwerk.site/daily/${date}/${stem}.webp`,
      alt: `Original Alt ${i}`,
    });
    const plate = { querySelector: (sel) => (sel === 'img.kw-edifice-img' ? img : null) };
    const fig = {
      classList: { add: () => {}, remove: () => {} },
      querySelector: (sel) => {
        if (sel === 'img.kw-edifice-img') return img;
        if (sel === '.kw-edifice-plate') return plate;
        return null;
      },
      _img: img,
    };
    figures.set(String(i), fig);
  }
  const mockRail = {
    querySelector: (sel) => {
      const m = sel.match(/figure\[data-mural-panel="(\d+)"\]/);
      return m ? figures.get(m[1]) ?? null : null;
    },
  };

  const origImage = globalThis.Image;
  globalThis.Image = class MockImage {
    constructor() {
      this.naturalWidth = 1200;
      this.naturalHeight = 800;
      this.complete = true;
    }
    set src(_v) {
      queueMicrotask(() => {
        if (typeof this.onload === 'function') this.onload();
      });
    }
  };
  try {
    // 1. 2026-12-10 partial 2-panel manifest -> all 12 SSR _r2opt images remain intact (anti-downgrade + non-clearing)
    await swapMuralPanels(mockRail, {
      '2': { src: 'https://images.kraftwerk.site/daily/2026-12-10/panel-02.webp' },
      '12': { src: 'https://images.kraftwerk.site/daily/2026-12-10/panel-NOW.webp' },
    });
    for (let i = 1; i <= 12; i += 1) {
      const is10 = i === 2 || i === 12;
      const date = is10 ? '2026-12-10' : '2026-12-09';
      const stem = i === 12 ? 'panel-NOW' : `panel-${String(i).padStart(2, '0')}`;
      assert.equal(
        figures.get(String(i))._img.getAttribute('src'),
        `/_r2opt/${date}/${stem}-aabbccdd.webp`,
        `panel ${i} must stay on fast _r2opt mirror when 2026-12-10 partial manifest arrives`
      );
    }

    // 2. 2026-12-11 partial 2-panel manifest (panel-03 & panel-NOW) -> ONLY slots 3 & 12 swap; other 10 stay intact
    await swapMuralPanels(mockRail, {
      '3': { src: 'https://images.kraftwerk.site/daily/2026-12-11/panel-03.webp' },
      '12': { src: 'https://images.kraftwerk.site/daily/2026-12-11/panel-NOW.webp' },
    });
    assert.equal(
      figures.get('3')._img.getAttribute('src'),
      'https://images.kraftwerk.site/daily/2026-12-11/panel-03.webp'
    );
    assert.equal(
      figures.get('12')._img.getAttribute('src'),
      'https://images.kraftwerk.site/daily/2026-12-11/panel-NOW.webp'
    );
    for (const untouched of ['1', '2', '4', '5', '6', '7', '8', '9', '10', '11']) {
      const is10 = untouched === '2';
      const date = is10 ? '2026-12-10' : '2026-12-09';
      const stem = `panel-${untouched.padStart(2, '0')}`;
      assert.equal(
        figures.get(untouched)._img.getAttribute('src'),
        `/_r2opt/${date}/${stem}-aabbccdd.webp`,
        `untouched panel ${untouched} must NOT be cleared or overwritten`
      );
      assert.equal(figures.get(untouched)._img.getAttribute('alt'), `Original Alt ${untouched}`);
    }
  } finally {
    globalThis.Image = origImage;
  }
});

await test('14. adaptR2Manifest extracts kind=entry-cover & exact entry-cover.<ext>, ignores entry-cover-alt.webp, and respects skipByDate/cacheBustByDate', () => {
  const rawWithAlt = {
    date: '2026-12-13',
    issue: 'NO. 009',
    images: [
      { file: 'entry-cover-alt.webp', kind: 'entry-cover', url: 'https://images.kraftwerk.site/daily/2026-12-13/entry-cover-alt.webp' },
      { file: 'entry-cover.webp', kind: 'entry-cover', url: 'https://images.kraftwerk.site/daily/2026-12-13/entry-cover.webp' },
      { file: 'entry-cover-alt.png', url: 'https://images.kraftwerk.site/daily/2026-12-13/entry-cover-alt.png' },
      { file: 'hero.webp', kind: 'hero', url: 'https://images.kraftwerk.site/daily/2026-12-13/hero.webp' },
    ],
  };
  const adapted = adaptR2Manifest(rawWithAlt, { date: '2026-12-13', source: 'r2' });
  assert.ok(adapted?.entryCover, 'entryCover should be extracted');
  assert.equal(adapted.entryCover.src, 'https://images.kraftwerk.site/daily/2026-12-13/entry-cover.webp');
  assert.equal(adapted.entryCover.originSrc, 'https://images.kraftwerk.site/daily/2026-12-13/entry-cover.webp');
  assert.equal(adapted.entryCover.file, 'entry-cover.webp');
  assert.equal(adapted.entryCover.date, '2026-12-13');
  assert.equal(adapted.entryCover.issue, 'NO. 009');

  // Filename-only match without kind, while ignoring entry-cover-alt.webp
  const onlyAlt = adaptR2Manifest(
    {
      date: '2026-12-13',
      images: [
        { file: 'entry-cover-alt.webp', kind: 'entry-cover', url: 'https://images.kraftwerk.site/daily/2026-12-13/entry-cover-alt.webp' },
      ],
    },
    { date: '2026-12-13', source: 'r2' }
  );
  assert.equal(onlyAlt, null, 'manifest with only entry-cover-alt.webp must ignore alt and return null');

  const filenameOnly = adaptR2Manifest(
    {
      date: '2026-12-13',
      images: [{ file: 'entry-cover.webp', url: 'https://images.kraftwerk.site/daily/2026-12-13/entry-cover.webp' }],
    },
    { date: '2026-12-13', source: 'r2' }
  );
  assert.equal(filenameOnly?.entryCover?.src, 'https://images.kraftwerk.site/daily/2026-12-13/entry-cover.webp');

  // Respects cacheBustByDate & skipByDate
  const busted = adaptR2Manifest(rawWithAlt, {
    date: '2026-12-13',
    source: 'r2',
    overrides: { cacheBustByDate: { '2026-12-13': { 'entry-cover.webp': '20261213-2010' } } },
  });
  assert.equal(
    busted?.entryCover?.src,
    'https://images.kraftwerk.site/daily/2026-12-13/entry-cover.webp?v=20261213-2010'
  );
  assert.equal(
    busted?.entryCover?.originSrc,
    'https://images.kraftwerk.site/daily/2026-12-13/entry-cover.webp?v=20261213-2010'
  );

  const skipped = adaptR2Manifest(rawWithAlt, {
    date: '2026-12-13',
    source: 'r2',
    overrides: { skipByDate: { '2026-12-13': ['entry-cover.webp'] } },
  });
  assert.equal(skipped?.entryCover, undefined, 'skipByDate must omit entry-cover.webp');
  assert.ok(skipped?.hero, 'other images in same manifest must remain intact when entry-cover is skipped');
});

await test('15. resolveDailyEntryCover resolves newest date, falls back on 2026-12-14 404 -> 2026-12-13, maps _r2opt, optimizes 1080w & falls back offline to 2026-12-10', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kw-entry-cover-'));
  try {
    const pubDir = path.join(tmpDir, 'public');
    const picksDir = path.join(tmpDir, 'picks');
    const cacheDir = path.join(tmpDir, 'cache');
    fs.mkdirSync(path.join(pubDir, 'daily'), { recursive: true });
    fs.mkdirSync(picksDir, { recursive: true });
    for (const d of ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']) {
      fs.writeFileSync(path.join(picksDir, `${d}.json`), JSON.stringify({ date: d, picks: [] }));
    }

    const cover13Url = 'https://images.kraftwerk.site/daily/2026-12-13/entry-cover.webp';
    const cover12Url = 'https://images.kraftwerk.site/daily/2026-12-12/entry-cover.webp';
    const cover10Url = DEFAULT_ENTRY_COVER_R2_URL;

    const rawCoverBuf = await sharp({
      create: { width: 1344, height: 1792, channels: 3, background: { r: 247, g: 240, b: 228 } },
    })
      .webp({ quality: 95 })
      .toBuffer();

    const mockFetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/daily/2026-12-14/manifest.json')) return new Response('Not Found', { status: 404 });
      if (u.endsWith('/daily/2026-12-13/manifest.json')) {
        return new Response(
          JSON.stringify({
            date: '2026-12-13',
            issue: 'NO. 009',
            images: [
              { file: 'entry-cover.webp', kind: 'entry-cover', url: cover13Url },
              { file: 'entry-cover-alt.webp', kind: 'entry-cover', url: 'https://images.kraftwerk.site/daily/2026-12-13/entry-cover-alt.webp' },
            ],
          }),
          { status: 200 }
        );
      }
      if (u.endsWith('/daily/2026-12-12/manifest.json')) {
        return new Response(
          JSON.stringify({
            date: '2026-12-12',
            issue: 'NO. 008',
            images: [{ file: 'entry-cover.webp', kind: 'entry-cover', url: cover12Url }],
          }),
          { status: 200 }
        );
      }
      if (u.endsWith('/daily/2026-12-10/manifest.json')) {
        return new Response(
          JSON.stringify({
            date: '2026-12-10',
            issue: 'NO. 006',
            images: [{ file: 'entry-cover.webp', kind: 'entry-cover', url: cover10Url }],
          }),
          { status: 200 }
        );
      }
      if (u.endsWith('/entry-cover.webp')) {
        return new Response(rawCoverBuf, { status: 200, headers: { etag: '"etag-cover"' } });
      }
      return new Response('Not Found', { status: 404 });
    };

    // 1. Run optimizeR2Images -> optimizes ONLY latest (2026-12-13) + fallback (2026-12-10), skips 2026-12-12 & entry-cover-alt
    const optRes = await optimizeR2Images({
      rootDir: tmpDir,
      publicDir: pubDir,
      picksDir,
      cacheDir,
      r2Base: 'https://images.kraftwerk.site',
      fetchImpl: mockFetch,
      silent: true,
    });
    assert.equal(optRes.stats.optimizedCount, 2, 'only latest (2026-12-13) and fallback (2026-12-10) entry-covers should be optimized');
    assert.ok(optRes.entries[cover13Url], '2026-12-13 entry-cover must be in _r2opt manifest');
    assert.ok(optRes.entries[cover10Url], '2026-12-10 fallback entry-cover must be in _r2opt manifest');
    assert.equal(optRes.entries[cover12Url], undefined, 'intermediate 2026-12-12 entry-cover should not bloat _r2opt');
    assert.equal(optRes.entries[cover13Url].width, 1080, 'entry-cover must resize to 1080px width');
    assert.equal(optRes.entries[cover13Url].height, 1440, 'entry-cover must preserve exact 3:4 aspect ratio (1080x1440)');

    // 2. 2026-12-14 returns 404 -> automatically steps back to 2026-12-13 and uses same-origin _r2opt WebP
    clearDailyManifestCache();
    const resolved14 = await resolveDailyEntryCover('2026-12-14', {
      publicDir: pubDir,
      picksDir,
      activeEditorialDate: '2026-12-14',
      fetchImpl: mockFetch,
    });
    assert.equal(resolved14.date, '2026-12-13');
    assert.equal(resolved14.source, 'r2-manifest');
    assert.match(resolved14.src, /^\/_r2opt\/2026-12-13\/entry-cover-[0-9a-f]{8}\.webp$/);
    assert.equal(resolved14.originSrc, cover13Url);
    assert.equal(resolved14.fallbackSrc, cover13Url);

    // 3. Skipping 2026-12-13 entry-cover falls back cleanly to 2026-12-12 R2 URL
    clearDailyManifestCache();
    const resolvedSkipped13 = await resolveDailyEntryCover('2026-12-13', {
      publicDir: pubDir,
      picksDir,
      activeEditorialDate: '2026-12-13',
      overrides: { skipByDate: { '2026-12-13': ['entry-cover.webp'] } },
      fetchImpl: mockFetch,
    });
    assert.equal(resolvedSkipped13.date, '2026-12-12');
    assert.equal(resolvedSkipped13.src, cover12Url);
    assert.equal(resolvedSkipped13.originSrc, cover12Url);
    assert.equal(resolvedSkipped13.fallbackSrc, DEFAULT_ENTRY_COVER_R2_URL);

    // 4. All manifests 404 -> falls back to DEFAULT_ENTRY_COVER_R2_URL (using _r2opt mirror when present)
    clearDailyManifestCache();
    const resolvedAll404WithOpt = await resolveDailyEntryCover('2026-12-14', {
      publicDir: pubDir,
      picksDir,
      activeEditorialDate: '2026-12-14',
      fetchImpl: async () => new Response('Not Found', { status: 404 }),
    });
    assert.equal(resolvedAll404WithOpt.source, 'default-fallback');
    assert.equal(resolvedAll404WithOpt.date, DEFAULT_ENTRY_COVER_R2_DATE);
    assert.match(resolvedAll404WithOpt.src, /^\/_r2opt\/2026-12-10\/entry-cover-[0-9a-f]{8}\.webp$/);
    assert.equal(resolvedAll404WithOpt.originSrc, DEFAULT_ENTRY_COVER_R2_URL);
    assert.equal(resolvedAll404WithOpt.fallbackSrc, DEFAULT_ENTRY_COVER_R2_URL);

    // 5. Mode C offline with no _r2opt -> direct DEFAULT_ENTRY_COVER_R2_URL
    const emptyPub = path.join(tmpDir, 'empty-public');
    fs.mkdirSync(emptyPub, { recursive: true });
    clearDailyManifestCache();
    const resolvedOffline = await resolveDailyEntryCover('2026-12-14', {
      publicDir: emptyPub,
      picksDir,
      activeEditorialDate: '2026-12-14',
      disableR2: true,
    });
    assert.equal(resolvedOffline.source, 'default-fallback');
    assert.equal(resolvedOffline.date, DEFAULT_ENTRY_COVER_R2_DATE);
    assert.equal(resolvedOffline.src, DEFAULT_ENTRY_COVER_R2_URL);
    assert.equal(resolvedOffline.originSrc, DEFAULT_ENTRY_COVER_R2_URL);
    assert.equal(resolvedOffline.fallbackSrc, DEFAULT_ENTRY_COVER_R2_URL);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    clearDailyManifestCache();
  }
});

await test('16. Client swapEntryCover enforces anti-downgrade guard, atomically syncs img + ambient layer, preserves old image on load failure & respects dismissed state', async () => {
  const makeMockNode = (attrs = {}) => {
    const map = new Map(Object.entries(attrs));
    const classes = new Set(['is-loaded']);
    return {
      hidden: false,
      style: { backgroundImage: '' },
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      getAttribute: (k) => (map.has(k) ? map.get(k) : null),
      setAttribute: (k, v) => map.set(k, String(v)),
      removeAttribute: (k) => map.delete(k),
    };
  };

  const buildMockCoverDom = () => {
    const img = makeMockNode({
      src: '/_r2opt/2026-12-13/entry-cover-a1b2c3d4.webp',
      'data-entry-cover-img': '1',
      'data-r2-origin-src': 'https://images.kraftwerk.site/daily/2026-12-13/entry-cover.webp',
      'data-entry-cover-date': '2026-12-13',
      'data-fallback-src': 'https://images.kraftwerk.site/daily/2026-12-13/entry-cover.webp',
      alt: '智站 · 入站封面',
    });
    const ambient = makeMockNode({ 'data-entry-cover-ambient': '1' });
    ambient.style.backgroundImage = "url('/_r2opt/2026-12-13/entry-cover-a1b2c3d4.webp')";
    const ambientWrap = makeMockNode({});
    const frame = makeMockNode({});
    const fallback = makeMockNode({});
    fallback.hidden = true;
    const coverEl = makeMockNode({
      'data-entry-cover': 'second-world',
      'data-entry-cover-date': '2026-12-13',
      'data-entry-cover-source': 'r2-manifest',
    });
    coverEl.querySelector = (sel) => {
      if (sel === 'img[data-entry-cover-img]') return img;
      if (sel === '[data-entry-cover-ambient]') return ambient;
      if (sel === '#kw-entry-cover-ambient-wrap') return ambientWrap;
      if (sel === '#kw-entry-cover-frame') return frame;
      if (sel === '#kw-entry-cover-fallback') return fallback;
      return null;
    };
    return { coverEl, img, ambient, ambientWrap, frame, fallback };
  };

  const origImage = globalThis.Image;
  let shouldFailPreload = false;
  let preloadCalls = 0;
  globalThis.Image = class MockCoverImage {
    constructor() {
      this.naturalWidth = shouldFailPreload ? 0 : 1344;
      this.naturalHeight = shouldFailPreload ? 0 : 1792;
      this.complete = false;
    }
    set src(_v) {
      preloadCalls += 1;
      queueMicrotask(() => {
        if (shouldFailPreload) {
          if (typeof this.onerror === 'function') this.onerror();
        } else {
          this.complete = true;
          if (typeof this.onload === 'function') this.onload();
        }
      });
    }
  };

  try {
    // 1. Anti-downgrade guard: same canonical R2 URL skips swap and does NOT call preload
    const dom1 = buildMockCoverDom();
    const swappedSame = await swapEntryCover(dom1.coverEl, {
      issueDate: '2026-12-13',
      source: 'r2',
      entryCover: {
        src: 'https://images.kraftwerk.site/daily/2026-12-13/entry-cover.webp',
        originSrc: 'https://images.kraftwerk.site/daily/2026-12-13/entry-cover.webp',
        date: '2026-12-13',
      },
    });
    assert.equal(swappedSame, false, 'same R2 origin must skip swap to avoid downgrading _r2opt');
    assert.equal(preloadCalls, 0, 'anti-downgrade guard must not waste a preload request');
    assert.equal(dom1.img.getAttribute('src'), '/_r2opt/2026-12-13/entry-cover-a1b2c3d4.webp');

    // 2. Newer date entry-cover (2026-12-14) atomically swaps img + ambient + data-* attrs
    const swappedNew = await swapEntryCover(dom1.coverEl, {
      issueDate: '2026-12-14',
      source: 'r2',
      entryCover: {
        src: 'https://images.kraftwerk.site/daily/2026-12-14/entry-cover.webp',
        originSrc: 'https://images.kraftwerk.site/daily/2026-12-14/entry-cover.webp',
        date: '2026-12-14',
        alt: '智站 · 入站封面',
      },
    });
    assert.equal(swappedNew, true, 'newer entryCover must hot-swap');
    assert.equal(preloadCalls, 1);
    assert.equal(dom1.img.getAttribute('src'), 'https://images.kraftwerk.site/daily/2026-12-14/entry-cover.webp');
    assert.equal(
      dom1.img.getAttribute('data-r2-origin-src'),
      'https://images.kraftwerk.site/daily/2026-12-14/entry-cover.webp'
    );
    assert.equal(dom1.img.getAttribute('data-entry-cover-date'), '2026-12-14');
    assert.equal(dom1.coverEl.getAttribute('data-entry-cover-date'), '2026-12-14');
    assert.equal(
      dom1.ambient.style.backgroundImage,
      "url('https://images.kraftwerk.site/daily/2026-12-14/entry-cover.webp')",
      'ambient watercolor layer must stay atomically synced with main cover'
    );

    // 3. Preload failure / 404 silently retains old cover & ambient layer
    shouldFailPreload = true;
    const swappedFail = await swapEntryCover(dom1.coverEl, {
      issueDate: '2026-12-15',
      source: 'r2',
      entryCover: {
        src: 'https://images.kraftwerk.site/daily/2026-12-15/entry-cover.webp',
        originSrc: 'https://images.kraftwerk.site/daily/2026-12-15/entry-cover.webp',
        date: '2026-12-15',
      },
    });
    assert.equal(swappedFail, false, 'failed preload must abort swap silently');
    assert.equal(dom1.img.getAttribute('src'), 'https://images.kraftwerk.site/daily/2026-12-14/entry-cover.webp');
    assert.equal(
      dom1.ambient.style.backgroundImage,
      "url('https://images.kraftwerk.site/daily/2026-12-14/entry-cover.webp')"
    );

    // 4. Dismissed cover must NEVER be unhidden or swapped
    shouldFailPreload = false;
    const domDismissed = buildMockCoverDom();
    domDismissed.coverEl.hidden = true;
    const callsBefore = preloadCalls;
    const swappedDismissed = await swapEntryCover(domDismissed.coverEl, {
      issueDate: '2026-12-15',
      source: 'r2',
      entryCover: {
        src: 'https://images.kraftwerk.site/daily/2026-12-15/entry-cover.webp',
        originSrc: 'https://images.kraftwerk.site/daily/2026-12-15/entry-cover.webp',
        date: '2026-12-15',
      },
    });
    assert.equal(swappedDismissed, false, 'dismissed EntryCover must not hot-swap');
    assert.equal(preloadCalls, callsBefore, 'dismissed EntryCover must not trigger preload');
    assert.equal(domDismissed.coverEl.hidden, true, 'dismissed EntryCover must remain hidden');
  } finally {
    globalThis.Image = origImage;
  }
});

console.log(`\nALL ${passed} DAILY ART R2 UNIT TESTS PASSED.`);
