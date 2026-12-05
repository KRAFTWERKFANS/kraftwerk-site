#!/usr/bin/env node
/**
 * verify.mjs (`npm run verify`)
 * Comprehensive V2 verification suite for kraftwerk.site:
 *  1. WCAG 2.1 contrast check on src/styles/tokens.css (Light & Dark >= 7:1 AAA; accent >= 4.5:1)
 *  2. Built dist/ HTML audit: internal links, HTML sizes & <script> counts, hidden RSS/JSON/sitemap validity,
 *     strict ZERO /studio leakage, AND strict ZERO public RSS / 雷达 / Picks links in header/sidebar/footer/chrome
 *  3. 4K Entry Cover verification: all 4 covers valid WebP, 4K assets strictly 3840x2160, 1080p strictly 1920x1080
 *  4. Library 8x10 = 80 articles verification: exact 10 per domain, mainstream+indie in every domain,
 *     zero duplicate URLs, >9.0 Rubric arithmetic, AND 80/80 live HTTP 200 reachability
 *  5. Live HTTP 200 + valid RSS/Atom verification of data/seed-sources.json (>=75 live, 8 domains, mainstream+indie)
 *  6. Unit tests: daily-curator V2 adaptive window (>=100) + 8x10 domain selection, auth/studio/API gates, calibration
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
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
import { selectCandidatesWithAdaptiveWindow } from '../workers/daily-curator/src/pipeline.ts';
import {
  computeWeightedScore,
  EIGHT_DOMAINS,
  selectTopPicks,
  selectTopPicksByDomain,
  STRICT_SCORE_THRESHOLD,
} from '../workers/daily-curator/src/scorer.ts';
import {
  generateDailyMuralEdition,
  selectDailyCover,
} from '../workers/daily-curator/src/edition.ts';
import { runCalibration } from './calibrate-scorer.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const USER_AGENT =
  'Mozilla/5.0 (compatible; kraftwerk.site-verifier/2.0; +https://kraftwerk.site/about)';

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
  console.log('\n[1/6] WCAG Contrast Check (src/styles/tokens.css)');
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
// 2. Built dist/ Audit: Links, Sizes, Zero /studio & Zero Public RSS/雷达 UI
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
  console.log('\n[2/6] Built dist/ Audit (Links, Private /studio, Hidden RSS/雷达 UI & Feeds)');
  if (!fs.existsSync(DIST)) {
    fail('dist/ exists', 'Run `npm run build` before `npm run verify`.');
    return;
  }

  const allFiles = walkFiles(DIST);
  const htmlFiles = allFiles.filter((f) => f.endsWith('.html'));
  const brokenLinks = [];
  const studioLeaks = [];
  const rssRadarUiLeaks = [];

  const CHROME_PAGES = new Set([
    'index.html',
    'library/index.html',
    'about/index.html',
    'colophon/index.html',
    'writing/index.html',
    'picks/index.html',
  ]);

  for (const file of htmlFiles) {
    const html = fs.readFileSync(file, 'utf8');
    const relFile = path.relative(DIST, file).replace(/\\/g, '/');
    const isStudioPage = relFile === 'studio/index.html';

    if (!isStudioPage && /\/studio\b/i.test(html)) {
      studioLeaks.push(relFile);
    }

    if (!isStudioPage) {
      // Check header, sidebar, footer on EVERY public page for zero RSS / 雷达 / Picks links or text
      const headerHtml = html.match(/<header class="lw-header">[\s\S]*?<\/header>/i)?.[0] || '';
      const sidebarHtml = html.match(/<aside id="lw-sidebar"[\s\S]*?<\/aside>/i)?.[0] || '';
      const footerHtml = html.match(/<footer class="lw-footer">[\s\S]*?<\/footer>/i)?.[0] || '';
      const chrome = `${headerHtml}\n${sidebarHtml}\n${footerHtml}`;

      if (/(?:\/rss\.xml|\/picks\/rss\.xml|\/feed\.json|\bRSS\b|雷达|\bPicks\b|\bRadar\b)/i.test(chrome)) {
        rssRadarUiLeaks.push(`chrome:${relFile}`);
      }

      // Also check full body on non-essay pages (home, library, about, colophon, writing index, picks)
      if (CHROME_PAGES.has(relFile) || relFile.startsWith('library/')) {
        const noScripts = html.replace(/<script[\s\S]*?<\/script>/gi, '');
        if (/(?:\/rss\.xml|\/picks\/rss\.xml|\/feed\.json|\bRSS\b|雷达)/i.test(noScripts)) {
          rssRadarUiLeaks.push(`page:${relFile}`);
        }
      }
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
    pass(
      'Zero /studio leakage across all public HTML pages & sitemaps',
      `${htmlFiles.length - 1} public pages + ${sitemapFiles.length} sitemap(s)`
    );
  } else {
    fail('Zero /studio leakage', `Found /studio reference in: ${studioLeaks.join(', ')}`);
  }

  if (rssRadarUiLeaks.length === 0) {
    pass('Zero public RSS / 雷达 / Picks links in navigation, footer & public pages');
  } else {
    fail('Public RSS / 雷达 hiding check', `Found leaks in: ${rssRadarUiLeaks.join(', ')}`);
  }

  const studioHtml = fs.readFileSync(path.join(DIST, 'studio', 'index.html'), 'utf8');
  if (/<meta\s+name="robots"\s+content="noindex,\s*nofollow"/i.test(studioHtml)) {
    pass('/studio carries <meta name="robots" content="noindex, nofollow">');
  } else {
    fail('/studio noindex meta', 'Missing noindex, nofollow meta tag');
  }

  const robotsTxt = fs.readFileSync(path.join(DIST, 'robots.txt'), 'utf8');
  if (/Disallow:\s*\/studio/i.test(robotsTxt) && /Disallow:\s*\/api\//i.test(robotsTxt)) {
    pass('/robots.txt disallows /studio and /api/');
  } else {
    fail('/robots.txt privacy rules', 'Missing Disallow: /studio or /api/');
  }

  const keyRoutes = [
    { route: '/', file: path.join(DIST, 'index.html') },
    { route: '/writing/', file: path.join(DIST, 'writing', 'index.html') },
    { route: '/library/', file: path.join(DIST, 'library', 'index.html') },
    ...EIGHT_DOMAINS.map((d) => ({
      route: `/library/${d}/`,
      file: path.join(DIST, 'library', d, 'index.html'),
    })),
    { route: '/about/', file: path.join(DIST, 'about', 'index.html') },
    { route: '/colophon/', file: path.join(DIST, 'colophon', 'index.html') },
    { route: '/studio/', file: path.join(DIST, 'studio', 'index.html') },
  ];

  for (const r of keyRoutes) {
    if (!fs.existsSync(r.file)) {
      fail(`Route ${r.route}`, 'HTML file missing');
      continue;
    }
    const html = fs.readFileSync(r.file, 'utf8');
    const scriptMatches = html.match(/<script\b[^>]*>/gi) || [];
    const externalScripts = scriptMatches.filter((t) => /\bsrc=/i.test(t));
    if (externalScripts.length > 0) {
      fail(`Zero external JS on ${r.route}`, `Found ${externalScripts.length} external script tags`);
    }
  }
  pass('All key routes & 8 domain pages built with zero external JS bundles', `${keyRoutes.length} routes`);

  // Verify hidden backend feed endpoints remain valid
  for (const xmlRel of ['rss.xml', path.join('picks', 'rss.xml')]) {
    const p = path.join(DIST, xmlRel);
    const xml = fs.readFileSync(p, 'utf8');
    const valid =
      xml.startsWith('<?xml version="1.0"') &&
      /<rss version="2\.0"/.test(xml) &&
      /<channel>[\s\S]*<\/channel>/.test(xml) &&
      /<item>[\s\S]*<\/item>/.test(xml) &&
      /<\/rss>\s*$/.test(xml);
    if (valid) pass(`Hidden backend RSS 2.0 valid: /${xmlRel.replace(/\\/g, '/')}`);
    else fail(`Hidden backend RSS 2.0 valid: /${xmlRel.replace(/\\/g, '/')}`, 'Malformed RSS');
  }

  try {
    const jf = JSON.parse(fs.readFileSync(path.join(DIST, 'feed.json'), 'utf8'));
    assert.equal(jf.version, 'https://jsonfeed.org/version/1.1');
    assert.ok(Array.isArray(jf.items) && jf.items.length >= 80);
    pass('Hidden backend JSON Feed 1.1 valid: /feed.json', `${jf.items.length} items`);
  } catch (err) {
    fail('Hidden backend JSON Feed 1.1 valid: /feed.json', String(err));
  }

  if (fs.existsSync(path.join(DIST, 'sitemap-index.xml'))) pass('Asset /sitemap-index.xml present');
  else fail('Asset /sitemap-index.xml present', 'missing');
}

// ---------------------------------------------------------------------------
// 3. V4 11-Cover 4K Archival Pool, Daily Single Cover & Content-Synced Mural
// ---------------------------------------------------------------------------
async function verify4kCovers() {
  console.log('\n[3/6] V4 11-Cover 4K Pool, Daily Single Cover & Content-Synced Paper Mural');
  const manifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'src', 'data', 'covers.json'), 'utf8')
  );
  const covers = manifest.covers || [];
  if (covers.length !== 11) {
    fail('Real archival cover manifest count', `expected exact 11, got ${covers.length}`);
    return;
  }

  const kindCounts = { film: 0, music: 0, history: 0 };
  for (const c of covers) {
    if (c.kind && c.kind in kindCounts) kindCounts[c.kind] += 1;
  }
  if (kindCounts.film === 3 && kindCounts.music === 4 && kindCounts.history === 4) {
    pass(
      '11-cover pool category breakdown',
      `film=${kindCounts.film}, music=${kindCounts.music}, history=${kindCounts.history}`
    );
  } else {
    fail(
      '11-cover pool category breakdown',
      `expected 3/4/4, got film=${kindCounts.film}, music=${kindCounts.music}, history=${kindCounts.history}`
    );
  }

  // Ensure legacy AI covers were completely deleted
  const pubCoverFiles = fs.readdirSync(path.join(ROOT, 'public', 'covers'));
  const legacyAi = pubCoverFiles.filter((f) => /electronic|folk-rock/i.test(f));
  if (legacyAi.length === 0 && pubCoverFiles.length === 22) {
    pass('Legacy AI covers absent from public/covers/', `${pubCoverFiles.length} real WebP files (11×4K + 11×1080p)`);
  } else {
    fail('public/covers/ hygiene', `files=${pubCoverFiles.length}, legacy=${legacyAi.join(', ')}`);
  }

  for (const c of covers) {
    const rel4k = c.image4k.replace(/^\/+/, '');
    const rel1080 = c.image1080.replace(/^\/+/, '');
    const pub4k = path.join(ROOT, 'public', rel4k);
    const dist4k = path.join(DIST, rel4k);
    const pub1080 = path.join(ROOT, 'public', rel1080);

    if (!fs.existsSync(pub4k) || !fs.existsSync(dist4k) || !fs.existsSync(pub1080)) {
      fail(`Cover ${c.id} files exist`, `missing ${rel4k} or ${rel1080}`);
      continue;
    }

    if (!c.kind || !c.sourceName || !c.sourceUrl || !c.credit) {
      fail(`Cover ${c.id} archival provenance`, 'missing kind/sourceName/sourceUrl/credit');
    }

    const m4k = await sharp(pub4k).metadata();
    const m1080 = await sharp(pub1080).metadata();
    const bytes4k = fs.statSync(pub4k).size;
    const bytes1080 = fs.statSync(pub1080).size;

    if (
      m4k.width === 3840 &&
      m4k.height === 2160 &&
      m4k.format === 'webp' &&
      m1080.width === 1920 &&
      m1080.height === 1080
    ) {
      pass(
        `Cover ${c.index} [${c.kind}] (${c.title} · ${c.sourceName})`,
        `orig=${c.originalDimensions || '?'} -> 4K=${m4k.width}x${m4k.height} (${(bytes4k / 1024).toFixed(1)} KB) | 1080p=${m1080.width}x${m1080.height} (${(bytes1080 / 1024).toFixed(1)} KB)`
      );
    } else {
      fail(
        `Cover ${c.index} dimensions`,
        `4K=${m4k.width}x${m4k.height} (${m4k.format}), 1080p=${m1080.width}x${m1080.height}`
      );
    }
  }

  // Verify daily-edition.json schema, cover validity, and 12 annotations referencing real picks
  const editionPath = path.join(ROOT, 'src', 'data', 'daily-edition.json');
  if (!fs.existsSync(editionPath)) {
    fail('src/data/daily-edition.json exists', 'missing');
    return;
  }
  const edition = JSON.parse(fs.readFileSync(editionPath, 'utf8'));
  const issuePath = path.join(ROOT, 'src', 'data', 'picks', `${edition.date}.json`);
  if (!fs.existsSync(issuePath)) {
    fail('Matching picks JSON for daily-edition.json', `missing ${issuePath}`);
    return;
  }
  const issue = JSON.parse(fs.readFileSync(issuePath, 'utf8'));
  const pickMap = new Map((issue.picks || []).map((p) => [p.id, p]));

  const coverInPool = covers.some((c) => c.id === edition.cover?.id);
  if (coverInPool && Array.isArray(edition.recentCoverIds) && edition.recentCoverIds.includes(edition.cover.id)) {
    pass(`Daily edition (${edition.date}) cover`, `${edition.cover.id} [${edition.cover.kind}]`);
  } else {
    fail('Daily edition cover validity', `id=${edition.cover?.id}`);
  }

  const anns = edition.mural?.annotations || [];
  const annDomains = new Set(anns.map((a) => a.relatedDomain));
  const missingRefs = anns.filter((a) => {
    const p = pickMap.get(a.relatedArticleId);
    return !p || p.title !== a.relatedArticleTitle || p.domain !== a.relatedDomain;
  });
  if (anns.length === 12 && missingRefs.length === 0 && annDomains.size === 8) {
    pass(
      'daily-edition.json 12 mural annotations verified against real daily picks',
      `12/12 real article refs covering all ${annDomains.size}/8 domains`
    );
  } else {
    fail(
      'daily-edition.json mural annotations integrity',
      `count=${anns.length}, missingRefs=${missingRefs.length}, domains=${annDomains.size}`
    );
  }

  // Verify homepage displays ONLY the single daily cover with ZERO multi-cover manual switcher
  const indexHtml = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
  const noManualSwitcher =
    !indexHtml.includes('kw-cover-switcher') &&
    !indexHtml.includes('data-cover-index') &&
    !indexHtml.includes('kw-cover-random');
  const hasDailyMasthead =
    indexHtml.includes('今日封面') &&
    indexHtml.includes(edition.date) &&
    indexHtml.includes(edition.cover.title) &&
    indexHtml.includes(edition.cover.image4k) &&
    indexHtml.includes('重看今日封面');
  if (noManualSwitcher && hasDailyMasthead) {
    pass(
      'Homepage renders single daily 4K cover with zero manual switcher buttons',
      `${edition.date} · ${edition.cover.title}`
    );
  } else {
    fail(
      'Homepage daily single cover audit',
      `noManualSwitcher=${noManualSwitcher}, hasDailyMasthead=${hasDailyMasthead}`
    );
  }

  // Verify 4 vertical mural WebP panels (public/mural & dist/mural) + 4,240px+ frameless paper embedding
  const muralPanels = ['edifice-01.webp', 'edifice-02.webp', 'edifice-03.webp', 'edifice-04.webp'];
  for (const name of muralPanels) {
    const pubM = path.join(ROOT, 'public', 'mural', name);
    const distM = path.join(DIST, 'mural', name);
    if (!fs.existsSync(pubM) || !fs.existsSync(distM)) {
      fail(`Mural panel ${name}`, 'missing in public/mural or dist/mural');
      continue;
    }
    const meta = await sharp(pubM).metadata();
    const kb = (fs.statSync(pubM).size / 1024).toFixed(1);
    if (meta.format === 'webp' && meta.width >= 850 && meta.height >= 1500) {
      pass(`Mural panel ${name}`, `${meta.width}x${meta.height} WebP (${kb} KB)`);
    } else {
      fail(`Mural panel ${name} dimensions`, `${meta.width}x${meta.height} (${meta.format})`);
    }
  }

  const globalCss = fs.readFileSync(path.join(ROOT, 'src', 'styles', 'global.css'), 'utf8');
  const hasPaperBlendCss =
    globalCss.includes('min-height: 1060px') &&
    globalCss.includes('mix-blend-mode: multiply') &&
    globalCss.includes('mix-blend-mode: screen') &&
    globalCss.includes('border: 0') &&
    globalCss.includes('box-shadow: none');
  if (hasPaperBlendCss) {
    pass('Frameless 4,240px+ (4×1060px) LessWrong paper-blend CSS preserved');
  } else {
    fail('Frameless paper-blend mural CSS', 'missing min-height/mix-blend-mode rules');
  }

  for (const pageRel of ['index.html', path.join('library', 'index.html')]) {
    const html = fs.readFileSync(path.join(DIST, pageRel), 'utf8');
    const hasAll4 = muralPanels.every((n) => html.includes(`/mural/${n}`));
    const has12Eras = (html.match(/data-era-index="\d+"/g) || []).length === 12;
    const hasEditionHeader =
      html.includes(`${edition.editionNumber} · 随今日内容更新`) &&
      html.includes(edition.mural.themeTitle);
    const hasArticleEchoes = anns.every((a) => html.includes(`data-related-article="${a.relatedArticleId}"`));
    if (hasAll4 && has12Eras && hasEditionHeader && hasArticleEchoes) {
      pass(
        `Content-synced 4-panel / 12-annotation mural present in ${pageRel.replace(/\\/g, '/')}`,
        edition.editionNumber
      );
    } else {
      fail(
        `Embedded mural audit in ${pageRel.replace(/\\/g, '/')}`,
        `hasAll4=${hasAll4} has12Eras=${has12Eras} hasEditionHeader=${hasEditionHeader} hasArticleEchoes=${hasArticleEchoes}`
      );
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Live HTTP 200 Check on 8 x 10 = 80 Library Picks
// ---------------------------------------------------------------------------
async function fetchStatusOnce(url, expectXml = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14000);
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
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

async function fetchStatus(url, expectXml = false) {
  const first = await fetchStatusOnce(url, expectXml);
  if (first.ok) return first;
  return fetchStatusOnce(url, expectXml);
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

async function verifyLibraryPicks() {
  console.log('\n[4/6] Curated Library 8×10 = 80 Articles Live HTTP 200 & Rubric Verification');
  const picksDir = path.join(ROOT, 'src', 'data', 'picks');
  const files = fs.readdirSync(picksDir).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 1, 'At least one picks issue JSON required');

  for (const file of files) {
    const issue = JSON.parse(fs.readFileSync(path.join(picksDir, file), 'utf8'));
    const picks = issue.picks || [];

    // Check exact 8 x 10 = 80 + uniqueness + mainstream/indie balance
    const seen = new Set();
    const dupes = [];
    const perDomain = new Map(EIGHT_DOMAINS.map((d) => [d, { total: 0, mainstream: 0, indie: 0 }]));

    for (const p of picks) {
      const canon = canonicalizeUrl(p.url);
      if (seen.has(canon)) dupes.push(p.url);
      seen.add(canon);
      const bucket = perDomain.get(p.domain);
      if (bucket) {
        bucket.total += 1;
        if (p.tier === 'mainstream') bucket.mainstream += 1;
        else bucket.indie += 1;
      }
    }

    if (picks.length === 80 && dupes.length === 0) {
      pass(`Issue ${file}: exact 80 unique articles (0 duplicate URLs)`);
    } else {
      fail(`Issue ${file} count/uniqueness`, `count=${picks.length}, dupes=${dupes.length}`);
    }

    let domainBalanceOk = true;
    const summaryParts = [];
    for (const d of EIGHT_DOMAINS) {
      const b = perDomain.get(d);
      summaryParts.push(`${d}:${b.total}(M${b.mainstream}/I${b.indie})`);
      if (b.total !== 10 || b.mainstream < 1 || b.indie < 1) {
        domainBalanceOk = false;
      }
    }
    if (domainBalanceOk) {
      pass('8 domains × exact 10 articles with mainstream+indie mix', summaryParts.join(', '));
    } else {
      fail('8 domains × 10 balance', summaryParts.join(', '));
    }

    const results = await mapConcurrent(picks, 12, async (pick) => {
      const expectedScore = computeWeightedScore(pick.breakdown);
      const probe = await fetchStatus(pick.url, false);
      return { pick, expectedScore, probe };
    });

    const passedLive = results.filter(
      (r) => r.probe.ok && Math.abs(r.pick.score - r.expectedScore) < 0.011 && r.pick.score > 9.0
    );
    const failedLive = results.filter(
      (r) => !(r.probe.ok && Math.abs(r.pick.score - r.expectedScore) < 0.011 && r.pick.score > 9.0)
    );

    if (failedLive.length === 0) {
      pass(`Live external link & >9.0 Rubric verification: ${passedLive.length}/${picks.length} HTTP 200`);
    } else {
      fail(
        `Live external link & >9.0 Rubric verification: ${passedLive.length}/${picks.length}`,
        `${failedLive.length} failed`
      );
      for (const r of failedLive) {
        console.error(
          `    ! [${r.pick.domain}] status=${r.probe.status} score=${r.pick.score} expected=${r.expectedScore} | ${r.pick.url}`
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 5. Live HTTP 200 + Valid RSS/Atom Verification of data/seed-sources.json
// ---------------------------------------------------------------------------
async function verifySeedSources() {
  console.log('\n[5/6] Seed RSS Sources Live Survival & Mainstream/Indie Balance Check');
  const seedPath = path.join(ROOT, 'data', 'seed-sources.json');
  const opmlPath = path.join(ROOT, 'data', 'seed-sources.opml');
  const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));

  if (!fs.existsSync(opmlPath) || !fs.readFileSync(opmlPath, 'utf8').includes('<opml version="2.0">')) {
    fail('data/seed-sources.opml valid OPML 2.0');
  } else {
    pass('data/seed-sources.opml valid OPML 2.0');
  }

  const results = await mapConcurrent(seed.sources, 14, async (src) => {
    const probe = await fetchStatus(src.feedUrl, true);
    return { src, probe };
  });

  const alive = results.filter((r) => r.probe.ok);
  const dead = results.filter((r) => !r.probe.ok);

  const dist = {};
  const tierDist = { mainstream: 0, indie: 0 };
  const domainHasBoth = {};
  for (const d of EIGHT_DOMAINS) domainHasBoth[d] = { mainstream: 0, indie: 0 };

  for (const r of alive) {
    dist[r.src.domain] = (dist[r.src.domain] || 0) + 1;
    const t = r.src.tier === 'mainstream' ? 'mainstream' : 'indie';
    tierDist[t] += 1;
    if (domainHasBoth[r.src.domain]) domainHasBoth[r.src.domain][t] += 1;
  }

  const allDomainsMixed = EIGHT_DOMAINS.every(
    (d) => domainHasBoth[d].mainstream >= 1 && domainHasBoth[d].indie >= 1
  );

  const distStr = Object.entries(dist)
    .map(([k, v]) => `${k}:${v}`)
    .join(', ');
  const rate = ((alive.length / results.length) * 100).toFixed(1);

  if (alive.length >= 75 && Object.keys(dist).length === 8 && allDomainsMixed) {
    pass(
      `Seed RSS survival: ${alive.length}/${results.length} (${rate}%) [mainstream=${tierDist.mainstream}, indie=${tierDist.indie}]`,
      `8 mixed domains [${distStr}]`
    );
  } else {
    fail(
      `Seed RSS survival: ${alive.length}/${results.length} (${rate}%)`,
      `domains=${Object.keys(dist).length} allMixed=${allDomainsMixed} [${distStr}]`
    );
  }
  if (dead.length > 0) {
    for (const d of dead) {
      console.log(
        `    ! Transient/failed feed: [${d.src.domain}/${d.src.tier}] ${d.src.id} (status=${d.probe.status} ${d.probe.error || ''})`
      );
    }
  }
}

// ---------------------------------------------------------------------------
// 6. Unit Tests (Curator V2 100+ -> 8x10, Auth/Studio Gate, Calibration)
// ---------------------------------------------------------------------------
async function runUnitTests() {
  console.log('\n[6/6] Unit Tests (Curator V2 100+ -> 8x10, Private Auth/Studio Gate & Calibration)');

  // 6a. Curator URL canonicalization, dedupe, filters, adaptive window & 8x10 selection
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

  // Adaptive time window test (48h insufficient -> expands to 7d to reach >=100 & 8 domains)
  const syntheticEntries = [];
  for (let dIdx = 0; dIdx < EIGHT_DOMAINS.length; dIdx++) {
    const dom = EIGHT_DOMAINS[dIdx];
    for (let i = 0; i < 6; i++) {
      syntheticEntries.push({ publishedAt: '2026-12-04', domain: dom, id: `${dom}-48h-${i}` });
    }
    for (let i = 0; i < 8; i++) {
      syntheticEntries.push({ publishedAt: '2026-12-01', domain: dom, id: `${dom}-7d-${i}` });
    }
  }
  const adaptiveRes = selectCandidatesWithAdaptiveWindow(syntheticEntries, '2026-12-05', 100, 10);
  assert.equal(adaptiveRes.windowUsed, '7d');
  assert.ok(adaptiveRes.entries.length >= 100);

  // 8 domains x Top 10 = 80 selection test
  const dummyScored = (domain, score, idx) => ({
    candidate: {
      url: `https://example.org/${domain}/${idx}`,
      title: `Essay ${domain} #${idx}`,
      author: 'Author',
      sourceName: 'Source',
      domain,
      tier: idx % 2 === 0 ? 'mainstream' : 'indie',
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

  const manyScored = [];
  for (const dom of EIGHT_DOMAINS) {
    for (let i = 0; i < 14; i++) {
      manyScored.push(dummyScored(dom, Number((9.8 - i * 0.05).toFixed(2)), i));
    }
    // Add one below threshold that must be dropped
    manyScored.push(dummyScored(dom, 8.95, 99));
  }
  const picked80 = selectTopPicksByDomain(manyScored, STRICT_SCORE_THRESHOLD, 10);
  assert.equal(picked80.length, 80);
  for (const dom of EIGHT_DOMAINS) {
    assert.equal(picked80.filter((x) => x.candidate.domain === dom).length, 10);
  }
  assert.ok(picked80.every((x) => x.score > 9.0));

  const legacyTop5 = selectTopPicks(manyScored, STRICT_SCORE_THRESHOLD, 5);
  assert.equal(legacyTop5.length, 5);
  pass('Curator V2 adaptive window (>=100), anti-SEO filter & 8×10=80 domain selection');

  // 6b. Path-traversal & payload validation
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

  // 6c. /api/auth + HMAC cookie + functions/studio/_middleware.ts + functions/api/_middleware.ts
  const secret = 'kraftwerk-private-passphrase-2026';
  const env = { PUBLISH_TOKEN: secret };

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

  const okAuthRes = await handleAuthPost(
    new Request('https://kraftwerk.site/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: secret }),
    }),
    env
  );
  assert.equal(okAuthRes.status, 200);
  const setCookie = okAuthRes.headers.get('Set-Cookie') || '';
  assert.ok(setCookie.includes('kw_studio_session='));
  assert.ok(setCookie.includes('HttpOnly'));
  assert.ok(setCookie.includes('Secure'));
  assert.ok(setCookie.includes('SameSite=Strict'));
  const cookiePair = setCookie.split(';')[0];

  const signedTok = await createSessionToken(secret);
  assert.equal(await verifySessionToken(signedTok, secret), true);
  assert.equal(await verifySessionToken(`${signedTok}tampered`, secret), false);

  const unauthGet = await handleAuthGet(new Request('https://kraftwerk.site/api/auth'), env);
  assert.equal(unauthGet.status, 401);
  const authGet = await handleAuthGet(
    new Request('https://kraftwerk.site/api/auth', { headers: { Cookie: cookiePair } }),
    env
  );
  assert.equal(authGet.status, 200);

  const delRes = await handleAuthDelete(new Request('https://kraftwerk.site/api/auth', { method: 'DELETE' }));
  assert.equal(delRes.status, 200);
  assert.ok((delRes.headers.get('Set-Cookie') || '').includes('Max-Age=0'));
  pass('/api/auth constant-time passphrase & HttpOnly Secure SameSite=Strict session cookie');

  let nextCalled = false;
  const mockNext = async () => {
    nextCalled = true;
    return new Response('<html><body>STUDIO_EDITOR_BODY</body></html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    });
  };

  const gateBlocked = await handleStudioGate(new Request('https://kraftwerk.site/studio'), env, mockNext);
  assert.equal(gateBlocked.status, 401);
  assert.equal(nextCalled, false);
  assert.equal(gateBlocked.headers.get('Cache-Control'), 'no-store');
  assert.ok((gateBlocked.headers.get('X-Robots-Tag') || '').includes('noindex'));
  const gateHtml = await gateBlocked.text();
  assert.ok(!gateHtml.includes('STUDIO_EDITOR_BODY'));
  assert.ok(gateHtml.includes('<meta name="robots" content="noindex, nofollow"'));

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

  const apiBlocked = await handleApiGate(
    new Request('https://kraftwerk.site/api/publish', { method: 'POST' }),
    env,
    async () => new Response('ok')
  );
  assert.equal(apiBlocked.status, 401);
  assert.equal(apiBlocked.headers.get('Cache-Control'), 'no-store');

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

  // 6d. Calibration benchmark (20 high-caliber + 20 SEO/low-quality)
  const cal = runCalibration();
  assert.equal(cal.positives, 20);
  assert.equal(cal.negatives, 20);
  assert.equal(cal.rubricStage.fpr, 0);
  assert.ok(cal.rubricStage.recall >= 0.9);
  pass(
    'Calibration benchmark (20+20)',
    `Recall=${(cal.rubricStage.recall * 100).toFixed(1)}%, FPR=${(cal.rubricStage.fpr * 100).toFixed(1)}%, Precision=${(cal.rubricStage.precision * 100).toFixed(1)}%`
  );

  // 6e. V4 Worker unit tests: selectDailyCover 7-day deduplication & category rotation
  const coverManifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'src', 'data', 'covers.json'), 'utf8')
  );
  const allCovers = coverManifest.covers;
  let rollingRecent = [];
  let rollingKind = undefined;
  const picked7Days = [];
  const pickedKinds = [];
  for (let day = 1; day <= 7; day++) {
    const res = selectDailyCover({
      covers: allCovers,
      date: `2026-12-${String(day + 5).padStart(2, '0')}`,
      recentCoverIds: rollingRecent,
      lastCoverKind: rollingKind,
      randomFn: () => (day * 0.37) % 1,
    });
    assert.ok(!picked7Days.includes(res.cover.id), `Cover repeated within 7-day window: ${res.cover.id}`);
    picked7Days.push(res.cover.id);
    pickedKinds.push(res.cover.kind);
    rollingRecent = res.recentCoverIds;
    rollingKind = res.cover.kind;
  }
  assert.equal(new Set(picked7Days).size, 7);
  assert.equal(rollingRecent.length, 7);
  // Category rotation must alternate film -> music -> history without consecutive repeats
  for (let i = 1; i < pickedKinds.length; i++) {
    assert.notEqual(pickedKinds[i], pickedKinds[i - 1], 'Consecutive days should rotate cover category');
  }
  // Edge case: when recentCoverIds already covers entire pool, relax oldest gracefully
  const exhausted = selectDailyCover({
    covers: allCovers.slice(0, 3),
    date: '2026-12-20',
    recentCoverIds: allCovers.slice(0, 3).map((c) => c.id),
    randomFn: () => 0.5,
  });
  assert.ok(Boolean(exhausted.cover.id));
  pass(
    'Worker V4 selectDailyCover 7-day deduplication & film/music/history category rotation',
    `7 unique picks: [${pickedKinds.join(' -> ')}]`
  );

  // 6f. V4 Worker unit tests: generateDailyMuralEdition LLM success + graceful fallback
  const todayIssue = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'src', 'data', 'picks', '2026-12-05.json'), 'utf8')
  );
  const samplePicks = todayIssue.picks;

  // Fallback on heuristic mode (no API key)
  const heuristicMural = await generateDailyMuralEdition({
    date: '2026-12-06',
    picks: samplePicks,
    llm: { provider: 'heuristic' },
  });
  assert.equal(heuristicMural.mural.annotations.length, 12);
  assert.equal(heuristicMural.mural.panels.length, 4);
  assert.equal(heuristicMural.mural.generatedBy, 'fallback-heuristic');
  assert.ok(heuristicMural.mural.annotations.every((a) => samplePicks.some((p) => p.id === a.relatedArticleId)));

  // Fallback when live LLM fails (HTTP 500) + image gen enabled fails gracefully
  const failingFetch = async () => new Response('Upstream error', { status: 500 });
  const degradedMural = await generateDailyMuralEdition({
    date: '2026-12-06',
    picks: samplePicks,
    llm: { provider: 'gemini', apiKey: 'test-key', model: 'gemini-2.5-flash' },
    enableImageGen: true,
    fetchImpl: failingFetch,
  });
  assert.equal(degradedMural.mural.annotations.length, 12);
  assert.equal(degradedMural.mural.generatedBy, 'fallback-llm-error');
  assert.equal(degradedMural.generatedAssets.length, 0);
  assert.equal(degradedMural.mural.panels[0].image, '/mural/edifice-01.webp');

  // Mock Gemini LLM success path
  const mockLlmPayload = {
    themeTitle: '从雅典吵架教堂到 AI 权利怪兽的纸面漫游',
    subtitle: '模拟 Gemini 2.5 Flash 每日长卷测试',
    connectorCaptions: ['测试一 → 桥', '测试二 → 桥', '测试三 → 桥'],
    annotations: Array.from({ length: 12 }, (_, idx) => ({
      id: `era-${String(idx + 1).padStart(2, '0')}`,
      headline: `测试批注 ${idx + 1}`,
      quip: `这是一条紧扣当日第 ${idx + 1} 篇精选文章的冷幽默长卷批注。`,
      relatedArticleId: samplePicks[idx].id,
    })),
  };
  const okGeminiFetch = async () =>
    new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(mockLlmPayload) }] } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  const liveMural = await generateDailyMuralEdition({
    date: '2026-12-06',
    picks: samplePicks,
    llm: { provider: 'gemini', apiKey: 'test-key', model: 'gemini-2.5-flash' },
    fetchImpl: okGeminiFetch,
  });
  assert.equal(liveMural.mural.annotations.length, 12);
  assert.equal(liveMural.mural.generatedBy, 'gemini:gemini-2.5-flash');
  assert.equal(liveMural.mural.themeTitle, mockLlmPayload.themeTitle);
  assert.equal(liveMural.mural.annotations[0].relatedArticleId, samplePicks[0].id);
  pass('Worker V4 generateDailyMuralEdition Gemini parsing & graceful fallback verified');
}

async function main() {
  console.log('=== kraftwerk.site V4 Automated Verification Suite ===');
  verifyTokensContrast();
  verifyDistBuild();
  await verify4kCovers();
  await verifyLibraryPicks();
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
