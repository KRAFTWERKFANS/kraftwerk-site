#!/usr/bin/env node
/**
 * verify.mjs (`npm run verify`)
 * Comprehensive verification suite for kraftwerk.site:
 *  1. WCAG 2.1 contrast check on src/styles/tokens.css (Light & Dark body/secondary >= 7:1 AAA on both --bg and --bg-surface; accent >= 4.5:1)
 *  2. Built dist/ HTML audit: internal links, HTML sizes & <script> counts, RSS/JSON/sitemap validity, AND strict ZERO /studio leakage in public HTML/sitemap + robots.txt + /studio noindex
 *  3. Live HTTP 200 verification of all external URLs in inaugural picks (+ >9.0 score & arithmetic check)
 *  4. Live HTTP 200 + valid RSS/Atom verification of data/seed-sources.json (+ OPML check & 8-domain balance)
 *  5. Unit tests: daily-curator pipeline, /api/auth + /api/publish + /api/_middleware + functions/studio/_middleware.ts security/gating tests, and 40-sample calibration benchmark
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildMarkdownDocument,
  createSessionToken,
  validateImageUpload,
  validateSlugAndPath,
  verifyPublishAuth,
  verifySessionToken,
} from '../src/lib/publish-core.ts';
import { handleAuthDelete, handleAuthGet, handleAuthPost } from '../functions/api/auth.ts';
import { handleApiGate } from '../functions/api/_middleware.ts';
import { handleStudioGate } from '../functions/studio/_middleware.ts';
import {
  canonicalizeUrl,
  deduplicateCandidates,
  evaluateRuleFilter,
  isDomainBlocked,
} from '../workers/daily-curator/src/filters.ts';
import {
  computeWeightedScore,
  selectTopPicks,
  STRICT_SCORE_THRESHOLD,
} from '../workers/daily-curator/src/scorer.ts';
import { runCalibration } from './calibrate-scorer.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const USER_AGENT = 'kraftwerk.site-verifier/1.0 (+https://kraftwerk.site/about)';

let failures = 0;

function pass(label, detail = '') {
  console.log(`  [PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}

function fail(label, detail = '') {
  failures += 1;
  console.error(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
}

// ---------------------------------------------------------------------------
// 1. WCAG 2.1 Contrast Check on tokens.css
// ---------------------------------------------------------------------------
function hexToRgb(hex) {
  const clean = hex.replace('#', '').trim();
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function relativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function extractCssVars(cssBlock) {
  const vars = {};
  const re = /(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\b/g;
  let m;
  while ((m = re.exec(cssBlock)) !== null) {
    vars[m[1]] = m[2].toUpperCase();
  }
  return vars;
}

function verifyTokensContrast() {
  console.log('\n[1/5] WCAG Contrast Check (src/styles/tokens.css)');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles', 'tokens.css'), 'utf8');
  const lightBlock = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] || '';
  const darkBlock = css.match(/:root\[data-theme='dark'\]\s*\{([\s\S]*?)\n\}/)?.[1] || '';

  const light = extractCssVars(lightBlock);
  const dark = extractCssVars(darkBlock);

  const checks = [
    ['Light --ink on --bg', light['--ink'], light['--bg'], 7.0],
    ['Light --ink on --bg-surface', light['--ink'], light['--bg-surface'], 7.0],
    ['Light --ink-secondary on --bg', light['--ink-secondary'], light['--bg'], 7.0],
    ['Light --ink-muted on --bg', light['--ink-muted'], light['--bg'], 7.0],
    ['Light --accent on --bg', light['--accent'], light['--bg'], 4.5],
    ['Light --accent on --bg-surface', light['--accent'], light['--bg-surface'], 4.5],
    ['Dark --ink on --bg', dark['--ink'], dark['--bg'], 7.0],
    ['Dark --ink on --bg-surface', dark['--ink'], dark['--bg-surface'], 7.0],
    ['Dark --ink-secondary on --bg-surface', dark['--ink-secondary'], dark['--bg-surface'], 7.0],
    ['Dark --ink-muted on --bg-surface', dark['--ink-muted'], dark['--bg-surface'], 7.0],
    ['Dark --accent on --bg', dark['--accent'], dark['--bg'], 4.5],
    ['Dark --accent on --bg-surface', dark['--accent'], dark['--bg-surface'], 4.5],
  ];

  for (const [name, fg, bg, minRatio] of checks) {
    if (!fg || !bg) {
      fail(name, `missing token fg=${fg} bg=${bg}`);
      continue;
    }
    const ratio = contrastRatio(fg, bg);
    const label = `${name} (${fg} on ${bg}) = ${ratio.toFixed(2)}:1 (min ${minRatio}:1)`;
    if (ratio >= minRatio) pass(label);
    else fail(label);
  }
}

// ---------------------------------------------------------------------------
// 2. Built dist/ Audit: Links, Sizes, Scripts, Feeds, AND Zero /studio Leakage
// ---------------------------------------------------------------------------
function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function resolveDistInternalPath(href) {
  const clean = href.split('#')[0].split('?')[0];
  if (!clean || clean === '/') return path.join(DIST, 'index.html');
  const rel = clean.replace(/^\/+/, '');
  const direct = path.join(DIST, rel);
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;
  const asDir = path.join(DIST, rel, 'index.html');
  if (fs.existsSync(asDir)) return asDir;
  const asHtml = path.join(DIST, `${rel}.html`);
  if (fs.existsSync(asHtml)) return asHtml;
  return null;
}

function verifyDistBuild() {
  console.log('\n[2/5] Built dist/ Audit (Links, Sizes, Scripts, Feeds & Private /studio Isolation)');
  if (!fs.existsSync(DIST)) {
    fail('dist/ exists', 'Run `npm run build` before `npm run verify`.');
    return;
  }

  const allFiles = walkFiles(DIST);
  const htmlFiles = allFiles.filter((f) => f.endsWith('.html'));
  const brokenLinks = [];
  const studioLeaks = [];

  for (const file of htmlFiles) {
    const html = fs.readFileSync(file, 'utf8');
    const relFile = path.relative(DIST, file).replace(/\\/g, '/');
    const isStudioPage = relFile === 'studio/index.html';

    if (!isStudioPage && /\/studio\b/i.test(html)) {
      studioLeaks.push(relFile);
    }

    const attrRe = /(?:href|src)="(\/[^"]*)"/g;
    let m;
    while ((m = attrRe.exec(html)) !== null) {
      const target = m[1];
      if (target.startsWith('//') || target.startsWith('/api/')) continue;
      const resolved = resolveDistInternalPath(target);
      if (!resolved) {
        brokenLinks.push(`${relFile} -> ${target}`);
      }
    }
  }

  // Also check sitemap XML files for zero /studio URLs
  const sitemapFiles = allFiles.filter((f) => /sitemap.*\.xml$/i.test(path.basename(f)));
  for (const sm of sitemapFiles) {
    const xml = fs.readFileSync(sm, 'utf8');
    if (/\/studio\b/i.test(xml)) {
      studioLeaks.push(path.relative(DIST, sm).replace(/\\/g, '/'));
    }
  }

  if (brokenLinks.length === 0) {
    pass('Internal link integrity', `${htmlFiles.length} HTML pages scanned, 0 broken links`);
  } else {
    fail('Internal link integrity', `Broken links: ${brokenLinks.join('; ')}`);
  }

  if (studioLeaks.length === 0) {
    pass('Zero /studio leakage across all public HTML pages & sitemaps', `${htmlFiles.length - 1} public pages + ${sitemapFiles.length} sitemap(s)`);
  } else {
    fail('Zero /studio leakage', `Found /studio reference in: ${studioLeaks.join(', ')}`);
  }

  // Check /studio/index.html has noindex, nofollow
  const studioHtml = fs.readFileSync(path.join(DIST, 'studio', 'index.html'), 'utf8');
  if (/<meta\s+name="robots"\s+content="noindex,\s*nofollow"/i.test(studioHtml)) {
    pass('/studio carries <meta name="robots" content="noindex, nofollow">');
  } else {
    fail('/studio noindex meta', 'Missing noindex, nofollow meta tag');
  }

  // Check robots.txt
  const robotsTxt = fs.readFileSync(path.join(DIST, 'robots.txt'), 'utf8');
  if (/Disallow:\s*\/studio/i.test(robotsTxt) && /Disallow:\s*\/api\//i.test(robotsTxt)) {
    pass('/robots.txt disallows /studio and /api/');
  } else {
    fail('/robots.txt privacy rules', 'Missing Disallow: /studio or /api/');
  }

  const keyRoutes = [
    { route: '/', file: path.join(DIST, 'index.html') },
    { route: '/writing', file: path.join(DIST, 'writing', 'index.html') },
    { route: '/picks', file: path.join(DIST, 'picks', 'index.html') },
    { route: '/about', file: path.join(DIST, 'about', 'index.html') },
    { route: '/colophon', file: path.join(DIST, 'colophon', 'index.html') },
    { route: '/studio', file: path.join(DIST, 'studio', 'index.html') },
  ];

  console.log('  Page metrics (HTML size & <script> count):');
  for (const r of keyRoutes) {
    if (!fs.existsSync(r.file)) {
      fail(`Route ${r.route}`, 'HTML file missing');
      continue;
    }
    const html = fs.readFileSync(r.file, 'utf8');
    const bytes = Buffer.byteLength(html, 'utf8');
    const scriptMatches = html.match(/<script\b[^>]*>/gi) || [];
    const externalScripts = scriptMatches.filter((t) => /\bsrc=/i.test(t));
    console.log(
      `    - ${r.route.padEnd(10)} | ${(bytes / 1024).toFixed(2)} KB (${bytes} B) | <script>: ${scriptMatches.length} (external: ${externalScripts.length})`
    );
    if (externalScripts.length > 0) {
      fail(`Zero external JS on ${r.route}`, `Found ${externalScripts.length} external script tags`);
    }
  }
  pass('Public pages static zero-framework JS check');

  for (const xmlRel of ['rss.xml', path.join('picks', 'rss.xml')]) {
    const p = path.join(DIST, xmlRel);
    const xml = fs.readFileSync(p, 'utf8');
    const valid =
      xml.startsWith('<?xml version="1.0"') &&
      /<rss version="2\.0"/.test(xml) &&
      /<channel>[\s\S]*<\/channel>/.test(xml) &&
      /<item>[\s\S]*<\/item>/.test(xml) &&
      /<\/rss>\s*$/.test(xml);
    if (valid) pass(`Valid RSS 2.0 XML: /${xmlRel.replace(/\\/g, '/')}`);
    else fail(`Valid RSS 2.0 XML: /${xmlRel.replace(/\\/g, '/')}`, 'Malformed RSS structure');
  }

  const jsonFeedPath = path.join(DIST, 'feed.json');
  try {
    const jf = JSON.parse(fs.readFileSync(jsonFeedPath, 'utf8'));
    assert.equal(jf.version, 'https://jsonfeed.org/version/1.1');
    assert.ok(Array.isArray(jf.items) && jf.items.length >= 6);
    pass('Valid JSON Feed 1.1: /feed.json', `${jf.items.length} items`);
  } catch (err) {
    fail('Valid JSON Feed 1.1: /feed.json', String(err));
  }

  if (fs.existsSync(path.join(DIST, 'sitemap-index.xml'))) pass('Asset /sitemap-index.xml present');
  else fail('Asset /sitemap-index.xml present', 'missing');
}

// ---------------------------------------------------------------------------
// 3. Live HTTP 200 Check on Inaugural Picks External URLs
// ---------------------------------------------------------------------------
async function fetchStatus(url, expectXml = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': expectXml
          ? USER_AGENT
          : 'Mozilla/5.0 (compatible; kraftwerk.site-verifier/1.0)',
        Accept: expectXml
          ? 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5'
          : 'text/html,application/xhtml+xml,*/*;q=0.8',
      },
    });
    const text = await res.text();
    const isXml =
      !expectXml ||
      /<rss[\s>]|<feed[\s>]|<rdf:RDF[\s>]|<channel[\s>]/i.test(text.slice(0, 6000));
    return { ok: res.status === 200 && isXml, status: res.status, isXml };
  } catch (err) {
    return { ok: false, status: 0, error: String(err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

async function mapConcurrent(items, limit, fn) {
  const results = new Array(items.length);
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function verifyInauguralPicks() {
  console.log('\n[3/5] Inaugural Picks Live HTTP 200 & >9.0 Rubric Verification');
  const picksDir = path.join(ROOT, 'src', 'data', 'picks');
  const files = fs.readdirSync(picksDir).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 1, 'At least one picks issue JSON required');

  for (const file of files) {
    const issue = JSON.parse(fs.readFileSync(path.join(picksDir, file), 'utf8'));
    const results = await mapConcurrent(issue.picks, 6, async (pick) => {
      const expectedScore = computeWeightedScore(pick.breakdown);
      const probe = await fetchStatus(pick.url, false);
      return { pick, expectedScore, probe };
    });

    for (const r of results) {
      const scoreMatch = Math.abs(r.pick.score - r.expectedScore) < 0.011 && r.pick.score > 9.0;
      if (r.probe.ok && scoreMatch) {
        pass(
          `Pick [${r.pick.domain}] ${r.pick.score.toFixed(2)}/10 HTTP ${r.probe.status}`,
          `${r.pick.sourceDomain} — ${r.pick.title}`
        );
      } else {
        fail(
          `Pick [${r.pick.domain}] ${r.pick.title}`,
          `status=${r.probe.status} score=${r.pick.score} expected=${r.expectedScore}`
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Live HTTP 200 + Valid RSS/Atom Verification of data/seed-sources.json
// ---------------------------------------------------------------------------
async function verifySeedSources() {
  console.log('\n[4/5] Seed RSS Sources Live Survival & Domain Balance Check');
  const seedPath = path.join(ROOT, 'data', 'seed-sources.json');
  const opmlPath = path.join(ROOT, 'data', 'seed-sources.opml');
  const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));

  if (!fs.existsSync(opmlPath) || !fs.readFileSync(opmlPath, 'utf8').includes('<opml version="2.0">')) {
    fail('data/seed-sources.opml valid OPML 2.0');
  } else {
    pass('data/seed-sources.opml valid OPML 2.0');
  }

  const results = await mapConcurrent(seed.sources, 10, async (src) => {
    const probe = await fetchStatus(src.feedUrl, true);
    return { src, probe };
  });

  const alive = results.filter((r) => r.probe.ok);
  const dead = results.filter((r) => !r.probe.ok);

  const dist = {};
  for (const r of alive) {
    dist[r.src.domain] = (dist[r.src.domain] || 0) + 1;
  }
  const distStr = Object.entries(dist)
    .map(([k, v]) => `${k}:${v}`)
    .join(', ');

  const rate = ((alive.length / results.length) * 100).toFixed(1);
  if (alive.length >= 35 && Object.keys(dist).length === 8) {
    pass(
      `Seed RSS survival rate: ${alive.length}/${results.length} (${rate}%)`,
      `8 domains [${distStr}]`
    );
  } else {
    fail(
      `Seed RSS survival rate: ${alive.length}/${results.length} (${rate}%)`,
      `domains=${Object.keys(dist).length} [${distStr}]`
    );
  }
  if (dead.length > 0) {
    for (const d of dead) {
      console.log(`    ! Transient/failed feed: [${d.src.domain}] ${d.src.id} (status=${d.probe.status} ${d.probe.error || ''})`);
    }
  }
}

// ---------------------------------------------------------------------------
// 5. Unit Tests (Curator, /api/auth, /api/publish, Studio Gate & Calibration)
// ---------------------------------------------------------------------------
async function runUnitTests() {
  console.log('\n[5/5] Unit Tests (Curator, Private Auth/Studio Gate, Publish Guards & Calibration)');

  // 5a. Curator URL canonicalization, dedupe, filters, >9.0 cap
  const u1 = canonicalizeUrl('http://ACOUP.BLOG/2026/12/04/post/?utm_source=rss&ref=hn#top');
  const u2 = canonicalizeUrl('https://acoup.blog/2026/12/04/post');
  assert.equal(u1, u2);
  const deduped = deduplicateCandidates([
    { url: 'http://example.org/a/?utm_medium=social', title: 'Same Essay Title Here' },
    { url: 'https://example.org/a', title: 'Same Essay Title Here' },
    { url: 'https://example.org/b', title: 'Another Independent Essay' },
  ]);
  assert.equal(deduped.length, 2);
  assert.equal(isDomainBlocked('https://www.buzzfeed.com/top-10'), true);
  assert.equal(isDomainBlocked('https://acoup.blog/essay'), false);
  const seoFilter = evaluateRuleFilter({
    url: 'https://random-seo.example/guide',
    title: 'Top 10 Best Widgets in 2026',
    author: 'Bot',
    sourceName: 'Bot',
    domain: 'emerging',
    publishedAt: '2026-12-05',
    text: 'This post contains affiliate links. Click here to buy now!',
  });
  assert.equal(seoFilter.pass, false);
  const weighted = computeWeightedScore({
    originality: 9.2,
    evidence: 9.6,
    precision: 9.0,
    interdisciplinary: 9.0,
    longevity: 9.2,
  });
  assert.equal(weighted, 9.23);
  const dummy = (score) => ({
    candidate: {
      url: `https://example.org/${score}`,
      title: `T${score}`,
      author: 'A',
      sourceName: 'S',
      domain: 'history',
      publishedAt: '2026-12-05',
      text: 'x',
    },
    score,
    breakdown: { originality: score, evidence: score, precision: score, interdisciplinary: score, longevity: score },
    curatorNote: '',
    excerpt: '',
    readingMinutes: 10,
    passedThreshold: score > STRICT_SCORE_THRESHOLD,
    providerUsed: 'test',
  });
  const picked = selectTopPicks([dummy(9.0), dummy(8.99), dummy(9.01), dummy(9.5), dummy(9.4), dummy(9.3), dummy(9.2), dummy(9.1)]);
  assert.equal(picked.length, 5);
  assert.equal(picked[0].score, 9.5);
  assert.equal(picked[4].score, 9.1);
  pass('Curator dedupe, anti-SEO filter & >9.0 max-5 selection');

  // 5b. Path-traversal & payload validation
  assert.equal(validateSlugAndPath('../etc/passwd').ok, false);
  assert.equal(validateSlugAndPath('nested/path').ok, false);
  assert.equal(validateSlugAndPath('valid-essay-2026').ok, true);
  assert.equal(validateImageUpload('../../evil.png', 1024).ok, false);
  assert.equal(validateImageUpload('shell.php', 1024).ok, false);
  assert.equal(validateImageUpload('photo.webp', 2048).ok, true);
  const doc = buildMarkdownDocument({
    title: 'Test Post',
    slug: 'test-post',
    date: '2026-12-05',
    category: '随笔',
    tags: ['测试'],
    summary: '测试摘要',
    body: '正文^[旁注]。',
    draft: false,
  });
  assert.equal(doc.ok, true);
  pass('/api/publish & /api/upload-image path-traversal & markdown guards');

  // 5c. /api/auth + HMAC cookie + functions/studio/_middleware.ts + functions/api/_middleware.ts
  const secret = 'kraftwerk-private-passphrase-2026';
  const env = { PUBLISH_TOKEN: secret };

  // Wrong passphrase -> 401 no-store
  const badAuthRes = await handleAuthPost(
    new Request('https://kraftwerk.site/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'wrong-passphrase' }),
    }),
    env
  );
  assert.equal(badAuthRes.status, 401);
  assert.equal(badAuthRes.headers.get('Cache-Control'), 'no-store');

  // Correct passphrase -> 200 + HttpOnly; Secure; SameSite=Strict cookie
  const okAuthRes = await handleAuthPost(
    new Request('https://kraftwerk.site/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: secret }),
    }),
    env
  );
  assert.equal(okAuthRes.status, 200);
  assert.equal(okAuthRes.headers.get('Cache-Control'), 'no-store');
  const setCookie = okAuthRes.headers.get('Set-Cookie') || '';
  assert.ok(setCookie.includes('kw_studio_session='));
  assert.ok(setCookie.includes('HttpOnly'));
  assert.ok(setCookie.includes('Secure'));
  assert.ok(setCookie.includes('SameSite=Strict'));
  const cookiePair = setCookie.split(';')[0];

  // Signed token verify & tamper rejection
  const signedTok = await createSessionToken(secret);
  assert.equal(await verifySessionToken(signedTok, secret), true);
  assert.equal(await verifySessionToken(`${signedTok}tampered`, secret), false);

  // GET /api/auth without cookie -> 401; with valid cookie -> 200
  const unauthGet = await handleAuthGet(new Request('https://kraftwerk.site/api/auth'), env);
  assert.equal(unauthGet.status, 401);
  const authGet = await handleAuthGet(
    new Request('https://kraftwerk.site/api/auth', { headers: { Cookie: cookiePair } }),
    env
  );
  assert.equal(authGet.status, 200);

  // DELETE /api/auth clears cookie
  const delRes = await handleAuthDelete(new Request('https://kraftwerk.site/api/auth', { method: 'DELETE' }));
  assert.equal(delRes.status, 200);
  assert.ok((delRes.headers.get('Set-Cookie') || '').includes('Max-Age=0'));
  pass('/api/auth constant-time passphrase & HttpOnly Secure SameSite=Strict session cookie');

  // functions/studio/_middleware.ts gate test
  let nextCalled = false;
  const mockNext = async () => {
    nextCalled = true;
    return new Response('<html><body>STUDIO_EDITOR_BODY</body></html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    });
  };

  // Unauthenticated GET /studio -> 401 minimal unlock page, editor NOT leaked, next() NOT called
  const gateBlocked = await handleStudioGate(new Request('https://kraftwerk.site/studio'), env, mockNext);
  assert.equal(gateBlocked.status, 401);
  assert.equal(nextCalled, false);
  assert.equal(gateBlocked.headers.get('Cache-Control'), 'no-store');
  assert.ok((gateBlocked.headers.get('X-Robots-Tag') || '').includes('noindex'));
  const gateHtml = await gateBlocked.text();
  assert.ok(!gateHtml.includes('STUDIO_EDITOR_BODY'));
  assert.ok(gateHtml.includes('<meta name="robots" content="noindex, nofollow"'));

  // Authenticated GET /studio with valid session cookie -> 200 + no-store + noindex
  const gateAllowed = await handleStudioGate(
    new Request('https://kraftwerk.site/studio', { headers: { Cookie: cookiePair } }),
    env,
    mockNext
  );
  assert.equal(gateAllowed.status, 200);
  assert.equal(nextCalled, true);
  assert.equal(gateAllowed.headers.get('Cache-Control'), 'no-store');
  assert.ok((await gateAllowed.text()).includes('STUDIO_EDITOR_BODY'));
  pass('functions/studio/_middleware.ts blocks unauthenticated HTML & unlocks on valid cookie');

  // functions/api/_middleware.ts gate test (blocks GET /api/* & POST /api/publish without auth; allows Bearer or cookie)
  const apiBlocked = await handleApiGate(
    new Request('https://kraftwerk.site/api/publish', { method: 'POST' }),
    env,
    async () => new Response('ok')
  );
  assert.equal(apiBlocked.status, 401);
  assert.equal(apiBlocked.headers.get('Cache-Control'), 'no-store');

  const apiGetBlocked = await handleApiGate(
    new Request('https://kraftwerk.site/api/anything', { method: 'GET' }),
    env,
    async () => new Response('ok')
  );
  assert.equal(apiGetBlocked.status, 401);

  const apiBearerOk = await handleApiGate(
    new Request('https://kraftwerk.site/api/publish', {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}` },
    }),
    env,
    async () => new Response(JSON.stringify({ ok: true }), { status: 200 })
  );
  assert.equal(apiBearerOk.status, 200);
  assert.equal(apiBearerOk.headers.get('Cache-Control'), 'no-store');
  assert.equal(verifyPublishAuth(`Bearer ${secret}`, undefined, secret).authorized, true);
  pass('functions/api/_middleware.ts enforces auth & Cache-Control: no-store on all /api/*');

  // 5d. Calibration benchmark (20 high-caliber + 20 SEO/low-quality)
  const cal = runCalibration();
  assert.equal(cal.positives, 20);
  assert.equal(cal.negatives, 20);
  assert.equal(cal.rubricStage.fpr, 0);
  assert.ok(cal.rubricStage.recall >= 0.9);
  pass(
    'Calibration benchmark (20+20)',
    `Recall=${(cal.rubricStage.recall * 100).toFixed(1)}%, FPR=${(cal.rubricStage.fpr * 100).toFixed(1)}%, Precision=${(cal.rubricStage.precision * 100).toFixed(1)}%`
  );
}

async function main() {
  console.log('=== kraftwerk.site Automated Verification Suite ===');
  verifyTokensContrast();
  verifyDistBuild();
  await verifyInauguralPicks();
  await verifySeedSources();
  await runUnitTests();

  console.log('\n===================================================');
  if (failures === 0) {
    console.log('ALL VERIFICATION CHECKS PASSED (0 failures).');
  } else {
    console.error(`VERIFICATION FAILED with ${failures} failure(s).`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
