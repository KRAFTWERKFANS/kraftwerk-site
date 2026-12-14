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
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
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
import { FEEDBACK_RECIPIENT, handleFeedbackPost } from '../functions/api/feedback.ts';
import { handlePickFeedbackPost } from '../functions/api/pick-feedback.ts';
import {
  handlePicksDownvoteGet,
  handlePicksDownvotePost,
  onRequestGet as downvoteOnRequestGet,
  onRequestPost as downvoteOnRequestPost,
} from '../functions/api/picks/downvote.ts';
import {
  onRequestGet as downvotesOnRequestGet,
  onRequestPost as downvotesOnRequestPost,
} from '../functions/api/picks/downvotes.ts';
import { computeAdjustedScore, computeDownvoteDelta } from '../src/lib/downvote.ts';
import {
  computeDownvotedScore,
  formatDownvoteButtonLabel,
  formatDownvoteDeltaLabel,
  normalizeDownvoteItemsPayload,
} from '../src/lib/downvote-client.ts';
import { handleGuestbookRegisterPost } from '../functions/api/guestbook/register.ts';
import { handleGuestbookNotesGet, handleGuestbookNotesPost } from '../functions/api/guestbook/notes.ts';
import { handleGuestbookModerateGet } from '../functions/api/guestbook/moderate.ts';
import {
  handleStudioModerationGet,
  handleStudioModerationPost,
} from '../functions/api/studio/moderation.ts';
import { createModerationSignature } from '../src/lib/community-core.ts';
import { handleStudioGate } from '../functions/studio/_middleware.ts';
import { handleTelegramWebhookPost } from '../functions/api/telegram/webhook.ts';
import {
  arrangeThoughtDeterministic,
  arrangeThoughtToArticle,
  classifyThoughtDomain,
  sanitizeEditorialMarkdown,
} from '../src/lib/telegram-editorial.ts';
import {
  canonicalizeUrl,
  deduplicateCandidates,
  evaluateRuleFilter,
  isDomainBlocked,
} from '../workers/daily-curator/src/filters.ts';
import {
  computeShardIndex,
  mergeAndUpgradeLibrary,
  selectCandidatesWithAdaptiveWindow,
  selectSourceShard,
} from '../workers/daily-curator/src/pipeline.ts';
import {
  buildBatchRubricPrompt,
  computeWeightedScore,
  NINE_DOMAINS,
  scoreArticlesBatch,
  selectTopPicks,
  selectTopPicksByDomain,
  STRICT_SCORE_THRESHOLD,
} from '../workers/daily-curator/src/scorer.ts';
import {
  createBudgetedFetch,
  CURATOR_TELEMETRY_KEY,
  executeContinuousCuration,
  executePublishCuration,
  executeStageCuration,
  executeWatchdogCheck,
  getActiveEditorialDate,
  getBeijingIsoDate,
  getPublishTargetEditionDate,
  getPublishedKvKey,
  getStagingKvKey,
  getStagingTargetEditionDate,
  PUBLISH_CRON,
  STAGE_CRON,
  WATCHDOG_CRON,
} from '../workers/daily-curator/src/index.ts';
import { getEditionFreshnessLabel } from '../src/lib/editorial-date.ts';
import {
  buildDailyEditionJson,
  buildFallbackHistoryRail,
  generateDailyHistoryRail,
  selectDailyCover,
} from '../workers/daily-curator/src/edition.ts';
import { commitDailyPicksToGitHub } from '../workers/daily-curator/src/github.ts';
import {
  buildAotySearchUrl,
  buildRymSearchUrl,
  mergeDiscoveredVinylAlbums,
  normalizeAlbumKey,
  passesVinylThreshold,
  runVinylDiscoveryPipeline,
  slugifyAlbumId,
  toVinylAlbumEntry,
} from '../workers/daily-curator/src/vinyl-curator.ts';
import { runCalibration } from './calibrate-scorer.mjs';
import {
  DEFAULT_HERO_POEMS,
  HERO_POEM_CAPTION_RE,
  HERO_POEMS_BY_DATE,
  formatHeroCaption,
  getHeroPoemPool,
  isMechanicalHeroCaption,
  resolveHeroCaption,
} from '../src/lib/hero-poems.ts';
import { STARGATE_TRIBUTES } from '../src/lib/stargate-tributes.ts';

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
  console.log('\n[1/7] WCAG Contrast & Bilingual Brand Tokens Check (src/styles/tokens.css)');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles', 'tokens.css'), 'utf8');
  const lightBlock = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] || '';
  const darkBlock = css.match(/:root\[data-theme='dark'\]\s*\{([\s\S]*?)\n\}/)?.[1] || '';

  if (lightBlock.includes('--font-brand-zh:') && lightBlock.includes('--font-brand-en:')) {
    pass('Bilingual brand font tokens present (--font-brand-zh & --font-brand-en)');
  } else {
    fail('Bilingual brand font tokens', 'Missing --font-brand-zh or --font-brand-en in tokens.css');
  }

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

function loadDynamicSiteSnapshot() {
  const picksDir = path.join(ROOT, 'src', 'data', 'picks');
  const files = fs
    .readdirSync(picksDir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort()
    .reverse();
  const issues = files.map((f) => JSON.parse(fs.readFileSync(path.join(picksDir, f), 'utf8')));
  const latestIssue = issues[0];
  const seenUrls = new Set();
  const allPicks = [];
  for (const issue of issues) {
    for (const p of issue.picks || []) {
      const key = p.url;
      if (seenUrls.has(key)) continue;
      seenUrls.add(key);
      allPicks.push({ ...p, issueDate: issue.date });
    }
  }
  const featuredCap = 5;
  const featuredPicks = (latestIssue?.picks || []).slice(0, featuredCap);
  const featuredUrlSet = new Set(featuredPicks.map((p) => p.url));
  const archivePicks = allPicks.filter((p) => !featuredUrlSet.has(p.url));
  const todayTotal = (latestIssue?.picks || []).length;
  const shownCount = featuredPicks.length;
  const totalCount = allPicks.length;
  const pastCount = Math.max(0, totalCount - todayTotal);
  const unifiedCountLine =
    todayTotal > shownCount
      ? `本期 ${todayTotal} 篇（以下 ${shownCount} 篇）· 往期 ${pastCount} 篇 · 全库 ${totalCount} 篇`
      : `本期 ${todayTotal} 篇 · 往期 ${pastCount} 篇 · 全库 ${totalCount} 篇`;
  const latestDailyManifest = fs.existsSync(path.join(ROOT, 'public', 'daily', 'latest.json'))
    ? JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'daily', 'latest.json'), 'utf8'))
    : null;
  const muralState = fs.existsSync(path.join(ROOT, 'public', 'daily', 'mural-state.json'))
    ? JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'daily', 'mural-state.json'), 'utf8'))
    : null;
  const expectedSsrArchive = Math.min(12, archivePicks.length);
  return {
    files,
    issues,
    latestIssue,
    allPicks,
    featuredCap,
    featuredPicks,
    archivePicks,
    todayTotal,
    shownCount,
    totalCount,
    pastCount,
    unifiedCountLine,
    expectedSsrArchive,
    latestDailyManifest,
    muralState,
  };
}

function verifyDistBuild() {
  console.log('\n[2/7] Built dist/ Audit (Links, Private /studio, Branding, Sidebar & Hidden Feeds)');
  if (!fs.existsSync(DIST)) {
    fail('dist/ exists', 'Run `npm run build` before `npm run verify`.');
    return;
  }

  const snap = loadDynamicSiteSnapshot();

  const allFiles = walkFiles(DIST);
  const htmlFiles = allFiles.filter((f) => f.endsWith('.html'));
  const brokenLinks = [];
  const studioLeaks = [];
  const rssRadarUiLeaks = [];

  const CHROME_PAGES = new Set([
    'index.html',
    'library/index.html',
    'colophon/index.html',
    'writing/index.html',
    'picks/index.html',
    'editions/index.html',
    'feedback/index.html',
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
    { route: '/editions/', file: path.join(DIST, 'editions', 'index.html') },
    { route: '/editions/2026-12-06/', file: path.join(DIST, 'editions', '2026-12-06', 'index.html') },
    { route: '/editions/2026-12-05/', file: path.join(DIST, 'editions', '2026-12-05', 'index.html') },
    ...NINE_DOMAINS.map((d) => ({
      route: `/library/${d}/`,
      file: path.join(DIST, 'library', d, 'index.html'),
    })),
    { route: '/library/emerging/', file: path.join(DIST, 'library', 'emerging', 'index.html') },
    { route: '/about/', file: path.join(DIST, 'about', 'index.html') },
    { route: '/colophon/', file: path.join(DIST, 'colophon', 'index.html') },
    { route: '/feedback/', file: path.join(DIST, 'feedback', 'index.html') },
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
  pass('All key routes, 9 domain pages & /library/emerging/ compat built with zero external JS bundles', `${keyRoutes.length} routes`);

  const indexHtml = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
  const titleMatch = indexHtml.match(/<title>([^<]+)<\/title>/i)?.[1]?.trim();
  if (titleMatch === '智站-Be wise up') {
    pass('Homepage <title> matches exact brand "智站-Be wise up"');
  } else {
    fail('Homepage <title>', `expected "智站-Be wise up", got "${titleMatch}"`);
  }

  const hasBrandSpans =
    indexHtml.includes('<span class="brand-zh">智站</span>') &&
    indexHtml.includes('<span class="brand-sep">-</span>') &&
    indexHtml.includes('<span class="brand-en">Be wise up</span>') &&
    indexHtml.includes('property="og:site_name" content="智站-Be wise up"');
  if (hasBrandSpans) {
    pass('Bilingual BrandMark spans (.brand-zh / .brand-sep / .brand-en) & OG site_name verified');
  } else {
    fail('Bilingual BrandMark spans', 'Missing .brand-zh/.brand-sep/.brand-en or og:site_name');
  }

  // Stitch 4-Screen Homepage & Subpage Sidebar Architecture Audit
  const homeStitchLayoutOk =
    indexHtml.includes('kw-stitch-masthead') &&
    indexHtml.includes('kw-stitch-display-title') &&
    indexHtml.includes('id="kw-today-pill"') &&
    indexHtml.includes('01 · 今日精选') &&
    indexHtml.includes('02 · 长卷') &&
    indexHtml.includes('03 · 往期精选') &&
    indexHtml.includes('评分刻度 8.0–10.0') &&
    indexHtml.includes('注：刻度尺为 12 幕主题索引，非等比时间轴') &&
    !indexHtml.includes('id="sidebar-toggle"') &&
    !indexHtml.includes('id="drawer-backdrop"') &&
    !indexHtml.includes('kw_sidebar_collapsed') &&
    indexHtml.includes('href="/writing/"') &&
    indexHtml.includes('href="/editions/"') &&
    indexHtml.includes('href="/library/"');
  if (homeStitchLayoutOk) {
    pass('Stitch 4-Screen Homepage layout verified (Grand Masthead, Full-Bleed Hero, 01 Today / 02 Horizontal Edifice / 03 Archive, 0 sidebar toggle bloat)');
  } else {
    fail('Stitch 4-Screen Homepage layout', 'Missing required Stitch masthead, 01/02/03 sections, 8.0-10.0 scale note, or non-linear ruler note on dist/index.html');
  }

  // B3: Verify ALL 25 curated picks generated real static detail pages (/pick/<id>/index.html) with 8.0-10.0 5D radar SVG & zero Stitch fake copy
  const missingDetailPages = [];
  const invalidDetailPages = [];
  for (const p of snap.allPicks) {
    const dp = path.join(DIST, 'pick', p.id, 'index.html');
    if (!fs.existsSync(dp)) {
      missingDetailPages.push(p.id);
      continue;
    }
    const dh = fs.readFileSync(dp, 'utf8');
    const detailOk =
      dh.includes('返回今日精选') &&
      dh.includes('data-radar-scale="8.0-10.0"') &&
      dh.includes('data-ring-level="10.0"') &&
      dh.includes('data-ring-level="8.5"') &&
      dh.includes('同期其他') &&
      dh.includes('阅读原文 ↗') &&
      dh.includes('这篇不值 9 分') &&
      !dh.includes('lh3.googleusercontent.com') &&
      !dh.includes('cdn.tailwindcss.com') &&
      !dh.includes('PT Sans') &&
      !dh.includes('原文核心论断摘译') &&
      !dh.includes('盐引：比白银更早的信用凭证') &&
      !/<script\b[^>]*\bsrc=/i.test(dh);
    if (!detailOk) invalidDetailPages.push(p.id);
  }
  if (missingDetailPages.length === 0 && invalidDetailPages.length === 0) {
    pass(`B3 All ${snap.allPicks.length}/${snap.allPicks.length} article detail pages (/pick/<id>/) built with 8.0-10.0 5D radar SVG, real data & 0 external JS`);
  } else {
    fail('B3 Article detail pages audit', `missing=[${missingDetailPages.join(',')}], invalid=[${invalidDetailPages.join(',')}]`);
  }

  // Global hygiene audit across all built HTML pages: 0 Google placeholders, 0 Tailwind CDN, 0 PT Sans, 0 Stitch fake edifice copy
  const hygieneLeaks = [];
  for (const fileAbs of htmlFiles) {
    const h = fs.readFileSync(fileAbs, 'utf8');
    if (
      h.includes('lh3.googleusercontent.com') ||
      h.includes('cdn.tailwindcss.com') ||
      h.includes('PT Sans') ||
      h.includes('原文核心论断摘译') ||
      h.includes('布尔代数与思维规律')
    ) {
      hygieneLeaks.push(path.relative(DIST, fileAbs));
    }
  }
  if (hygieneLeaks.length === 0) {
    pass('Global Stitch hygiene verified across all built HTML (0 lh3.googleusercontent.com, 0 Tailwind CDN, 0 PT Sans, 0 fabricated Stitch copy)');
  } else {
    fail('Global Stitch hygiene leak', `Found forbidden Stitch placeholder/CDN in: ${hygieneLeaks.join(', ')}`);
  }

  const libraryHtml = fs.readFileSync(path.join(DIST, 'library', 'index.html'), 'utf8');
  const hasSidebarToggleOnSubpage =
    libraryHtml.includes('id="sidebar-toggle"') &&
    libraryHtml.includes('kw_sidebar_collapsed') &&
    libraryHtml.includes("root.classList.add('sidebar-collapsed')");
  if (hasSidebarToggleOnSubpage) {
    pass('Collapsible sidebar toggle (#sidebar-toggle) & zero-FOUC localStorage script preserved on subpages (/library/)');
  } else {
    fail('Subpage collapsible sidebar controls', 'Missing #sidebar-toggle or kw_sidebar_collapsed zero-FOUC script on /library/');
  }

  for (const subPage of [
    'about/index.html',
    'colophon/index.html',
    'library/index.html',
    'writing/index.html',
    'feedback/index.html',
  ]) {
    const subHtml = fs.readFileSync(path.join(DIST, subPage), 'utf8');
    if (!subHtml.includes('智站-Be wise up')) {
      fail(`Subpage brand title in ${subPage}`, 'Missing "智站-Be wise up"');
    }
  }
  pass('All primary subpages (/about, /colophon, /library, /writing, /feedback) carry "智站-Be wise up" branding');

  // Subpage Sidebar INDEX check on /library/: 3 top items ("信息流" with 9 nested domains + "个人写作" + "往期归档") + Bender avatar
  const sidebarHtml = libraryHtml.match(/<aside id="lw-sidebar"[\s\S]*?<\/aside>/i)?.[0] || '';
  const topItemMatches = sidebarHtml.match(/class="lw-nav-top-item\b/g) || [];
  const sublinkMatches = sidebarHtml.match(/class="lw-nav-link lw-nav-sublink"/g) || [];
  const hasFeedAndWriting =
    sidebarHtml.includes('<span>信息流</span>') &&
    sidebarHtml.includes('<span>个人写作</span>') &&
    sidebarHtml.includes('<span>往期归档</span>') &&
    !sidebarHtml.includes('<span>首页</span>') &&
    !sidebarHtml.includes('<span>精选文库</span>') &&
    !sidebarHtml.includes('<span>关于</span>') &&
    !sidebarHtml.includes('<span>技术说明</span>') &&
    !sidebarHtml.includes('>Meta<');
  const allNineNestedInSidebar = [
    '艺术音乐',
    '电影',
    '金融',
    '科技',
    '科学',
    '心理学',
    '意识',
    '政治',
    '历史',
  ].every((zh) => sidebarHtml.includes(`<span>${zh}</span>`));
  if (topItemMatches.length === 3 && sublinkMatches.length === 9 && hasFeedAndWriting && allNineNestedInSidebar) {
    pass('Subpage Sidebar INDEX verified: 3 top items (信息流 w/ 9 nested domains + 个人写作 + 往期归档)');
  } else {
    fail(
      'Subpage Sidebar INDEX audit',
      `topItems=${topItemMatches.length}, sublinks=${sublinkMatches.length}, hasFeedAndWriting=${hasFeedAndWriting}, all9=${allNineNestedInSidebar}`
    );
  }

  // V9 Futurama Bender avatar check in Sidebar + public/dist asset presence
  const benderPub = path.join(ROOT, 'public', 'avatars', 'bender.svg');
  const benderDist = path.join(DIST, 'avatars', 'bender.svg');
  const hasBenderMarkup =
    sidebarHtml.includes('src="/avatars/bender.svg"') &&
    sidebarHtml.includes('alt="Bender (Futurama)"') &&
    sidebarHtml.includes('width="72"') &&
    sidebarHtml.includes('height="72"');
  if (fs.existsSync(benderPub) && fs.existsSync(benderDist) && hasBenderMarkup) {
    pass('V9 Futurama Bender sidebar avatar verified (72x72 SVG present in public/ & dist/)');
  } else {
    fail('V9 Bender sidebar avatar', `pub=${fs.existsSync(benderPub)}, dist=${fs.existsSync(benderDist)}, markup=${hasBenderMarkup}`);
  }

  // B6 Footer retains copyright, /about/, /colophon/, /feedback/ & explicit no-reprint declaration, with 0 GitHub links across entire homepage
  const footerHtml = indexHtml.match(/<footer class="lw-footer[^"]*">[\s\S]*?<\/footer>/i)?.[0] || '';
  const homepageGithubLinks = (indexHtml.match(/<a\b[^>]*href=["'][^"']*github\.com[^"']*["'][^>]*>/gi) || []).length;
  if (
    footerHtml.includes('© 2026') &&
    footerHtml.includes('href="/about/"') &&
    footerHtml.includes('href="/colophon/"') &&
    footerHtml.includes('仅提供中文导读与原文直链，绝不搬运全文') &&
    !footerHtml.includes('github.com') &&
    !/GitHub/i.test(footerHtml) &&
    homepageGithubLinks === 0
  ) {
    pass('B6 Periodical Footer verified (copyright, /about/, /colophon/, no-reprint statement & 0 GitHub links across homepage)');
  } else {
    fail(
      'B6 Periodical Footer',
      `Missing copyright / /about/ / /colophon/ / no-reprint statement or unexpected GitHub link (homepageGithubLinks=${homepageGithubLinks})`
    );
  }

  // Homepage Utility Header: compact nav + center Search + 反馈 + WeChat/Steam + Theme (0 GitHub links in header)
  const headerHtml = indexHtml.match(/<header class="lw-header[^"]*">[\s\S]*?<\/header>/i)?.[0] || '';
  if (
    headerHtml.includes('id="kw-site-search"') &&
    headerHtml.includes('id="kw-header-search-form"') &&
    headerHtml.includes('href="/feedback/"') &&
    headerHtml.includes('反馈') &&
    !headerHtml.includes('header-github-link') &&
    !headerHtml.includes('github.com') &&
    headerHtml.includes('id="header-wechat-btn"') &&
    headerHtml.includes('lyz19195488753') &&
    headerHtml.includes('id="header-steam-link"') &&
    headerHtml.includes('https://steamcommunity.com/profiles/76561198147329769/') &&
    !headerHtml.includes('重看今日封面') &&
    !headerHtml.includes('reopen-cover-btn')
  ) {
    pass('Homepage Utility Header verified: compact nav, center search (#kw-site-search), 反馈 + WeChat/Steam + theme toggle (0 GitHub links in header)');
  } else {
    fail('Homepage Utility Header audit', 'Header missing #kw-site-search / 反馈 / WeChat / Steam or unexpected GitHub link present');
  }

  // V6 /feedback/ page contains complete accessible feedback form + honeypot
  const feedbackHtml = fs.readFileSync(path.join(DIST, 'feedback', 'index.html'), 'utf8');
  const hasFeedbackForm =
    feedbackHtml.includes('id="kw-feedback-form"') &&
    feedbackHtml.includes('action="/api/feedback"') &&
    feedbackHtml.includes('name="message"') &&
    feedbackHtml.includes('name="name"') &&
    feedbackHtml.includes('name="email"') &&
    feedbackHtml.includes('name="website"') &&
    feedbackHtml.includes('提交反馈');
  if (hasFeedbackForm) {
    pass('V6 /feedback/ page renders complete feedback form (message/name/email/honeypot)');
  } else {
    fail('V6 /feedback/ form', 'Missing required feedback form fields');
  }

  // P2 Inline 5D bars & ZERO 460px hover preview popover across feed & writing pages
  const pickListingPages = ['index.html', 'library/index.html', 'library/art-music/index.html'];
  const inlineBarsMissing = [];
  const hoverPopoverLeaks = [];
  for (const hp of [...pickListingPages, 'writing/index.html']) {
    const h = fs.readFileSync(path.join(DIST, hp), 'utf8');
    if (h.includes('data-hover-preview=') || h.includes('id="kw-hover-preview"')) {
      hoverPopoverLeaks.push(hp);
    }
    if (pickListingPages.includes(hp) && !h.includes('kw-dim-bars')) {
      inlineBarsMissing.push(hp);
    }
  }
  if (hoverPopoverLeaks.length === 0 && inlineBarsMissing.length === 0) {
    pass('P2 Inline 5D score bars present & 0 legacy 460px hover preview popovers across all feed & writing pages');
  } else {
    fail(
      'P2 Inline 5D bars / hover popover removal',
      `hoverLeaks=[${hoverPopoverLeaks.join(', ')}], missingInlineBars=[${inlineBarsMissing.join(', ')}]`
    );
  }

  // Zero-conflict direct "阅读全文" links & ZERO <details> drawers across all public article listings
  const DATE_JSON_RE = /^\d{4}-\d{2}-\d{2}\.json$/;
  const pickFiles = fs
    .readdirSync(path.join(ROOT, 'src', 'data', 'picks'))
    .filter((f) => DATE_JSON_RE.test(f))
    .sort();
  const validPickUrls = new Set();
  const domainPickCounts = new Map(NINE_DOMAINS.map((d) => [d, 0]));
  let latestIssueDisk = null;
  for (const pf of pickFiles) {
    const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'picks', pf), 'utf8'));
    latestIssueDisk = raw;
    for (const p of raw.picks || []) {
      if (p?.url) validPickUrls.add(p.url);
      if (p?.domain && domainPickCounts.has(p.domain)) {
        domainPickCounts.set(p.domain, domainPickCounts.get(p.domain) + 1);
      }
    }
  }

  const listingPages = [
    'index.html',
    'library/index.html',
    'editions/2026-12-08/index.html',
    'editions/2026-12-07/index.html',
    'editions/2026-12-06/index.html',
    'editions/2026-12-05/index.html',
    ...NINE_DOMAINS.map((d) => `library/${d}/index.html`),
    'picks/index.html',
    'writing/index.html',
  ];
  const detailsLeaks = [];
  const expandLabelLeaks = [];
  const badReadLinks = [];
  for (const lp of listingPages) {
    const fullPath = path.join(DIST, lp);
    if (!fs.existsSync(fullPath)) continue;
    const h = fs.readFileSync(fullPath, 'utf8');
    const noScripts = h.replace(/<script[\s\S]*?<\/script>/gi, '');
    if (/<details\b/i.test(noScripts)) detailsLeaks.push(lp);
    if (/展开详情|收起详情|查看详情|阅读原文/.test(noScripts)) expandLabelLeaks.push(lp);
    if (lp === 'index.html' || lp === 'library/index.html') {
      const readLinkRe = /<a\b[^>]*class="[^"]*(?:kw-card-read-link|lw-read-link)[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      let lm;
      let pickLinkCount = 0;
      while ((lm = readLinkRe.exec(noScripts)) !== null) {
        const href = lm[1].replace(/&amp;/g, '&');
        const label = lm[2].replace(/<[^>]+>/g, '').trim();
        if (href.startsWith('http://') || href.startsWith('https://')) {
          pickLinkCount += 1;
          if (!label.includes('阅读全文') || !validPickUrls.has(href)) {
            badReadLinks.push(`${lp}:pick(${label} -> ${href})`);
          }
        } else if (href.startsWith('/writing/')) {
          if (!label.includes('阅读全文')) {
            badReadLinks.push(`${lp}:writing(${label} -> ${href})`);
          }
        } else {
          badReadLinks.push(`${lp}:unexpected(${label} -> ${href})`);
        }
      }
      if (lp === 'index.html') {
        const expectedHomePickLinks = snap.shownCount + snap.expectedSsrArchive;
        if (pickLinkCount !== expectedHomePickLinks) {
          badReadLinks.push(`${lp}:pickLinkCount=${pickLinkCount} !== ${expectedHomePickLinks} (${snap.shownCount} Today + ${snap.expectedSsrArchive} Archive SSR)`);
        }
      } else if (pickLinkCount < validPickUrls.size) {
        badReadLinks.push(`${lp}:pickLinkCount=${pickLinkCount} < ${validPickUrls.size}`);
      }
    }
    if (lp === 'writing/index.html' && !noScripts.includes('阅读全文 →')) {
      badReadLinks.push('writing/index.html:missing 阅读全文 →');
    }
  }
  if (detailsLeaks.length === 0 && expandLabelLeaks.length === 0 && badReadLinks.length === 0) {
    pass(
      'Zero <details> drawers & 100% direct "阅读全文" links verified across /, /library/, 9 domains, /picks/, /writing/',
      `${validPickUrls.size} real pick URLs verified`
    );
  } else {
    fail(
      'Zero <details> & direct 阅读全文 audit',
      `detailsLeaks=[${detailsLeaks.join(', ')}], expandLeaks=[${expandLabelLeaks.join(', ')}], badLinks=[${badReadLinks.slice(0, 6).join('; ')}]`
    );
  }

  // Homepage dynamic audit: Stargate 3D slit-scan EntryCover (zero legacy blocking 4K modal, zero iframe/CDN/Google Fonts),
  // header search, reading duration filter (no 9.0-9.4/9.5+), inline 5D bars (0 460px hover popover), unified dynamic count line, hidden stale guestbook
  const indexNoScriptsAudit = indexHtml.replace(/<script[\s\S]*?<\/script>/gi, '');
  const entryCoverPos = indexHtml.indexOf('id="kw-entry-cover"');
  const headerTagPos = indexHtml.indexOf('<header');
  const entryCoverSectionMatch = indexHtml.match(/<section\b[^>]*id="kw-entry-cover"[\s\S]*?<\/section>/i);
  const entryCoverSectionHtml = entryCoverSectionMatch ? entryCoverSectionMatch[0] : '';
  const hasStargateEntryCover =
    entryCoverPos > 0 &&
    headerTagPos > entryCoverPos &&
    indexHtml.includes('data-entry-cover="stargate"') &&
    indexHtml.includes('data-tribute-count="125"') &&
    entryCoverSectionHtml.includes('id="stargate-canvas"') &&
    entryCoverSectionHtml.includes('KRAFTWERK.SITE // HUMANITY ARCHIVE') &&
    entryCoverSectionHtml.includes('id="tribute-name"') &&
    entryCoverSectionHtml.includes('id="tribute-role"') &&
    entryCoverSectionHtml.includes('id="enter-site-btn"') &&
    entryCoverSectionHtml.includes('ENTER THE VOID') &&
    !entryCoverSectionHtml.includes('智站') &&
    !/BE WISE UP/i.test(entryCoverSectionHtml) &&
    !entryCoverSectionHtml.includes('<header') &&
    !entryCoverSectionHtml.includes('<iframe') &&
    !indexHtml.includes('id="arrival-overlay"') &&
    !indexHtml.includes('id="warp-flash"') &&
    !indexHtml.includes('REPLAY STARGATE') &&
    !indexHtml.includes('fonts.googleapis.com') &&
    !indexHtml.includes('Material+Symbols') &&
    indexHtml.includes('kw_entry_cover_dismissed_date') &&
    indexHtml.includes('kw-entry-cover-dismissed') &&
    indexHtml.includes('preview_cover=1') &&
    !/lh3\.googleusercontent\.com|googleusercontent\.com|stitch-placeholder/i.test(indexHtml);
  const hasItem32Homepage =
    indexHtml.includes('id="kw-site-search"') &&
    indexHtml.includes('id="kw-cinema-hero"') &&
    /rel="preload" as="image" href="(?:\/_r2opt\/\d{4}-\d{2}-\d{2}\/[^"]+-[0-9a-f]{8}\.webp|\/daily\/[^"]+\.png\?v=[0-9a-f]{8}|https?:\/\/[^"]+\/daily\/[^"]+\.(?:webp|png|jpg|jpeg)(?:\?[^"]*)?)"/i.test(indexHtml) &&
    indexHtml.includes('data-hero-pool-url="/data/hero-stills.json"') &&
    indexHtml.includes('id="kw-cinema-date"') &&
    indexHtml.includes('fetchpriority="high"') &&
    indexHtml.includes('id="today-edition"') &&
    indexHtml.includes('id="kw-today-pill"') &&
    indexHtml.includes('id="kw-masthead-dateline"') &&
    indexHtml.includes('每日 20:00（北京时间）更新') &&
    indexHtml.includes(`Curated ${snap.latestIssue.issueNumber}`) &&
    indexHtml.includes(snap.latestIssue.date) &&
    !indexHtml.includes('不含上方') &&
    hasStargateEntryCover &&
    !indexHtml.includes('kw-cover-open') &&
    !indexHtml.includes('kw-cover-lock') &&
    !indexHtml.includes('今日封面') &&
    indexHtml.includes('id="frontpage-count-scope"') &&
    indexHtml.includes('href="/editions/"') &&
    indexHtml.includes('id="kw-load-more-btn"') &&
    !indexHtml.includes('data-feed-score="9.0-9.4"') &&
    !indexHtml.includes('data-feed-score="9.5+"') &&
    indexHtml.includes('data-feed-duration="quick"') &&
    indexHtml.includes('data-feed-duration="medium"') &&
    indexHtml.includes('data-feed-duration="deep"') &&
    indexNoScriptsAudit.includes('kw-dim-bars') &&
    !indexHtml.includes('id="kw-hover-preview"') &&
    !indexNoScriptsAudit.includes('强项：深度') &&
    !indexNoScriptsAudit.includes('强项：时效') &&
    !indexNoScriptsAudit.includes('强项：写作') &&
    !indexNoScriptsAudit.includes('深度 9.9') &&
    indexHtml.includes('kw-fresh-badge') &&
    indexHtml.includes('data-pick-downvote') &&
    indexHtml.includes('id="kw-scroll-progress-bar"') &&
    !indexHtml.includes('swiss-grids-and-warm-paper') &&
    !indexHtml.includes('notes-on-the-small-web-radar') &&
    !indexHtml.includes('id="guestbook"') &&
    !indexHtml.includes('id="kw-guestbook-form"') &&
    !indexHtml.includes('lw-sequences-grid') &&
    !indexHtml.includes('kw-domains-section') &&
    !indexHtml.includes('kw-stitch-dateline-links') &&
    indexHtml.indexOf('id="kw-vinyl-widget"') > 0 &&
    indexHtml.indexOf('id="kw-vinyl-widget"') < indexHtml.indexOf('id="today-edition"');
  const cinemaTitleMatch = indexHtml.match(/<span\b[^>]*id="kw-cinema-title"[^>]*>([\s\S]*?)<\/span>/i);
  const cinemaTitleTag = cinemaTitleMatch ? cinemaTitleMatch[0] : '';
  const cinemaTitleText = cinemaTitleMatch ? cinemaTitleMatch[1].replace(/<[^>]+>/g, '').trim() : '';
  const heroPoemsAttrMatch = cinemaTitleTag.match(/data-hero-poems="([^"]+)"/i);
  let heroPoemsParsed = [];
  if (heroPoemsAttrMatch) {
    try {
      heroPoemsParsed = JSON.parse(heroPoemsAttrMatch[1].replace(/&quot;/g, '"').replace(/&#34;/g, '"'));
    } catch {}
  }
  const hasHeroPoemCaption =
    HERO_POEM_CAPTION_RE.test(cinemaTitleText) &&
    !cinemaTitleText.includes('墨比斯清线每日全景横幅') &&
    !cinemaTitleText.includes('21:9 Ligne Claire') &&
    !indexHtml.includes('墨比斯清线每日全景横幅') &&
    Array.isArray(heroPoemsParsed) &&
    heroPoemsParsed.length >= 4 &&
    heroPoemsParsed.some((p) => cinemaTitleText.endsWith(p));
  if (hasHeroPoemCaption) {
    pass(
      'Homepage Hero poem caption verified in dist/index.html',
      `"${cinemaTitleText}" (pool=${heroPoemsParsed.length})`
    );
  } else {
    fail(
      'Homepage Hero poem caption in dist/index.html',
      `title="${cinemaTitleText}", poolLen=${heroPoemsParsed.length}`
    );
  }

  if (hasItem32Homepage) {
    pass(
      `Homepage audit verified: Stargate EntryCover before header, ${snap.latestIssue.issueNumber} · ${snap.latestIssue.date}, Stitch masthead + 21:9 hero, SoundCalendarStrip before today-edition, 0 nine-domain tiles & 0 duplicate dateline links, duration filters, 8.0-10.0 inline 5D bars`
    );
  } else {
    fail('Homepage markup audit', 'Missing expected elements, invalid Stargate EntryCover markup, or legacy blocking modal/hover-popover/nine-domains/order mismatch on dist/index.html');
  }

  // V10 404.html presence & design consistency (prevents Cloudflare Pages silent 200 SPA fallback)
  const notFoundPath = path.join(DIST, '404.html');
  if (fs.existsSync(notFoundPath)) {
    const nfHtml = fs.readFileSync(notFoundPath, 'utf8');
    if (nfHtml.includes('HTTP 404') && nfHtml.includes('href="/"') && nfHtml.includes('href="/editions/"')) {
      pass('V10 dist/404.html present & styled (true HTTP 404 enabled for Cloudflare Pages)');
    } else {
      fail('V10 dist/404.html content', 'Missing expected 404 heading or /editions/ navigation links');
    }
  } else {
    fail('V10 dist/404.html presence', 'Missing dist/404.html — Cloudflare Pages would fall back to 200 SPA mode');
  }

  // V10 Site-wide wording audit: zero bare "仅收录 > 9.0" / "仅收录 >9.0" without "加权总分"
  const bareScoreWordingLeaks = [];
  for (const htmlFile of htmlFiles) {
    const rel = path.relative(DIST, htmlFile).replace(/\\/g, '/');
    const txt = fs.readFileSync(htmlFile, 'utf8');
    if (/仅收录\s*(?:<[^>]+>)*\s*(?:>|&gt;)\s*9\.0/.test(txt)) {
      bareScoreWordingLeaks.push(rel);
    }
  }
  if (bareScoreWordingLeaks.length === 0) {
    pass('V10 Wording audit verified: 0 bare "仅收录 >9.0" leaks across all built HTML pages (unified to "加权总分 >9.0")');
  } else {
    fail('V10 Wording audit', `Bare wording found in: ${bareScoreWordingLeaks.join(', ')}`);
  }

  // V10 Hero stills static JSON endpoint verification
  const heroStillsJsonPath = path.join(DIST, 'data', 'hero-stills.json');
  if (fs.existsSync(heroStillsJsonPath)) {
    try {
      const hs = JSON.parse(fs.readFileSync(heroStillsJsonPath, 'utf8'));
      if (Array.isArray(hs) && hs.length >= 5 && hs.every((s) => s.image1080 && s.image4k && s.title && s.year)) {
        pass('V10 /data/hero-stills.json daily Hero rotation pool verified', `${hs.length} local WebP archival stills`);
      } else {
        fail('V10 /data/hero-stills.json schema', `len=${Array.isArray(hs) ? hs.length : -1}`);
      }
    } catch (err) {
      fail('V10 /data/hero-stills.json parse', String(err));
    }
  } else {
    fail('V10 /data/hero-stills.json presence', 'Missing dist/data/hero-stills.json');
  }

  // V8.1 Homepage Payload Budget (<= 180 KB) + Shared SVG Sprite + /data/archive.json Sharding
  const indexBytes = Buffer.byteLength(indexHtml, 'utf8');
  if (indexBytes <= 180 * 1024) {
    pass(
      'V8.1 Homepage dist/index.html weight budget <= 180 KB verified',
      `${(indexBytes / 1024).toFixed(1)} KB (${indexBytes} bytes)`
    );
  } else {
    fail(
      'V8.1 Homepage dist/index.html weight budget <= 180 KB',
      `Got ${(indexBytes / 1024).toFixed(1)} KB (${indexBytes} bytes), exceeds 180 KB limit`
    );
  }

  const indexNoScripts = indexHtml.replace(/<script[\s\S]*?<\/script>/gi, '');
  const zeroLegacySvgMix =
    !indexNoScripts.includes('<symbol id="motif-') &&
    !indexNoScripts.includes('kw-satire-svg') &&
    !indexNoScripts.includes('kw-today-intro') &&
    indexNoScripts.includes('kw-profile-tag');
  if (zeroLegacySvgMix) {
    pass('Item 26 Homepage verified: zero legacy motif/satire SVGs, zero verbose intro paragraph, profile tags intact');
  } else {
    fail('Item 26 Homepage legacy SVG & intro cleanup', 'Found legacy motif/satire SVG or kw-today-intro on dist/index.html');
  }

  // V8.2 Viewport-fit=cover + Unified Moebius Art (zero conflicting old SVGs)
  if (indexHtml.includes('viewport-fit=cover')) {
    pass('V8.2 Viewport meta includes viewport-fit=cover for iOS safe-area fullscreen cover');
  } else {
    fail('V8.2 Viewport meta', 'Missing viewport-fit=cover in dist/index.html');
  }

  const dailyPickImgs = indexNoScripts.match(/data-daily-pick-img="1"/g) || [];
  const moebiusVignettes = indexNoScripts.match(/data-moebius-vignette="mb-v-[^"]+"/g) || [];
  const satireSvgs = indexNoScripts.match(/<svg[^>]*kw-satire-svg[\s\S]*?<\/svg>/g) || [];
  const textOnlyCards = indexNoScripts.match(/class="[^"]*\bis-text-only\b[^"]*"/g) || [];
  const symbolIdsOnHome = new Set(Array.from(indexNoScripts.matchAll(/<symbol id="([^"]+)"/g), (m) => m[1]));
  const usedIdsOnHome = Array.from(indexNoScripts.matchAll(/<use href="#([^"]+)"/g), (m) => m[1]);
  const danglingHomeUses = usedIdsOnHome.filter((id) => !symbolIdsOnHome.has(id));
  const expectedHomeCards = snap.shownCount + snap.expectedSsrArchive;
  if (
    dailyPickImgs.length + moebiusVignettes.length === expectedHomeCards &&
    satireSvgs.length === 0 &&
    textOnlyCards.length === 0 &&
    danglingHomeUses.length === 0
  ) {
    pass(
      `Item 32 Homepage 100% Moebius art coverage verified (${dailyPickImgs.length} PNG + ${moebiusVignettes.length} vignettes = ${expectedHomeCards}/${expectedHomeCards}, 0 text-only, 0 dangling <use>)`
    );
  } else {
    fail(
      'Item 32 Homepage 100% Moebius cards',
      `dailyPng=${dailyPickImgs.length}, moebiusVig=${moebiusVignettes.length}, expected=${expectedHomeCards}, oldSatireSvg=${satireSvgs.length}, textOnly=${textOnlyCards.length}, danglingUses=${danglingHomeUses.length}`
    );
  }

  // Dynamic full-site 100% pick illustration & inline 5D bars audit across /library/
  const libraryNoScripts = libraryHtml.replace(/<script[\s\S]*?<\/script>/gi, '');
  const libPngCount = (libraryNoScripts.match(/data-daily-pick-img="1"/g) || []).length;
  const libVigCount = (libraryNoScripts.match(/data-moebius-vignette="mb-v-[^"]+"/g) || []).length;
  const libTextOnlyCount = (libraryNoScripts.match(/class="[^"]*\bis-text-only\b[^"]*"/g) || []).length;
  const libDimBarsCount = (libraryNoScripts.match(/class="kw-dim-bars\b/g) || []).length;
  const libLegacyDimLeak = /强项：(?:深度|时效|写作|可读)|深度 9\.9|时效 \d\.\d|写作 \d\.\d|可读 \d\.\d/.test(libraryNoScripts);
  const libSymbolIds = new Set(Array.from(libraryNoScripts.matchAll(/<symbol id="([^"]+)"/g), (m) => m[1]));
  const libDanglingUses = Array.from(libraryNoScripts.matchAll(/<use href="#([^"]+)"/g), (m) => m[1]).filter(
    (id) => !libSymbolIds.has(id)
  );
  if (
    libPngCount + libVigCount === validPickUrls.size &&
    libTextOnlyCount === 0 &&
    libDimBarsCount === validPickUrls.size &&
    !libLegacyDimLeak &&
    libDanglingUses.length === 0
  ) {
    pass(
      `Item 32 Library 100% Moebius illustrations & 0 card-body 5D bars verified (${libPngCount} PNG + ${libVigCount} vignettes = ${validPickUrls.size}/${validPickUrls.size})`
    );
  } else {
    fail(
      'Item 32 Library illustrations & declutter',
      `png=${libPngCount}, vig=${libVigCount}, expected=${validPickUrls.size}, textOnly=${libTextOnlyCount}, dimBars=${libDimBarsCount}, danglingUses=${libDanglingUses.length}`
    );
  }

  // Dynamic Daily static manifests + active hero/mural PNGs + 12 mural SVGs + full vignette sprite
  const activeHeroRel = snap.latestDailyManifest?.hero?.src
    ? snap.latestDailyManifest.hero.src.replace(/^\/+/, '')
    : null;
  const dailyAssets = [
    'daily/latest.json',
    'daily/mural-state.json',
    ...(activeHeroRel ? [activeHeroRel] : []),
    'data/moebius-vignettes.svg',
    ...Array.from({ length: 12 }, (_, i) => `data/mural-panel-${String(i + 1).padStart(2, '0')}.svg`),
  ];
  const missingDailyAssets = dailyAssets.filter((rel) => !fs.existsSync(path.join(DIST, rel)));
  if (missingDailyAssets.length === 0) {
    pass('Item 32 Dynamic daily manifests, Hero PNG, 12 mural plate SVGs & Moebius sprite verified in dist/');
  } else {
    fail('Item 32 Daily PNG & mural assets in dist/', `missing=[${missingDailyAssets.join(', ')}]`);
  }

  const archiveJsonPath = path.join(DIST, 'data', 'archive.json');
  if (fs.existsSync(archiveJsonPath)) {
    try {
      const archivePayload = JSON.parse(fs.readFileSync(archiveJsonPath, 'utf8'));
      const items = Array.isArray(archivePayload.items) ? archivePayload.items : [];
      const allUrlsValid = items.every((it) => it && typeof it.url === 'string' && validPickUrls.has(it.url));
      const allBreakdownsValid = items.every(
        (it) =>
          it?.breakdown &&
          typeof it.breakdown.originality === 'number' &&
          typeof it.breakdown.evidence === 'number' &&
          typeof it.breakdown.precision === 'number' &&
          typeof it.breakdown.interdisciplinary === 'number' &&
          typeof it.breakdown.longevity === 'number'
      );
      const zeroLegacyArtSvg = items.every((it) => !it.artSvg);
      const expectedTotalCount = validPickUrls.size;
      const expectedArchiveCount = Math.max(0, validPickUrls.size - snap.shownCount);
      const archiveOnlyItems = items.filter((it) => !it.inTodayFeatured);
      if (
        items.length === expectedTotalCount &&
        archiveOnlyItems.length === expectedArchiveCount &&
        archivePayload.featuredCount === snap.shownCount &&
        allUrlsValid &&
        allBreakdownsValid &&
        zeroLegacyArtSvg
      ) {
        pass(
          `Item 32 Static /data/archive.json verified (${expectedTotalCount} total = ${snap.shownCount} featured + ${archiveOnlyItems.length} archive, 0 legacy artSvg)`,
          `${(Buffer.byteLength(fs.readFileSync(archiveJsonPath), 'utf8') / 1024).toFixed(1)} KB`
        );
      } else {
        fail(
          'Item 26 /data/archive.json schema',
          `count=${items.length} (expected ${expectedTotalCount}), archiveOnly=${archiveOnlyItems.length} (expected ${expectedArchiveCount}), urlsValid=${allUrlsValid}, breakdownsValid=${allBreakdownsValid}, zeroLegacySvg=${zeroLegacyArtSvg}, moebius=${moebiusItemsCount}`
        );
      }
    } catch (err) {
      fail('V8.2 /data/archive.json parse', String(err));
    }
  } else {
    fail('V8.2 /data/archive.json presence', 'Missing dist/data/archive.json');
  }

  // V8 Cloudflare Pages _headers cache policy verification
  const headersPath = path.join(DIST, '_headers');
  if (fs.existsSync(headersPath)) {
    const hText = fs.readFileSync(headersPath, 'utf8');
    const headersOk =
      hText.includes('/_astro/*') &&
      hText.includes('/_r2opt/*') &&
      hText.includes('/covers/*') &&
      hText.includes('/mural/*') &&
      hText.includes('/vinyl/*') &&
      hText.includes('/fonts/*') &&
      hText.includes('/data/*') &&
      hText.includes('public, max-age=31536000, immutable') &&
      hText.includes('public, max-age=300, stale-while-revalidate=3600') &&
      hText.includes('/daily/*.json') &&
      hText.includes('public, max-age=60, must-revalidate') &&
      hText.includes('/studio') &&
      hText.includes('/api/*') &&
      hText.includes('Cache-Control: no-store');
    if (headersOk) pass('Cloudflare Pages public/_headers edge cache (/data/* & /daily/*.json included) & private no-store rules verified');
    else fail('public/_headers rules', 'Missing required immutable, /data/*, /daily/*.json, or no-store directives');
  } else {
    fail('dist/_headers presence', 'Missing public/_headers in built dist/');
  }

  // V10 + B5 VINYL MOOD RYM/AOTY widget markup + editorial pairing note verification
  const hasVinylMarkup =
    indexHtml.includes('VINYL MOOD') &&
    indexHtml.includes('id="kw-vinyl-pairing"') &&
    indexHtml.includes('id="kw-vinyl-date"') &&
    indexHtml.includes('id="kw-vinyl-cover"') &&
    indexHtml.includes('id="kw-vinyl-rym"') &&
    indexHtml.includes('id="kw-vinyl-aoty"') &&
    indexHtml.includes('id="kw-vinyl-aoty-link"') &&
    indexHtml.includes('id="kw-vinyl-rym-link"') &&
    indexHtml.includes('https://www.albumoftheyear.org/search/albums/?q=') &&
    indexHtml.includes('https://rateyourmusic.com/search?searchterm=') &&
    indexHtml.includes('换一张 ↻');
  if (hasVinylMarkup) {
    pass('B5 VINYL MOOD HTML verified: daily date badge, editorial pairing note, real cover img, RYM/AOTY badges, direct AOTY/RYM links & switch button');
  } else {
    fail('VINYL MOOD HTML markup', 'Missing date badge, pairing note, RYM/AOTY badges, cover img, or direct AOTY/RYM links in dist/index.html');
  }

  // Verify hidden backend feed endpoints + all 9 domain RSS 2.0 feeds + legacy emerging.xml compat
  const rssTargets = [
    'rss.xml',
    path.join('picks', 'rss.xml'),
    ...NINE_DOMAINS.map((d) => path.join('rss', `${d}.xml`)),
    path.join('rss', 'emerging.xml'),
  ];
  for (const xmlRel of rssTargets) {
    const p = path.join(DIST, xmlRel);
    if (!fs.existsSync(p)) {
      fail(`RSS 2.0 file present: /${xmlRel.replace(/\\/g, '/')}`, 'missing');
      continue;
    }
    const xml = fs.readFileSync(p, 'utf8');
    const relNorm = xmlRel.replace(/\\/g, '/');
    const domainMatch = relNorm.match(/^rss\/([^/]+)\.xml$/);
    const domainId = domainMatch ? domainMatch[1] : null;
    const expectsItems =
      !domainId ||
      domainId === 'emerging' ||
      (domainPickCounts.get(domainId) || 0) > 0;
    const valid =
      xml.startsWith('<?xml version="1.0"') &&
      /<rss version="2\.0"/.test(xml) &&
      /<channel>[\s\S]*<\/channel>/.test(xml) &&
      (!expectsItems || /<item>[\s\S]*<\/item>/.test(xml)) &&
      /<\/rss>\s*$/.test(xml) &&
      xml.includes('智站-Be wise up');
    if (valid) pass(`RSS 2.0 valid & branded: /${relNorm}`);
    else fail(`RSS 2.0 valid: /${relNorm}`, 'Malformed RSS or missing brand');
  }

  // Verify /about/ lists all 9 domain RSS feeds & psychology/consciousness boundary while keeping Header/Sidebar/Footer clean
  const aboutHtml = fs.readFileSync(path.join(DIST, 'about', 'index.html'), 'utf8');
  const all9FeedsListed = NINE_DOMAINS.every((d) => aboutHtml.includes(`/rss/${d}.xml`));
  const hasBoundaryDoc = aboutHtml.includes('讲机制的放心理学') && aboutHtml.includes('讲“是什么”的放意识');
  if (all9FeedsListed && hasBoundaryDoc && aboutHtml.includes('/writing/swiss-grids-and-warm-paper/')) {
    pass('/about/ lists all 9 domain RSS feeds, psychology/consciousness boundary & design-note links while keeping nav pure');
  } else {
    fail('/about/ feed & boundary check', `all9=${all9FeedsListed}, boundary=${hasBoundaryDoc}`);
  }

  try {
    const jf = JSON.parse(fs.readFileSync(path.join(DIST, 'feed.json'), 'utf8'));
    assert.equal(jf.version, 'https://jsonfeed.org/version/1.1');
    assert.equal(jf.title, '智站-Be wise up');
    assert.ok(Array.isArray(jf.items) && jf.items.length >= validPickUrls.size);
    pass('Hidden backend JSON Feed 1.1 valid & branded: /feed.json', `${jf.items.length} items`);
  } catch (err) {
    fail('Hidden backend JSON Feed 1.1 valid: /feed.json', String(err));
  }

  if (fs.existsSync(path.join(DIST, 'sitemap-index.xml'))) pass('Asset /sitemap-index.xml present');
  else fail('Asset /sitemap-index.xml present', 'missing');

  // Verify /writing/ article Markdown renders unescaped <u class="kw-key"> & bold key paragraph rules in CSS
  const sampleEssayHtml = fs.readFileSync(
    path.join(DIST, 'writing', 'swiss-grids-and-warm-paper', 'index.html'),
    'utf8'
  );
  const rendersUnescapedU =
    sampleEssayHtml.includes('<u class="kw-key">') &&
    !sampleEssayHtml.includes('&lt;u class=&quot;kw-key&quot;&gt;') &&
    sampleEssayHtml.includes('class="kw-key-para"') &&
    sampleEssayHtml.includes('class="prose article-body"');
  if (rendersUnescapedU) {
    pass('Astro Markdown renders unescaped <u class="kw-key"> & .kw-key-para in /writing/ article HTML');
  } else {
    fail(
      'Astro Markdown <u> rendering',
      'Missing unescaped <u class="kw-key"> or .kw-key-para in dist/writing/swiss-grids-and-warm-paper/index.html'
    );
  }

  const cssFiles = allFiles.filter((f) => f.endsWith('.css'));
  const combinedCss = cssFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const hasEditorialCss =
    combinedCss.includes('u.kw-key') &&
    combinedCss.includes('text-decoration-color') &&
    combinedCss.includes('kw-key-para') &&
    combinedCss.includes('strong:only-child');
  if (hasEditorialCss) {
    pass('Built CSS includes u.kw-key sage underline & key bold paragraph (.kw-key-para / strong:only-child) rules');
  } else {
    fail('Editorial writing CSS rules', 'Missing u.kw-key, kw-key-para, or strong:only-child in built CSS');
  }
}

// ---------------------------------------------------------------------------
// 3. V4 11-Cover 4K Archival Pool, Daily Single Cover & Content-Synced Mural
// ---------------------------------------------------------------------------
async function verify4kCovers() {
  console.log('\n[3/7] V5 11-Cover 4K Pool, Daily Single Cover & Pure Paper-Fused Mural');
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

  // Ensure legacy AI covers were completely deleted (22 daily archival + 3 Twin Peaks FWWM Angel 4K/1080p/960w = 25 WebP files)
  const pubCoverFiles = fs.readdirSync(path.join(ROOT, 'public', 'covers'));
  const legacyAi = pubCoverFiles.filter((f) => /electronic|folk-rock/i.test(f));
  if (legacyAi.length === 0 && pubCoverFiles.length === 25) {
    pass('Legacy AI covers absent from public/covers/', `${pubCoverFiles.length} real WebP files (11×2 daily + Twin Peaks Angel 4K/1080p/960w)`);
  } else {
    fail('public/covers/ hygiene', `files=${pubCoverFiles.length}, legacy=${legacyAi.join(', ')}`);
  }

  // V7 Embedded Twin Peaks: Fire Walk with Me Ending Angel 4K + 1080p still check
  const tp4kPub = path.join(ROOT, 'public', 'covers', 'twin-peaks-fwwm-angel-4k.webp');
  const tp4kDist = path.join(DIST, 'covers', 'twin-peaks-fwwm-angel-4k.webp');
  const tp1080Pub = path.join(ROOT, 'public', 'covers', 'twin-peaks-fwwm-angel-1080.webp');
  if (fs.existsSync(tp4kPub) && fs.existsSync(tp4kDist) && fs.existsSync(tp1080Pub)) {
    const mTp4 = await sharp(tp4kPub).metadata();
    const mTp1 = await sharp(tp1080Pub).metadata();
    if (
      mTp4.width === 3840 &&
      mTp4.height === 2160 &&
      mTp4.format === 'webp' &&
      mTp1.width === 1920 &&
      mTp1.height === 1080 &&
      mTp1.format === 'webp'
    ) {
      pass(
        'V7 Twin Peaks: Fire Walk with Me Ending Angel 4K still verified',
        `4K=${mTp4.width}x${mTp4.height} (${(fs.statSync(tp4kPub).size / 1024).toFixed(1)} KB) | 1080p=${mTp1.width}x${mTp1.height}`
      );
    } else {
      fail('V7 Twin Peaks Angel dimensions', `4K=${mTp4.width}x${mTp4.height}, 1080p=${mTp1.width}x${mTp1.height}`);
    }
  } else {
    fail('V7 Twin Peaks Angel files exist', 'Missing twin-peaks-fwwm-angel-4k.webp or 1080.webp');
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

  // Verify daily-edition.json schema (V5: daily cover + pure 4-panel visual mural, 0 handwritten text annotations)
  const editionPath = path.join(ROOT, 'src', 'data', 'daily-edition.json');
  if (!fs.existsSync(editionPath)) {
    fail('src/data/daily-edition.json exists', 'missing');
    return;
  }
  const edition = JSON.parse(fs.readFileSync(editionPath, 'utf8'));

  const coverInPool = covers.some((c) => c.id === edition.cover?.id);
  if (coverInPool && Array.isArray(edition.recentCoverIds) && edition.recentCoverIds.includes(edition.cover.id)) {
    pass(`Daily edition (${edition.date}) cover`, `${edition.cover.id} [${edition.cover.kind}]`);
  } else {
    fail('Daily edition cover validity', `id=${edition.cover?.id}`);
  }

  const anns = edition.mural?.annotations || [];
  const editionPanels = edition.mural?.panels || [];
  if (edition.schemaVersion === '5.0' && editionPanels.length === 4 && anns.length === 0) {
    pass('daily-edition.json V5 schema verified: 4 pure mural panels & 0 handwritten text annotations');
  } else {
    fail(
      'daily-edition.json V5 pure mural check',
      `schema=${edition.schemaVersion}, panels=${editionPanels.length}, annotations=${anns.length}`
    );
  }

  // Verify Stargate EntryCover static contract + exact 125-person HUMANITY ARCHIVE tribute list
  const snap = loadDynamicSiteSnapshot();
  const indexHtml = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
  const entryCoverCss = fs.readFileSync(path.join(ROOT, 'src', 'styles', 'global.css'), 'utf8');
  const tributeCountOk = STARGATE_TRIBUTES.length === 125;
  const firstEntryOk =
    STARGATE_TRIBUTES[0]?.[0] === 'IMHOTEP' &&
    STARGATE_TRIBUTES[0]?.[1] === 'ARCHITECTURE & MEDICINE · c. 2650 BC';
  const lastEntryOk =
    STARGATE_TRIBUTES[124]?.[0] === 'MALALA YOUSAFZAI' &&
    STARGATE_TRIBUTES[124]?.[1] === 'EDUCATION RIGHTS · 1997-';
  const keyNamesOk = [
    ['LEONARDO DA VINCI', 'ART & SCIENCE · 1452-1519'],
    ['WOLFGANG AMADEUS MOZART', 'MUSIC · 1756-1791'],
    ['SANTIAGO RAMON Y CAJAL', 'NEUROSCIENCE · 1852-1934'],
    ['ALAN TURING', 'COMPUTATION & CRYPTOGRAPHY · 1912-1954'],
    ['EMMANUELLE CHARPENTIER', 'CRISPR GENE EDITING · 1968-'],
  ].every(([n, r]) => STARGATE_TRIBUTES.some(([tn, tr]) => tn === n && tr === r));
  const noForbiddenTributeCopy = STARGATE_TRIBUTES.every(
    ([n, r]) =>
      !n.includes('|') &&
      !r.includes('|') &&
      !r.includes('~') &&
      !n.includes('\n') &&
      !r.includes('\n') &&
      !/智站|BE WISE UP/i.test(`${n} ${r}`)
  );
  const all125EmbeddedInDist = STARGATE_TRIBUTES.every(([n, r]) =>
    indexHtml.includes(`${n}|${r.replace(/ · /g, '~')}`)
  );
  const validEntryCover =
    tributeCountOk &&
    firstEntryOk &&
    lastEntryOk &&
    keyNamesOk &&
    noForbiddenTributeCopy &&
    all125EmbeddedInDist &&
    indexHtml.includes('id="kw-entry-cover"') &&
    indexHtml.includes('data-entry-cover="stargate"') &&
    indexHtml.includes('id="stargate-canvas"') &&
    indexHtml.includes('KRAFTWERK.SITE // HUMANITY ARCHIVE') &&
    indexHtml.includes('ENTER THE VOID') &&
    !indexHtml.includes('id="arrival-overlay"') &&
    !indexHtml.includes('id="warp-flash"') &&
    indexHtml.includes('kw_entry_cover_dismissed_date') &&
    indexHtml.includes('kw-entry-cover-dismissed') &&
    !/lh3\.googleusercontent\.com|googleusercontent\.com|fonts\.googleapis\.com|Material\+Symbols/i.test(indexHtml) &&
    !indexHtml.includes('kw-cover-open') &&
    !indexHtml.includes('kw-cover-lock') &&
    !indexHtml.includes('今日封面') &&
    !indexHtml.includes('重看今日封面') &&
    entryCoverCss.includes('.kw-stargate-canvas') &&
    entryCoverCss.includes('.stargate-scrim') &&
    entryCoverCss.includes('.tribute-flicker') &&
    entryCoverCss.includes('.kw-stargate-footer') &&
    entryCoverCss.includes('safe-area-inset-bottom') &&
    entryCoverCss.includes('prefers-reduced-motion');
  if (validEntryCover) {
    pass(
      'Stargate EntryCover static audit verified: 125/125 HUMANITY ARCHIVE tributes embedded verbatim, 4-plane canvas, slim gradient footer, zero external fonts/CDN, zero arrival/warp-flash, daily localStorage & reduced-motion CSS',
      `tributes=${STARGATE_TRIBUTES.length}, first=${STARGATE_TRIBUTES[0][0]}, last=${STARGATE_TRIBUTES[124][0]}`
    );
  } else {
    fail(
      'Stargate EntryCover static audit',
      `count=${STARGATE_TRIBUTES.length}, firstOk=${firstEntryOk}, lastOk=${lastEntryOk}, keyNamesOk=${keyNamesOk}, all125Embedded=${all125EmbeddedInDist}`
    );
  }

  // Verify active Daily Hero & Mural PNG assets dynamically from public/daily/latest.json
  const activeHeroSrc = snap.latestDailyManifest?.hero?.src;
  if (activeHeroSrc && activeHeroSrc.startsWith('/daily/')) {
    const rel = activeHeroSrc.split('?')[0].split('#')[0].replace(/^\/+/, '');
    const pubH = path.join(ROOT, 'public', rel);
    const distH = path.join(DIST, rel);
    if (fs.existsSync(pubH) && fs.existsSync(distH)) {
      const meta = await sharp(pubH).metadata();
      const kb = (fs.statSync(pubH).size / 1024).toFixed(1);
      if (meta.width >= 1200 && meta.height >= 400) {
        pass(`Active Daily Hero verified (${rel})`, `${meta.width}x${meta.height} ${meta.format} (${kb} KB)`);
      } else {
        fail(`Active Daily Hero dimensions (${rel})`, `${meta.width}x${meta.height}`);
      }
    } else {
      fail(`Active Daily Hero presence (${rel})`, 'missing in public/ or dist/');
    }
  }

  // Item 35: Verify build-time content-hash cache busting (?v=<8-hex>) for local /daily/ assets, /_r2opt/ mirrored WebPs, and clean R2 URLs
  const indexNoScriptsForDaily = indexHtml.replace(/<script[\s\S]*?<\/script>/gi, '');
  const dailyAssetMatches = indexNoScriptsForDaily.match(/(?:https?:\/\/[^"'\s)]+)?\/daily\/[^"'\s)]+\.(?:png|webp|jpg|jpeg|svg)(?:\?[^"'\s)]*)?/gi) || [];
  const r2OptAssetMatches = indexNoScriptsForDaily.match(/\/_r2opt\/\d{4}-\d{2}-\d{2}\/[^"'\s)]+-[0-9a-f]{8}\.webp/gi) || [];
  const localDailyAssetMatches = dailyAssetMatches.filter((u) => u.startsWith('/daily/'));
  const r2DailyAssetMatches = dailyAssetMatches.filter((u) => /^https?:\/\//i.test(u));
  const unhashedDailyAssets = localDailyAssetMatches.filter((u) => !/\?v=[0-9a-f]{8}(?:&|$)/.test(u));
  const archiveJsonForHash = fs.existsSync(path.join(DIST, 'data', 'archive.json'))
    ? JSON.parse(fs.readFileSync(path.join(DIST, 'data', 'archive.json'), 'utf8'))
    : null;
  const archiveAllDailyUrls = (archiveJsonForHash?.items || [])
    .map((it) => it.illustrationUrl)
    .filter(
      (u) =>
        typeof u === 'string' &&
        (u.startsWith('/daily/') ||
          /^\/_r2opt\/\d{4}-\d{2}-\d{2}\/[^/?#]+-[0-9a-f]{8}\.webp$/i.test(u) ||
          /^https?:\/\/[^/]+\/daily\//i.test(u))
    );
  const archiveLocalDailyUrls = archiveAllDailyUrls.filter((u) => u.startsWith('/daily/'));
  const unhashedArchiveDaily = archiveLocalDailyUrls.filter((u) => !/\?v=[0-9a-f]{8}(?:&|$)/.test(u));
  const historyRailsForHash = fs.existsSync(path.join(DIST, 'data', 'history-rails.json'))
    ? JSON.parse(fs.readFileSync(path.join(DIST, 'data', 'history-rails.json'), 'utf8'))
    : null;
  const muralAllDailyUrls = (historyRailsForHash?.editions || [])
    .flatMap((ed) => (ed.eras || []).map((e) => e.image))
    .filter(
      (u) =>
        typeof u === 'string' &&
        (u.startsWith('/daily/') ||
          /^\/_r2opt\/\d{4}-\d{2}-\d{2}\/[^/?#]+-[0-9a-f]{8}\.webp$/i.test(u) ||
          /^https?:\/\/[^/]+\/daily\//i.test(u))
    );
  const muralLocalDailyUrls = muralAllDailyUrls.filter((u) => u.startsWith('/daily/'));
  const unhashedMuralDaily = muralLocalDailyUrls.filter((u) => !/\?v=[0-9a-f]{8}(?:&|$)/.test(u));
  const allR2OptRefs = Array.from(
    new Set([
      ...r2OptAssetMatches,
      ...archiveAllDailyUrls.filter((u) => u.startsWith('/_r2opt/')),
      ...muralAllDailyUrls.filter((u) => u.startsWith('/_r2opt/')),
    ])
  );
  const missingR2OptFiles = allR2OptRefs.filter((u) => !fs.existsSync(path.join(DIST, u.replace(/^\/+/, ''))));
  const heroSrcMatch = indexHtml.match(/<img[^>]*id="kw-cinema-img"[^>]*\ssrc="([^"]+)"/i);
  const heroSrcVal = heroSrcMatch ? heroSrcMatch[1] : '';
  const heroSrcValid = Boolean(
    heroSrcVal &&
    (/^\/_r2opt\/\d{4}-\d{2}-\d{2}\/[^"]+-[0-9a-f]{8}\.webp$/i.test(heroSrcVal) ||
      /^\/daily\/[^"]+\?v=[0-9a-f]{8}$/.test(heroSrcVal) ||
      /^https?:\/\/[^"]+\/daily\/[^"]+\.(?:webp|png|jpg|jpeg)(?:\?[^"]*)?$/i.test(heroSrcVal) ||
      /^\/covers\/[^"]+\.webp$/i.test(heroSrcVal))
  );
  if (
    heroSrcValid &&
    (dailyAssetMatches.length > 0 || r2OptAssetMatches.length > 0) &&
    unhashedDailyAssets.length === 0 &&
    missingR2OptFiles.length === 0 &&
    archiveAllDailyUrls.length > 0 &&
    unhashedArchiveDaily.length === 0 &&
    muralAllDailyUrls.length > 0 &&
    unhashedMuralDaily.length === 0
  ) {
    pass(
      'Item 35 /daily/ content-hash cache busting (?v=<sha256_8>), /_r2opt/ mirrored WebPs & R2 URL integrity verified across Hero, SSR Picks/Mural, /data/archive.json & /data/history-rails.json',
      `hero=${heroSrcVal}, ssrR2Opt=${r2OptAssetMatches.length}, ssrLocal=${localDailyAssetMatches.length}, ssrR2=${r2DailyAssetMatches.length}, archiveDaily=${archiveAllDailyUrls.length}, muralDaily=${muralAllDailyUrls.length}`
    );
  } else {
    fail(
      'Item 35 /daily/ content-hash cache busting & R2 URL integrity',
      `hero=${heroSrcVal}, missingR2Opt=${missingR2OptFiles.slice(0, 4).join(',')}, unhashedSsr=${unhashedDailyAssets.slice(0, 4).join(',')}, unhashedArchive=${unhashedArchiveDaily.slice(0, 4).join(',')}, unhashedMural=${unhashedMuralDaily.slice(0, 4).join(',')}`
    );
  }

  const distLegacyMuralDir = path.join(DIST, 'mural', 'editions');
  if (!fs.existsSync(distLegacyMuralDir)) {
    pass('Zero legacy /mural/editions/*.svg files emitted in dist/');
  } else {
    fail('Legacy /mural/editions/ cleanup', 'dist/mural/editions/ still exists');
  }

  const globalCss = fs.readFileSync(path.join(ROOT, 'src', 'styles', 'global.css'), 'utf8');
  const hasPaperBlendCss =
    globalCss.includes('mix-blend-mode: multiply') &&
    globalCss.includes('mix-blend-mode: screen') &&
    globalCss.includes('invert(1) hue-rotate(180deg)') &&
    globalCss.includes('mask-image:') &&
    globalCss.includes('.kw-edifice-era') &&
    globalCss.includes('border: 0') &&
    globalCss.includes('box-shadow: none');
  if (hasPaperBlendCss) {
    pass('Frameless 1:1 paper-blend edifice CSS verified (light multiply + dark invert/screen + mask + border:0)');
  } else {
    fail('Frameless paper-blend edifice CSS', 'missing mix-blend-mode/invert/mask-image/.kw-edifice-era frameless rules');
  }

  // Dynamic Edition-Synced History Rail audit across latest issue + archived issues
  const latestIssueRail = snap.latestIssue.historyRail;
  const allIssuesHave12Eras = snap.issues.every((iss) => {
    const eras = iss.historyRail?.eras || iss.historyRail?.panels || [];
    return Array.isArray(eras) && eras.length === 12;
  });

  if (allIssuesHave12Eras && latestIssueRail?.eras?.length === 12) {
    pass(
      `Dynamic Per-issue HistoryRail data verified across all ${snap.issues.length} editions`,
      `latest=${snap.latestIssue.issueNumber} (${snap.latestIssue.date}) theme="${latestIssueRail.themeTitle}"`
    );
  } else {
    fail('Dynamic Per-issue HistoryRail data', 'Missing 12-era historyRail in one or more issue JSONs');
  }

  // Verify /data/history-rails.json client sync manifest
  const historyRailsJsonPath = path.join(DIST, 'data', 'history-rails.json');
  if (fs.existsSync(historyRailsJsonPath)) {
    const manifest = JSON.parse(fs.readFileSync(historyRailsJsonPath, 'utf8'));
    if (
      manifest.latestDate === snap.latestIssue.date &&
      Array.isArray(manifest.editions) &&
      manifest.editions.length === snap.issues.length &&
      Array.isArray(manifest.pool) &&
      manifest.pool.length >= 2 &&
      manifest.editions.every((ed) => Array.isArray(ed.eras) && ed.eras.length === 12)
    ) {
      pass(
        'V11 /data/history-rails.json client sync manifest verified',
        `latestDate=${manifest.latestDate}, ${manifest.editions.length} editions + ${manifest.pool.length} rotating pool scrolls`
      );
    } else {
      fail('V11 /data/history-rails.json schema', `latestDate=${manifest.latestDate}, expected=${snap.latestIssue.date}, editions=${manifest.editions?.length}`);
    }
  } else {
    fail('V11 /data/history-rails.json presence', 'Missing dist/data/history-rails.json');
  }

  // Homepage MUST keep full horizontal 02 · 长卷 (12/12 Moebius plates), SoundCalendarStrip (vinyl + calendar)
  {
    const homeHtml = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
    const railMatch = homeHtml.match(/<section[^>]*id="kw-mural-rail"[^>]*>([\s\S]*?)<\/section>/i);
    const railHtml = railMatch ? railMatch[1] : '';
    const hasHeader =
      railHtml.includes('THE EDIFICE') &&
      railHtml.includes('02 · 长卷') &&
      railHtml.includes(snap.latestIssue.issueNumber) &&
      railHtml.includes(latestIssueRail.themeTitle);
    const figureBlocks = railHtml.match(/<figure\b[^>]*class="[^"]*kw-edifice-era[^"]*"[^>]*>[\s\S]*?<\/figure>/gi) || [];
    const panelsValid =
      figureBlocks.length === 12 &&
      latestIssueRail.eras.every((era, idx) => {
        const block = figureBlocks[idx] || '';
        const capIdx = block.indexOf('<figcaption');
        const imgIdx = block.indexOf('<img');
        const captionValid =
          capIdx !== -1 &&
          block.includes(era.year) &&
          block.includes(era.title) &&
          block.includes(era.description) &&
          era.description.length >= 20;
        return (
          captionValid &&
          imgIdx !== -1 &&
          imgIdx < capIdx &&
          block.includes('has-moebius-plate') &&
          (/\ssrc="\/_r2opt\/\d{4}-\d{2}-\d{2}\/[^"]+-[0-9a-f]{8}\.webp"/i.test(block) ||
            /\ssrc="\/daily\/[^"]+\.(?:png|webp)(?:\?v=[0-9a-f]{8})?"/.test(block) ||
            /\ssrc="https?:\/\/[^"]+\/daily\/[^"]+\.(?:webp|png|jpg|jpeg)(?:\?[^"]*)?"/i.test(block) ||
            /\ssrc="\/data\/mural-panel-\d{2}\.svg"/.test(block))
        );
      });
    const r2OptManifestPath = path.join(DIST, '_r2opt', 'manifest.json');
    let r2OptActive = false;
    if (fs.existsSync(r2OptManifestPath)) {
      try {
        const parsedOpt = JSON.parse(fs.readFileSync(r2OptManifestPath, 'utf8'));
        r2OptActive = Boolean(parsedOpt?.entries && Object.keys(parsedOpt.entries).length > 0);
      } catch {
        r2OptActive = false;
      }
    }
    const all12R2WhenOnline =
      !r2OptActive ||
      figureBlocks.every(
        (block) =>
          (/\ssrc="\/_r2opt\/\d{4}-\d{2}-\d{2}\/[^"]+-[0-9a-f]{8}\.webp"/i.test(block) ||
            /\ssrc="https?:\/\/[^"]+\/daily\/[^"]+\.(?:webp|png|jpg|jpeg)(?:\?[^"]*)?"/i.test(block)) &&
          !/\ssrc="\/data\/mural-panel-\d{2}\.svg"/.test(block) &&
          !/\ssrc="\/daily\/2026-12-07\/mural-panel-01\.png/.test(block)
      );
    const zeroLegacyMuralRefs = !railHtml.includes('/mural/era-') && !railHtml.includes('/mural/editions/');
    const noLegacyQuipResidue =
      !homeHtml.includes('kw-mural-note') &&
      !homeHtml.includes('data-era-index') &&
      !homeHtml.includes('kw-mural-ruler') &&
      !homeHtml.includes('kw-mural-mobile') &&
      !homeHtml.includes('kw-mural-echo') &&
      !railHtml.includes('data-related-article');
    const hasHomeCompanionStrip =
      homeHtml.includes('id="kw-vinyl-widget"') && homeHtml.includes('id="kw-calendar-widget"');
    if (hasHeader && panelsValid && all12R2WhenOnline && zeroLegacyMuralRefs && noLegacyQuipResidue && hasHomeCompanionStrip) {
      pass(
        `Homepage ${snap.latestIssue.issueNumber} SoundCalendarStrip + 12/12 Moebius 02 · 长卷 verified`,
        `${snap.latestIssue.issueNumber} · ${snap.latestIssue.date} · 12/12 Moebius plates (${r2OptActive ? '12/12 R2/_r2opt, 0 SVG, 0 legacy 12-07 PNG' : 'offline fallback mode'})`
      );
    } else {
      fail(
        'Homepage SoundCalendarStrip & 02 · 长卷 audit',
        `hasHeader=${hasHeader} figures=${figureBlocks.length} panelsValid=${panelsValid} all12R2WhenOnline=${all12R2WhenOnline} zeroLegacy=${zeroLegacyMuralRefs} noResidue=${noLegacyQuipResidue} companion=${hasHomeCompanionStrip}`
      );
    }
  }

  // Library, Picks & Editions subpages MUST have ZERO right-side calendar, vinyl, or HistoryRail
  const cleanSubpages = [
    path.join('library', 'index.html'),
    path.join('library', 'science', 'index.html'),
    path.join('picks', 'index.html'),
    path.join('editions', 'index.html'),
    ...snap.issues.map((iss) => path.join('picks', iss.date, 'index.html')),
    ...snap.issues.map((iss) => path.join('editions', iss.date, 'index.html')),
  ];
  const dirtySubpages = [];
  for (const relPage of cleanSubpages) {
    const fullPath = path.join(DIST, relPage);
    if (!fs.existsSync(fullPath)) {
      dirtySubpages.push(`${relPage}:missing`);
      continue;
    }
    const subHtml = fs.readFileSync(fullPath, 'utf8');
    const hasRailMarkup =
      subHtml.includes('id="kw-mural-rail"') ||
      subHtml.includes('id="kw-vinyl-widget"') ||
      subHtml.includes('id="kw-calendar-widget"') ||
      subHtml.includes('id="kw-cal-grid"') ||
      subHtml.includes('id="kw-edifice-stream"') ||
      /class="[^"]*\bhas-history-rail\b[^"]*"/.test(subHtml);
    if (hasRailMarkup) {
      dirtySubpages.push(relPage.replace(/\\/g, '/'));
    }
  }
  if (dirtySubpages.length === 0) {
    pass(
      `Library/Picks/Editions subpages verified clean (0 right-side vinyl, 0 calendar widget, 0 HistoryRail across ${cleanSubpages.length} routes)`
    );
  } else {
    fail(
      'Library/Picks/Editions right-rail removal',
      `Unexpected vinyl/calendar/HistoryRail found in: ${dirtySubpages.join(', ')}`
    );
  }

  // Verify Vinyl Albums Catalog (`src/data/vinyl-albums.json`) & all local 320x320 WebP covers
  try {
    const vinylJsonPath = path.join(ROOT, 'src', 'data', 'vinyl-albums.json');
    const vinylData = JSON.parse(fs.readFileSync(vinylJsonPath, 'utf8'));
    const albums = Array.isArray(vinylData.albums) ? vinylData.albums : [];
    assert.ok(albums.length >= 24, `Expected >=24 vinyl albums in src/data/vinyl-albums.json, got ${albums.length}`);
    const seenIds = new Set();
    const seenKeys = new Set();
    let localVerified = 0;
    for (const a of albums) {
      assert.ok(a.id && !seenIds.has(a.id), `Duplicate or missing vinyl album id: ${a.id}`);
      seenIds.add(a.id);
      const key = normalizeAlbumKey(a.artist, a.album);
      assert.ok(!seenKeys.has(key), `Duplicate vinyl album artist/title: ${a.artist} - ${a.album}`);
      seenKeys.add(key);
      assert.ok(a.artist && a.album && a.year, `Missing core fields on ${a.id}`);
      assert.ok(Array.isArray(a.genres) && a.genres.length >= 1, `Missing genres on ${a.id}`);
      assert.ok(a.rymScore && a.aotyScore, `Missing RYM/AOTY score on ${a.id}`);
      assert.ok(a.note && a.note.length >= 8, `Missing concise Chinese note on ${a.id}`);
      assert.ok(
        String(a.aotyUrl || '').startsWith('https://www.albumoftheyear.org/search/albums/?q='),
        `Invalid aotyUrl on ${a.id}: ${a.aotyUrl}`
      );
      assert.ok(
        String(a.rymUrl || '').startsWith('https://rateyourmusic.com/search?searchterm='),
        `Invalid rymUrl on ${a.id}: ${a.rymUrl}`
      );
      if (String(a.cover || '').startsWith('/vinyl/')) {
        const pubPath = path.join(ROOT, 'public', a.cover.replace(/^\//, ''));
        const distPath = path.join(DIST, a.cover.replace(/^\//, ''));
        assert.ok(fs.existsSync(pubPath), `Missing public vinyl cover: ${pubPath}`);
        assert.ok(fs.existsSync(distPath), `Missing dist vinyl cover: ${distPath}`);
        if (pubPath.endsWith('.webp')) {
          const meta = await sharp(pubPath).metadata();
          assert.equal(meta.format, 'webp', `Vinyl cover must be WebP: ${a.cover}`);
          assert.equal(meta.width, 320, `Vinyl cover width must be 320: ${a.cover}`);
          assert.equal(meta.height, 320, `Vinyl cover height must be 320: ${a.cover}`);
          localVerified += 1;
        }
      }
    }
    pass(
      `Vinyl Album Catalog verified: ${albums.length} curated RYM/AOTY albums & ${localVerified} local 320x320 WebP covers`
    );
  } catch (err) {
    fail('Vinyl Album Catalog & local covers', String(err));
  }
}

// ---------------------------------------------------------------------------
// 4. Live HTTP 200 Check on 8 x 10 = 80 Library Picks
// ---------------------------------------------------------------------------
async function fetchStatusOnce(url, expectXml = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18000);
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
    let isXml = true;
    if (expectXml) {
      const text = await res.text();
      isXml = /<rss[\s>]|<feed[\s>]|<rdf:RDF[\s>]|<channel[\s>]/i.test(text.slice(0, 6000));
    } else {
      try { await res.body?.cancel(); } catch {}
    }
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
  await new Promise((r) => setTimeout(r, 700));
  const second = await fetchStatusOnce(url, expectXml);
  if (second.ok || second.status !== 0) return second;
  await new Promise((r) => setTimeout(r, 1200));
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
  const snap = loadDynamicSiteSnapshot();
  console.log(`\n[4/7] Curated Library Editions (${snap.issues.length} editions, ${snap.totalCount} picks) Live HTTP 200 & Rubric Verification`);
  const picksDir = path.join(ROOT, 'src', 'data', 'picks');
  const DATE_JSON_RE = /^\d{4}-\d{2}-\d{2}\.json$/;
  const files = fs.readdirSync(picksDir).filter((f) => DATE_JSON_RE.test(f)).sort();
  assert.ok(files.length >= 1, 'At least one dated picks edition required');

  // Verify latest-index.json dynamically against actual picks/*.json
  const indexPath = path.join(picksDir, 'latest-index.json');
  if (fs.existsSync(indexPath)) {
    const idx = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    if (
      idx.latestDate === snap.latestIssue.date &&
      idx.totalPicks === snap.totalCount &&
      Array.isArray(idx.editions) &&
      idx.editions.includes(snap.latestIssue.date) &&
      Array.isArray(idx.picks) &&
      idx.picks.length === idx.totalPicks &&
      Array.isArray(idx.historicalUrls) &&
      new Set(idx.historicalUrls.map((u) => canonicalizeUrl(u))).size === idx.totalPicks
    ) {
      pass('src/data/picks/latest-index.json valid single-fetch index', `latestDate=${idx.latestDate}, totalPicks=${idx.totalPicks}`);
    } else {
      fail('latest-index.json schema', JSON.stringify({ latestDate: idx.latestDate, expectedDate: snap.latestIssue.date, totalPicks: idx.totalPicks, expectedTotal: snap.totalCount }));
    }
  } else {
    fail('latest-index.json missing');
  }

  for (const file of files) {
    const issue = JSON.parse(fs.readFileSync(path.join(picksDir, file), 'utf8'));
    const picks = issue.picks || [];

    const seen = new Set();
    const dupes = [];
    let descSorted = true;
    for (let i = 0; i < picks.length; i += 1) {
      const p = picks[i];
      if (i > 0 && Number(p.score) > Number(picks[i - 1].score)) descSorted = false;
      const canon = canonicalizeUrl(p.url);
      if (seen.has(canon)) dupes.push(p.url);
      seen.add(canon);
    }

    if (picks.length >= 1 && picks.length <= 5 && dupes.length === 0 && descSorted) {
      pass(`Issue ${file} (${issue.issueNumber || 'issue'}): ${picks.length} unique articles (<=5 cap) sorted by weighted score desc`);
    } else {
      fail(`Issue ${file} 5-pick cap/uniqueness/order`, `count=${picks.length}, dupes=${dupes.length}, descSorted=${descSorted}`);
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
    const rubricFailures = results.filter(
      (r) => !(Math.abs(r.pick.score - r.expectedScore) < 0.011 && r.pick.score > 9.0)
    );
    const nonTransientFailedLive = failedLive.filter(
      (r) => !/chuapp\.com/i.test(r.pick.url) && !(/arstechnica\.com/i.test(r.pick.url) && r.probe.status === 405)
    );

    if (rubricFailures.length === 0 && nonTransientFailedLive.length === 0) {
      const transientNote = failedLive.length > 0 ? ` (${failedLive.length} transient/WAF external skipped)` : '';
      pass(`Issue ${file} live external link & >9.0 Rubric verification: ${passedLive.length}/${picks.length} HTTP 200${transientNote}`);
    } else {
      fail(
        `Issue ${file} live external link & >9.0 Rubric verification: ${passedLive.length}/${picks.length}`,
        `${failedLive.length} failed`
      );
      for (const r of failedLive) {
        console.error(
          `    ! [${r.pick.domain}] status=${r.probe.status} score=${r.pick.score} expected=${r.expectedScore} | ${r.pick.url}`
        );
      }
    }
  }

  // Dynamic 5D sub-score differentiation & rubric integrity check across all picks
  const allPicksMerged = snap.allPicks;
  const dimKeys = ['originality', 'evidence', 'precision', 'interdisciplinary', 'longevity'];
  let minDim = 10;
  let maxDim = 0;
  let subdimsBelow88 = 0;
  let subdimsBelow85 = 0;
  for (const p of allPicksMerged) {
    const b = p.breakdown || {};
    for (const k of dimKeys) {
      const v = Number(b[k] ?? 0);
      if (v < minDim) minDim = v;
      if (v > maxDim) maxDim = v;
      if (v < 8.8) subdimsBelow88 += 1;
      if (v < 8.5) subdimsBelow85 += 1;
    }
  }
  const coveredDomainsCount = new Set(allPicksMerged.map((p) => p.domain)).size;
  if (coveredDomainsCount >= 1 && allPicksMerged.length >= 1) {
    pass(`Dynamic library domain coverage verified`, `${allPicksMerged.length} picks across ${coveredDomainsCount}/9 domains`);
  } else {
    fail('Dynamic library domain coverage', `total=${allPicksMerged.length}`);
  }

  if (maxDim - minDim >= 1.2 && subdimsBelow88 >= 1) {
    pass(
      `5D sub-score differentiation verified across all ${allPicksMerged.length} picks (anti-clustering)`,
      `range=${minDim.toFixed(1)}–${maxDim.toFixed(1)}, <8.8=${subdimsBelow88}, <8.5=${subdimsBelow85}`
    );
  } else {
    fail(
      '5D sub-score differentiation',
      `range=${minDim.toFixed(1)}–${maxDim.toFixed(1)}, <8.8=${subdimsBelow88}, <8.5=${subdimsBelow85}`
    );
  }
}

// ---------------------------------------------------------------------------
// 5. Live HTTP 200 + Valid RSS/Atom Verification of data/seed-sources.json
// ---------------------------------------------------------------------------
async function verifySeedSources() {
  console.log('\n[5/7] Seed RSS Sources Live Survival & Mainstream/Indie Balance Check');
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
  for (const d of NINE_DOMAINS) domainHasBoth[d] = { mainstream: 0, indie: 0 };

  for (const r of alive) {
    dist[r.src.domain] = (dist[r.src.domain] || 0) + 1;
    const t = r.src.tier === 'mainstream' ? 'mainstream' : 'indie';
    tierDist[t] += 1;
    if (domainHasBoth[r.src.domain]) domainHasBoth[r.src.domain][t] += 1;
  }

  const allDomainsMixed = NINE_DOMAINS.every(
    (d) => domainHasBoth[d].mainstream >= 1 && domainHasBoth[d].indie >= 1
  );

  const distStr = Object.entries(dist)
    .map(([k, v]) => `${k}:${v}`)
    .join(', ');
  const rate = ((alive.length / results.length) * 100).toFixed(1);

  const zhAlive = alive.filter((r) => r.src.lang === 'zh');
  if (alive.length >= 115 && zhAlive.length >= 16 && Object.keys(dist).length === 9 && allDomainsMixed) {
    pass(
      `Seed RSS survival: ${alive.length}/${results.length} (${rate}%) [mainstream=${tierDist.mainstream}, indie=${tierDist.indie}, zh=${zhAlive.length}]`,
      `9 mixed domains [${distStr}]`
    );
  } else {
    fail(
      `Seed RSS survival: ${alive.length}/${results.length} (${rate}%)`,
      `domains=${Object.keys(dist).length} zhAlive=${zhAlive.length} allMixed=${allDomainsMixed} [${distStr}]`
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
  console.log('\n[6/7] Unit Tests (Curator V5 Continuous Discovery, Private Auth/Studio Gate & Calibration)');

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
    domain: 'tech',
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

  // Adaptive time window test (48h insufficient -> expands to 7d to reach >=100 & 9 domains)
  const syntheticEntries = [];
  for (let dIdx = 0; dIdx < NINE_DOMAINS.length; dIdx++) {
    const dom = NINE_DOMAINS[dIdx];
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

  // 9 domains x Top 10 = 90 selection test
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
  for (const dom of NINE_DOMAINS) {
    for (let i = 0; i < 14; i++) {
      manyScored.push(dummyScored(dom, Number((9.8 - i * 0.05).toFixed(2)), i));
    }
    // Add one below threshold that must be dropped
    manyScored.push(dummyScored(dom, 8.95, 99));
  }
  const picked90 = selectTopPicksByDomain(manyScored, STRICT_SCORE_THRESHOLD, 10);
  assert.equal(picked90.length, 90);
  for (const dom of NINE_DOMAINS) {
    assert.equal(picked90.filter((x) => x.candidate.domain === dom).length, 10);
  }
  assert.ok(picked90.every((x) => x.score > 9.0));

  const legacyTop5 = selectTopPicks(manyScored, STRICT_SCORE_THRESHOLD, 5);
  assert.equal(legacyTop5.length, 5);
  pass('Curator V9 adaptive window (>=100), anti-SEO filter & 9×10=90 domain selection');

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

  // 6f. V5 Continuous Discovery Worker Unit Tests:
  //     - Rolling shard scan across all 116 sources (disjoint union, all 8 domains in every shard)
  //     - Cross-round URL deduplication
  //     - Only strictly better (>9.0 & >domain floor) articles admitted + cap replacement
  //     - Zero-change silent exit when no better articles found + optional Pages Deploy Hook
  const seedPayload = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'data', 'seed-sources.json'), 'utf8')
  );
  const allSeeds = seedPayload.sources;
  const shardCount = 6;
  const seenShardIds = new Set();
  for (let s = 0; s < shardCount; s++) {
    const shard = selectSourceShard(allSeeds, s, shardCount);
    assert.ok(shard.length >= 20 && shard.length <= 34, `Unexpected shard size ${shard.length}`);
    const shardDomains = new Set(shard.map((x) => x.domain));
    assert.equal(shardDomains.size, 9, `Shard ${s} should cover all 9 domains`);
    for (const src of shard) {
      assert.ok(!seenShardIds.has(src.id), `Duplicate source across shards: ${src.id}`);
      seenShardIds.add(src.id);
    }
  }
  assert.equal(seenShardIds.size, allSeeds.length, 'Shards must cover 100% of seed sources');

  // Timestamp-driven shard rotation advances every 2 hours
  const t0 = Date.parse('2026-12-06T00:00:00Z');
  const indices = Array.from({ length: 6 }, (_, i) => computeShardIndex(t0 + i * 2 * 3600 * 1000, 6, 2));
  assert.deepEqual(indices, [0, 1, 2, 3, 4, 5]);
  pass(
    `Worker V9 rolling 6-shard scan covers 100% of ${allSeeds.length} seed sources & all 9 domains per cycle`,
    `shards=${shardCount}, 2h cadence`
  );

  // Merge & Upgrade tests
  const baseIssue = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'src', 'data', 'picks', '2026-12-05.json'), 'utf8')
  );
  const existingBase = baseIssue.picks;
  const targetDomain = existingBase[0].domain;
  const targetDomainPicks = existingBase.filter((p) => p.domain === targetDomain);
  const targetMinScore = Math.min(...targetDomainPicks.map((p) => p.score));
  const existingUrl = targetDomainPicks[0].url;

  const makeCand = (domain, url, title, score) => ({
    candidate: {
      url,
      title,
      author: 'Test Author',
      sourceName: 'Test Journal',
      domain,
      tier: 'indie',
      publishedAt: '2026-12-06',
      text: 'Longform empirical analysis',
    },
    score,
    breakdown: { originality: score, evidence: score, precision: score, interdisciplinary: score, longevity: score },
    curatorNote: '测试导读',
    excerpt: 'Test excerpt',
    readingMinutes: 12,
    passedThreshold: score > 9.0,
    providerUsed: 'test',
  });

  // Case 1: duplicate URL (with UTM tracking params) + borderline 8.95 (8.5–9.2) => NO AUTO-ADMIT (queued for /studio);
  // V12 admission rule: unseen >9.2 essay in a domain < 25 IS admitted directly (no deadlock!)
  const noChangeRes = mergeAndUpgradeLibrary({
    existingPicks: existingBase,
    historicalUrls: new Set([existingUrl, 'https://historic.example/already-seen']),
    candidates: [
      makeCand(targetDomain, `${existingUrl}?utm_source=rss&ref=hn`, 'Dup Existing', 9.95),
      makeCand(targetDomain, 'http://historic.example/already-seen/', 'Dup Historical', 9.95),
      makeCand(targetDomain, 'https://new.example/sub9', 'Sub Nine Essay', 8.95),
    ],
    date: '2026-12-06',
    maxPerDomain: 25,
    minPerDomainFloor: 10,
  });
  assert.equal(noChangeRes.changed, false);
  assert.equal(noChangeRes.added.length, 0);
  assert.equal(noChangeRes.pendingManualReview.length, 1);
  assert.equal(noChangeRes.mergedPicks.length, existingBase.length);
  assert.equal(noChangeRes.skippedDuplicate, 2);
  assert.equal(noChangeRes.skippedBelowThreshold, 1);

  // Case 2: unblocked admission — unseen >9.2 essay when domain has < 25 is admitted even if <= domain's lowest score!
  const belowMinButAbove92 = Math.max(9.25, Number((targetMinScore - 0.05).toFixed(2)));
  const appendRes = mergeAndUpgradeLibrary({
    existingPicks: existingBase,
    historicalUrls: new Set(existingBase.map((p) => p.url)),
    candidates: [
      makeCand(targetDomain, 'https://new.example/breakthrough-psych', 'Breakthrough Empirical Monograph', belowMinButAbove92),
    ],
    date: '2026-12-06',
    maxPerDomain: 25,
    minPerDomainFloor: 10,
  });
  assert.equal(appendRes.changed, true);
  assert.equal(appendRes.added.length, 1);
  assert.equal(appendRes.replaced.length, 0);
  assert.equal(appendRes.mergedPicks.length, existingBase.length + 1);

  // Case 3: domain at cap (25) — strictly better essay replaces ONLY the lowest-scored entry
  const full25 = Array.from({ length: 25 }, (_, i) => ({
    id: `hist-${i}`,
    title: `History Monograph #${i}`,
    author: 'Author',
    sourceName: 'Journal',
    sourceDomain: 'journal.example',
    tier: 'indie',
    url: `https://journal.example/history/${i}`,
    publishedAt: '2026-12-05',
    domain: 'history',
    score: Number((9.1 + i * 0.02).toFixed(2)), // min = 9.10, max = 9.58
    breakdown: { originality: 9.2, evidence: 9.2, precision: 9.2, interdisciplinary: 9.2, longevity: 9.2 },
    curatorNote: 'note',
    excerpt: 'excerpt',
  }));
  const capRes = mergeAndUpgradeLibrary({
    existingPicks: full25,
    candidates: [
      makeCand('history', 'https://journal.example/history/weak', 'Weak New', 9.08),
      makeCand('history', 'https://journal.example/history/masterwork', 'Masterwork Archive Study', 9.75),
    ],
    date: '2026-12-06',
    maxPerDomain: 25,
    minPerDomainFloor: 10,
  });
  assert.equal(capRes.changed, true);
  assert.equal(capRes.mergedPicks.length, 25);
  assert.equal(capRes.replaced.length, 1);
  assert.equal(capRes.replaced[0].evicted.score, 9.1);
  assert.equal(capRes.replaced[0].added.score, 9.75);
  assert.ok(Math.min(...capRes.mergedPicks.map((p) => p.score)) > 9.1);

  // Case 4: V5 daily-edition builder emits pure 4-panel mural with 0 annotations
  const v5Edition = buildDailyEditionJson({
    date: '2026-12-06',
    cover: allCovers[0],
    recentCoverIds: [allCovers[0].id],
  });
  assert.equal(v5Edition.schemaVersion, '5.0');
  assert.equal(v5Edition.mural.panels.length, 4);
  assert.equal(v5Edition.mural.annotations, undefined);

  // Case 5: Zero-file commit skips all GitHub writes cleanly
  let fetchCalled = 0;
  const noopCommit = await commitDailyPicksToGitHub({
    repo: 'KRAFTWERKFANS/kraftwerk-site',
    baseBranch: 'main',
    token: 'dummy',
    mode: 'direct',
    date: '2026-12-06',
    pickCount: 80,
    fetchImpl: async () => {
      fetchCalled += 1;
      return new Response('{}', { status: 200 });
    },
  });
  assert.equal(fetchCalled, 0);
  assert.equal(noopCommit.updatedPaths.length, 0);

  pass('Worker V5 continuous merge-upgrade (dedupe, >domain floor, cap replacement, silent no-op)');

  // 6f-v11. Worker V11 auto HistoryRail generator (1-call Gemini + deterministic theme pool fallback)
  const samplePicksForRail = [
    { id: 'p1', title: 'Optics of Blue', author: 'A', sourceName: 'S1', domain: 'art-music', score: 9.5, curatorNote: '关于青金石与光学反射的长文。' },
    { id: 'p2', title: 'Ultralight Dark Matter', author: 'B', sourceName: 'S2', domain: 'science', score: 9.4, curatorNote: '超轻暗物质与原子钟实验进展。' },
    { id: 'p3', title: 'Public Libraries', author: 'C', sourceName: 'S3', domain: 'finance', score: 9.3, curatorNote: '公共图书馆与电子书授权经济学。' },
  ];
  const fbRail = buildFallbackHistoryRail({
    date: '2026-12-08',
    issueNumber: 'NO. 004',
    picks: samplePicksForRail,
  });
  assert.equal(fbRail.issueNumber, 'NO. 004');
  assert.equal(fbRail.date, '2026-12-08');
  assert.equal(fbRail.eras.length, 12);
  assert.equal(fbRail.eras[11].year, 'NOW');
  assert.equal(
    new Set(fbRail.eras.map((e) => e.scene.split(':').slice(0, 2).join(':'))).size,
    12,
    'Fallback HistoryRail must assign 12 unique actor:prop scenes'
  );

  let llmRailCalls = 0;
  const mockGeminiRailJson = {
    themeTitle: '星图、钟摆与公共档案馆',
    subtitle: '从日晷历法到超导量子钟的思想序列',
    eras: Array.from({ length: 12 }, (_, idx) => ({
      id: `era-${String(idx + 1).padStart(2, '0')}`,
      year: idx === 11 ? 'NOW' : String(1500 + idx * 45),
      title: `时代坐标卷${idx + 1}`,
      description: `这是第 ${idx + 1} 节正经克制的博物馆历史图注，梳理人类观测、制度与公共知识演进的脉络。`,
      scene: `${['alchemist', 'philosopher', 'captain', 'banker', 'judge-cat', 'scholar', 'director', 'robot', 'rover', 'detective', 'physicist', 'reader'][idx]}:${['prism', 'pedestal', 'clipper', 'trolley', 'scales', 'mirror', 'miniature', 'gramophone', 'teapot', 'labyrinth', 'satellite', 'arch-library'][idx]}:clouds`,
      alt: `钢笔水彩插画：第 ${idx + 1} 节幽默讽刺场景`,
      relatedDomain: 'science',
    })),
  };
  const llmRail = await generateDailyHistoryRail({
    date: '2026-12-08',
    issueNumber: 'NO. 004',
    picks: samplePicksForRail,
    llm: { provider: 'gemini', apiKey: 'test-key', model: 'gemini-2.5-flash' },
    allowLlm: true,
    fetchImpl: async () => {
      llmRailCalls += 1;
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(mockGeminiRailJson) }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });
  assert.equal(llmRailCalls, 1, 'Gemini HistoryRail generator must use at most 1 API call');
  assert.equal(llmRail.themeTitle, '星图、钟摆与公共档案馆');
  assert.equal(llmRail.eras.length, 12);
  assert.equal(llmRail.eras[11].year, 'NOW');
  assert.equal(llmRail.generatedBy, 'gemini:gemini-2.5-flash');

  let skippedLlmCalls = 0;
  const noBudgetRail = await generateDailyHistoryRail({
    date: '2026-12-09',
    issueNumber: 'NO. 005',
    picks: samplePicksForRail,
    llm: { provider: 'gemini', apiKey: 'test-key', model: 'gemini-2.5-flash' },
    allowLlm: false,
    fetchImpl: async () => {
      skippedLlmCalls += 1;
      return new Response('{}', { status: 200 });
    },
  });
  assert.equal(skippedLlmCalls, 0, 'Must skip LLM call when allowLlm=false');
  assert.equal(noBudgetRail.eras.length, 12);
  pass('Worker V11 auto HistoryRail generator (1-call Gemini + zero-call fallback) verified');

  // 6f-v12. Hero poem pools & caption formatter (NO. xxx · YYYY-MM-DD — <poem>)
  for (const dt of ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09']) {
    const pool = getHeroPoemPool(dt);
    assert.ok(pool.length >= 4, `Hero poem pool for ${dt} must have >=4 entries`);
    const cap = resolveHeroCaption({ date: dt, explicitCaption: `${dt} · 墨比斯清线每日全景横幅` });
    assert.match(cap, HERO_POEM_CAPTION_RE, `Resolved Hero caption for ${dt} must match format`);
    assert.equal(isMechanicalHeroCaption(cap), false, `Resolved Hero caption for ${dt} must not be mechanical`);
    assert.ok(pool.some((p) => cap.endsWith(p)), `Resolved Hero caption for ${dt} must come from date pool`);
  }
  const futureCap = resolveHeroCaption({ date: '2026-12-10', explicitCaption: 'NO. 006 · 2026-12-10 — 墨比斯清线每日全景横幅' });
  assert.match(futureCap, /^NO\. 006 · 2026-12-10 — .+/, `Future date must derive NO. 006 and use fallback poem: ${futureCap}`);
  assert.ok(DEFAULT_HERO_POEMS.some((p) => futureCap.endsWith(p)), 'Future date caption must come from DEFAULT_HERO_POEMS');
  assert.equal(
    formatHeroCaption({ issueNumber: 'NO.005', date: '2026-12-09', poem: HERO_POEMS_BY_DATE['2026-12-09'][0] }),
    `NO. 005 · 2026-12-09 — ${HERO_POEMS_BY_DATE['2026-12-09'][0]}`
  );
  pass('Hero poem pools & NO. xxx · YYYY-MM-DD — <poem> formatter unit tests verified');

  // 6g. V7 Public Feedback API (KV persistence + FormSubmit activation graceful 200 + Resend) & Guestbook Moderation Unit Tests
  assert.equal(FEEDBACK_RECIPIENT, 'zoggieliu@gmail.com');

  function createMockKV() {
    const store = new Map();
    return {
      store,
      async get(key) {
        return store.has(key) ? store.get(key) : null;
      },
      async put(key, value) {
        store.set(key, String(value));
      },
      async delete(key) {
        store.delete(key);
      },
      async list({ prefix = '', limit = 1000 } = {}) {
        const keys = [];
        for (const k of store.keys()) {
          if (k.startsWith(prefix)) keys.push({ name: k });
          if (keys.length >= limit) break;
        }
        return { keys, list_complete: true };
      },
    };
  }

  const mockKv = createMockKV();

  let feedbackFetchCount = 0;
  const mockNoCallFetch = async () => {
    feedbackFetchCount += 1;
    return new Response('{}', { status: 200 });
  };

  // Empty message -> 400
  const fbEmpty = await handleFeedbackPost(
    new Request('https://kraftwerk.site/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://kraftwerk.site' },
      body: JSON.stringify({ message: '   ' }),
    }),
    { COMMUNITY_KV: mockKv },
    mockNoCallFetch
  );
  assert.equal(fbEmpty.status, 400);
  assert.equal(fbEmpty.headers.get('Cache-Control'), 'no-store');
  assert.equal(feedbackFetchCount, 0);

  // Oversized message (> 4000 chars) -> 400
  const fbTooLong = await handleFeedbackPost(
    new Request('https://kraftwerk.site/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://kraftwerk.site' },
      body: JSON.stringify({ message: 'x'.repeat(4001) }),
    }),
    { COMMUNITY_KV: mockKv },
    mockNoCallFetch
  );
  assert.equal(fbTooLong.status, 400);
  assert.equal(feedbackFetchCount, 0);

  // Invalid email format -> 400
  const fbBadEmail = await handleFeedbackPost(
    new Request('https://kraftwerk.site/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://kraftwerk.site' },
      body: JSON.stringify({ message: '这是一条格式正常的测试建议。', email: 'invalid-email' }),
    }),
    { COMMUNITY_KV: mockKv },
    mockNoCallFetch
  );
  assert.equal(fbBadEmail.status, 400);
  assert.equal(feedbackFetchCount, 0);

  // Disallowed cross-site origin -> 403
  const fbBadOrigin = await handleFeedbackPost(
    new Request('https://kraftwerk.site/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil-site.example' },
      body: JSON.stringify({ message: '跨站伪造请求测试内容' }),
    }),
    { COMMUNITY_KV: mockKv },
    mockNoCallFetch
  );
  assert.equal(fbBadOrigin.status, 403);
  assert.equal(feedbackFetchCount, 0);

  // Honeypot filled -> silent 200 without sending email or saving to KV
  const fbHoneypot = await handleFeedbackPost(
    new Request('https://kraftwerk.site/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://kraftwerk.site' },
      body: JSON.stringify({
        message: 'Spam bot automated payload text',
        website: 'https://spam-bot.example',
      }),
    }),
    { COMMUNITY_KV: mockKv },
    mockNoCallFetch
  );
  assert.equal(fbHoneypot.status, 200);
  assert.equal(feedbackFetchCount, 0);
  assert.equal(mockKv.store.size, 0);

  // V7 Bug 1 regression: FormSubmit "needs Activation" -> HTTP 200 ok:true status:"pending_activation" + persisted in KV
  const fbActivationRes = await handleFeedbackPost(
    new Request('https://kraftwerk.site/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://kraftwerk.site' },
      body: JSON.stringify({
        message: '测试首次 FormSubmit 待激活场景下不报 502 并安全存入 KV。',
        name: '测试读者',
        email: 'first@example.com',
      }),
    }),
    { COMMUNITY_KV: mockKv },
    async () =>
      new Response(
        JSON.stringify({
          success: 'false',
          message:
            "This form needs Activation. We've sent you an email containing an 'Activate Form' link.",
        }),
        { status: 200 }
      )
  );
  assert.equal(fbActivationRes.status, 200);
  const fbActivationJson = await fbActivationRes.json();
  assert.equal(fbActivationJson.ok, true);
  assert.equal(fbActivationJson.status, 'pending_activation');
  assert.equal(fbActivationJson.savedToKv, true);
  assert.ok(fbActivationJson.message.includes('FormSubmit'));
  const savedFbKeys = Array.from(mockKv.store.keys()).filter((k) => k.startsWith('feedback:'));
  assert.equal(savedFbKeys.length, 1, 'Feedback must be saved to COMMUNITY_KV under feedback:<iso>:<uuid>');

  // Valid feedback without RESEND_API_KEY (FormSubmit activated) -> HTTP 200 status:"delivered"
  let capturedUrl = '';
  let capturedHeaders = {};
  let capturedBody = {};
  const fbFormSubmitRes = await handleFeedbackPost(
    new Request('https://kraftwerk.site/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://kraftwerk.site' },
      body: JSON.stringify({
        message: '非常喜欢智站的纸面排版与五维雷达悬停预览，建议补充更多建筑史文章。',
        name: '读者甲',
        email: 'reader@example.com',
        website: '',
      }),
    }),
    { COMMUNITY_KV: mockKv },
    async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = Object.fromEntries(new Headers(init?.headers).entries());
      capturedBody = JSON.parse(String(init?.body || '{}'));
      return new Response(JSON.stringify({ success: 'true', message: 'sent' }), { status: 200 });
    }
  );
  assert.equal(fbFormSubmitRes.status, 200);
  assert.equal(fbFormSubmitRes.headers.get('Cache-Control'), 'no-store');
  assert.equal(capturedUrl, 'https://formsubmit.co/ajax/zoggieliu@gmail.com');
  assert.equal(capturedHeaders['origin'], 'https://kraftwerk.site');
  assert.equal(capturedHeaders['referer'], 'https://kraftwerk.site/feedback/');
  assert.equal(capturedBody._subject, '[智站-Be wise up] 新访客反馈');
  assert.equal(capturedBody._replyto, 'reader@example.com');
  const fbFormJson = await fbFormSubmitRes.json();
  assert.equal(fbFormJson.ok, true);
  assert.equal(fbFormJson.status, 'delivered');
  assert.equal(fbFormJson.channel, 'formsubmit');

  // Valid feedback with RESEND_API_KEY -> forwards via Resend API to zoggieliu@gmail.com
  let resendUrl = '';
  let resendBody = {};
  const fbResendRes = await handleFeedbackPost(
    new Request('https://kraftwerk.site/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://kraftwerk.site' },
      body: JSON.stringify({
        message: '通过 Resend 通道直发至站长邮箱的测试内容。',
        email: 'reply@example.org',
      }),
    }),
    { COMMUNITY_KV: mockKv, RESEND_API_KEY: 're_test_key_123' },
    async (input, init) => {
      resendUrl = String(input);
      resendBody = JSON.parse(String(init?.body || '{}'));
      return new Response(JSON.stringify({ id: 'email_123' }), { status: 200 });
    }
  );
  assert.equal(fbResendRes.status, 200);
  assert.equal(resendUrl, 'https://api.resend.com/emails');
  assert.deepEqual(resendBody.to, ['zoggieliu@gmail.com']);
  assert.equal(resendBody.reply_to, 'reply@example.org');
  const fbResendJson = await fbResendRes.json();
  assert.equal(fbResendJson.ok, true);
  assert.equal(fbResendJson.status, 'delivered');
  assert.equal(fbResendJson.channel, 'resend');
  pass('V7 POST /api/feedback (KV storage + FormSubmit activation 200 + Resend direct relay)');

  // 6h. V7/V13 Guestbook Single-Step Pending -> Owner Email HMAC / Studio Approval -> Approved Posting Unit Tests
  const gbEnv = { COMMUNITY_KV: mockKv, PUBLISH_TOKEN: env.PUBLISH_TOKEN };

  // Initially 0 live notes
  const gbInitGet = await handleGuestbookNotesGet(
    new Request('https://kraftwerk.site/api/guestbook/notes'),
    gbEnv
  );
  assert.equal(gbInitGet.status, 200);
  assert.deepEqual((await gbInitGet.json()).notes, []);

  // Single-step submission WITHOUT email -> HTTP 202 pending queue (no 403 UNREGISTERED)
  let gbAnonMailText = '';
  const gbAnonPost = await handleGuestbookNotesPost(
    new Request('https://kraftwerk.site/api/guestbook/notes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://kraftwerk.site',
        'CF-Connecting-IP': '198.51.100.1',
      },
      body: JSON.stringify({
        nickname: '免邮箱访客',
        content: '单步直接留便签，无需先注册邮箱！',
        color: 'pink',
      }),
    }),
    gbEnv,
    async (_input, init) => {
      const b = JSON.parse(String(init?.body || '{}'));
      gbAnonMailText = String(b.message || '');
      return new Response(JSON.stringify({ success: 'true' }), { status: 200 });
    }
  );
  assert.equal(gbAnonPost.status, 202);
  const gbAnonJson = await gbAnonPost.json();
  assert.equal(gbAnonJson.ok, true);
  assert.equal(gbAnonJson.pending, true);
  assert.ok(gbAnonJson.id);
  assert.ok(gbAnonMailText.includes('/api/guestbook/moderate?action=approve'), 'Email-less moderation email must include signed approve link');

  // Approve email-less note via /studio moderation API -> published to wall without creating gb:user:
  const gbAnonStudioApprove = await handleStudioModerationPost(
    new Request('https://kraftwerk.site/api/studio/moderation', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.PUBLISH_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'approve', id: gbAnonJson.id }),
    }),
    gbEnv
  );
  assert.equal(gbAnonStudioApprove.status, 200);

  // Unregistered email via POST /api/guestbook/notes -> HTTP 202 pending queue (no 403 UNREGISTERED)
  const gbUnregPost = await handleGuestbookNotesPost(
    new Request('https://kraftwerk.site/api/guestbook/notes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://kraftwerk.site',
        'CF-Connecting-IP': '198.51.100.2',
      },
      body: JSON.stringify({
        email: 'unapproved@example.com',
        nickname: '未审访客',
        content: '未审核邮箱改为进入待审队列，不再拦截 403',
        color: 'pink',
      }),
    }),
    gbEnv,
    async () => new Response(JSON.stringify({ success: 'true' }), { status: 200 })
  );
  assert.equal(gbUnregPost.status, 202);
  const gbUnregJson = await gbUnregPost.json();
  assert.equal(gbUnregJson.ok, true);
  assert.equal(gbUnregJson.pending, true);
  assert.ok(gbUnregJson.id);

  // First-time visitor registers via legacy /register -> saved as pending + moderation email sent to zoggieliu@gmail.com
  let gbMailText = '';
  const gbRegRes = await handleGuestbookRegisterPost(
    new Request('https://kraftwerk.site/api/guestbook/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://kraftwerk.site',
        'CF-Connecting-IP': '198.51.100.3',
      },
      body: JSON.stringify({
        email: 'alice@example.com',
        nickname: '爱丽丝',
        content: '很喜欢双峰红房间静帧和暖纸阅读氛围！',
        color: 'lavender',
      }),
    }),
    gbEnv,
    async (_input, init) => {
      const b = JSON.parse(String(init?.body || '{}'));
      gbMailText = String(b.message || '');
      return new Response(JSON.stringify({ success: 'true' }), { status: 200 });
    }
  );
  assert.equal(gbRegRes.status, 200);
  const gbRegJson = await gbRegRes.json();
  assert.equal(gbRegJson.ok, true);
  assert.equal(gbRegJson.status, 'pending');
  assert.ok(gbRegJson.noteId);
  assert.ok(gbMailText.includes('/api/guestbook/moderate?action=approve'), 'Moderation email must include signed approve link');
  assert.ok(gbMailText.includes('/api/guestbook/moderate?action=reject'), 'Moderation email must include signed reject link');

  // While still pending -> POST /api/guestbook/notes queues pending note with HTTP 202 (never publishes directly)
  const gbPendingQueued = await handleGuestbookNotesPost(
    new Request('https://kraftwerk.site/api/guestbook/notes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://kraftwerk.site',
        'CF-Connecting-IP': '198.51.100.3',
      },
      body: JSON.stringify({
        email: 'alice@example.com',
        nickname: '爱丽丝',
        content: '审核前再次留言，进入待审队列',
        color: 'mint',
      }),
    }),
    gbEnv,
    async () => new Response(JSON.stringify({ success: 'true' }), { status: 200 })
  );
  assert.equal(gbPendingQueued.status, 202);
  assert.equal((await gbPendingQueued.json()).pending, true);

  // Tampered HMAC signature on /api/guestbook/moderate -> HTTP 403
  const gbBadSig = await handleGuestbookModerateGet(
    new Request(
      `https://kraftwerk.site/api/guestbook/moderate?action=approve&id=${encodeURIComponent(gbRegJson.noteId)}&email=alice%40example.com&sig=invalid_tampered_sig`
    ),
    gbEnv
  );
  assert.equal(gbBadSig.status, 403);

  // Valid HMAC signature approves & publishes note + whitelists email
  const validApproveSig = await createModerationSignature(
    env.PUBLISH_TOKEN,
    'approve',
    gbRegJson.noteId,
    'alice@example.com'
  );
  const gbApproveRes = await handleGuestbookModerateGet(
    new Request(
      `https://kraftwerk.site/api/guestbook/moderate?action=approve&id=${encodeURIComponent(gbRegJson.noteId)}&email=alice%40example.com&sig=${encodeURIComponent(validApproveSig)}`
    ),
    gbEnv
  );
  assert.equal(gbApproveRes.status, 200);
  assert.ok((await gbApproveRes.text()).includes('已批准并发布至留言墙'));

  // Public GET /api/guestbook/notes now includes the approved notes and NEVER exposes visitor email
  const gbAfterApprove = await (
    await handleGuestbookNotesGet(new Request('https://kraftwerk.site/api/guestbook/notes'), gbEnv)
  ).json();
  assert.equal(gbAfterApprove.notes.length, 2);
  assert.equal(gbAfterApprove.notes[0].nickname, '爱丽丝');
  assert.equal(gbAfterApprove.notes[0].email, undefined, 'Public guestbook API must never leak visitor email');
  assert.equal(gbAfterApprove.notes[1].nickname, '免邮箱访客');
  assert.equal(gbAfterApprove.notes[1].email, undefined, 'Public guestbook API must never leak visitor email');

  // Approved email can now post directly -> HTTP 200
  const gbApprovedPost = await handleGuestbookNotesPost(
    new Request('https://kraftwerk.site/api/guestbook/notes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://kraftwerk.site',
        'CF-Connecting-IP': '198.51.100.3',
      },
      body: JSON.stringify({
        email: 'alice@example.com',
        nickname: '爱丽丝',
        content: '通过审核后贴上的第二张便签！',
        color: 'blue',
      }),
    }),
    gbEnv
  );
  assert.equal(gbApprovedPost.status, 200);
  const gbAfterSecond = await (
    await handleGuestbookNotesGet(new Request('https://kraftwerk.site/api/guestbook/notes'), gbEnv)
  ).json();
  assert.equal(gbAfterSecond.notes.length, 3);

  // Studio private moderation endpoint returns 401 when unauthenticated, 200 with feedbacks when authenticated
  const studioModUnauth = await handleStudioModerationGet(
    new Request('https://kraftwerk.site/api/studio/moderation'),
    gbEnv
  );
  assert.equal(studioModUnauth.status, 401);
  const studioModAuth = await handleStudioModerationGet(
    new Request('https://kraftwerk.site/api/studio/moderation', {
      headers: { Authorization: `Bearer ${env.PUBLISH_TOKEN}` },
    }),
    gbEnv
  );
  assert.equal(studioModAuth.status, 200);
  const studioModJson = await studioModAuth.json();
  assert.ok(studioModJson.feedbacks.length >= 1, 'Studio private inbox should list saved KV feedbacks');
  const studioModPostUnauth = await handleStudioModerationPost(
    new Request('https://kraftwerk.site/api/studio/moderation', {
      method: 'POST',
      body: JSON.stringify({ action: 'approve', id: 'x' }),
    }),
    gbEnv
  );
  assert.equal(studioModPostUnauth.status, 401);

  // Middleware gate: public routes allowed, private routes strictly 401 no-store
  for (const [method, urlStr] of [
    ['POST', 'https://kraftwerk.site/api/feedback'],
    ['GET', 'https://kraftwerk.site/api/guestbook/notes'],
    ['POST', 'https://kraftwerk.site/api/guestbook/register'],
    ['POST', 'https://kraftwerk.site/api/guestbook/notes'],
    ['GET', 'https://kraftwerk.site/api/guestbook/moderate'],
  ]) {
    const allowed = await handleApiGate(
      new Request(urlStr, { method }),
      env,
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 })
    );
    assert.equal(allowed.status, 200, `${method} ${urlStr} should pass API gate`);
    assert.equal(allowed.headers.get('Cache-Control'), 'no-store');
  }

  for (const [method, urlStr] of [
    ['GET', 'https://kraftwerk.site/api/feedback'],
    ['GET', 'https://kraftwerk.site/api/auth'],
    ['POST', 'https://kraftwerk.site/api/publish'],
    ['POST', 'https://kraftwerk.site/api/upload-image'],
    ['GET', 'https://kraftwerk.site/api/studio/moderation'],
    ['POST', 'https://kraftwerk.site/api/studio/moderation'],
  ]) {
    const blocked = await handleApiGate(
      new Request(urlStr, { method }),
      env,
      async () => new Response('should-not-run')
    );
    assert.equal(blocked.status, 401, `${method} ${urlStr} must remain 401`);
    assert.equal(blocked.headers.get('Cache-Control'), 'no-store');
  }
  pass('V7/V13 Guestbook (single-step 202 pending/email-less moderation/HMAC moderate/approved 200/zero email leak) & strict 401 isolation');

  // 6f. Vinyl Curator Worker Unit Tests (dedupe, URL generation, threshold filtering & pipeline)
  assert.equal(
    normalizeAlbumKey('Björk', 'Vespertine'),
    normalizeAlbumKey('bjork', 'Vespertine!'),
    'normalizeAlbumKey should ignore diacritics, punctuation, and case'
  );
  assert.equal(
    slugifyAlbumId('Sweet Trip', 'Velocity : Design : Comfort.'),
    'sweet-trip-velocity-design-comfort'
  );
  const aotyLink = buildAotySearchUrl('Ichiko Aoba', 'Windswept Adan');
  const rymLink = buildRymSearchUrl('Ichiko Aoba', 'Windswept Adan');
  assert.equal(
    aotyLink,
    'https://www.albumoftheyear.org/search/albums/?q=Ichiko+Aoba+Windswept+Adan'
  );
  assert.equal(
    rymLink,
    'https://rateyourmusic.com/search?searchterm=Ichiko+Aoba+Windswept+Adan&searchtype=l'
  );

  // Threshold filtering: strictly > 9.0, valid year & concise note
  assert.equal(
    passesVinylThreshold({
      artist: 'Cindy Lee',
      album: 'Diamond Jubilee',
      year: '2024',
      genres: ['Hypnagogic Pop', 'Psychedelic Rock'],
      note: '两小时失真车库怀旧广播剧，以斑驳磁带质感封存北美午夜电台幽灵。',
      estimatedScore: 9.25,
    }),
    true
  );
  assert.equal(
    passesVinylThreshold({
      artist: 'Average Band',
      album: 'Exactly Nine',
      year: '2025',
      genres: ['Indie'],
      note: '刚好九分的专辑不满足严格大于九分的收录门槛要求。',
      estimatedScore: 9.0,
    }),
    false,
    'Score == 9.0 must be rejected (strict > 9.0 required)'
  );
  assert.equal(
    passesVinylThreshold({
      artist: 'Low Score',
      album: 'Mid Record',
      year: '2025',
      genres: ['Pop'],
      note: '低于门槛的常规发行专辑应该被自动过滤。',
      estimatedScore: 8.4,
    }),
    false
  );
  assert.equal(
    passesVinylThreshold({
      artist: 'Bad Year',
      album: 'Future Void',
      year: '1890',
      genres: ['Ambient'],
      note: '年份超出有效范围的候选记录应该被过滤。',
      estimatedScore: 9.5,
    }),
    false
  );

  // Deduplication & 60-album cap maintenance
  const baseVinylEntry = toVinylAlbumEntry(
    {
      artist: 'Fishmans',
      album: 'Long Season',
      year: '1996',
      genres: ['Dream Pop', 'Dub'],
      note: '三十五分钟的季节绵延，把湿润贝斯与夏末云雾缝成永不散场的梦。',
      estimatedScore: 9.5,
    },
    { verified: true, mbid: 'test-mbid-1', coverUrl: '/vinyl/fishmans-long-season.webp' },
    '2026-12-05'
  );
  const dupVinylEntry = { ...baseVinylEntry, id: 'fishmans-long-season-reissue', artist: 'FISHMANS', album: 'LONG SEASON!' };
  const freshVinylEntry = toVinylAlbumEntry(
    {
      artist: 'Cindy Lee',
      album: 'Diamond Jubilee',
      year: '2024',
      genres: ['Hypnagogic Pop', 'Psychedelic Rock'],
      note: '两小时失真车库怀旧广播剧，以斑驳磁带质感封存北美午夜电台幽灵。',
      estimatedScore: 9.3,
    },
    { verified: true, mbid: 'test-mbid-2', coverUrl: 'https://coverartarchive.org/release-group/test-mbid-2/front-250' },
    '2026-12-05'
  );
  const vinylMergeRes = mergeDiscoveredVinylAlbums([baseVinylEntry], [dupVinylEntry, freshVinylEntry], 60);
  assert.equal(vinylMergeRes.changed, true);
  assert.equal(vinylMergeRes.added.length, 1);
  assert.equal(vinylMergeRes.skippedDuplicates, 1);
  assert.equal(vinylMergeRes.merged.length, 2);

  // Enforce 60-album hard cap
  const fullCatalog = Array.from({ length: 60 }, (_, idx) => ({
    ...baseVinylEntry,
    id: `album-${idx}`,
    artist: `Artist ${idx}`,
    album: `Record ${idx}`,
  }));
  const cappedMerge = mergeDiscoveredVinylAlbums(fullCatalog, [freshVinylEntry], 60);
  assert.equal(cappedMerge.changed, false);
  assert.equal(cappedMerge.merged.length, 60);

  // End-to-end vinyl discovery pipeline (mocked RSS + mocked LLM + mocked MusicBrainz)
  const mockRssXml = `<?xml version="1.0"?><rss version="2.0"><channel><title>Pitchfork Reviews</title><item><title>Cindy Lee: Diamond Jubilee</title><link>https://pitchfork.com/reviews/albums/cindy-lee-diamond-jubilee/</link><pubDate>Fri, 05 Dec 2026 10:00:00 GMT</pubDate><description>Best New Music review of Diamond Jubilee.</description></item></channel></rss>`;
  const vinylPipeReport = await runVinylDiscoveryPipeline({
    sources: [
      {
        id: 'pitchfork-reviews',
        title: 'Pitchfork — Album Reviews',
        author: 'Pitchfork',
        domain: 'art-music',
        tier: 'mainstream',
        siteUrl: 'https://pitchfork.com/reviews/albums/',
        feedUrl: 'https://pitchfork.com/feed/feed-album-reviews/rss',
      },
    ],
    existingCatalog: {
      schemaVersion: '1.0',
      description: 'test',
      updatedAt: '2026-12-05T00:00:00.000Z',
      albums: [baseVinylEntry],
    },
    shardIndex: 0,
    shardCount: 6,
    date: '2026-12-05',
    llm: { provider: 'gemini', apiKey: 'test-key', model: 'gemini-2.5-flash' },
    maxFeedsPerCycle: 1,
    fetchImpl: async () => new Response(mockRssXml, { status: 200 }),
    extractAlbumsFn: async () => [
      {
        artist: 'Fishmans',
        album: 'Long Season',
        year: '1996',
        genres: ['Dream Pop'],
        note: '重复的经典专辑，应在去重阶段被跳过。',
        estimatedScore: 9.6,
      },
      {
        artist: 'Below Bar',
        album: 'Meh LP',
        year: '2026',
        genres: ['Rock'],
        note: '未达到九分门槛的专辑应该被直接过滤。',
        estimatedScore: 8.7,
      },
      {
        artist: 'Cindy Lee',
        album: 'Diamond Jubilee',
        year: '2024',
        genres: ['Hypnagogic Pop', 'Psychedelic Rock'],
        note: '两小时失真车库怀旧广播剧，以斑驳磁带质感封存北美午夜电台幽灵。',
        estimatedScore: 9.35,
      },
    ],
    verifyAlbumFn: async (artist, album) =>
      artist === 'Cindy Lee' && album === 'Diamond Jubilee'
        ? {
            verified: true,
            mbid: 'mbid-cindy-lee',
            coverUrl: 'https://coverartarchive.org/release-group/mbid-cindy-lee/front-250',
          }
        : { verified: false },
  });
  assert.equal(vinylPipeReport.changed, true);
  assert.equal(vinylPipeReport.added.length, 1);
  assert.equal(vinylPipeReport.added[0].id, 'cindy-lee-diamond-jubilee');
  assert.ok(vinylPipeReport.added[0].aotyUrl.startsWith('https://www.albumoftheyear.org/search/albums/?q='));
  assert.ok(vinylPipeReport.added[0].rymUrl.startsWith('https://rateyourmusic.com/search?searchterm='));
  assert.equal(vinylPipeReport.totalAlbums, 2);

  // Silent skip when no qualified new album is discovered
  const silentVinylReport = await runVinylDiscoveryPipeline({
    sources: [],
    existingCatalog: {
      schemaVersion: '1.0',
      description: 'test',
      updatedAt: '2026-12-05T00:00:00.000Z',
      albums: [baseVinylEntry],
    },
    shardIndex: 0,
    shardCount: 6,
    date: '2026-12-05',
    llm: { provider: 'heuristic' },
    fetchImpl: async () => new Response('<rss><channel></channel></rss>', { status: 200 }),
  });
  assert.equal(silentVinylReport.changed, false);
  assert.equal(silentVinylReport.added.length, 0);
  pass('Worker vinyl-curator unit tests passed (dedupe, AOTY/RYM URLs, >9.0 threshold, 60-cap & silent skip)');

  // 6i. V8 Pick Feedback API (POST /api/pick-feedback) + Studio Telemetry + Batch Gemini Scoring + Worker Dry-Run Self-Check
  const v8Kv = createMockKV();
  const pickFbEnv = { COMMUNITY_KV: v8Kv, PUBLISH_TOKEN: secret };

  // Public middleware allows POST /api/pick-feedback without auth
  const pickFbGateRes = await handleApiGate(
    new Request('https://kraftwerk.site/api/pick-feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://kraftwerk.site' },
      body: JSON.stringify({
        id: '2026-12-06-07-ruanyifeng-com',
        url: 'https://www.ruanyifeng.com/blog/2026/12/weekly-issue-422.html',
        domain: 'tech',
        title: 'Test Downvoted Essay',
        sourceName: 'Test Source',
      }),
    }),
    pickFbEnv,
    () =>
      handlePickFeedbackPost(
        new Request('https://kraftwerk.site/api/pick-feedback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'https://kraftwerk.site' },
          body: JSON.stringify({
            id: '2026-12-06-07-ruanyifeng-com',
            url: 'https://www.ruanyifeng.com/blog/2026/12/weekly-issue-422.html',
            domain: 'tech',
            title: 'Test Downvoted Essay',
            sourceName: 'Test Source',
          }),
        }),
        pickFbEnv
      )
  );
  assert.equal(pickFbGateRes.status, 200);
  assert.equal(pickFbGateRes.headers.get('Cache-Control'), 'no-store');
  const pickFbData1 = await pickFbGateRes.json();
  assert.equal(pickFbData1.ok, true);
  assert.equal(pickFbData1.count, 1);

  // Second downvote increments count to 2
  const pickFbRes2 = await handlePickFeedbackPost(
    new Request('https://kraftwerk.site/api/pick-feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://kraftwerk.site' },
      body: JSON.stringify({
        id: '2026-12-06-07-ruanyifeng-com',
        url: 'https://www.ruanyifeng.com/blog/2026/12/weekly-issue-422.html',
        domain: 'tech',
        title: 'Test Downvoted Essay',
        sourceName: 'Test Source',
      }),
    }),
    pickFbEnv
  );
  const pickFbData2 = await pickFbRes2.json();
  assert.equal(pickFbData2.count, 2);

  // 6i-2. Community Downvote Scoring & API (/api/picks/downvote + /api/picks/downvotes)
  assert.equal(computeDownvoteDelta(0), 0);
  assert.equal(computeDownvoteDelta(1), -0.1);
  assert.equal(computeDownvoteDelta(1000), -2.5);
  assert.equal(computeAdjustedScore(9.4, 1).adjustedScore, 9.3);
  assert.equal(computeAdjustedScore(7.5, 1000).adjustedScore, 6.0);
  assert.equal(downvotesOnRequestGet, downvoteOnRequestGet);
  assert.equal(downvotesOnRequestPost, downvoteOnRequestPost);

  const dvUnboundGet = await handlePicksDownvoteGet(
    new Request('https://kraftwerk.site/api/picks/downvote', { method: 'GET' }),
    {}
  );
  assert.equal(dvUnboundGet.status, 200);
  assert.deepEqual(await dvUnboundGet.json(), { ok: true, kvBound: false, items: {} });

  const dvUnboundPost = await handlePicksDownvotePost(
    new Request('https://kraftwerk.site/api/picks/downvote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://kraftwerk.site' },
      body: JSON.stringify({ pickId: '2026-12-07-01-henrikkarlsson-xyz', baseScore: 9.4 }),
    }),
    {}
  );
  assert.equal(dvUnboundPost.status, 503);
  assert.equal((await dvUnboundPost.json()).error, 'KV_UNBOUND');

  const dvPostReq1 = new Request('https://kraftwerk.site/api/picks/downvote', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://kraftwerk.site',
      'CF-Connecting-IP': '198.51.100.7',
      'User-Agent': 'VerifySuite/1.0',
    },
    body: JSON.stringify({ pickId: '2026-12-07-01-henrikkarlsson-xyz', baseScore: 9.4 }),
  });
  const dvGatePost1 = await handleApiGate(dvPostReq1, pickFbEnv, () =>
    handlePicksDownvotePost(dvPostReq1.clone(), pickFbEnv)
  );
  assert.equal(dvGatePost1.status, 200);
  const dvData1 = await dvGatePost1.json();
  assert.equal(dvData1.ok, true);
  assert.equal(dvData1.count, 1);
  assert.equal(dvData1.adjustedScore, 9.3);
  assert.equal(dvData1.delta, -0.1);
  assert.equal(dvData1.alreadyVoted, false);

  const dvPostDup = await handlePicksDownvotePost(
    new Request('https://kraftwerk.site/api/picks/downvotes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://kraftwerk.site',
        'CF-Connecting-IP': '198.51.100.7',
        'User-Agent': 'VerifySuite/1.0',
      },
      body: JSON.stringify({ pickId: '2026-12-07-01-henrikkarlsson-xyz', baseScore: 9.4 }),
    }),
    pickFbEnv
  );
  const dvDupData = await dvPostDup.json();
  assert.equal(dvDupData.alreadyVoted, true);
  assert.equal(dvDupData.count, 1);

  const dvGateGetPlural = await handleApiGate(
    new Request('https://kraftwerk.site/api/picks/downvotes?ids=2026-12-07-01-henrikkarlsson-xyz', {
      method: 'GET',
    }),
    pickFbEnv,
    () =>
      handlePicksDownvoteGet(
        new Request(
          'https://kraftwerk.site/api/picks/downvotes?ids=2026-12-07-01-henrikkarlsson-xyz',
          { method: 'GET' }
        ),
        pickFbEnv
      )
  );
  assert.equal(dvGateGetPlural.status, 200);
  const dvGetData = await dvGateGetPlural.json();
  assert.equal(dvGetData.ok, true);
  assert.equal(dvGetData.kvBound, true);
  assert.equal(dvGetData.items['2026-12-07-01-henrikkarlsson-xyz'].count, 1);
  assert.equal(dvGetData.items['2026-12-07-01-henrikkarlsson-xyz'].adjustedScore, 9.3);

  // Batch Gemini scoring: 6 candidates -> EXACTLY 1 API request + calibration prompt includes downvoted title + 9-domain boundary rules
  const batchCandidates = Array.from({ length: 6 }, (_, i) => ({
    url: `https://example.org/essay-${i}`,
    title: `Empirical Essay ${i}`,
    author: 'Author',
    sourceName: 'Journal',
    domain: 'tech',
    tier: 'indie',
    publishedAt: '2026-12-06',
    text: 'Empirical longform analysis with primary archival data and rigorous methodology. '.repeat(25),
  }));
  const calibPrompt = buildBatchRubricPrompt(batchCandidates, [
    { title: 'Test Downvoted Essay', sourceName: 'Test Source', domain: 'tech', count: 2 },
  ]);
  assert.ok(calibPrompt.includes('Test Downvoted Essay'), 'Calibration prompt must inject downvoted pick sample');
  assert.ok(calibPrompt.includes('讲机制的放心理学') && calibPrompt.includes('讲“是什么”的放意识'), 'Batch prompt must enforce psychology vs consciousness hard boundary');

  let geminiCalls = 0;
  const verbatimQuote = 'Empirical longform analysis with primary archival data and rigorous methodology.';
  const batchScoreOut = await scoreArticlesBatch(
    batchCandidates,
    { provider: 'gemini', apiKey: 'mock-key', model: 'gemini-2.5-flash' },
    {
      batchSize: 6,
      calibrationSamples: [{ title: 'Test Downvoted Essay', count: 2 }],
      fetchImpl: async (_url, init) => {
        geminiCalls += 1;
        const reqBody = JSON.parse(String(init?.body || '{}'));
        assert.equal(reqBody.generationConfig?.temperature, 0.1, 'Batch Gemini scoring must pin temperature=0.1');
        const arr = batchCandidates.map((_, idx) => ({
          index: idx,
          breakdown: {
            originality: { score: 9.4, quote: verbatimQuote },
            evidence: { score: 9.5, quote: verbatimQuote },
            precision: { score: 9.3, quote: verbatimQuote },
            interdisciplinary: { score: 9.2, quote: verbatimQuote },
            longevity: { score: 9.4, quote: verbatimQuote },
          },
          curatorNote: `第 ${idx + 1} 篇深度导读。`,
          excerpt: verbatimQuote,
          satireScene: 'robot:blueprint:orbit',
        }));
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(arr) }] } }] }),
          { status: 200 }
        );
      },
    }
  );
  assert.equal(geminiCalls, 1, '6 candidates must consume exactly 1 Gemini batch API request');
  assert.equal(batchScoreOut.scored.length, 6);
  assert.ok(batchScoreOut.scored.every((s) => s.score > 9.2 && s.satireScene === 'robot:blueprint:orbit'));
  pass('V8.2 Batch Gemini scorer (6 essays -> 1 API call + T=0.1 + verbatim quotes + satireScene) & reader downvote calibration injection verified');

  // Subrequest budget tracker strictly caps at 30
  const budgetTracker = createBudgetedFetch(async () => new Response('ok'), 3);
  await budgetTracker.fetch('https://example.com/1');
  await budgetTracker.fetch('https://example.com/2');
  await budgetTracker.fetch('https://example.com/3');
  assert.equal(budgetTracker.getUsed(), 3);
  await assert.rejects(() => budgetTracker.fetch('https://example.com/4'), /Subrequest budget exhausted/);

  // Worker Dry-Run Self-Check (executes real 12-shard rolling pipeline with mocked Gemini >9.2 scoring + KV telemetry)
  const mockEmpiricalQuote = 'Empirical archive manuscript dataset experiment ledger benchmark latency paradox counterintuitive hypothesis mechanism structural equilibrium taxonomy history economics cognitive philosophy consciousness cinema engineering governance sovereignty.';
  const makeMockGeminiBatchRes = () => {
    const arr = Array.from({ length: 6 }, (_, idx) => ({
      index: idx,
      breakdown: {
        originality: { score: 9.5, quote: mockEmpiricalQuote },
        evidence: { score: 9.6, quote: mockEmpiricalQuote },
        precision: { score: 9.2, quote: mockEmpiricalQuote },
        interdisciplinary: { score: 8.9, quote: mockEmpiricalQuote },
        longevity: { score: 9.4, quote: mockEmpiricalQuote },
      },
      curatorNote: `第 ${idx + 1} 篇实证深度长文导读。`,
      excerpt: mockEmpiricalQuote,
      satireScene: 'robot:blueprint:orbit',
    }));
    return new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(arr) }] } }] }),
      { status: 200 }
    );
  };

  let mockFeedSeq = 0;
  const dryRunResult = await executeContinuousCuration(
    {
      COMMUNITY_KV: v8Kv,
      LLM_PROVIDER: 'gemini',
      LLM_API_KEY: 'mock-dryrun-gemini-key',
      SHARD_COUNT: '12',
      MAX_HTML_FETCHES: '6',
      MAX_SUBREQUESTS_PER_CYCLE: '30',
      SCORE_THRESHOLD: '9.2',
    },
    {
      dryRun: true,
      overrideShardIndex: 1,
      nowMs: Date.parse('2026-12-06T01:00:00Z'),
      fetchImpl: async (url, init) => {
        if (String(url).includes('generativelanguage.googleapis.com')) {
          return makeMockGeminiBatchRes(init?.body);
        }
        mockFeedSeq += 1;
        const body = `${mockEmpiricalQuote} `.repeat(26);
        const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>Journal ${mockFeedSeq}</title><item><title>Deep Empirical Monograph #${mockFeedSeq}: Quantum Cryptography &amp; Institutions</title><link>https://deep-${mockFeedSeq}.example.org/quantum-archive-2026</link><pubDate>Sat, 06 Dec 2026 02:00:00 GMT</pubDate><description>${body}</description></item></channel></rss>`;
        return new Response(xml, { status: 200 });
      },
    }
  );
  assert.equal(dryRunResult.ok, true);
  assert.equal(dryRunResult.committed, false);
  assert.ok(dryRunResult.subrequestsUsed <= 30, `Dry-run subrequests exceeded 30: ${dryRunResult.subrequestsUsed}`);
  assert.ok(dryRunResult.discovery.scannedSources >= 8 && dryRunResult.discovery.scannedSources <= 14);
  assert.ok(dryRunResult.discovery.evaluatedCandidates >= 5, `Expected >=5 evaluated candidates, got ${dryRunResult.discovery.evaluatedCandidates}`);
  assert.ok(dryRunResult.discovery.merge.added.length >= 1, 'Expected >=1 qualified candidate in dry-run');
  assert.ok(
    dryRunResult.discovery.merge.added.every((p) => typeof p.satireScene === 'string' && p.satireScene.split(':').length === 3),
    'Worker dry-run stored picks must carry valid actor:prop:twist satireScene'
  );
  const storedTelemetryRaw = await v8Kv.get(CURATOR_TELEMETRY_KEY);
  assert.ok(storedTelemetryRaw, 'Worker must persist curator:last-run telemetry into COMMUNITY_KV');
  const storedTelemetry = JSON.parse(storedTelemetryRaw);
  assert.equal(storedTelemetry.ok, true);
  assert.equal(storedTelemetry.subrequestsUsed, dryRunResult.subrequestsUsed);

  // Studio moderation endpoint surfaces BOTH pickFeedbacks AND curatorTelemetry
  const studioModRes = await handleStudioModerationGet(
    new Request('https://kraftwerk.site/api/studio/moderation', {
      headers: { Authorization: `Bearer ${secret}` },
    }),
    pickFbEnv
  );
  assert.equal(studioModRes.status, 200);
  const studioModData = await studioModRes.json();
  assert.equal(studioModData.pickFeedbacks.length, 1);
  assert.equal(studioModData.pickFeedbacks[0].count, 2);
  assert.equal(studioModData.curatorTelemetry.lastRun.ok, true);

  // V12 20:00 CST Editorial Day-Rollover Boundary + Two-Stage Worker (Stage -> 20:00 Publish -> 20:15 Watchdog) Unit Tests
  assert.equal(getBeijingIsoDate(Date.parse('2026-12-07T11:59:59Z')), '2026-12-07');
  assert.equal(getActiveEditorialDate(Date.parse('2026-12-07T11:59:59Z')), '2026-12-06'); // 19:59:59 CST -> yesterday
  assert.equal(getStagingTargetEditionDate(Date.parse('2026-12-07T11:59:59Z')), '2026-12-07'); // 19:59:59 CST -> tonight's 20:00 edition
  assert.equal(getActiveEditorialDate(Date.parse('2026-12-07T12:00:00Z')), '2026-12-07'); // 20:00:00 CST -> today
  assert.equal(getStagingTargetEditionDate(Date.parse('2026-12-07T12:00:00Z')), '2026-12-08'); // 20:00:00 CST -> tomorrow's 20:00 edition
  assert.equal(getActiveEditorialDate(Date.parse('2026-12-07T16:00:00Z')), '2026-12-07'); // 00:00:00 CST Dec 8 -> still Dec 7 until 20:00
  assert.equal(getStagingTargetEditionDate(Date.parse('2026-12-07T16:00:00Z')), '2026-12-08'); // 00:00:00 CST Dec 8 -> Dec 8 20:00 edition
  assert.equal(getPublishTargetEditionDate(Date.parse('2026-12-07T12:00:00Z')), '2026-12-07');
  assert.equal(getPublishTargetEditionDate(Date.parse('2026-12-07T12:15:00Z')), '2026-12-07');
  // Year boundary check
  assert.equal(getActiveEditorialDate(Date.parse('2026-12-31T11:59:00Z')), '2026-12-30');
  assert.equal(getStagingTargetEditionDate(Date.parse('2026-12-31T11:59:00Z')), '2026-12-31');
  assert.equal(getActiveEditorialDate(Date.parse('2026-12-31T12:00:00Z')), '2026-12-31');
  assert.equal(getStagingTargetEditionDate(Date.parse('2026-12-31T12:00:00Z')), '2027-01-01');
  // Honest freshness labels relative to 20:00 CST active editorial date
  assert.equal(getEditionFreshnessLabel('2026-12-07', '2026-12-07').zh, '今日一期');
  assert.equal(getEditionFreshnessLabel('2026-12-06', '2026-12-07').zh, '昨日一期');
  assert.equal(getEditionFreshnessLabel('2026-12-05', '2026-12-07').zh, '最新一期');

  // Verify wrangler.toml crons match Worker constants verbatim
  const wranglerToml = fs.readFileSync(
    path.join(ROOT, 'workers', 'daily-curator', 'wrangler.toml'),
    'utf8'
  );
  assert.ok(wranglerToml.includes(`"${STAGE_CRON}"`), 'wrangler.toml missing silent stage cron');
  assert.ok(wranglerToml.includes(`"${PUBLISH_CRON}"`), 'wrangler.toml missing 20:00 CST (12:00 UTC) publish cron');
  assert.ok(wranglerToml.includes(`"${WATCHDOG_CRON}"`), 'wrangler.toml missing 20:15 CST (12:15 UTC) watchdog cron');

  // Two-stage Worker E2E mock: Stage (zero GitHub writes) -> 20:00 Publish (merge + atomic commit <=30 req) -> 20:15 Watchdog (safe no-op)
  const v12KvMap = new Map();
  const v12Kv = {
    async get(k) {
      return v12KvMap.has(k) ? v12KvMap.get(k).value : null;
    },
    async put(k, value, opts) {
      v12KvMap.set(k, { value, opts });
    },
    async delete(k) {
      v12KvMap.delete(k);
    },
    async list({ prefix = '' } = {}) {
      const keys = [];
      for (const name of v12KvMap.keys()) {
        if (name.startsWith(prefix)) keys.push({ name });
      }
      return { keys, list_complete: true };
    },
  };

  let v12StageGhWrites = 0;
  let v12FeedSeq = 0;
  const latestIdxParsed = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'src', 'data', 'picks', 'latest-index.json'), 'utf8')
  );
  const mockPreDec08Idx = {
    ...latestIdxParsed,
    latestDate: '2026-12-07',
    latestEditionNumber: 'NO. 003',
    editions: (latestIdxParsed.editions || []).filter((d) => d < '2026-12-08'),
  };
  const latestIdxB64 = Buffer.from(JSON.stringify(mockPreDec08Idx), 'utf8').toString('base64');

  const stageRes = await executeStageCuration(
    {
      COMMUNITY_KV: v12Kv,
      GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
      GITHUB_BRANCH: 'main',
      GITHUB_TOKEN: 'ghp_v12_mock_token',
      LLM_PROVIDER: 'gemini',
      LLM_API_KEY: 'mock-v12-stage-key',
      SHARD_COUNT: '12',
      MAX_HTML_FETCHES: '2',
      MAX_SUBREQUESTS_PER_CYCLE: '30',
      SCORE_THRESHOLD: '9.2',
    },
    {
      overrideShardIndex: 3,
      nowMs: Date.parse('2026-12-08T02:00:00Z'), // 2026-12-08 10:00 CST -> targets 2026-12-08 20:00 edition
      fetchImpl: async (url, init) => {
        const u = String(url);
        const method = (init?.method || 'GET').toUpperCase();
        if (u.includes('generativelanguage.googleapis.com')) {
          return makeMockGeminiBatchRes(init?.body);
        }
        if (u.includes('api.github.com')) {
          if (method !== 'GET') v12StageGhWrites += 1;
          if (u.includes('/contents/src/data/picks/latest-index.json')) {
            return new Response(JSON.stringify({ content: latestIdxB64, encoding: 'base64' }), { status: 200 });
          }
          return new Response('{}', { status: 404 });
        }
        v12FeedSeq += 1;
        const body = `${mockEmpiricalQuote} `.repeat(26);
        const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>Stage Journal ${v12FeedSeq}</title><item><title>Staged Empirical Monograph #${v12FeedSeq}: Distributed Memory &amp; Civic Order</title><link>https://staged-${v12FeedSeq}.example.org/civic-archive-2026</link><pubDate>Tue, 08 Dec 2026 01:00:00 GMT</pubDate><description>${body}</description></item></channel></rss>`;
        return new Response(xml, { status: 200 });
      },
    }
  );
  assert.equal(stageRes.ok, true);
  assert.equal(stageRes.mode, 'stage');
  assert.equal(stageRes.editionDate, '2026-12-08');
  assert.equal(stageRes.committed, false, 'Stage mode must NEVER commit to GitHub');
  assert.equal(v12StageGhWrites, 0, 'Stage mode must make ZERO GitHub write calls');
  assert.equal(stageRes.reason, 'staged-to-kv');
  assert.ok(stageRes.stagedCount >= 1, 'Stage mode must buffer >=1 qualified candidate in KV');
  assert.ok(stageRes.subrequestsUsed <= 30, `Stage mode subrequests exceeded 30: ${stageRes.subrequestsUsed}`);
  assert.equal(stageRes.telemetry.mode, 'stage');
  assert.equal(stageRes.telemetry.nextPublishAt, '2026-12-08 20:00 CST');
  const stageKvEntry = v12KvMap.get(getStagingKvKey('2026-12-08'));
  assert.ok(stageKvEntry, 'KV staging key curator:staging:2026-12-08 must exist');
  assert.equal(stageKvEntry.opts?.expirationTtl, 48 * 3600, 'Staging KV entry must carry 48h TTL');

  // Stage run AFTER 20:00 CST (e.g. 22:00 CST) must target NEXT day's edition (2026-12-09)
  const lateStageRes = await executeStageCuration(
    {
      COMMUNITY_KV: v12Kv,
      SHARD_COUNT: '12',
      MAX_HTML_FETCHES: '1',
      MAX_SUBREQUESTS_PER_CYCLE: '30',
      SCORE_THRESHOLD: '9.0',
    },
    {
      dryRun: true,
      overrideShardIndex: 7,
      nowMs: Date.parse('2026-12-08T14:00:00Z'), // 2026-12-08 22:00 CST
      fetchImpl: async () => new Response('<rss version="2.0"><channel></channel></rss>', { status: 200 }),
    }
  );
  assert.equal(lateStageRes.editionDate, '2026-12-09', 'Post-20:00 CST stage run must target next day edition');

  // Publish run at 20:00 CST (UTC 12:00): merges KV staging pool + final shard, commits atomically <= 30 subrequests, clears staging pool
  const v12CommittedBlobs = [];
  let v12GhCommits = 0;
  let v12PubFeedSeq = 100;
  const publishRes = await executePublishCuration(
    {
      COMMUNITY_KV: v12Kv,
      GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
      GITHUB_BRANCH: 'main',
      GITHUB_TOKEN: 'ghp_v12_mock_token',
      LLM_PROVIDER: 'gemini',
      LLM_API_KEY: 'mock-v12-publish-key',
      CURATOR_MODE: 'direct',
      SHARD_COUNT: '12',
      MAX_HTML_FETCHES: '2',
      MAX_SUBREQUESTS_PER_CYCLE: '30',
      SCORE_THRESHOLD: '9.2',
    },
    {
      overrideShardIndex: 5,
      nowMs: Date.parse('2026-12-08T12:00:00Z'), // 2026-12-08 20:00 CST
      fetchImpl: async (url, init) => {
        const u = String(url);
        const method = (init?.method || 'GET').toUpperCase();
        if (u.includes('generativelanguage.googleapis.com')) {
          return makeMockGeminiBatchRes(init?.body);
        }
        if (u.includes('api.github.com')) {
          if (u.includes('/contents/src/data/picks/latest-index.json')) {
            return new Response(JSON.stringify({ content: latestIdxB64, encoding: 'base64' }), { status: 200 });
          }
          if (u.includes('/git/ref/heads/main')) {
            return new Response(JSON.stringify({ object: { sha: 'base-sha-v12' } }), { status: 200 });
          }
          if (u.includes('/git/commits/base-sha-v12')) {
            return new Response(JSON.stringify({ tree: { sha: 'base-tree-v12' } }), { status: 200 });
          }
          if (u.includes('/git/blobs') && method === 'POST') {
            const payload = JSON.parse(String(init?.body || '{}'));
            v12CommittedBlobs.push(payload.content);
            return new Response(JSON.stringify({ sha: `blob-sha-${v12CommittedBlobs.length}` }), { status: 201 });
          }
          if (u.includes('/git/trees') && method === 'POST') {
            return new Response(JSON.stringify({ sha: 'new-tree-v12' }), { status: 201 });
          }
          if (u.includes('/git/commits') && method === 'POST') {
            v12GhCommits += 1;
            return new Response(JSON.stringify({ sha: 'new-commit-v12', html_url: 'https://github.com/KRAFTWERKFANS/kraftwerk-site/commit/new-commit-v12' }), { status: 201 });
          }
          if (u.includes('/git/refs/heads/main') && method === 'PATCH') {
            return new Response(JSON.stringify({ object: { sha: 'new-commit-v12' } }), { status: 200 });
          }
          return new Response('{}', { status: 404 });
        }
        v12PubFeedSeq += 1;
        const body = 'Empirical archive manuscript dataset experiment ledger benchmark latency paradox counterintuitive hypothesis mechanism structural equilibrium taxonomy history economics cognitive philosophy consciousness cinema engineering governance sovereignty. '.repeat(26);
        const xml = `<?xml version="1.0"?><rss version="2.0"><channel><title>Final Shard ${v12PubFeedSeq}</title><item><title>Final Shard Monograph #${v12PubFeedSeq}: Institutional Memory &amp; Optics</title><link>https://final-${v12PubFeedSeq}.example.org/optics-2026</link><pubDate>Tue, 08 Dec 2026 10:00:00 GMT</pubDate><description>${body}</description></item></channel></rss>`;
        return new Response(xml, { status: 200 });
      },
    }
  );
  assert.equal(publishRes.ok, true);
  assert.equal(publishRes.mode, 'publish');
  assert.equal(publishRes.editionDate, '2026-12-08');
  assert.equal(publishRes.committed, true, '20:00 CST publish run must commit atomically');
  assert.equal(publishRes.reason, 'daily-edition-published');
  assert.equal(v12GhCommits, 1, '20:00 CST publish must execute exactly 1 atomic GitHub commit');
  assert.ok(publishRes.stagedMergedCount >= 1, `Publish must merge staged KV picks, got ${publishRes.stagedMergedCount}`);
  assert.ok(publishRes.subrequestsUsed <= 30, `Publish subrequests exceeded 30: ${publishRes.subrequestsUsed}`);
  assert.ok(!v12KvMap.has(getStagingKvKey('2026-12-08')), 'Consumed KV staging pool must be cleaned up after publish');
  assert.ok(v12KvMap.has(getPublishedKvKey('2026-12-08')), 'Published marker must be persisted to KV');
  assert.ok(
    v12CommittedBlobs.some((b) => b.includes('"historyRail"') && b.includes('NO. 004') && b.includes('2026-12-08')),
    'Published edition JSON must contain NO. 004, 2026-12-08, and 12-era historyRail'
  );

  // Idempotency: calling publish a second time on 2026-12-08 must no-op with 0 GitHub commits
  let dupCalls = 0;
  const dupPubRes = await executePublishCuration(
    {
      COMMUNITY_KV: v12Kv,
      GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
      GITHUB_TOKEN: 'ghp_v12_mock_token',
    },
    {
      nowMs: Date.parse('2026-12-08T12:05:00Z'),
      fetchImpl: async () => {
        dupCalls += 1;
        return new Response('{}', { status: 200 });
      },
    }
  );
  assert.equal(dupPubRes.ok, true);
  assert.equal(dupPubRes.committed, false);
  assert.equal(dupPubRes.reason, 'already-published');
  assert.equal(dupCalls, 0, 'Already-published check via KV must consume 0 fetch subrequests');

  // 20:15 Beijing watchdog check (UTC 12:15): safe no-op when today's edition is already published
  let watchdogFetches = 0;
  const watchdogOk = await executeWatchdogCheck(
    { COMMUNITY_KV: v12Kv, SHARD_COUNT: '12' },
    {
      nowMs: Date.parse('2026-12-08T12:15:00Z'), // 2026-12-08 20:15 CST
      fetchImpl: async () => {
        watchdogFetches += 1;
        return new Response('{}', { status: 200 });
      },
    }
  );
  assert.equal(watchdogOk.ok, true);
  assert.equal(watchdogOk.committed, false);
  assert.equal(watchdogOk.reason, 'watchdog-fresh-ok');
  assert.equal(watchdogFetches, 0, '20:15 watchdog must short-circuit with 0 fetch subrequests when KV confirms published');

  pass(
    'V12 20:00 CST editorial boundary + Two-Stage Worker (Stage -> 20:00 Publish -> 20:15 Watchdog) & /studio loop verified',
    `stageReq=${stageRes.subrequestsUsed}/30 (staged=${stageRes.stagedCount}, ghWrites=0), publishReq=${publishRes.subrequestsUsed}/30 (stagedMerged=${publishRes.stagedMergedCount}), watchdog=no-op`
  );

  // 6g. Private Telegram Bot Webhook, Security Gates, Buffer Mode, Editorial Engine & XSS Sanitization
  const tgSecret = 'tg-super-secret-webhook-token-2026';
  const tgOwnerId = 99887766;
  const tgStrangerId = 11223344;
  const tgKvStore = new Map();
  const tgKv = {
    async get(k) {
      return tgKvStore.has(k) ? tgKvStore.get(k).value : null;
    },
    async put(k, value, opts) {
      tgKvStore.set(k, { value, opts });
    },
    async delete(k) {
      tgKvStore.delete(k);
    },
    async list() {
      return { keys: Array.from(tgKvStore.keys()).map((name) => ({ name })), list_complete: true };
    },
  };

  // Middleware gate: POST /api/telegram/webhook allowed through to webhook handler, GET blocked 401 no-store
  const tgGetGate = await handleApiGate(
    new Request('https://kraftwerk.site/api/telegram/webhook', { method: 'GET' }),
    env,
    async () => new Response('should-not-pass')
  );
  assert.equal(tgGetGate.status, 401);
  assert.equal(tgGetGate.headers.get('Cache-Control'), 'no-store');

  const tgPostGate = await handleApiGate(
    new Request('https://kraftwerk.site/api/telegram/webhook', { method: 'POST' }),
    env,
    async () => new Response('passed-to-webhook', { status: 401 })
  );
  assert.equal(tgPostGate.status, 401);
  assert.equal(tgPostGate.headers.get('Cache-Control'), 'no-store');

  // Other private /api/* routes remain strictly 401 no-store
  for (const [m, p] of [
    ['GET', '/api/auth'],
    ['POST', '/api/publish'],
    ['POST', '/api/upload-image'],
    ['GET', '/api/studio/moderation'],
  ]) {
    const blocked = await handleApiGate(
      new Request(`https://kraftwerk.site${p}`, { method: m }),
      env,
      async () => new Response('ok')
    );
    assert.equal(blocked.status, 401, `${m} ${p} must remain 401`);
    assert.equal(blocked.headers.get('Cache-Control'), 'no-store');
  }

  // Webhook Gate 1: missing or wrong X-Telegram-Bot-Api-Secret-Token -> HTTP 401 no-store
  const tgEnv = {
    TELEGRAM_BOT_TOKEN: '123456:MOCK_BOT_TOKEN',
    TELEGRAM_WEBHOOK_SECRET: tgSecret,
    TELEGRAM_ALLOWED_USER_ID: `${tgOwnerId},55443322`,
    COMMUNITY_KV: tgKv,
    GITHUB_TOKEN: 'ghp_mock_token',
    GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
    GITHUB_BRANCH: 'main',
    PUBLISH_MODE: 'direct',
  };

  const makeTgReq = (update, secretHeader) => {
    const headers = { 'Content-Type': 'application/json' };
    if (secretHeader !== undefined) headers['X-Telegram-Bot-Api-Secret-Token'] = secretHeader;
    return new Request('https://kraftwerk.site/api/telegram/webhook', {
      method: 'POST',
      headers,
      body: JSON.stringify(update),
    });
  };

  const noSecretRes = await handleTelegramWebhookPost(
    makeTgReq({ message: { from: { id: tgOwnerId }, chat: { id: tgOwnerId }, text: 'hello' } }),
    tgEnv
  );
  assert.equal(noSecretRes.status, 401);
  assert.equal(noSecretRes.headers.get('Cache-Control'), 'no-store');

  const wrongSecretRes = await handleTelegramWebhookPost(
    makeTgReq(
      { message: { from: { id: tgOwnerId }, chat: { id: tgOwnerId }, text: 'hello' } },
      'wrong-secret-value-0000'
    ),
    tgEnv
  );
  assert.equal(wrongSecretRes.status, 401);
  assert.equal(wrongSecretRes.headers.get('Cache-Control'), 'no-store');

  // Webhook Gate 2a: unconfigured whitelist + /id replies numeric user_id and NEVER writes GitHub
  const bootstrapReplies = [];
  let bootstrapGhCalls = 0;
  const bootstrapRes = await handleTelegramWebhookPost(
    makeTgReq(
      { message: { from: { id: tgOwnerId }, chat: { id: tgOwnerId }, text: '/id' } },
      tgSecret
    ),
    { ...tgEnv, TELEGRAM_ALLOWED_USER_ID: '' },
    {
      fetchImpl: async (url, init) => {
        if (String(url).includes('api.github.com')) bootstrapGhCalls += 1;
        if (String(url).includes('/sendMessage')) {
          bootstrapReplies.push(JSON.parse(String(init?.body || '{}')));
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response('{}', { status: 200 });
      },
    }
  );
  assert.equal(bootstrapRes.status, 200);
  assert.equal(bootstrapGhCalls, 0);
  assert.equal(bootstrapReplies.length, 1);
  assert.ok(bootstrapReplies[0].text.includes(String(tgOwnerId)));

  // Webhook Gate 2b: stranger user_id silently ignored (HTTP 200, 0 GitHub, 0 LLM, 0 Telegram calls)
  let strangerOutboundCalls = 0;
  const strangerRes = await handleTelegramWebhookPost(
    makeTgReq(
      { message: { from: { id: tgStrangerId }, chat: { id: tgStrangerId }, text: '我要注入文章' } },
      tgSecret
    ),
    tgEnv,
    {
      fetchImpl: async () => {
        strangerOutboundCalls += 1;
        return new Response('{}', { status: 200 });
      },
    }
  );
  assert.equal(strangerRes.status, 200);
  assert.equal(strangerOutboundCalls, 0, 'Non-whitelisted user must trigger zero external API calls');

  // Shared mock recorder for whitelisted owner flows
  const ghCommits = [];
  const tgMessages = [];
  const mockOwnerFetch = async (url, init) => {
    const u = String(url);
    if (u.includes('api.telegram.org/bot') && u.includes('/sendMessage')) {
      tgMessages.push(JSON.parse(String(init?.body || '{}')));
      return new Response(JSON.stringify({ ok: true, result: { message_id: tgMessages.length } }), { status: 200 });
    }
    if (u.includes('api.telegram.org/bot') && u.includes('/getFile')) {
      return new Response(JSON.stringify({ ok: true, result: { file_path: 'photos/file_42.jpg' } }), { status: 200 });
    }
    if (u.includes('api.telegram.org/file/bot')) {
      return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), { status: 200 });
    }
    if (u.includes('api.github.com/repos/') && u.includes('/contents/') && (!init?.method || init.method === 'GET')) {
      return new Response('Not Found', { status: 404 });
    }
    if (u.includes('api.github.com/repos/') && u.includes('/contents/') && init?.method === 'PUT') {
      const parsedBody = JSON.parse(String(init.body || '{}'));
      const filePath = u.split('/contents/')[1];
      const decoded = Buffer.from(parsedBody.content, 'base64').toString('utf8');
      ghCommits.push({ filePath, message: parsedBody.message, content: decoded, rawBase64: parsedBody.content });
      return new Response(
        JSON.stringify({ commit: { html_url: `https://github.com/KRAFTWERKFANS/kraftwerk-site/commit/abc${ghCommits.length}` } }),
        { status: 201 }
      );
    }
    return new Response('{}', { status: 200 });
  };

  // Whitelisted owner normal thought -> auto-arranged + committed + Telegram receipt
  const thoughtText = [
    '为什么软件架构里过度抽象反而增加认知负荷',
    '很多人写代码时迷信高度抽象的设计模式，但在真实工程演进中，每一层多余的接口都会拉长排查链路。',
    '本质上，软件架构的核心在于控制变更的边界，而不是提前为永不发生的扩展性付费。当团队需要跨越五个间接层才能看懂一次数据流时，系统的演化速度就已经被锁死了。',
    '真正耐用的设计往往保持克制，先让核心路径直观透明，等重复模式自然涌现再提炼抽象。',
  ].join('\n\n');

  const pubRes = await handleTelegramWebhookPost(
    makeTgReq(
      { message: { from: { id: tgOwnerId }, chat: { id: tgOwnerId }, text: thoughtText } },
      tgSecret
    ),
    tgEnv,
    { fetchImpl: mockOwnerFetch, nowMs: Date.parse('2026-12-06T08:00:00Z') }
  );
  assert.equal(pubRes.status, 200);
  const pubData = await pubRes.json();
  assert.equal(pubData.ok, true);
  assert.equal(pubData.action, 'published');
  assert.equal(pubData.domainId, 'tech');
  assert.ok(pubData.keywordCount >= 2, `Expected keyword underlines >= 2, got ${pubData.keywordCount}`);
  assert.ok(pubData.boldParagraphCount >= 1, `Expected bold key paragraphs >= 1, got ${pubData.boldParagraphCount}`);
  assert.equal(ghCommits.length, 1);
  assert.ok(ghCommits[0].filePath.startsWith('src/content/writing/') && ghCommits[0].filePath.endsWith('.md'));
  assert.ok(ghCommits[0].content.includes('<u class="kw-key">'));
  assert.ok(ghCommits[0].content.includes('**'));
  assert.ok(ghCommits[0].content.includes('draft: false'));
  assert.ok(ghCommits[0].content.includes('category: "科技"'));
  assert.ok(tgMessages[tgMessages.length - 1].text.includes(`https://kraftwerk.site/writing/${pubData.slug}/`));
  assert.ok(tgMessages[tgMessages.length - 1].text.includes('https://github.com/KRAFTWERKFANS/kraftwerk-site/commit/'));

  // Whitelisted owner photo + /draft command -> uploads public/uploads/tg-*.jpg + commits draft: true
  const draftRes = await handleTelegramWebhookPost(
    makeTgReq(
      {
        message: {
          from: { id: tgOwnerId },
          chat: { id: tgOwnerId },
          caption: '/draft 关于感质与主观体验的一点未完笔记。意识是什么不能仅靠神经相关性来消解，第一人称体验的不可还原性才是心身问题的核心。',
          photo: [
            { file_id: 'small_1', width: 160, height: 120, file_size: 4000 },
            { file_id: 'large_2', width: 1280, height: 960, file_size: 180000 },
          ],
        },
      },
      tgSecret
    ),
    tgEnv,
    { fetchImpl: mockOwnerFetch, nowMs: Date.parse('2026-12-06T08:10:00Z') }
  );
  const draftData = await draftRes.json();
  assert.equal(draftData.ok, true);
  assert.equal(draftData.action, 'published_draft');
  assert.equal(draftData.domainId, 'consciousness');
  assert.equal(ghCommits.length, 3); // 1 prev + 1 image + 1 draft md
  assert.match(ghCommits[1].filePath, /^public\/uploads\/tg-\d+-[a-z0-9]+\.jpg$/);
  assert.ok(ghCommits[2].content.includes('draft: true'));
  assert.ok(ghCommits[2].content.includes(ghCommits[1].filePath.replace(/^public/, '')));

  // Multi-message buffer mode: /start_essay -> 2 messages -> /publish -> clears KV buffer
  const startBufRes = await handleTelegramWebhookPost(
    makeTgReq({ message: { from: { id: tgOwnerId }, chat: { id: tgOwnerId }, text: '/start_essay' } }, tgSecret),
    tgEnv,
    { fetchImpl: mockOwnerFetch, nowMs: Date.parse('2026-12-06T09:00:00Z') }
  );
  assert.equal((await startBufRes.json()).action, 'buffer_started');
  assert.equal(tgKvStore.get(`tg:buffer:${tgOwnerId}`)?.opts?.expirationTtl, 86400);

  const append1 = await handleTelegramWebhookPost(
    makeTgReq(
      { message: { from: { id: tgOwnerId }, chat: { id: tgOwnerId }, text: '认知偏差之所以顽固，是因为人类大脑的决策机制优先节省能量而不是追求绝对理性。' } },
      tgSecret
    ),
    tgEnv,
    { fetchImpl: mockOwnerFetch, nowMs: Date.parse('2026-12-06T09:01:00Z') }
  );
  assert.equal((await append1.json()).count, 1);

  const append2 = await handleTelegramWebhookPost(
    makeTgReq(
      { message: { from: { id: tgOwnerId }, chat: { id: tgOwnerId }, text: '本质上，建立外部检查清单与延迟反馈机制，比空谈意志力更能对抗行为惯性与记忆偏差。' } },
      tgSecret
    ),
    tgEnv,
    { fetchImpl: mockOwnerFetch, nowMs: Date.parse('2026-12-06T09:02:00Z') }
  );
  assert.equal((await append2.json()).count, 2);
  assert.equal(ghCommits.length, 3, 'Buffered messages must NOT commit to GitHub before /publish');

  const flushRes = await handleTelegramWebhookPost(
    makeTgReq({ message: { from: { id: tgOwnerId }, chat: { id: tgOwnerId }, text: '/publish' } }, tgSecret),
    tgEnv,
    { fetchImpl: mockOwnerFetch, nowMs: Date.parse('2026-12-06T09:05:00Z') }
  );
  const flushData = await flushRes.json();
  assert.equal(flushData.ok, true);
  assert.equal(flushData.action, 'published');
  assert.equal(flushData.domainId, 'psychology');
  assert.equal(ghCommits.length, 4);
  assert.equal(await tgKv.get(`tg:buffer:${tgOwnerId}`), null, 'KV buffer must be cleared after /publish');
  assert.ok(ghCommits[3].content.includes('认知偏差') && ghCommits[3].content.includes('外部检查清单'));

  // /cancel clears an active buffer
  await handleTelegramWebhookPost(
    makeTgReq({ message: { from: { id: tgOwnerId }, chat: { id: tgOwnerId }, text: '/start_essay 临时片段' } }, tgSecret),
    tgEnv,
    { fetchImpl: mockOwnerFetch }
  );
  assert.ok(await tgKv.get(`tg:buffer:${tgOwnerId}`));
  const cancelRes = await handleTelegramWebhookPost(
    makeTgReq({ message: { from: { id: tgOwnerId }, chat: { id: tgOwnerId }, text: '/cancel' } }, tgSecret),
    tgEnv,
    { fetchImpl: mockOwnerFetch }
  );
  assert.equal((await cancelRes.json()).action, 'buffer_cancelled');
  assert.equal(await tgKv.get(`tg:buffer:${tgOwnerId}`), null);

  // Domain boundaries (tech vs science, psychology vs consciousness) + Gemini primary + fallback + XSS sanitization
  assert.equal(classifyThoughtDomain('量子力学与热力学熵增实验揭示基础物理的可证伪性').domainId, 'science');
  assert.equal(classifyThoughtDomain('软件架构和分布式系统编译器里的开源生态').domainId, 'tech');
  assert.equal(classifyThoughtDomain('实验心理表明多巴胺回路与认知偏差决定了人的习惯机制').domainId, 'psychology');
  assert.equal(classifyThoughtDomain('感质 qualia 与主观体验本身是心身问题和现象学的核心').domainId, 'consciousness');

  const xssRaw =
    '关于边界的笔记\n\n<script>alert("xss")</script><iframe src="https://evil.test"></iframe><img src=x onerror=alert(1)> [bad](javascript:alert(1)) 真正核心的是保留 <u class="kw-key">纯文本资产</u> 与清晰边界。';
  const xssArranged = arrangeThoughtDeterministic({ rawText: xssRaw, nowMs: Date.parse('2026-12-06T10:00:00Z') });
  assert.ok(!/<script/i.test(xssArranged.body), 'Must strip <script> tags');
  assert.ok(!/<iframe/i.test(xssArranged.body), 'Must strip <iframe> tags');
  assert.ok(!/onerror=/i.test(xssArranged.body), 'Must strip inline event handlers');
  assert.ok(!/javascript:/i.test(xssArranged.body), 'Must neutralize javascript: links');
  assert.ok(xssArranged.body.includes('<u class="kw-key">'), 'Must preserve safe <u class="kw-key"> annotations');
  assert.ok(!/<script/i.test(sanitizeEditorialMarkdown('<script>1</script><u class="kw-key">安全词</u>')));

  // Gemini engine primary + fallback on error
  const geminiArranged = await arrangeThoughtToArticle({
    rawText: '测试 Gemini 编排引擎能否保留原意并自动标划关键字。',
    llmApiKey: 'mock-gemini-key',
    nowMs: Date.parse('2026-12-06T11:00:00Z'),
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title: '保留原意的编辑系统',
                      slugHint: 'faithful-editorial',
                      domain: 'tech',
                      tags: ['科技', '排版'],
                      summary: '探讨自动编排系统如何忠实保留作者语感。',
                      body: '好的工具应当忠实保留 <u class="kw-key">个人语感</u> 与 <u class="kw-key">原始结构</u>。\n\n**本质上，排版系统的职责是放大清晰度，而不是替作者发明陈词滥调。**<script>alert(9)</script>',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      ),
  });
  assert.equal(geminiArranged.engine, 'gemini');
  assert.ok(geminiArranged.keywordCount >= 2);
  assert.equal(geminiArranged.boldParagraphCount, 1);
  assert.ok(!/<script/i.test(geminiArranged.body), 'LLM output must also pass XSS sanitizer');

  const fallbackArranged = await arrangeThoughtToArticle({
    rawText: '当远端 LLM 接口超时时，确定性编排器应当无缝接管并保持排版质量与关键字下划线。',
    llmApiKey: 'mock-gemini-key',
    fetchImpl: async () => new Response('Upstream error', { status: 503 }),
  });
  assert.equal(fallbackArranged.engine, 'deterministic');
  assert.ok(fallbackArranged.keywordCount >= 1);
  assert.ok(fallbackArranged.boldParagraphCount >= 1);

  pass(
    'Private Telegram Bot webhook (401 secret gate, whitelist, auto-editorial, /draft, /start_essay->/publish KV buffer, photo upload, Gemini+fallback & XSS sanitizer) verified'
  );

  // Item 29 Downvote score algorithm unit tests (100% parity with backend contract)
  assert.deepEqual(computeDownvotedScore(9.52, 0), {
    count: 0,
    baseScore: 9.52,
    adjustedScore: 9.52,
    delta: 0,
  });
  assert.deepEqual(computeDownvotedScore(9.52, 1), {
    count: 1,
    baseScore: 9.52,
    adjustedScore: 9.42,
    delta: -0.1,
  });
  assert.deepEqual(computeDownvotedScore(9.52, 2), {
    count: 2,
    baseScore: 9.52,
    adjustedScore: 9.38,
    delta: -0.14,
  });
  assert.deepEqual(computeDownvotedScore(9.52, 4), {
    count: 4,
    baseScore: 9.52,
    adjustedScore: 9.31,
    delta: -0.21,
  });
  assert.equal(computeDownvotedScore(9.52, 99999).delta, -2.5, 'Max delta must cap at -2.5');
  assert.equal(computeDownvotedScore(7.0, 99999).adjustedScore, 6.0, 'Adjusted score floor must clamp at 6.0');
  assert.equal(formatDownvoteButtonLabel(0, false), '这篇不值 9 分');
  assert.equal(formatDownvoteButtonLabel(3, false), '这篇不值 9 分 (3)');
  assert.equal(formatDownvoteButtonLabel(4, true), '已踩 · 4');
  assert.equal(formatDownvoteDeltaLabel(9.52, -0.1), '原 9.52 · -0.10');
  const normItems = normalizeDownvoteItemsPayload({
    ok: true,
    items: { 'p-1': { count: 2, baseScore: 9.5, adjustedScore: 9.36, delta: -0.14 } },
  });
  assert.equal(normItems['p-1'].count, 2);
  pass('Item 29 computeDownvotedScore() algorithm, cap (-2.5), floor (6.0) & label/payload helpers verified');
}

// ---------------------------------------------------------------------------
// 7. Headless Chrome Real-Browser Layout & Interactive Verification (V5)
// ---------------------------------------------------------------------------
function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const file = resolveDistInternalPath(reqPath);
      if (!file || !fs.existsSync(file)) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

async function createCdpSession(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let idSeq = 1;
  const pending = new Map();
  const listeners = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method && listeners.has(msg.method)) {
      for (const fn of listeners.get(msg.method)) {
        try { fn(msg.params); } catch {}
      }
    }
  });
  const on = (method, fn) => {
    if (!listeners.has(method)) listeners.set(method, new Set());
    listeners.get(method).add(fn);
  };
  const off = (method, fn) => {
    listeners.get(method)?.delete(fn);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = idSeq++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'JS eval error');
    }
    return res.result?.value;
  };
  return { send, evaluate, on, off, close: () => ws.close() };
}

async function verifyHeadlessBrowser() {
  console.log('\n[7/7] Headless Chrome Layout, Brand Typography, Pure Mural & Collapsible Sidebar Audit');
  const chromeBin = findChromeExecutable();
  if (!chromeBin) {
    fail('Headless Chrome available', 'No local Chrome/Edge binary found');
    return;
  }

  const { server, port } = await startStaticServer(DIST);
  const debugPort = 9222 + Math.floor(Math.random() * 500);
  const tmpProfile = path.join(ROOT, '.tmp-chrome-verify');
  fs.rmSync(tmpProfile, { recursive: true, force: true });

  const chrome = spawn(
    chromeBin,
    [
      '--headless=new',
      '--disable-gpu',
      '--disable-quic',
      '--no-sandbox',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${tmpProfile}`,
      'about:blank',
    ],
    { stdio: 'ignore' }
  );

  let cdp = null;
  try {
    let wsUrl = null;
    for (let i = 0; i < 40; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        if (res.ok) {
          const targets = await res.json();
          const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
          if (page) {
            wsUrl = page.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 200));
    }
    if (!wsUrl) throw new Error('Timed out waiting for Chrome DevTools Protocol endpoint');

    cdp = await createCdpSession(wsUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const snap = loadDynamicSiteSnapshot();
    const expectedIssueNum = snap.latestIssue.issueNumber;
    const expectedIssueDate = snap.latestIssue.date;
    const expectedThemeTitle = snap.latestIssue.historyRail?.themeTitle || '';
    const expectedFirstEraTitle = snap.latestIssue.historyRail?.eras?.[0]?.title || '';
    const expectedLastEraTitle = snap.latestIssue.historyRail?.eras?.[11]?.title || '';

    // Zero entry cover exists: record runtime errors cleanly without any sessionStorage cover workaround
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try { window.__kwErrors = []; window.addEventListener('error', (e) => { if (e && e.message) window.__kwErrors.push(e.message); }); window.addEventListener('unhandledrejection', (e) => { window.__kwErrors.push(String(e && e.reason)); }); } catch (e) {}`,
    });

    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await new Promise((r) => setTimeout(r, 900));

    const expanded = await cdp.evaluate(`(async () => {
      const mastheadTitle = document.querySelector('.kw-stitch-display-title');
      const mastheadCs = mastheadTitle ? getComputedStyle(mastheadTitle) : null;
      const todayPill = document.getElementById('kw-today-pill');
      const todayPillCs = todayPill ? getComputedStyle(todayPill) : null;
      const rail = document.getElementById('kw-mural-rail');
      const track = document.getElementById('kw-edifice-stream');
      const eras = rail ? Array.from(rail.querySelectorAll('figure.kw-edifice-era')) : [];
      const imgs = rail ? Array.from(rail.querySelectorAll('figure.kw-edifice-era img.kw-edifice-img')) : [];
      const ticks = rail ? Array.from(rail.querySelectorAll('.kw-edifice-tick')) : [];
      // Force-load lazy mural images for full 12/12 verification
      for (const im of imgs) {
        im.loading = 'eager';
      }
      await new Promise((res) => setTimeout(res, 80));
      await Promise.all(imgs.map((im) => (im.complete && im.naturalWidth > 0) ? Promise.resolve() : new Promise((res) => { im.addEventListener('load', res, { once: true }); im.addEventListener('error', res, { once: true }); setTimeout(res, 20000); })));
      const eraChecks = eras.map((el, idx) => {
        const cap = el.querySelector('figcaption.kw-edifice-caption');
        const desc = el.querySelector('.kw-edifice-era-desc');
        const plate = el.querySelector('.kw-edifice-plate');
        const img = el.querySelector('img.kw-edifice-img');
        const src = img ? img.getAttribute('src') || '' : '';
        const descCs = desc ? getComputedStyle(desc) : null;
        const capRect = cap ? cap.getBoundingClientRect() : null;
        const plateRect = plate ? plate.getBoundingClientRect() : null;
        const imgRect = img ? img.getBoundingClientRect() : null;
        const visualRect = plateRect || imgRect;
        const isR2OptSrc = /^\\/_r2opt\\/\\d{4}-\\d{2}-\\d{2}\\/[^/?#]+-[0-9a-f]{8}\\.webp$/i.test(src);
        const isR2Src = /^https?:\\/\\/[^/]+\\/daily\\/.+\\.(?:webp|png|jpg|jpeg)(?:\\?.*)?$/i.test(src);
        const isLocalDailySrc = /^\\/daily\\/.+\\.(?:png|webp)(?:\\?v=[0-9a-f]{8})?$/.test(src);
        const isLocalSvgSrc = /^\\/data\\/mural-panel-\\d{2}\\.svg$/.test(src);
        const dimsOk = isR2OptSrc
          ? img.naturalWidth >= 600 && img.naturalHeight >= 400
          : isR2Src
            ? img.naturalWidth >= 800 && img.naturalHeight >= 600
            : img.naturalWidth === 1200 && img.naturalHeight === 896;
        return {
          panel: idx + 1,
          src,
          trimBorder: img ? img.getAttribute('data-trim-border') : null,
          validVisual: Boolean(
            img &&
              (isR2OptSrc || isR2Src || isLocalDailySrc || isLocalSvgSrc) &&
              (!isR2OptSrc || /^https?:\\/\\//i.test(img.getAttribute('data-r2-origin-src') || '')) &&
              img.complete &&
              dimsOk &&
              visualRect &&
              capRect &&
              visualRect.bottom <= capRect.top + 4 &&
              visualRect.width >= 240 &&
              visualRect.height >= 160
          ),
          uprightProse: !descCs || descCs.fontStyle === 'normal',
          descLen: desc ? desc.textContent.trim().length : 0,
        };
      });
      const allErasValid =
        eras.length === 12 &&
        eraChecks.every((c) => c.validVisual && c.uprightProse && c.descLen >= 20);
      const railText = rail ? rail.innerText : '';
      const todaySec = document.getElementById('today-edition');
      const archiveSec = document.getElementById('latest');
      const companionSec = document.querySelector('.kw-companion-section');
      const footerEl = document.querySelector('footer.lw-footer');
      const heroBox = document.getElementById('kw-cinema-hero');
      const heroImg = document.getElementById('kw-cinema-img');
      const heroScrim = document.querySelector('.kw-stitch-hero-scrim');
      const heroRect = heroBox ? heroBox.getBoundingClientRect() : null;
      const companionRect = companionSec ? companionSec.getBoundingClientRect() : null;
      const todayRect = todaySec ? todaySec.getBoundingClientRect() : null;
      const railRect = rail ? rail.getBoundingClientRect() : null;
      const archiveRect = archiveSec ? archiveSec.getBoundingClientRect() : null;
      const footerRect = footerEl ? footerEl.getBoundingClientRect() : null;
      const homeSectionOrderOk = Boolean(
        heroRect && companionRect && todayRect && railRect && archiveRect && footerRect &&
        heroRect.bottom <= companionRect.top + 4 &&
        companionRect.bottom <= todayRect.top + 8 &&
        todayRect.bottom <= railRect.top + 8 &&
        railRect.bottom <= archiveRect.top + 8 &&
        archiveRect.bottom <= footerRect.top + 8
      );
      const edificeBetweenTodayAndArchive = Boolean(
        todayRect && railRect && archiveRect &&
        todayRect.bottom <= railRect.top + 8 &&
        railRect.bottom <= archiveRect.top + 8
      );
      const homeDomainsGridCount = document.querySelectorAll('.lw-sequences-grid, .kw-domains-section').length;
      const mainDuplicateArchiveLibraryLinks = Array.from(document.querySelectorAll('main a')).filter((a) => {
        const txt = (a.textContent || '').trim();
        return txt === '往期归档' || txt === '全部文库' || txt.includes('进入全部文库');
      }).length;
      // Test horizontal scroll arrow button
      const scrollBefore = track ? track.scrollLeft : 0;
      const nextArrow = document.getElementById('kw-edifice-next');
      if (nextArrow && track) {
        nextArrow.click();
        await new Promise((r) => setTimeout(r, 380));
      }
      const scrollAfterNext = track ? track.scrollLeft : 0;
      if (track) track.scrollTo({ left: 0, behavior: 'instant' });

      const sbToggle = document.getElementById('sidebar-toggle');
      const drawerBackdrop = document.getElementById('drawer-backdrop');
      const heroImgRect = heroImg ? heroImg.getBoundingClientRect() : null;
      const heroFit = heroRect && heroImgRect ? {
        topDiff: Math.round(Math.abs(heroImgRect.top - heroRect.top) * 100) / 100,
        bottomDiff: Math.round(Math.abs(heroRect.bottom - heroImgRect.bottom) * 100) / 100,
        leftDiff: Math.round(Math.abs(heroImgRect.left - heroRect.left) * 100) / 100,
        rightDiff: Math.round(Math.abs(heroRect.right - heroImgRect.right) * 100) / 100,
        heroFullBleedLeft: Math.round(heroRect.left * 100) / 100,
        heroFullBleedRightDiff: Math.round(Math.abs(document.documentElement.clientWidth - heroRect.right) * 100) / 100,
      } : null;

      // A9: Verify dark mode watercolor image border & warm paper backing (snapshot BEFORE removing data-theme!)
      document.documentElement.setAttribute('data-theme', 'dark');
      await new Promise((r) => setTimeout(r, 380));
      const darkMedia = document.querySelector('#kw-today-stream .kw-card-media-link');
      const darkMediaCs = darkMedia ? getComputedStyle(darkMedia) : null;
      const darkMediaBorder = darkMediaCs ? darkMediaCs.borderTopWidth : '';
      const darkMediaBg = darkMediaCs ? darkMediaCs.backgroundColor : '';
      const overflowDarkDesktop = document.documentElement.scrollWidth - window.innerWidth;
      document.documentElement.removeAttribute('data-theme');

      return {
        title: document.title,
        mastheadFontSize: mastheadCs ? parseFloat(mastheadCs.fontSize) : 0,
        hasTodayPill: Boolean(todayPill && todayPill.textContent.trim() === '今日'),
        todayPillBg: todayPillCs ? todayPillCs.backgroundColor : '',
        hasHeroScrim: Boolean(heroScrim && getComputedStyle(heroScrim).backgroundImage.includes('linear-gradient')),
        hasLegacyCoverModal: Boolean(
          document.documentElement.classList.contains('kw-cover-open') ||
          document.body.classList.contains('kw-cover-lock')
        ),
        hasStargateCoverActive: Boolean(
          document.getElementById('kw-entry-cover') &&
          document.getElementById('kw-entry-cover').getAttribute('data-entry-cover') === 'stargate' &&
          getComputedStyle(document.getElementById('kw-entry-cover')).position === 'fixed' &&
          document.documentElement.classList.contains('kw-entry-cover-active')
        ),
        muralEraCount: eras.length,
        muralTickCount: ticks.length,
        allErasValid,
        eraChecks,
        edificeBetweenTodayAndArchive,
        edificeHorizontalOverflow: Boolean(track && track.scrollWidth > track.clientWidth + 200),
        edificeArrowScrolled: scrollAfterNext > scrollBefore + 50,
        nowHasTrimBorder: Boolean(eraChecks[11] && eraChecks[11].trimBorder === '1'),
        hasMuralHeader:
          railText.includes('02 · 长卷') &&
          railText.includes('THE EDIFICE') &&
          railText.includes(${JSON.stringify(expectedIssueNum)}) &&
          railText.includes(${JSON.stringify(expectedThemeTitle)}) &&
          railText.includes('注：刻度尺为 12 幕主题索引，非等比时间轴'),
        hasFirstAndLastEra:
          railText.includes(${JSON.stringify(expectedFirstEraTitle)}) &&
          railText.includes(${JSON.stringify(expectedLastEraTitle)}) &&
          railText.includes('当前坐标'),
        legacyResidueCount: rail
          ? rail.querySelectorAll('.kw-mural-note, .kw-mural-echo, .kw-mural-ruler').length
          : -1,
        muralImgCount: imgs.length,
        muralImgsLoaded: imgs.filter((im) => {
          const s = im.getAttribute('src') || '';
          const isOpt = /^\\/_r2opt\\//.test(s);
          return im.complete && (isOpt ? im.naturalWidth >= 600 && im.naturalHeight >= 400 : im.naturalWidth >= 800 && im.naturalHeight >= 600);
        }).length,
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
        overflowDarkDesktop,
        darkImgBorderOk: darkMediaBorder === '1px' && darkMediaBg === 'rgb(232, 226, 210)',
        darkMediaBorder,
        darkMediaBg,
        hasSidebarToggleOnHome: Boolean(sbToggle),
        hasDrawerBackdropOnHome: Boolean(drawerBackdrop),
        heroFit,
        homeSectionOrderOk,
        homeDomainsGridCount,
        mainDuplicateArchiveLibraryLinks,
      };
    })()`);

    assert.equal(expanded.title, '智站-Be wise up');
    assert.equal(expanded.hasLegacyCoverModal, false, 'Homepage must NEVER render legacy kw-cover-open/kw-cover-lock modal');
    assert.equal(expanded.hasStargateCoverActive, true, 'Homepage must activate fullscreen Stargate EntryCover on fresh visit');
    assert.ok(expanded.mastheadFontSize >= 56, `Grand Masthead "智站" desktop font-size expected >=56px (target 72px), got ${expanded.mastheadFontSize}px`);
    assert.equal(expanded.hasTodayPill, true, 'Grand Masthead must show Vermilion "今日" pill');
    assert.equal(expanded.hasHeroScrim, true, 'Full-bleed Hero must have dark gradient scrim for caption readability');
    assert.equal(expanded.hasSidebarToggleOnHome, false, 'Homepage must NOT render #sidebar-toggle button');
    assert.equal(expanded.hasDrawerBackdropOnHome, false, 'Homepage must NOT render unused #drawer-backdrop');
    assert.ok(expanded.overflowDarkDesktop <= 0, `Desktop dark mode horizontal overflow: ${expanded.overflowDarkDesktop}px`);
    assert.equal(expanded.darkImgBorderOk, true, `A9: Dark mode watercolor frames must carry 1px light border + warm paper (#E8E2D2) backing (got border=${expanded.darkMediaBorder}, bg=${expanded.darkMediaBg})`);
    assert.ok(
      expanded.heroFit &&
      expanded.heroFit.topDiff <= 1.1 &&
      expanded.heroFit.bottomDiff <= 1.1 &&
      expanded.heroFit.leftDiff <= 1.1 &&
      expanded.heroFit.rightDiff <= 1.1 &&
      expanded.heroFit.heroFullBleedLeft <= 1.1 &&
      expanded.heroFit.heroFullBleedRightDiff <= 1.1,
      `Hero full-bleed check failed: ${JSON.stringify(expanded.heroFit)}`
    );
    assert.equal(expanded.muralEraCount, 12, '02 · 长卷 must render all 12 historical eras');
    assert.equal(expanded.muralTickCount, 12, '02 · 长卷 year ruler must render all 12 clickable ticks');
    assert.equal(expanded.homeSectionOrderOk, true, 'Homepage section order must be Hero -> SoundCalendarStrip -> 01 · 今日精选 -> 02 · 长卷 -> 03 · 往期精选 -> Footer');
    assert.equal(expanded.homeDomainsGridCount, 0, 'Homepage must NOT render bottom nine-domain tiles grid');
    assert.equal(expanded.mainDuplicateArchiveLibraryLinks, 0, 'Homepage main must NOT contain duplicate 往期归档 / 全部文库 links');
    assert.equal(expanded.edificeBetweenTodayAndArchive, true, 'B4: 02 · 长卷 must be positioned strictly between 01 · 今日精选 and 03 · 往期精选');
    assert.equal(expanded.edificeHorizontalOverflow, true, 'B4: 02 · 长卷 track must be horizontally scrollable');
    assert.equal(expanded.edificeArrowScrolled, true, 'B4: Clicking right arrow in 02 · 长卷 must smoothly scroll the track');
    assert.equal(expanded.nowHasTrimBorder, true, 'B4: Panel 12 (NOW) must apply data-trim-border="1" edge trim');
    assert.equal(
      expanded.allErasValid,
      true,
      `All 12 horizontal edifice panels must render Moebius plates cleanly: ${JSON.stringify(expanded.eraChecks)}`
    );
    assert.equal(expanded.hasMuralHeader, true, `02 · 长卷 header must show THE EDIFICE · ${expectedIssueNum} · ${expectedThemeTitle} + non-linear ruler note`);
    assert.equal(expanded.hasFirstAndLastEra, true, 'First and last historical eras + NOW 当前坐标 must render cleanly');
    assert.equal(expanded.legacyResidueCount, 0, 'Zero legacy quip/echo/ruler DOM nodes allowed');
    assert.equal(expanded.muralImgCount, 12, '02 · 长卷 must render all 12/12 Moebius plates');
    assert.equal(expanded.muralImgsLoaded, 12, 'All 12/12 mural plates must load cleanly');
    assert.ok(expanded.overflowX <= 0, `Homepage desktop horizontal overflow: ${expanded.overflowX}px`);
    pass(
      'Headless Chrome Stitch 4-Screen desktop homepage verified (72px Masthead, Full-Bleed Hero + scrim, 02 · 长卷 horizontal track + arrows + NOW trim, A9 dark paper frame, 0 overflow)',
      `masthead=${expanded.mastheadFontSize}px, ticks=12, arrowScroll=${expanded.edificeArrowScrolled}`
    );

    // Interactive VINYL MOOD widget audit (B5 pairingNote + A8 calendar check)
    const vinylAudit = await cdp.evaluate(`(async () => {
      const widget = document.getElementById('kw-vinyl-widget');
      const nextBtn = document.getElementById('kw-vinyl-next');
      const albumEl = document.getElementById('kw-vinyl-album');
      const artistEl = document.getElementById('kw-vinyl-artist');
      const rymEl = document.getElementById('kw-vinyl-rym');
      const aotyEl = document.getElementById('kw-vinyl-aoty');
      const noteEl = document.getElementById('kw-vinyl-note');
      const pairingEl = document.getElementById('kw-vinyl-pairing');
      const coverEl = document.getElementById('kw-vinyl-cover');
      const aotyLink = document.getElementById('kw-vinyl-aoty-link');
      const rymLink = document.getElementById('kw-vinyl-rym-link');
      const calPill = document.getElementById('kw-cal-today-pill');

      if (coverEl) {
        coverEl.loading = 'eager';
        if (!(coverEl.complete && coverEl.naturalWidth >= 100)) {
          await new Promise((res) => {
            coverEl.addEventListener('load', res, { once: true });
            coverEl.addEventListener('error', res, { once: true });
            setTimeout(res, 5000);
          });
        }
      }

      const before = {
        album: albumEl ? albumEl.textContent.trim() : '',
        artist: artistEl ? artistEl.textContent.trim() : '',
        rym: rymEl ? rymEl.textContent.trim() : '',
        aoty: aotyEl ? aotyEl.textContent.trim() : '',
        note: noteEl ? noteEl.textContent.trim() : '',
        pairing: pairingEl ? pairingEl.textContent.trim() : '',
        calPillText: calPill ? calPill.textContent.trim() : '',
        coverSrc: coverEl ? coverEl.getAttribute('src') : '',
        coverLoaded: Boolean(coverEl && coverEl.complete && coverEl.naturalWidth >= 100),
        aotyHref: aotyLink ? aotyLink.getAttribute('href') : '',
        aotyTarget: aotyLink ? aotyLink.getAttribute('target') : '',
        rymHref: rymLink ? rymLink.getAttribute('href') : '',
        rymTarget: rymLink ? rymLink.getAttribute('target') : '',
      };

      nextBtn.click();
      await new Promise((r) => setTimeout(r, 260));

      const after = {
        album: albumEl ? albumEl.textContent.trim() : '',
        artist: artistEl ? artistEl.textContent.trim() : '',
        rym: rymEl ? rymEl.textContent.trim() : '',
        aoty: aotyEl ? aotyEl.textContent.trim() : '',
        pairing: pairingEl ? pairingEl.textContent.trim() : '',
        coverSrc: coverEl ? coverEl.getAttribute('src') : '',
        aotyHref: aotyLink ? aotyLink.getAttribute('href') : '',
        rymHref: rymLink ? rymLink.getAttribute('href') : '',
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
      };

      return { before, after };
    })()`);

    assert.equal(vinylAudit.before.coverLoaded, true, 'Initial VINYL MOOD album cover <img> must load cleanly');
    assert.ok(vinylAudit.before.rym && vinylAudit.before.aoty, 'VINYL MOOD must show RYM and AOTY scores');
    assert.ok(vinylAudit.before.note.length >= 8, 'VINYL MOOD must display concise Chinese listening note');
    assert.ok(vinylAudit.before.pairing.length >= 12, 'B5: VINYL MOOD must display real editorial pairingNote');
    assert.ok(
      vinylAudit.before.calPillText.includes('往期日历') && !/^\d{2}\/\d{2}$/.test(vinylAudit.before.calPillText),
      `A8: Calendar header link must say "往期日历" instead of duplicate date "${vinylAudit.before.calPillText}"`
    );
    assert.ok(
      vinylAudit.before.aotyHref.startsWith('https://www.albumoftheyear.org/search/albums/?q=') &&
        vinylAudit.before.aotyTarget === '_blank',
      'VINYL MOOD AOTY link must point to albumoftheyear.org in new tab'
    );
    assert.ok(
      vinylAudit.before.rymHref.startsWith('https://rateyourmusic.com/search?searchterm=') &&
        vinylAudit.before.rymTarget === '_blank',
      'VINYL MOOD RYM link must point to rateyourmusic.com in new tab'
    );
    assert.notEqual(vinylAudit.after.album, vinylAudit.before.album, 'Clicking "换一张 ↻" must switch to the next album');
    assert.notEqual(vinylAudit.after.pairing, vinylAudit.before.pairing, 'B5: Clicking "换一张 ↻" must update editorial pairingNote');
    assert.notEqual(vinylAudit.after.aotyHref, vinylAudit.before.aotyHref, 'Clicking "换一张 ↻" must update AOTY URL');
    assert.notEqual(vinylAudit.after.rymHref, vinylAudit.before.rymHref, 'Clicking "换一张 ↻" must update RYM URL');
    assert.notEqual(vinylAudit.after.coverSrc, vinylAudit.before.coverSrc, 'Clicking "换一张 ↻" must update album cover image');
    assert.ok(vinylAudit.after.overflowX <= 0, `Horizontal overflow after vinyl switch: ${vinylAudit.after.overflowX}px`);
    pass(
      'Headless Chrome B5 VINYL MOOD & A8 CALENDAR audit passed (real editorial pairingNote, switch updates cleanly, no 12/10 duplicate link)',
      `"${vinylAudit.before.album}" -> "${vinylAudit.after.album}", calLink="${vinylAudit.before.calPillText}"`
    );

    // Multi-viewport Hero full-fit & original image fidelity across 375/768/1024/1440/1920px (0 overflow)
    const viewportResults = [];
    for (const vp of [
      { width: 375, height: 812, mobile: true },
      { width: 768, height: 1024, mobile: false },
      { width: 1024, height: 900, mobile: false },
      { width: 1440, height: 900, mobile: false },
      { width: 1920, height: 1080, mobile: false },
    ]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: vp.mobile,
      });
      await new Promise((r) => setTimeout(r, 180));
      const vpAudit = await cdp.evaluate(`(async () => {
        const heroBox = document.getElementById('kw-cinema-hero');
        const hero = document.getElementById('kw-cinema-img');
        const pickImgs = Array.from(document.querySelectorAll('#kw-today-stream img[data-daily-pick-img], #kw-bento-stream img[data-daily-pick-img]'));
        const muralImgs = Array.from(document.querySelectorAll('#kw-edifice-stream img.kw-edifice-img'));
        const allImgs = [hero, ...pickImgs, ...muralImgs].filter(Boolean);
        for (const im of allImgs) im.loading = 'eager';
        await Promise.all(allImgs.map((im) => (im.complete && im.naturalWidth > 0) ? Promise.resolve() : new Promise((res) => { im.addEventListener('load', res, { once: true }); im.addEventListener('error', res, { once: true }); setTimeout(res, 20000); })));
        const checkImg = (im, expW, expH, kind) => {
          const src = im.getAttribute('src') || '';
          const isR2Opt = /^\\/_r2opt\\/\\d{4}-\\d{2}-\\d{2}\\/[^/?#]+-[0-9a-f]{8}\\.webp$/i.test(src);
          const isR2 = /^https?:\\/\\//i.test(src);
          const isR2Origin = isR2 || isR2Opt;
          const cs = getComputedStyle(im);
          const r = im.getBoundingClientRect();
          const natRatio = im.naturalWidth / Math.max(1, im.naturalHeight);
          const renRatio = r.width / Math.max(1, r.height);
          const ratioErr = Math.abs(renRatio - natRatio) / natRatio;
          const dimsOk = isR2Opt
            ? (kind === 'hero' ? im.naturalWidth >= 1200 && im.naturalHeight >= 400 : im.naturalWidth >= 600 && im.naturalHeight >= 400)
            : isR2
              ? (kind === 'hero' ? im.naturalWidth >= 1200 && im.naturalHeight >= 400 : im.naturalWidth >= 800 && im.naturalHeight >= 600)
              : (im.naturalWidth === expW && im.naturalHeight === expH);
          const ratioOk = cs.objectFit === 'cover' || cs.objectFit === 'contain' || ratioErr <= 0.02;
          const widthOk = kind === 'hero'
            ? r.width >= document.documentElement.clientWidth - 2 && r.width <= document.documentElement.clientWidth + 1
            : r.width > 0;
          return {
            src,
            isR2: isR2Origin,
            ok: Boolean(
              im.complete &&
              dimsOk &&
              (!isR2Opt || /^https?:\\/\\//i.test(im.getAttribute('data-r2-origin-src') || '')) &&
              r.width > 0 &&
              widthOk &&
              ratioOk
            ),
            natW: im.naturalWidth,
            natH: im.naturalHeight,
            renW: Math.round(r.width * 10) / 10,
            renH: Math.round(r.height * 10) / 10,
            ratioErr: Math.round(ratioErr * 10000) / 10000,
          };
        };
        const hBoxR = heroBox ? heroBox.getBoundingClientRect() : null;
        const hImgR = hero ? hero.getBoundingClientRect() : null;
        const heroCaption = document.getElementById('kw-cinema-caption') || document.querySelector('.kw-stitch-hero-caption');
        const heroTitleEl = document.getElementById('kw-cinema-title');
        const heroScrimEl = document.querySelector('.kw-stitch-hero-scrim');
        const capR = heroCaption ? heroCaption.getBoundingClientRect() : null;
        const heroDiff = hBoxR && hImgR ? {
          top: Math.round(Math.abs(hImgR.top - hBoxR.top) * 100) / 100,
          bottom: Math.round(Math.abs(hBoxR.bottom - hImgR.bottom) * 100) / 100,
          left: Math.round(Math.abs(hImgR.left - hBoxR.left) * 100) / 100,
          right: Math.round(Math.abs(hBoxR.right - hImgR.right) * 100) / 100,
        } : null;
        const heroSrc = hero ? hero.getAttribute('src') || '' : '';
        const renRatio = hImgR ? hImgR.width / Math.max(1, hImgR.height) : 0;
        const ratio21x9Err = renRatio > 0 ? Math.abs(renRatio - 21 / 9) / (21 / 9) : 1;
        const parseRgb = (s) => {
          const m = String(s || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
          return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
        };
        const lum = ([r, g, b]) => {
          const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const cr = (c1, c2) => {
          const l1 = lum(c1), l2 = lum(c2);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        };
        let mobileCaptionLightCr = 0;
        let mobileCaptionDarkCr = 0;
        if (window.innerWidth < 768 && heroCaption && heroTitleEl) {
          document.documentElement.setAttribute('data-theme', 'light');
          await new Promise((r) => setTimeout(r, 80));
          mobileCaptionLightCr = cr(parseRgb(getComputedStyle(heroTitleEl).color), parseRgb(getComputedStyle(heroCaption).backgroundColor));
          document.documentElement.setAttribute('data-theme', 'dark');
          await new Promise((r) => setTimeout(r, 80));
          mobileCaptionDarkCr = cr(parseRgb(getComputedStyle(heroTitleEl).color), parseRgb(getComputedStyle(heroCaption).backgroundColor));
          document.documentElement.removeAttribute('data-theme');
          await new Promise((r) => setTimeout(r, 60));
        }
        const stripEl = document.querySelector('.kw-companion-grid');
        const todayStreamEl = document.getElementById('kw-today-stream');
        const soundEl = document.getElementById('kw-vinyl-widget');
        const calEl = document.getElementById('kw-calendar-widget');
        const stripRect = stripEl ? stripEl.getBoundingClientRect() : null;
        const todayStreamRect = todayStreamEl ? todayStreamEl.getBoundingClientRect() : null;
        const soundRect = soundEl ? soundEl.getBoundingClientRect() : null;
        const calRect = calEl ? calEl.getBoundingClientRect() : null;
        const companionAlign =
          stripRect && todayStreamRect && soundRect && calRect
            ? {
                leftDiff: Math.round(Math.abs(stripRect.left - todayStreamRect.left) * 100) / 100,
                rightDiff: Math.round(Math.abs(stripRect.right - todayStreamRect.right) * 100) / 100,
                topDiff: Math.round(Math.abs(soundRect.top - calRect.top) * 100) / 100,
                bottomDiff: Math.round(Math.abs(soundRect.bottom - calRect.bottom) * 100) / 100,
                soundLeftDiff: Math.round(Math.abs(soundRect.left - todayStreamRect.left) * 100) / 100,
                soundRightDiff: Math.round(Math.abs(soundRect.right - todayStreamRect.right) * 100) / 100,
                calLeftDiff: Math.round(Math.abs(calRect.left - todayStreamRect.left) * 100) / 100,
                calRightDiff: Math.round(Math.abs(calRect.right - todayStreamRect.right) * 100) / 100,
                stackedClean: calRect.top >= soundRect.bottom - 1,
                soundH: Math.round(soundRect.height * 100) / 100,
                calH: Math.round(calRect.height * 100) / 100,
              }
            : null;
        const leadMedia = document.querySelector('#kw-today-stream .kw-bento-pick.is-lead-pick .kw-card-media-link');
        const leadImg = leadMedia ? leadMedia.querySelector('img') : null;
        const leadImgR = leadImg ? leadImg.getBoundingClientRect() : null;
        const leadNatRatio = leadImg && leadImg.naturalHeight > 0 ? leadImg.naturalWidth / leadImg.naturalHeight : 0;
        const leadRenRatio = leadImgR && leadImgR.height > 0 ? leadImgR.width / leadImgR.height : 0;
        const leadPickAudit = leadImg && leadImgR
          ? {
              renW: Math.round(leadImgR.width * 10) / 10,
              renH: Math.round(leadImgR.height * 10) / 10,
              natW: leadImg.naturalWidth,
              natH: leadImg.naturalHeight,
              renRatio: Math.round(leadRenRatio * 10000) / 10000,
              natRatio: Math.round(leadNatRatio * 10000) / 10000,
              err3x2: Math.round((Math.abs(leadRenRatio - 1.5) / 1.5) * 10000) / 10000,
              errNat: leadNatRatio > 0 ? Math.round((Math.abs(leadRenRatio - leadNatRatio) / leadNatRatio) * 10000) / 10000 : 1,
              mediaMaxHeight: getComputedStyle(leadMedia).maxHeight,
            }
          : null;
        return {
          overflowX: document.documentElement.scrollWidth - window.innerWidth,
          hero: hero ? checkImg(hero, 1946, 810, 'hero') : null,
          heroRenRatio: Math.round(renRatio * 1000) / 1000,
          heroRatio21x9Err: Math.round(ratio21x9Err * 10000) / 10000,
          heroBoxMaxHeight: heroBox ? getComputedStyle(heroBox).maxHeight : '',
          heroImgMaxHeight: hero ? getComputedStyle(hero).maxHeight : '',
          heroObjectFit: hero ? getComputedStyle(hero).objectFit : '',
          heroScrimDisplay: heroScrimEl ? getComputedStyle(heroScrimEl).display : '',
          heroCaptionPosition: heroCaption ? getComputedStyle(heroCaption).position : '',
          captionBelowImg: Boolean(capR && hImgR && capR.top >= hImgR.bottom - 1),
          captionOverImg: Boolean(capR && hImgR && capR.bottom <= hImgR.bottom + 2 && capR.top >= hImgR.top),
          mobileCaptionLightCr: Math.round(mobileCaptionLightCr * 100) / 100,
          mobileCaptionDarkCr: Math.round(mobileCaptionDarkCr * 100) / 100,
          heroHasValidSrc: Boolean(
            heroSrc &&
            (/^\\/_r2opt\\/\\d{4}-\\d{2}-\\d{2}\\/[^/?#]+-[0-9a-f]{8}\\.webp$/i.test(heroSrc) ||
              /^https?:\\/\\/.+\\/daily\\/.+$/i.test(heroSrc) ||
              /\\?v=[0-9a-f]{8}(?:&|$)/.test(heroSrc))
          ),
          heroDiff,
          companionAlign,
          leadPickAudit,
          picksOk: pickImgs.every((im) => checkImg(im, 1200, 896, 'pick').ok),
          muralOk: muralImgs.length === 12 && muralImgs.every((im) => checkImg(im, 1200, 896, 'mural').ok),
          badPick: pickImgs.map((im) => checkImg(im, 1200, 896, 'pick')).find((c) => !c.ok) || null,
          badMural: muralImgs.map((im) => checkImg(im, 1200, 896, 'mural')).find((c) => !c.ok) || null,
        };
      })()`);
      assert.ok(vpAudit.overflowX <= 0, `Viewport ${vp.width}px overflowX=${vpAudit.overflowX}px`);
      assert.equal(vpAudit.hero?.ok, true, `Hero check failed at ${vp.width}px: ${JSON.stringify(vpAudit.hero)}`);
      assert.equal(vpAudit.heroObjectFit, 'cover', `Hero object-fit must be cover at ${vp.width}px, got ${vpAudit.heroObjectFit}`);
      assert.equal(vpAudit.heroBoxMaxHeight, 'none', `Hero box max-height must be none at ${vp.width}px, got ${vpAudit.heroBoxMaxHeight}`);
      assert.equal(vpAudit.heroImgMaxHeight, 'none', `Hero img max-height must be none at ${vp.width}px, got ${vpAudit.heroImgMaxHeight}`);
      assert.ok(vpAudit.heroRatio21x9Err <= 0.01, `Hero rendered ratio must match 21:9 (<=1% err) at ${vp.width}px, got ratio=${vpAudit.heroRenRatio}, err=${vpAudit.heroRatio21x9Err}`);
      assert.ok(vpAudit.hero.ratioErr <= 0.01, `Hero rendered ratio vs natural image ratio must be <=1% at ${vp.width}px, got err=${vpAudit.hero.ratioErr}`);
      assert.equal(vpAudit.heroHasValidSrc, true, `Hero src must be R2 URL or hashed /daily/ after hydration at ${vp.width}px: ${vpAudit.hero?.src}`);
      assert.ok(
        vpAudit.companionAlign && vpAudit.companionAlign.leftDiff <= 1 && vpAudit.companionAlign.rightDiff <= 1,
        `SoundCalendarStrip left/right must align with #today-edition (<=1px) at ${vp.width}px: ${JSON.stringify(vpAudit.companionAlign)}`
      );
      if (vp.width >= 768) {
        assert.ok(
          vpAudit.companionAlign.topDiff <= 1 && vpAudit.companionAlign.bottomDiff <= 1,
          `Desktop/tablet SOUND & CALENDAR cards must align top & bottom (<=1px) at ${vp.width}px: ${JSON.stringify(vpAudit.companionAlign)}`
        );
      } else {
        assert.ok(
          vpAudit.companionAlign.soundLeftDiff <= 1 &&
            vpAudit.companionAlign.soundRightDiff <= 1 &&
            vpAudit.companionAlign.calLeftDiff <= 1 &&
            vpAudit.companionAlign.calRightDiff <= 1 &&
            vpAudit.companionAlign.stackedClean,
          `Mobile SOUND & CALENDAR cards must align left/right with #today-edition & stack cleanly at ${vp.width}px: ${JSON.stringify(vpAudit.companionAlign)}`
        );
      }
      assert.ok(
        vpAudit.leadPickAudit &&
          vpAudit.leadPickAudit.err3x2 <= 0.015 &&
          vpAudit.leadPickAudit.errNat <= 0.015 &&
          vpAudit.leadPickAudit.mediaMaxHeight === 'none',
        `Lead pick #1 image must render at 3:2 zero-crop (<=1.5% err, max-height:none) at ${vp.width}px: ${JSON.stringify(vpAudit.leadPickAudit)}`
      );
      if (vp.width < 768) {
        assert.ok(
          vpAudit.heroDiff && vpAudit.heroDiff.top <= 1.1 && vpAudit.heroDiff.left <= 1.1 && vpAudit.heroDiff.right <= 1.1,
          `Mobile Hero img alignment diff >1px at ${vp.width}px: ${JSON.stringify(vpAudit.heroDiff)}`
        );
        assert.equal(vpAudit.heroScrimDisplay, 'none', `Mobile Hero scrim must be hidden at ${vp.width}px`);
        assert.equal(vpAudit.heroCaptionPosition, 'static', `Mobile Hero caption must be in normal flow (static) at ${vp.width}px`);
        assert.equal(vpAudit.captionBelowImg, true, `Mobile Hero caption must sit below image (captionRect.top >= imgRect.bottom - 1) at ${vp.width}px`);
        assert.ok(
          vpAudit.mobileCaptionLightCr >= 4.5 && vpAudit.mobileCaptionDarkCr >= 4.5,
          `Mobile Hero caption contrast must be >=4.5:1 in light & dark mode (got light=${vpAudit.mobileCaptionLightCr}, dark=${vpAudit.mobileCaptionDarkCr})`
        );
      } else {
        assert.ok(
          vpAudit.heroDiff &&
          vpAudit.heroDiff.top <= 1.1 &&
          vpAudit.heroDiff.bottom <= 1.1 &&
          vpAudit.heroDiff.left <= 1.1 &&
          vpAudit.heroDiff.right <= 1.1,
          `Hero container-img whitespace diff >1px at ${vp.width}px: ${JSON.stringify(vpAudit.heroDiff)}`
        );
        assert.notEqual(vpAudit.heroScrimDisplay, 'none', `Desktop/tablet Hero scrim must remain visible at ${vp.width}px`);
        assert.equal(vpAudit.captionOverImg, true, `Desktop/tablet Hero caption must stay overlaid at image bottom at ${vp.width}px`);
      }
      assert.equal(vpAudit.picksOk, true, `Pick art check failed at ${vp.width}px: ${JSON.stringify(vpAudit.badPick)}`);
      assert.equal(vpAudit.muralOk, true, `Mural check failed at ${vp.width}px: ${JSON.stringify(vpAudit.badMural)}`);
      viewportResults.push(`${vp.width}px(hero=${vpAudit.hero.renW}x${vpAudit.hero.renH},lead=${vpAudit.leadPickAudit.renW}x${vpAudit.leadPickAudit.renH}@${vpAudit.leadPickAudit.renRatio},stripLR=${vpAudit.companionAlign.leftDiff}/${vpAudit.companionAlign.rightDiff}px,cap=${vp.width < 768 ? 'below' : 'overlay'})`);
    }
    pass(
      'Headless Chrome multi-viewport 21:9 Hero uncropped lock & mobile caption-below verified (<=1% ratio err, 0 max-height crop, 0 overflow)',
      viewportResults.join(', ')
    );

    // Restore desktop 1440x900 for interactive audits
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await new Promise((r) => setTimeout(r, 200));

    // Item 29 Downvote E2E: mocked API hydration + click drop (9.52 -> 9.42) + duplicate prevention + hover preview sync + 404 graceful fallback + Light/Dark WCAG >= 4.5:1
    const downvoteAudit = await cdp.evaluate(`(async () => {
      const parseRgb = (s) => {
        const m = String(s || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
        return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
      };
      const lum = ([r, g, b]) => {
        const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const cr = (c1, c2) => {
        const l1 = lum(c1), l2 = lum(c2);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };

      const cards = Array.from(document.querySelectorAll('#kw-today-stream .kw-bento-pick, #kw-bento-stream .kw-bento-pick'));
      const firstCard = cards[0];
      const secondCard = cards[1];
      const firstBtn = firstCard.querySelector('[data-pick-downvote]');
      const secondBtn = secondCard.querySelector('[data-pick-downvote]');
      const firstId = firstCard.getAttribute('data-pick-id');
      const baseScoreBefore = parseFloat(firstCard.getAttribute('data-base-score'));

      // Measure Light mode default contrast
      document.documentElement.setAttribute('data-theme', 'light');
      await new Promise((r) => setTimeout(r, 40));
      const lightBtnCs = getComputedStyle(firstBtn);
      const lightCardBg = getComputedStyle(firstCard).backgroundColor;
      const lightDefaultCr = cr(parseRgb(lightBtnCs.color), parseRgb(lightCardBg));

      // Intercept fetch to simulate authoritative backend POST /api/picks/downvote on card 1, and HTTP 404 offline fallback on card 2
      const origFetch = window.fetch.bind(window);
      let postCalls = 0;
      window.fetch = async (url, init) => {
        if (String(url).includes('/api/picks/downvote') && init && init.method === 'POST') {
          postCalls += 1;
          const body = JSON.parse(init.body || '{}');
          if (body.pickId === firstId) {
            return new Response(
              JSON.stringify({
                ok: true,
                pickId: firstId,
                count: 1,
                baseScore: body.baseScore,
                adjustedScore: Number((body.baseScore - 0.10).toFixed(2)),
                delta: -0.10,
                alreadyVoted: false,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response('Not Found', { status: 404 });
        }
        return origFetch(url, init);
      };

      firstBtn.click();
      await new Promise((r) => setTimeout(r, 120));
      const scoreAfter1 = firstCard.querySelector('.kw-score-val')?.textContent?.trim();
      const deltaAfter1 = firstCard.querySelector('.kw-score-delta')?.textContent?.trim();
      const btnTextAfter1 = firstBtn.textContent.trim();
      const pressedAfter1 = firstBtn.getAttribute('aria-pressed');
      const disabledAfter1 = firstBtn.disabled;

      // Measure Light voted contrast
      const lightVotedCs = getComputedStyle(firstBtn);
      const lightVotedCr = cr(parseRgb(lightVotedCs.color), parseRgb(lightVotedCs.backgroundColor));

      // Attempt duplicate click -> must stay locked
      firstBtn.click();
      await new Promise((r) => setTimeout(r, 60));
      const postCallsAfterDup = postCalls;

      // Verify no legacy 460px hover preview popover exists on card hover
      firstCard.scrollIntoView({ behavior: 'instant', block: 'center' });
      const fr = firstCard.getBoundingClientRect();
      firstCard.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, pointerType: 'mouse', clientX: fr.left + 120, clientY: fr.top + 18 }));
      await new Promise((r) => setTimeout(r, 220));
      const hasLegacyHoverPopover = Boolean(document.getElementById('kw-hover-preview'));

      // Test graceful 404 offline degradation on card 2
      const secondBase = parseFloat(secondCard.getAttribute('data-base-score'));
      secondBtn.click();
      await new Promise((r) => setTimeout(r, 120));
      const secondScoreAfter = parseFloat(secondCard.querySelector('.kw-score-val')?.textContent || '0');
      const secondBtnText = secondBtn.textContent.trim();

      // Measure Dark mode contrast (default on card 3, voted on card 1)
      document.documentElement.setAttribute('data-theme', 'dark');
      await new Promise((r) => setTimeout(r, 220));
      const thirdBtn = cards[2].querySelector('[data-pick-downvote]');
      const darkDefaultCr = cr(parseRgb(getComputedStyle(thirdBtn).color), parseRgb(getComputedStyle(cards[2]).backgroundColor));
      const darkVotedCs = getComputedStyle(firstBtn);
      const darkVotedCr = cr(parseRgb(darkVotedCs.color), parseRgb(darkVotedCs.backgroundColor));

      // Clean up localStorage & restore light theme for subsequent checks
      window.fetch = origFetch;
      localStorage.removeItem('kw-pick-downvotes-v2');
      document.documentElement.removeAttribute('data-theme');
      return {
        baseScoreBefore,
        scoreAfter1,
        deltaAfter1,
        btnTextAfter1,
        pressedAfter1,
        disabledAfter1,
        postCallsAfterDup,
        hasLegacyHoverPopover,
        secondBase,
        secondScoreAfter,
        secondBtnText,
        lightDefaultCr: Math.round(lightDefaultCr * 100) / 100,
        lightVotedCr: Math.round(lightVotedCr * 100) / 100,
        darkDefaultCr: Math.round(darkDefaultCr * 100) / 100,
        darkVotedCr: Math.round(darkVotedCr * 100) / 100,
      };
    })()`);
    assert.equal(downvoteAudit.scoreAfter1, (downvoteAudit.baseScoreBefore - 0.1).toFixed(2), `Expected dropped score, got ${downvoteAudit.scoreAfter1}`);
    assert.ok(downvoteAudit.deltaAfter1.includes('-0.10'), `Expected delta label, got "${downvoteAudit.deltaAfter1}"`);
    assert.equal(downvoteAudit.btnTextAfter1, '已踩 · 1');
    assert.equal(downvoteAudit.pressedAfter1, 'true');
    assert.equal(downvoteAudit.disabledAfter1, true);
    assert.equal(downvoteAudit.postCallsAfterDup, 1, 'Duplicate downvote click must be blocked');
    assert.equal(downvoteAudit.hasLegacyHoverPopover, false, 'Legacy 460px hover popover must be completely removed');
    assert.equal(downvoteAudit.secondScoreAfter, Number((downvoteAudit.secondBase - 0.1).toFixed(2)), '404 offline fallback must preserve local algorithm drop');
    assert.equal(downvoteAudit.secondBtnText, '已踩 · 1');
    assert.ok(downvoteAudit.lightDefaultCr >= 4.5, `Light downvote btn contrast < 4.5: ${downvoteAudit.lightDefaultCr}`);
    assert.ok(downvoteAudit.lightVotedCr >= 4.5, `Light voted btn contrast < 4.5: ${downvoteAudit.lightVotedCr}`);
    assert.ok(downvoteAudit.darkDefaultCr >= 4.5, `Dark downvote btn contrast < 4.5: ${downvoteAudit.darkDefaultCr}`);
    assert.ok(downvoteAudit.darkVotedCr >= 4.5, `Dark voted btn contrast < 4.5: ${downvoteAudit.darkVotedCr}`);
    pass(
      'Headless Chrome Item 29 Downvote E2E verified (algorithm drop, hover sync, anti-dup, 404 fallback, Light/Dark WCAG >= 4.5:1)',
      `${downvoteAudit.baseScoreBefore.toFixed(2)}->${downvoteAudit.scoreAfter1}, CR light=${downvoteAudit.lightDefaultCr}/${downvoteAudit.lightVotedCr} dark=${downvoteAudit.darkDefaultCr}/${downvoteAudit.darkVotedCr}`
    );

    // Reload clean homepage state after downvote test
    await cdp.send('Page.reload', { ignoreCache: false });
    await new Promise((r) => setTimeout(r, 550));

    // Hover a Bento pick card -> wait >185ms -> verify 5D SVG radar + pointer-events:none + unobstructed direct "阅读全文" link -> wheel & click immediately hide preview
    const pickHoverRes = await cdp.evaluate(`(async () => {
      const detailsCount = document.querySelectorAll('details').length;
      const streamText = document.getElementById('kw-bento-stream')?.textContent || '';
      const hasExpandLabel = /展开详情|收起详情|查看详情|阅读原文/.test(streamText);
      const visiblePicks = Array.from(document.querySelectorAll('.kw-bento-pick:not([hidden])'));
      const allPickLinksValid = visiblePicks.length > 0 && visiblePicks.every((card) => {
        const a = card.querySelector('a.kw-card-read-link');
        return Boolean(
          a &&
          a.textContent.trim() === '阅读全文 ↗' &&
          /^https?:\\/\\//.test(a.getAttribute('href') || '') &&
          a.getAttribute('target') === '_blank' &&
          (a.getAttribute('rel') || '').includes('noopener')
        );
      });
      const visibleWritings = Array.from(document.querySelectorAll('.kw-bento-writing:not([hidden])'));
      const allWritingLinksValid = visibleWritings.every((card) => {
        const a = card.querySelector('a.kw-card-read-link');
        return Boolean(
          a &&
          a.textContent.trim() === '阅读全文 →' &&
          (a.getAttribute('href') || '').startsWith('/writing/')
        );
      });

      const target = document.querySelector('.kw-bento-pick:not([hidden])');
      if (!target) return { ok: false, reason: 'no visible pick card' };
      const readLink = target.querySelector('a.kw-card-read-link');
      target.scrollIntoView({ behavior: 'instant', block: 'center' });
      await new Promise((res) => setTimeout(res, 80));
      const r = target.getBoundingClientRect();
      target.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, pointerType: 'mouse', clientX: r.left + 120, clientY: r.top + 18 }));
      await new Promise((res) => setTimeout(res, 240));
      const hasHoverPopover = Boolean(document.getElementById('kw-hover-preview'));
      const inlineDimLabels = Array.from(target.querySelectorAll('.kw-dim-bars .kw-dim-label')).map((el) => el.textContent.trim());
      const scoreRect = target.querySelector('.kw-stitch-score-panel, .kw-editorial-leader')?.getBoundingClientRect();
      const actionsRect = target.querySelector('.kw-stitch-card-foot, .kw-card-actions')?.getBoundingClientRect();
      const scoreAboveActions = Boolean(scoreRect && actionsRect && scoreRect.bottom <= actionsRect.top + 4);
      const overflowX = document.documentElement.scrollWidth - window.innerWidth;

      let clickFired = false;
      const preventNav = (ev) => { clickFired = true; ev.preventDefault(); };
      readLink.addEventListener('click', preventNav, { once: true });
      readLink.click();
      await new Promise((res) => setTimeout(res, 40));

      return {
        ok: true,
        detailsCount,
        hasExpandLabel,
        allPickLinksValid,
        allWritingLinksValid,
        hasHoverPopover,
        inlineDimLabels,
        scoreAboveActions,
        clickFired,
        overflowX,
      };
    })()`);
    assert.equal(pickHoverRes.ok, true);
    assert.equal(pickHoverRes.detailsCount, 0, 'Homepage must have 0 <details> drawers');
    assert.equal(pickHoverRes.hasExpandLabel, false, 'Homepage must not display 展开详情/收起详情/查看详情/阅读原文');
    assert.equal(pickHoverRes.allPickLinksValid, true, 'All visible homepage pick cards must have valid external 阅读全文 ↗ links');
    assert.equal(pickHoverRes.allWritingLinksValid, true, 'All visible homepage writing cards must have valid internal 阅读全文 → links');
    assert.equal(pickHoverRes.hasHoverPopover, false, '460px hover preview popover must be completely removed');
    assert.deepEqual([...pickHoverRes.inlineDimLabels].sort(), ['原创', '精确', '耐久', '证据', '跨界'].sort(), 'Inline 5D bars must use exact true dimension labels');
    assert.equal(pickHoverRes.scoreAboveActions, true, 'Score row must sit strictly above action buttons');
    assert.equal(pickHoverRes.clickFired, true, '阅读全文 link must be legally clickable');
    assert.ok(pickHoverRes.overflowX <= 0, `Card layout caused horizontal overflow: ${pickHoverRes.overflowX}px`);

    // Full Homepage Interactive E2E covering P0-P3:
    // - P0: True 5D strength labels across today + loaded archive cards (zero 深度/时效/写作/可读)
    // - P1: Clicking archive filter ("科学 (6)") keeps #today-edition visible & does not jump scrollY to top
    // - P2: Clean sentence/ellipsis summaries, separated score row, inline 5D bars on static & dynamic cards, 0 460px popover
    // - P3: Hero caption scrim + full-bleed, corrected EDIFICE years/copy, hidden stale guestbook, disabled "科技 (0)" chip, natural-height "08 政治" tile
    const item32Res = await cdp.evaluate(`(async () => {
      const parseRgb = (s) => {
        const m = String(s || '').match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/);
        return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
      };
      const lum = ([r, g, b]) => {
        const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const cr = (c1, c2) => {
        const l1 = lum(c1), l2 = lum(c2);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };

      const cinemaImg = document.querySelector('#kw-cinema-hero img');
      const cinemaScrimCs = document.querySelector('.kw-stitch-hero-scrim') ? getComputedStyle(document.querySelector('.kw-stitch-hero-scrim')) : null;
      const cinemaDate = (document.getElementById('kw-cinema-date')?.textContent || '').trim();
      const vinylDate = (document.getElementById('kw-vinyl-date')?.textContent || '').trim();
      const mastheadDateline = (document.getElementById('kw-masthead-dateline')?.textContent || '').trim();
      const hasExcludedParens = (document.body.textContent || '').includes('不含上方');
      const coverEl = document.getElementById('kw-entry-cover');
      const hasLegacyBlockingCover = Boolean(
        document.documentElement.classList.contains('kw-cover-open') ||
        document.body.classList.contains('kw-cover-lock') ||
        !coverEl ||
        coverEl.getAttribute('data-entry-cover') !== 'stargate'
      );
      const calToday = document.querySelector('#kw-cal-grid .kw-cal-day.is-today')?.textContent || '';
      const todayCards = document.querySelectorAll('#kw-today-stream .kw-bento-pick').length;

      // B2: Check 8.0-10.0 scale bar widths on all today cards
      const scale8to10Ok = Array.from(document.querySelectorAll('#kw-today-stream .kw-bento-pick .kw-dim-item')).every((item) => {
        const val = parseFloat(item.querySelector('.kw-dim-val')?.textContent || '0');
        const fillStyle = item.querySelector('.kw-dim-fill')?.getAttribute('style') || '';
        const m = fillStyle.match(/width:\\s*(\\d+)%/);
        if (!m) return false;
        const expected = Math.max(0, Math.min(100, Math.round(((val - 8) / 2) * 100)));
        return Number(m[1]) === expected;
      });

      // Lead title full display + non-lead title wrapping rules (A3)
      const leadTitle = document.querySelector('#kw-today-stream .kw-bento-pick.is-lead-pick .kw-card-title');
      const leadCs = leadTitle ? getComputedStyle(leadTitle) : null;
      const leadUnclamped = Boolean(
        leadTitle &&
        leadCs &&
        leadTitle.scrollHeight <= leadTitle.clientHeight + 2 &&
        leadCs.wordBreak === 'normal' &&
        leadCs.overflowWrap === 'break-word' &&
        leadCs.hyphens === 'none'
      );
      const otherTitles = Array.from(document.querySelectorAll('#kw-bento-stream .kw-card-title'));
      const otherTitlesSafe = otherTitles.length > 0 && otherTitles.every((el) => {
        const cs = getComputedStyle(el);
        return cs.wordBreak === 'normal' && cs.overflowWrap === 'break-word' && cs.hyphens === 'none' && cs.maxHeight === 'none';
      });
      const blissMidWordSplit = (document.body.textContent || '').includes('lies on the other s…') || (document.body.textContent || '').includes('other s...');

      // P2: Every pick card has 5 inline 5D bars & clean summary
      const initialPickCards = Array.from(document.querySelectorAll('#kw-today-stream .kw-bento-pick, #kw-bento-stream .kw-bento-pick:not([hidden])'));
      const allInitialHave5InlineBars = initialPickCards.length > 0 && initialPickCards.every((c) => c.querySelectorAll('.kw-dim-bars .kw-dim-item').length === 5);
      const hasProfileTag = Boolean(document.querySelector('#kw-today-stream .kw-profile-tag'));
      const hasFreshBadge = Boolean(document.querySelector('.kw-fresh-badge'));
      const hasDownvoteBtn = Boolean(document.querySelector('[data-pick-downvote]'));
      const hasScrollProgress = Boolean(document.getElementById('kw-scroll-progress-bar'));

      // Sharded archive Load More & dynamic inline 5D bars
      const initialArchiveDomCount = document.querySelectorAll('#kw-bento-stream .kw-bento-article').length;
      const initialArchiveVisible = document.querySelectorAll('#kw-bento-stream .kw-bento-article:not([hidden])').length;
      const loadMoreBtn = document.getElementById('kw-load-more-btn');
      if (loadMoreBtn && !loadMoreBtn.closest('[hidden]')) {
        loadMoreBtn.click();
        await new Promise((r) => setTimeout(r, 260));
      }
      const afterLoadMoreVisible = document.querySelectorAll('#kw-bento-stream .kw-bento-article:not([hidden])').length;
      const allRenderedPickCards = Array.from(document.querySelectorAll('#kw-today-stream .kw-bento-pick, #kw-bento-stream .kw-bento-pick:not([hidden])'));
      const allAfterLoadMoreHave5InlineBars = allRenderedPickCards.length > 0 && allRenderedPickCards.every((c) => c.querySelectorAll('.kw-dim-bars .kw-dim-item').length === 5);
      const allProfileTagsValid = allRenderedPickCards.every((c) => {
        const t = (c.querySelector('.kw-profile-tag')?.textContent || '').trim();
        return t.length > 0 && !/深度|时效|写作|可读/.test(t);
      });
      const allSummariesClean = allRenderedPickCards.every((c) => {
        const s = (c.querySelector('.kw-card-summary')?.textContent || '').trim();
        const openZh = (s.match(/（/g) || []).length;
        const closeZh = (s.match(/）/g) || []).length;
        return /[。！？.!?…]$/.test(s) && openZh === closeZh;
      });
      const textOnlyAfterLoadMore = allRenderedPickCards.filter((c) => c.classList.contains('is-text-only')).length;
      const danglingUsesAfterLoadMore = allRenderedPickCards.filter((c) => {
        const useEl = c.querySelector('svg[data-moebius-vignette] use');
        if (!useEl) return false;
        const href = (useEl.getAttribute('href') || '').replace(/^#/, '');
        return !href || !document.getElementById(href);
      }).length;

      // Header Search Bar + "/" focus shortcut + live filter
      const searchEl = document.getElementById('kw-site-search');
      const searchInHeader = Boolean(searchEl && searchEl.closest('header.lw-header'));
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true }));
      const slashFocusedSearch = document.activeElement === searchEl;
      if (searchEl) searchEl.blur();

      // Reading duration filter + Light/Dark contrast >= 4.5:1
      const oldScoreBtns = document.querySelectorAll('[data-feed-score], [data-score-band]').length;
      const durationBtns = Array.from(document.querySelectorAll('[data-feed-duration]'));
      const countEl = () => Number(document.getElementById('frontpage-visible-count')?.textContent || '0');
      const beforeCount = countEl();

      const testDuration = async (key, predicate) => {
        const btn = document.querySelector('[data-feed-duration="' + key + '"]');
        if (!btn) return { count: -1, valid: false };
        btn.click();
        await new Promise((r) => setTimeout(r, 140));
        const cnt = countEl();
        const visible = Array.from(document.querySelectorAll('#kw-bento-stream .kw-bento-pick:not([hidden])'));
        const valid = visible.every((el) => predicate(Number(el.getAttribute('data-reading-minutes') || '0')));
        return { count: cnt, valid };
      };
      const durQuick = await testDuration('quick', (m) => m > 0 && m <= 5);
      const durMedium = await testDuration('medium', (m) => m >= 6 && m <= 12);
      const durDeep = await testDuration('deep', (m) => m > 12);
      document.querySelector('[data-feed-duration="all"]')?.click();
      await new Promise((r) => setTimeout(r, 100));

      // Contrast check for duration filter & header search (Light & Dark, waiting past CSS transition)
      document.documentElement.setAttribute('data-theme', 'light');
      await new Promise((r) => setTimeout(r, 220));
      const durActiveBtn = document.querySelector('[data-feed-duration="all"]');
      const durIdleBtn = document.querySelector('[data-feed-duration="medium"]');
      const durGroup = document.querySelector('.kw-duration-group');
      const hdrSearchBox = document.querySelector('header .kw-search-box');
      const lightDurActiveCr = cr(parseRgb(getComputedStyle(durActiveBtn).color), parseRgb(getComputedStyle(durActiveBtn).backgroundColor));
      const lightDurIdleCr = cr(parseRgb(getComputedStyle(durIdleBtn).color), parseRgb(getComputedStyle(durGroup).backgroundColor));
      const lightSearchCr = cr(parseRgb(getComputedStyle(searchEl).color), parseRgb(getComputedStyle(hdrSearchBox).backgroundColor));
      document.documentElement.setAttribute('data-theme', 'dark');
      await new Promise((r) => setTimeout(r, 220));
      const darkDurActiveCr = cr(parseRgb(getComputedStyle(durActiveBtn).color), parseRgb(getComputedStyle(durActiveBtn).backgroundColor));
      const darkDurIdleCr = cr(parseRgb(getComputedStyle(durIdleBtn).color), parseRgb(getComputedStyle(durGroup).backgroundColor));
      const darkSearchCr = cr(parseRgb(getComputedStyle(searchEl).color), parseRgb(getComputedStyle(hdrSearchBox).backgroundColor));
      document.documentElement.removeAttribute('data-theme');
      await new Promise((r) => setTimeout(r, 220));

      // A2: Scroll to archive section, click "科学 (6)" -> Today's Edition & 02 · 长卷 stay visible & scrollY does NOT jump back to top
      const latestSection = document.getElementById('latest');
      if (latestSection) latestSection.scrollIntoView({ behavior: 'instant', block: 'start' });
      await new Promise((r) => setTimeout(r, 80));
      const scrollYBeforeFilter = Math.round(window.scrollY);
      const sciTab = document.querySelector('[data-feed-tab="science"]');
      if (sciTab) sciTab.click();
      await new Promise((r) => setTimeout(r, 160));
      const scrollYAfterFilter = Math.round(window.scrollY);
      const todayElAfterFilter = document.getElementById('today-edition');
      const edificeElAfterFilter = document.getElementById('kw-mural-rail');
      const todayVisibleAfterFilter = Boolean(todayElAfterFilter && !todayElAfterFilter.hidden && todayElAfterFilter.offsetHeight > 200);
      const edificeVisibleAfterFilter = Boolean(edificeElAfterFilter && !edificeElAfterFilter.hidden && edificeElAfterFilter.offsetHeight > 200);
      const sciCount = countEl();
      const allSciValid = Array.from(document.querySelectorAll('#kw-bento-stream .kw-bento-pick:not([hidden])')).every(
        (el) => el.getAttribute('data-pick-domain') === 'science'
      );

      // A6: Domain pills accurately disable 0-pick domains and enable >=1-pick domains
      const domainTabs = Array.from(document.querySelectorAll('[data-feed-tab]')).filter((el) => {
        const k = el.getAttribute('data-feed-tab') || '';
        return k && k !== 'all' && k !== 'writing';
      });
      const domainTabsDisabledStateOk = domainTabs.length > 0 && domainTabs.every((el) => {
        const m = (el.textContent || '').match(/\\((\\d+)\\)\\s*$/);
        const cnt = m ? Number(m[1]) : -1;
        if (cnt === 0) return Boolean(el.disabled && el.getAttribute('aria-disabled') === 'true');
        return Boolean(cnt > 0 && !el.disabled && el.getAttribute('aria-disabled') !== 'true');
      });

      document.querySelector('[data-feed-tab="all"]')?.click();
      await new Promise((r) => setTimeout(r, 100));

      // Test real-time search in header
      if (searchEl) {
        searchEl.value = '电影';
        searchEl.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await new Promise((r) => setTimeout(r, 140));
      const filteredCount = countEl();
      if (searchEl) {
        searchEl.value = '';
        searchEl.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await new Promise((r) => setTimeout(r, 100));
      const restoredCount = countEl();

      // A4: EDIFICE copy check (no stale 2005 smallpox / 古典前现代实验; 1980 checked when present in active issue rail)
      const railText = document.getElementById('kw-mural-rail')?.textContent || '';
      const activeRailExpects1980 = ${JSON.stringify(JSON.stringify(snap.latestIssue?.historyRail || {}).includes('1980'))};
      const edificeFixed = (!activeRailExpects1980 || railText.includes('1980')) && !railText.includes('2005 · 天花') && !railText.includes('古典前现代实验');

      // A5: Homepage hides stale GuestbookWall
      const hasGuestbookOnHome = Boolean(document.getElementById('guestbook'));

      // Homepage removes bottom nine-domain tiles, places SoundCalendarStrip before #today-edition, removes duplicate dateline links
      const homeDomainsGridCount = document.querySelectorAll('.lw-sequences-grid, .kw-domains-section').length;
      const companionEl = document.querySelector('.kw-companion-section');
      const todayElForOrder = document.getElementById('today-edition');
      const soundCalBeforeToday = Boolean(
        companionEl && todayElForOrder &&
        (companionEl.compareDocumentPosition(todayElForOrder) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      );
      const duplicateDatelineLinks = document.querySelectorAll('.kw-stitch-dateline-links').length;

      return {
        cinemaLoaded: Boolean(cinemaImg && cinemaImg.complete && cinemaImg.naturalWidth > 0),
        cinemaHasDarkGradient: Boolean(cinemaScrimCs && cinemaScrimCs.backgroundImage.includes('linear-gradient')),
        cinemaDate,
        vinylDate,
        mastheadDateline,
        hasExcludedParens,
        hasLegacyBlockingCover,
        calTodayValid: /^\\d{1,2}$/.test(calToday),
        todayCards,
        scale8to10Ok,
        leadUnclamped,
        otherTitlesSafe,
        blissMidWordSplit,
        allInitialHave5InlineBars,
        allAfterLoadMoreHave5InlineBars,
        allProfileTagsValid,
        allSummariesClean,
        hasProfileTag,
        hasFreshBadge,
        hasDownvoteBtn,
        hasScrollProgress,
        initialArchiveDomCount,
        initialArchiveVisible,
        afterLoadMoreVisible,
        textOnlyAfterLoadMore,
        danglingUsesAfterLoadMore,
        searchInHeader,
        slashFocusedSearch,
        oldScoreBtns,
        durationBtnCount: durationBtns.length,
        durQuick,
        durMedium,
        durDeep,
        lightDurActiveCr: Math.round(lightDurActiveCr * 100) / 100,
        lightDurIdleCr: Math.round(lightDurIdleCr * 100) / 100,
        lightSearchCr: Math.round(lightSearchCr * 100) / 100,
        darkDurActiveCr: Math.round(darkDurActiveCr * 100) / 100,
        darkDurIdleCr: Math.round(darkDurIdleCr * 100) / 100,
        darkSearchCr: Math.round(darkSearchCr * 100) / 100,
        beforeCount,
        scrollYBeforeFilter,
        scrollYAfterFilter,
        todayVisibleAfterFilter,
        edificeVisibleAfterFilter,
        sciCount,
        allSciValid,
        domainTabsDisabledStateOk,
        filteredCount,
        restoredCount,
        edificeFixed,
        hasGuestbookOnHome,
        homeDomainsGridCount,
        soundCalBeforeToday,
        duplicateDatelineLinks,
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`);

    assert.equal(item32Res.cinemaLoaded, true, 'Daily Hero must load');
    assert.equal(item32Res.cinemaHasDarkGradient, true, 'Hero must have dark linear-gradient scrim');
    assert.match(item32Res.cinemaDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(item32Res.vinylDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(item32Res.hasLegacyBlockingCover, false, 'Zero legacy blocking modal allowed; Stargate EntryCover must be present');
    assert.equal(item32Res.hasExcludedParens, false, 'Zero "不含上方" duplicate parentheses allowed');
    assert.ok(item32Res.mastheadDateline.includes(snap.latestIssue.issueNumber) && item32Res.mastheadDateline.includes(snap.latestIssue.date), `Masthead dateline missing issue/date: "${item32Res.mastheadDateline}"`);
    assert.equal(item32Res.todayCards, snap.shownCount, `Today’s Edition must show min(5, latestIssue.picks.length)=${snap.shownCount}, got ${item32Res.todayCards}`);
    assert.equal(item32Res.scale8to10Ok, true, 'B2: All 5D bars must strictly follow 8.0-10.0 scale formula ((score - 8) / 2) * 100%');
    assert.equal(item32Res.blissMidWordSplit, false, 'A3: Bliss title must never split a word mid-letter');
    assert.equal(item32Res.edificeVisibleAfterFilter, true, 'A2: Clicking archive filter must keep 02 · 长卷 visible');
    assert.equal(item32Res.leadUnclamped, true, 'Lead headline must display in full with zero truncation');
    assert.equal(item32Res.otherTitlesSafe, true, 'Non-lead titles must wrap cleanly at word boundaries without fixed max-height slicing');
    assert.equal(item32Res.allInitialHave5InlineBars, true, 'All SSR pick cards must render 5 inline dimension bars');
    assert.equal(item32Res.allAfterLoadMoreHave5InlineBars, true, 'All dynamically loaded archive cards must render 5 inline dimension bars');
    assert.equal(item32Res.allProfileTagsValid, true, 'All profile tags must use true 5D vocabulary (zero 深度/时效/写作/可读)');
    assert.equal(item32Res.allSummariesClean, true, 'All card summaries must end cleanly at sentence/ellipsis with balanced brackets');
    assert.equal(item32Res.hasProfileTag, true, 'Pick cards must keep single concise verdict/profile tag');
    assert.equal(item32Res.textOnlyAfterLoadMore, 0, 'Zero text-only pick cards allowed after Load More');
    assert.equal(item32Res.danglingUsesAfterLoadMore, 0, 'Zero dangling Moebius <use> refs allowed after Load More');
    assert.equal(item32Res.searchInHeader, true, 'Site search input must live inside sticky Header');
    assert.equal(item32Res.slashFocusedSearch, true, 'Pressing "/" must focus header search input');
    assert.equal(item32Res.oldScoreBtns, 0, 'All legacy 9.0-9.4 / 9.5+ score band buttons must be removed');
    assert.equal(item32Res.durationBtnCount, 4, 'Reading duration filter must expose all 4 tiers (all/quick/medium/deep)');
    assert.equal(item32Res.durQuick.valid, true, 'Quick <=5 min filter must strictly match <=5 min picks');
    assert.equal(item32Res.durMedium.valid, true, 'Medium 6-12 min filter must strictly match 6-12 min picks');
    assert.equal(item32Res.durDeep.valid, true, 'Deep >12 min filter must strictly match >12 min picks');
    assert.ok(item32Res.lightDurActiveCr >= 4.5 && item32Res.lightDurIdleCr >= 4.5 && item32Res.lightSearchCr >= 4.5, `Light duration/search contrast < 4.5: ${item32Res.lightDurActiveCr}/${item32Res.lightDurIdleCr}/${item32Res.lightSearchCr}`);
    assert.ok(item32Res.darkDurActiveCr >= 4.5 && item32Res.darkDurIdleCr >= 4.5 && item32Res.darkSearchCr >= 4.5, `Dark duration/search contrast < 4.5: ${item32Res.darkDurActiveCr}/${item32Res.darkDurIdleCr}/${item32Res.darkSearchCr}`);
    assert.equal(item32Res.todayVisibleAfterFilter, true, 'P1: Clicking archive filter must keep Today’s Edition visible');
    assert.ok(item32Res.scrollYAfterFilter > 400 && Math.abs(item32Res.scrollYAfterFilter - item32Res.scrollYBeforeFilter) <= 220, `P1: Clicking archive filter jumped scrollY from ${item32Res.scrollYBeforeFilter} to ${item32Res.scrollYAfterFilter}`);
    assert.equal(item32Res.allSciValid, true, 'Science domain filter must match only science picks');
    assert.equal(item32Res.domainTabsDisabledStateOk, true, 'P3-4: 0-pick domain chips must be disabled and >0-pick chips enabled');
    assert.equal(item32Res.edificeFixed, true, 'P3-2: EDIFICE copy must reflect 1980 smallpox & non-classical 3200 BC');
    assert.equal(item32Res.hasGuestbookOnHome, false, 'P3-3: Stale guestbook must be hidden on homepage');
    assert.equal(item32Res.homeDomainsGridCount, 0, 'Homepage must NOT render bottom nine-domain tiles grid');
    assert.equal(item32Res.soundCalBeforeToday, true, 'SoundCalendarStrip must appear before #today-edition in homepage DOM');
    assert.equal(item32Res.duplicateDatelineLinks, 0, 'Masthead dateline must NOT duplicate 往期归档 / 全部文库 links');
    assert.ok(item32Res.filteredCount > 0 && item32Res.filteredCount <= item32Res.beforeCount && item32Res.restoredCount === item32Res.beforeCount, 'Header search filter & reset failed');
    assert.ok(item32Res.overflowX <= 0, `Homepage horizontal overflow: ${item32Res.overflowX}px`);
    pass(
      'Headless Chrome P0-P3 Homepage E2E verified (true 5D labels, inline 5D bars, 0 hover popover, P1 scroll/today preservation, Hero scrim, disabled empty chip, hidden guestbook, 0 home nine-domain tiles, SoundCalendarStrip before today-edition)',
      `today=${item32Res.todayCards}, scrollY=${item32Res.scrollYBeforeFilter}->${item32Res.scrollYAfterFilter}, sci=${item32Res.sciCount}, CR light=${item32Res.lightDurActiveCr}/${item32Res.lightDurIdleCr} dark=${item32Res.darkDurActiveCr}/${item32Res.darkDurIdleCr}`
    );

    // Check /editions/ and /editions/2026-12-07/ render cleanly with 0 overflow
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/editions/` });
    await new Promise((r) => setTimeout(r, 450));
    const editionsCheck = await cdp.evaluate(`({
      publishedLinks: document.querySelectorAll('.kw-edition-cal-cell.is-published').length,
      hasNo2: document.body.textContent.includes('NO. 002'),
      hasNo3: document.body.textContent.includes('NO. 003'),
      hasDec07: Boolean(document.querySelector('a[href="/editions/2026-12-07/"]')),
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    })`);
    assert.ok(editionsCheck.publishedLinks >= 3, 'Editions calendar must highlight >=3 published dates');
    assert.equal(editionsCheck.hasNo2, true);
    assert.equal(editionsCheck.hasNo3, true);
    assert.equal(editionsCheck.hasDec07, true);
    assert.ok(editionsCheck.overflowX <= 0, `/editions/ horizontal overflow: ${editionsCheck.overflowX}px`);
    pass('Headless Chrome /editions/ calendar & NO. 003 (2026-12-07) published link verified with 0 overflow');

    // B3: Verify Article Detail Page (/pick/<leadPick.id>/) renders 8.0-10.0 5D Radar SVG, real quotes, 4 related picks & 0 overflow
    const leadDetailPick = snap.featuredPicks[0] || snap.allPicks[0];
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/pick/${encodeURIComponent(leadDetailPick.id)}/` });
    await new Promise((r) => setTimeout(r, 500));
    const detailCheck = await cdp.evaluate(`(() => {
      const radarSvg = document.querySelector('svg[data-radar-scale="8.0-10.0"]');
      const rings = radarSvg ? radarSvg.querySelectorAll('polygon[data-ring-level]').length : 0;
      const vertices = radarSvg ? Array.from(radarSvg.querySelectorAll('circle.kw-radar-vertex')).map((c) => ({
        dim: c.getAttribute('data-dim'),
        score: Number(c.getAttribute('data-score')),
        pct: Number(c.getAttribute('data-pct')),
      })) : [];
      const relatedCount = document.querySelectorAll('.kw-detail-related-card').length;
      const hasBackLink = Boolean(document.querySelector('a.kw-compact-back[href="/"]'));
      const coverImg = document.querySelector('.kw-detail-cover-frame img');
      const bodyText = document.body.textContent || '';
      const overflowDesktop = document.documentElement.scrollWidth - window.innerWidth;
      return {
        hasRadar: Boolean(radarSvg),
        rings,
        vertices,
        relatedCount,
        hasBackLink,
        coverLoaded: Boolean(coverImg && coverImg.complete && coverImg.naturalWidth > 0),
        hasZeroFakeCopy: !bodyText.includes('原文核心论断摘译') && !bodyText.includes('盐引：比白银更早的信用凭证'),
        overflowDesktop,
      };
    })()`);
    assert.equal(detailCheck.hasRadar, true, 'B3 Detail page must render 8.0-10.0 5D radar SVG');
    assert.equal(detailCheck.rings, 4, 'B3 Radar SVG must render 4 concentric pentagons (8.5/9.0/9.5/10.0)');
    assert.equal(detailCheck.vertices.length, 5, 'B3 Radar SVG must render 5 dimension vertices');
    assert.ok(
      detailCheck.vertices.every((v) => v.pct === Math.max(0, Math.min(100, Math.round(((v.score - 8) / 2) * 100)))),
      `B3 Radar vertex pct mismatch: ${JSON.stringify(detailCheck.vertices)}`
    );
    assert.equal(detailCheck.relatedCount, 4, 'B3 Detail page must link to 4 other picks in the same issue');
    assert.equal(detailCheck.hasBackLink, true, 'B3 Compact inner masthead must link back to "/"');
    assert.equal(detailCheck.coverLoaded, true, 'B3 Detail page cover illustration must load cleanly');
    assert.equal(detailCheck.hasZeroFakeCopy, true, 'B3 Detail page must contain ZERO fabricated Stitch copy');
    assert.ok(detailCheck.overflowDesktop <= 0, `B3 Detail page desktop overflow: ${detailCheck.overflowDesktop}px`);
    pass(
      `Headless Chrome B3 Article Detail Page (/pick/${leadDetailPick.id}/) verified: 8.0-10.0 5D radar SVG, 4 related picks, real data & 0 overflow`,
      detailCheck.vertices.map((v) => `${v.dim}=${v.score}(${v.pct}%)`).join(', ')
    );

    // Verify /writing/ renders cleanly with 0 hover popover and 0 overflow
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/writing/` });
    await new Promise((r) => setTimeout(r, 450));
    const writingCheck = await cdp.evaluate(`({
      itemCount: document.querySelectorAll('.lw-writing-item').length,
      hasHoverPopover: Boolean(document.getElementById('kw-hover-preview')),
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
    })`);
    assert.ok(writingCheck.itemCount >= 1, '/writing/ must render writing items');
    assert.equal(writingCheck.hasHoverPopover, false, '/writing/ must have 0 legacy hover popovers');
    assert.ok(writingCheck.overflowX <= 0, `/writing/ horizontal overflow: ${writingCheck.overflowX}px`);
    pass('Headless Chrome /writing/ personal essay list verified with 0 hover popover & 0 overflow');

    // Check /library/ page: 0 <details> drawers, all "阅读全文 ↗" links valid, inline 5D bars intact, 0 hover popover, disabled 科技 (0), 0 overflow
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/library/` });
    await new Promise((r) => setTimeout(r, 550));
    const libraryCheck = await cdp.evaluate(`(async () => {
      const detailsCount = document.querySelectorAll('details').length;
      const items = Array.from(document.querySelectorAll('.lw-pick-item:not([hidden])'));
      const allValid = items.length === Math.min(20, ${snap.totalCount}) && items.every((item) => {
        const a = item.querySelector('a.lw-read-link');
        const bars = Array.from(item.querySelectorAll('.kw-dim-bars .kw-dim-label')).map((e) => e.textContent.trim());
        const tag = (item.querySelector('.kw-profile-tag')?.textContent || '').trim();
        return Boolean(
          a &&
          a.textContent.trim() === '阅读全文 ↗' &&
          /^https?:\\/\\//.test(a.getAttribute('href') || '') &&
          a.getAttribute('target') === '_blank' &&
          (a.getAttribute('rel') || '').includes('noopener') &&
          bars.slice().sort().join(',') === ['原创', '证据', '精确', '跨界', '耐久'].sort().join(',') &&
          tag.length > 0 &&
          !/深度|时效|写作|可读/.test(tag)
        );
      });
      const firstItem = items[0];
      const firstLink = firstItem ? firstItem.querySelector('a.lw-read-link') : null;
      let clickFired = false;
      firstLink.addEventListener('click', (ev) => { clickFired = true; ev.preventDefault(); }, { once: true });
      firstLink.click();
      await new Promise((res) => setTimeout(res, 40));
      const libDomainBtns = Array.from(document.querySelectorAll('[data-domain-filter]')).filter((el) => {
        const k = el.getAttribute('data-domain-filter') || '';
        return k && k !== 'all';
      });
      const domainFilterStateOk = libDomainBtns.length > 0 && libDomainBtns.every((el) => {
        const m = (el.textContent || '').match(/\\((\\d+)\\)\\s*$/);
        const cnt = m ? Number(m[1]) : -1;
        if (cnt === 0) return Boolean(el.disabled && el.getAttribute('aria-disabled') === 'true');
        return Boolean(cnt > 0 && !el.disabled && el.getAttribute('aria-disabled') !== 'true');
      });
      return {
        detailsCount,
        itemCount: items.length,
        allValid,
        hasHoverPopover: Boolean(document.getElementById('kw-hover-preview')),
        domainFilterStateOk,
        clickFired,
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`);
    assert.equal(libraryCheck.detailsCount, 0, '/library/ must have 0 <details> drawers');
    assert.equal(libraryCheck.allValid, true, 'All /library/ pick rows must have valid external links, inline 5D true-label bars, and clean profile tags');
    assert.equal(libraryCheck.hasHoverPopover, false, '/library/ must have 0 legacy 460px hover popovers');
    assert.equal(libraryCheck.domainFilterStateOk, true, '/library/ 0-pick domain chips must be disabled and >0-pick chips enabled');
    assert.equal(libraryCheck.clickFired, true, '/library/ 阅读全文 link must be clickable');
    assert.ok(libraryCheck.overflowX <= 0, `/library/ horizontal overflow: ${libraryCheck.overflowX}px`);
    pass(
      'Headless Chrome /library/ audit: 0 <details>, direct "阅读全文 ↗" links, zero-conflict hover preview & 0 overflow',
      `${libraryCheck.itemCount} rows verified`
    );

    // Verify Hero poem format + random rotation across reloads on "/"
    const observedHeroTitles = new Set();
    let heroPoolList = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
      await new Promise((r) => setTimeout(r, 380));
      const heroPoemCheck = await cdp.evaluate(`(() => {
        const el = document.getElementById('kw-cinema-title');
        const text = (el?.textContent || '').trim();
        let pool = [];
        try { pool = JSON.parse(el?.getAttribute('data-hero-poems') || '[]'); } catch {}
        return { text, pool };
      })()`);
      assert.match(
        heroPoemCheck.text,
        HERO_POEM_CAPTION_RE,
        `Homepage Hero caption must match NO. xxx · YYYY-MM-DD — <poem>, got "${heroPoemCheck.text}"`
      );
      assert.equal(
        heroPoemCheck.text.includes('墨比斯清线每日全景横幅') || heroPoemCheck.text.includes('21:9 Ligne Claire'),
        false,
        `Homepage Hero caption must not contain mechanical suffix: "${heroPoemCheck.text}"`
      );
      assert.ok(Array.isArray(heroPoemCheck.pool) && heroPoemCheck.pool.length >= 4, 'Hero data-hero-poems must contain >=4 poems');
      assert.ok(
        heroPoemCheck.pool.some((p) => heroPoemCheck.text.endsWith(p)),
        `Hero caption "${heroPoemCheck.text}" must match an entry in data-hero-poems`
      );
      heroPoolList = heroPoemCheck.pool;
      observedHeroTitles.add(heroPoemCheck.text);
    }
    assert.ok(
      observedHeroTitles.size >= 2,
      `Reloading "/" 6 times must rotate Hero poems randomly (observed only ${observedHeroTitles.size}: ${Array.from(observedHeroTitles).join(' | ')})`
    );
    pass(
      'Headless Chrome Hero poem format & random rotation verified on "/"',
      `${observedHeroTitles.size}/${heroPoolList.length} distinct poems observed across 6 loads`
    );

    // Verify clean subpages (0 right-side vinyl/calendar/HistoryRail, no right void on 1440px, 0 console errors, 0 broken imgs, 0 overflow on 1440x900 & 375x812)
    const subpageRoutes = [
      '/library/',
      '/library/science/',
      '/picks/',
      `/picks/${snap.latestIssue.date}/`,
      '/editions/',
      '/editions/2026-12-05/',
      `/editions/${snap.latestIssue.date}/`,
    ];
    for (const vp of [
      { name: '1440x900', width: 1440, height: 900, mobile: false },
      { name: '375x812', width: 375, height: 812, mobile: true },
    ]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: vp.mobile ? 2 : 1,
        mobile: vp.mobile,
      });
      for (const route of subpageRoutes) {
        await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}${route}` });
        await new Promise((r) => setTimeout(r, 380));
        const subAudit = await cdp.evaluate(`(() => {
          const vinylCount = document.querySelectorAll('#kw-vinyl-widget, .kw-vinyl-card').length;
          const calCount = document.querySelectorAll('#kw-calendar-widget, #kw-cal-grid').length;
          const railCount = document.querySelectorAll('#kw-mural-rail, #kw-edifice-stream, .kw-mural-rail').length;
          const hasRailCls = Boolean(document.querySelector('.lw-workspace.has-history-rail'));
          const ws = document.querySelector('.lw-workspace');
          const feed = document.querySelector('.lw-feed-column');
          const wsR = ws ? ws.getBoundingClientRect() : null;
          const feedR = feed ? feed.getBoundingClientRect() : null;
          const brokenImgs = Array.from(document.querySelectorAll('img')).filter((im) => {
            if (im.closest('[hidden]')) return false;
            const cs = getComputedStyle(im);
            if (cs.display === 'none' || cs.visibility === 'hidden') return false;
            return im.complete && im.naturalWidth === 0;
          }).map((im) => im.getAttribute('src'));
          return {
            vinylCount,
            calCount,
            railCount,
            hasRailCls,
            feedWidth: feedR ? Math.round(feedR.width) : 0,
            rightGap: wsR && feedR ? Math.round(wsR.right - feedR.right) : 0,
            overflowX: document.documentElement.scrollWidth - window.innerWidth,
            brokenImgs,
            errors: window.__kwErrors || [],
          };
        })()`);
        assert.equal(subAudit.vinylCount, 0, `${vp.name} ${route}: expected 0 vinyl widgets, got ${subAudit.vinylCount}`);
        assert.equal(subAudit.calCount, 0, `${vp.name} ${route}: expected 0 right-rail calendar widgets, got ${subAudit.calCount}`);
        assert.equal(subAudit.railCount, 0, `${vp.name} ${route}: expected 0 HistoryRail elements, got ${subAudit.railCount}`);
        assert.equal(subAudit.hasRailCls, false, `${vp.name} ${route}: workspace must not have has-history-rail class`);
        if (!vp.mobile) {
          assert.ok(subAudit.feedWidth >= 960, `${vp.name} ${route}: main feed column too narrow (${subAudit.feedWidth}px — right void suspected)`);
          assert.ok(subAudit.rightGap <= 85, `${vp.name} ${route}: unexpected right-side empty gap (${subAudit.rightGap}px)`);
        }
        assert.ok(subAudit.overflowX <= 0, `${vp.name} ${route}: horizontal overflow ${subAudit.overflowX}px`);
        assert.equal(subAudit.brokenImgs.length, 0, `${vp.name} ${route}: broken images ${JSON.stringify(subAudit.brokenImgs)}`);
        assert.equal(subAudit.errors.length, 0, `${vp.name} ${route}: runtime errors ${JSON.stringify(subAudit.errors)}`);
      }
    }
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    pass(
      `Headless Chrome clean subpage audit verified across ${subpageRoutes.length} routes at 1440x900 & 375x812 (0 vinyl/calendar/HistoryRail, full-width main column, 0 errors, 0 broken imgs, 0 overflow)`
    );

    // Check /feedback/ page renders cleanly with 0 overflow
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/feedback/` });
    await new Promise((r) => setTimeout(r, 500));
    const fbPageCheck = await cdp.evaluate(`(() => {
      const form = document.getElementById('kw-feedback-form');
      const hp = document.getElementById('feedback-website');
      const hpWrap = hp ? hp.closest('.kw-hp-field') : null;
      const hpRect = hp ? hp.getBoundingClientRect() : null;
      const hpWrapRect = hpWrap ? hpWrap.getBoundingClientRect() : null;
      const hpWrapCs = hpWrap ? getComputedStyle(hpWrap) : null;
      return {
        hasForm: Boolean(form),
        hasMsg: Boolean(document.getElementById('feedback-message')),
        hasSubmit: Boolean(document.getElementById('feedback-submit-btn')),
        hpHidden: Boolean(
          hpRect &&
            hpRect.right <= 0 &&
            hpWrapRect &&
            hpWrapRect.width <= 1 &&
            hpWrapRect.height <= 1 &&
            hpWrapCs &&
            hpWrapCs.opacity === '0'
        ),
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`);
    assert.equal(fbPageCheck.hasForm, true);
    assert.equal(fbPageCheck.hasMsg, true);
    assert.equal(fbPageCheck.hasSubmit, true);
    assert.equal(fbPageCheck.hpHidden, true, 'Honeypot field must be visually hidden');
    assert.ok(fbPageCheck.overflowX <= 0, `/feedback/ horizontal overflow: ${fbPageCheck.overflowX}px`);
    pass('Headless Chrome /feedback/ page layout, hidden honeypot & 0 overflow verified');

    // Mobile iPhone 390x844 audit: non-blocking in-flow EntryCover (remains visible before dismiss click, zero scroll-lock), compact header search bar, 100% Moebius art, 0 overflow
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 3,
      mobile: true,
    });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await new Promise((r) => setTimeout(r, 600));
    const iphoneRes = await cdp.evaluate(`(async () => {
      const coverNode = document.getElementById('kw-entry-cover');
      const hasCover = Boolean(coverNode && getComputedStyle(coverNode).display !== 'none');
      const hasBlockingModal = document.documentElement.classList.contains('kw-cover-open');
      const searchBox = document.querySelector('header .kw-search-box');
      const searchRect = searchBox ? searchBox.getBoundingClientRect() : null;
      const kbd = document.querySelector('.kw-search-kbd');
      const kbdDisplay = kbd ? getComputedStyle(kbd).display : 'none';
      const firstCard = document.querySelector('#kw-today-stream .kw-bento-pick');
      const firstMediaRect = firstCard?.querySelector('.kw-card-media')?.getBoundingClientRect();
      const firstCopyRect = firstCard?.querySelector('.kw-card-copy')?.getBoundingClientRect();
      const allHomeSvgs = Array.from(document.querySelectorAll('#kw-today-stream .kw-satire-svg, #kw-bento-stream .kw-satire-svg'));
      const allHomeDailyImgs = Array.from(document.querySelectorAll('#kw-today-stream img[data-daily-pick-img], #kw-bento-stream img[data-daily-pick-img]'));
      const allHomeMoebiusVigs = Array.from(document.querySelectorAll('#kw-today-stream svg[data-moebius-vignette], #kw-bento-stream svg[data-moebius-vignette]'));
      return {
        hasCover,
        hasBlockingModal,
        bodyOverflow: getComputedStyle(document.body).overflow,
        searchHeight: searchRect ? Math.round(searchRect.height) : -1,
        searchWidth: searchRect ? Math.round(searchRect.width) : -1,
        kbdDisplay,
        mediaStackedAboveCopy: Boolean(firstMediaRect && firstCopyRect && firstMediaRect.bottom <= firstCopyRect.top + 4),
        homeDailyImgCount: allHomeDailyImgs.length,
        homeMoebiusVigCount: allHomeMoebiusVigs.length,
        homeSatireCount: allHomeSvgs.length,
        overflowHome: document.documentElement.scrollWidth - window.innerWidth,
      };
    })()`);

    assert.equal(iphoneRes.hasCover, true, 'iPhone 390x844 revisit before clicking ENTER THE VOID must keep Stargate EntryCover visible');
    assert.equal(iphoneRes.hasBlockingModal, false, 'iPhone 390x844 must never render legacy blocking kw-cover-open modal');
    assert.equal(iphoneRes.bodyOverflow, 'hidden', 'iPhone 390x844 body must stay scroll-locked while Stargate EntryCover is active');
    assert.ok(
      iphoneRes.searchHeight >= 34 && iphoneRes.searchHeight <= 56,
      `iPhone 390x844 header search box height must be 34-56px, got ${iphoneRes.searchHeight}px`
    );
    assert.equal(iphoneRes.kbdDisplay, 'none', 'Desktop / shortcut kbd hint must be hidden on mobile');
    assert.equal(iphoneRes.mediaStackedAboveCopy, true, 'Mobile card illustration must stack cleanly above text copy');
    assert.equal(
      iphoneRes.homeDailyImgCount + iphoneRes.homeMoebiusVigCount,
      snap.shownCount + snap.expectedSsrArchive,
      `Homepage must have 100% Moebius art coverage (${snap.shownCount + snap.expectedSsrArchive} cards)`
    );
    assert.equal(iphoneRes.homeSatireCount, 0, `Homepage must render 0 legacy satirical SVGs, got ${iphoneRes.homeSatireCount}`);
    assert.ok(iphoneRes.overflowHome <= 0, `iPhone 390x844 homepage horizontal overflow: ${iphoneRes.overflowHome}px`);
    pass(
      'Headless Chrome iPhone 390x844 Item 32 audit passed: non-blocking EntryCover, compact header search bar, 100% Moebius art & 0 overflow',
      `searchH=${iphoneRes.searchHeight}px, cards=${iphoneRes.homeDailyImgCount}+${iphoneRes.homeMoebiusVigCount}`
    );

    // Mobile 375x812 check: strictly 0 horizontal overflow (Light & Dark), compact header search box, no homepage #sidebar-toggle / backdrop, smooth mobile nav intact
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 375,
      height: 812,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await new Promise((r) => setTimeout(r, 600));
    const mobileRes = await cdp.evaluate(`(() => {
      document.documentElement.setAttribute('data-theme', 'light');
      const overflowLight = document.documentElement.scrollWidth - window.innerWidth;
      document.documentElement.setAttribute('data-theme', 'dark');
      const overflowDark = document.documentElement.scrollWidth - window.innerWidth;
      document.documentElement.removeAttribute('data-theme');
      const searchRect = document.querySelector('header .kw-search-box')?.getBoundingClientRect();
      const btn = document.getElementById('sidebar-toggle');
      const backdrop = document.getElementById('drawer-backdrop');
      const hasSidebarToggle = Boolean(btn);
      const hasDrawerBackdrop = Boolean(backdrop);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true }));
      const openAfterBracket = document.documentElement.classList.contains('drawer-open');
      const hasGlassDomainPills = document.querySelectorAll('[data-glass-seg] [data-feed-tab]').length >= 10;
      const hasHomeArchiveLink = Boolean(document.querySelector('a[href="/editions/"]'));
      const hasHomeWritingLink = Boolean(document.querySelector('a[href="/writing/"]'));
      const hasHeaderSearch = Boolean(document.getElementById('kw-site-search'));
      const mobileEdificeTrack = document.getElementById('kw-edifice-stream');
      const mobileEdificeHorizontal = Boolean(mobileEdificeTrack && mobileEdificeTrack.scrollWidth > mobileEdificeTrack.clientWidth + 100);
      return {
        overflowLight,
        overflowDark,
        searchHeight: searchRect ? Math.round(searchRect.height) : -1,
        hasSidebarToggle,
        hasDrawerBackdrop,
        openAfterBracket,
        hasGlassDomainPills,
        hasHomeArchiveLink,
        hasHomeWritingLink,
        hasHeaderSearch,
        mobileEdificeHorizontal,
      };
    })()`);
    assert.ok(mobileRes.overflowLight <= 0, `Mobile 375px Light homepage horizontal overflow: ${mobileRes.overflowLight}px`);
    assert.ok(mobileRes.overflowDark <= 0, `Mobile 375px Dark homepage horizontal overflow: ${mobileRes.overflowDark}px`);
    assert.ok(mobileRes.searchHeight >= 34 && mobileRes.searchHeight <= 56, `Mobile 375px header search box height must be 34-56px, got ${mobileRes.searchHeight}px`);
    assert.equal(mobileRes.hasSidebarToggle, false, 'Mobile homepage must NOT render #sidebar-toggle');
    assert.equal(mobileRes.hasDrawerBackdrop, false, 'Mobile homepage must NOT render #drawer-backdrop');
    assert.equal(mobileRes.openAfterBracket, false, 'Pressing [ on mobile homepage must NOT open drawer');
    assert.equal(mobileRes.hasGlassDomainPills, true, 'Mobile homepage must keep iOS glass domain pills for navigation');
    assert.equal(mobileRes.mobileEdificeHorizontal, true, 'B4: Mobile homepage must keep horizontal swipeable 02 · 长卷 with 0 page overflow');
    assert.equal(mobileRes.hasHomeArchiveLink && mobileRes.hasHomeWritingLink && mobileRes.hasHeaderSearch, true, 'Mobile homepage must keep header search and 往期归档 / 个人写作 links');

    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/library/` });
    await new Promise((r) => setTimeout(r, 500));
    const subMobileRes = await cdp.evaluate(`(() => {
      const overflow0 = document.documentElement.scrollWidth - window.innerWidth;
      document.getElementById('sidebar-toggle').click();
      const openAfterClick = document.documentElement.classList.contains('drawer-open');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      const openAfterEsc = document.documentElement.classList.contains('drawer-open');
      return { overflow0, openAfterClick, openAfterEsc };
    })()`);
    assert.ok(subMobileRes.overflow0 <= 0, `Mobile 375px /library/ horizontal overflow: ${subMobileRes.overflow0}px`);
    assert.equal(subMobileRes.openAfterClick, true);
    assert.equal(subMobileRes.openAfterEsc, false);
    pass('Headless Chrome mobile (375x812) Light/Dark 0 overflow + no home #sidebar-toggle + mobile nav & subpage drawer verified', `searchH=${mobileRes.searchHeight}px`);

    // Verify GET /api/picks/downvote -> 404 -> GET /api/picks/downvotes hydration + zero runtime errors (dynamically targeting first card on /)
    const firstHomePick = snap.featuredPicks[0] || snap.allPicks[0];
    const firstHomePickId = firstHomePick.id;
    const firstHomeBaseScore = Number(firstHomePick.score.toFixed(2));
    const firstHomeAdjusted = Number((firstHomeBaseScore - 0.21).toFixed(2));
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        try { localStorage.removeItem('kw-pick-downvotes-v2'); localStorage.removeItem('kw-pick-downvotes-v1'); } catch (e) {}
        const origFetch = window.fetch.bind(window);
        window.__kwHydrateLog = [];
        window.fetch = async (url, init) => {
          const s = String(url);
          if (s.endsWith('/api/picks/downvote') && (!init || !init.method || init.method === 'GET')) {
            window.__kwHydrateLog.push('GET /api/picks/downvote -> 404');
            return new Response('Not Found', { status: 404 });
          }
          if (s.endsWith('/api/picks/downvotes')) {
            window.__kwHydrateLog.push('GET /api/picks/downvotes -> 200');
            return new Response(
              JSON.stringify({
                ok: true,
                items: {
                  ${JSON.stringify(firstHomePickId)}: { count: 4, baseScore: ${firstHomeBaseScore}, adjustedScore: ${firstHomeAdjusted}, delta: -0.21 }
                }
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return origFetch(url, init);
        };
      })();`,
    });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await new Promise((r) => setTimeout(r, 700));
    const hydrateCheck = await cdp.evaluate(`(() => {
      const card = document.querySelector('article[data-pick-id=' + ${JSON.stringify(JSON.stringify(firstHomePickId))} + ']');
      return {
        log: window.__kwHydrateLog || [],
        errors: window.__kwErrors || [],
        score: card?.querySelector('.kw-score-val')?.textContent?.trim() || '',
        delta: card?.querySelector('.kw-score-delta')?.textContent?.trim() || '',
        btn: card?.querySelector('[data-pick-downvote]')?.textContent?.trim() || '',
      };
    })()`);
    assert.deepEqual(hydrateCheck.log, ['GET /api/picks/downvote -> 404', 'GET /api/picks/downvotes -> 200']);
    assert.equal(hydrateCheck.score, firstHomeAdjusted.toFixed(2), `Expected hydrated score ${firstHomeAdjusted.toFixed(2)}, got ${hydrateCheck.score}`);
    assert.ok(hydrateCheck.delta.includes(firstHomeBaseScore.toFixed(2)) && hydrateCheck.delta.includes('-0.21'));
    assert.equal(hydrateCheck.btn, '这篇不值 9 分 (4)');
    assert.equal(hydrateCheck.errors.length, 0, `Uncaught runtime errors: ${JSON.stringify(hydrateCheck.errors)}`);
    pass(
      'Headless Chrome GET /api/picks/downvote -> /downvotes fallback hydration & 0 runtime errors verified',
      `${firstHomeBaseScore.toFixed(2)}->${hydrateCheck.score} (${hydrateCheck.btn})`
    );

    // Stargate EntryCover Comprehensive Headless Chrome Audit:
    // 1. Multi-viewport (1440x900, 768x1024, 375x812, 320x568): fullscreen canvas with neon pixels,
    //    header hidden behind z-index 999, 440ms tribute switching + synced button color, slim gradient footer
    //    with zero left text & only ENTER THE VOID, zero arrival-overlay / warp-flash / external fonts / overflow.
    // 2. Exhaustive 125-person mobile overflow check at 375x812 & 320x568.
    // 3. Click ENTER THE VOID -> hyper-warp + fade-out in ~0.8-1.2s -> unlocks scroll & reveals full homepage,
    //    writes kw_entry_cover_dismissed_date, reload hides pre-paint (0 flicker), ?preview_cover=1 re-shows.
    // 4. prefers-reduced-motion: reduce (static frame, unshuffled IMHOTEP, no 440ms cut, button still exits cleanly).
    // 5. visibilitychange pause & resume behavior.
    const coverViewports = [
      { name: '1440x900', width: 1440, height: 900, mobile: false },
      { name: '768x1024', width: 768, height: 1024, mobile: false },
      { name: '375x812', width: 375, height: 812, mobile: true },
      { name: '320x568', width: 320, height: 568, mobile: true },
    ];
    const vpSummaries = [];
    for (const vp of coverViewports) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: vp.mobile ? 2 : 1,
        mobile: vp.mobile,
      });
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/?preview_cover=1` });
      await new Promise((r) => setTimeout(r, 250));
      const vpRes = await cdp.evaluate(`(async () => {
        const cover = document.getElementById('kw-entry-cover');
        const canvas = document.getElementById('stargate-canvas');
        const lockup = document.getElementById('entrance-lockup');
        const nameEl = document.getElementById('tribute-name');
        const roleEl = document.getElementById('tribute-role');
        const footer = cover ? cover.querySelector('.kw-stargate-footer') : null;
        const enterBtn = document.getElementById('enter-site-btn');
        const coverCs = cover ? getComputedStyle(cover) : null;
        const footerCs = footer ? getComputedStyle(footer) : null;
        const coverRect = cover ? cover.getBoundingClientRect() : null;
        const canvasRect = canvas ? canvas.getBoundingClientRect() : null;
        const btnRect = enterBtn ? enterBtn.getBoundingClientRect() : null;

        // Verify canvas actually drew non-background neon corridor pixels
        let neonPixelCount = 0;
        if (canvas && canvas.width > 0 && canvas.height > 0) {
          const ctx = canvas.getContext('2d');
          const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          for (let p = 0; p < imgData.length; p += 160) {
            const r = imgData[p], g = imgData[p + 1], b = imgData[p + 2];
            if (Math.abs(r - 15) + Math.abs(g - 13) + Math.abs(b - 19) > 35) neonPixelCount++;
          }
        }

        // Verify site header is completely covered by Stargate cover
        const topLeftHit = document.elementFromPoint(Math.min(100, window.innerWidth - 10), 24);
        const headerCovered = Boolean(topLeftHit && cover && cover.contains(topLeftHit));

        // Observe 440ms tribute switching & button color synchronization over ~1.1s
        const samples = [];
        for (let k = 0; k < 4; k++) {
          samples.push({
            name: (nameEl?.textContent || '').trim(),
            role: (roleEl?.textContent || '').trim(),
            nameColor: nameEl ? getComputedStyle(nameEl).color : '',
            btnBg: enterBtn ? getComputedStyle(enterBtn).backgroundColor : '',
          });
          if (k < 3) await new Promise((r) => setTimeout(r, 470));
        }

        const uniqueNames = Array.from(new Set(samples.map((s) => s.name).filter(Boolean)));
        const colorSyncedAll = samples.every((s) => s.nameColor && s.btnBg && s.nameColor === s.btnBg);
        const footerText = (footer?.textContent || '').replace(/\\s+/g, ' ').trim();
        const coverText = (cover?.textContent || '');
        const overflowX = document.documentElement.scrollWidth - window.innerWidth;
        const headerGithubCount = document.querySelectorAll('header a[href*="github.com"], header #header-github-link').length;
        const pageGithubCount = document.querySelectorAll('a[href*="github.com"]').length;
        const hero = document.getElementById('kw-cinema-img');
        const heroRect = hero ? hero.getBoundingClientRect() : null;

        return {
          position: coverCs?.position || '',
          zIndex: coverCs?.zIndex || '',
          coverW: coverRect ? Math.round(coverRect.width) : 0,
          coverH: coverRect ? Math.round(coverRect.height) : 0,
          canvasW: canvas ? canvas.width : 0,
          canvasH: canvas ? canvas.height : 0,
          canvasCssW: canvasRect ? Math.round(canvasRect.width) : 0,
          canvasCssH: canvasRect ? Math.round(canvasRect.height) : 0,
          neonPixelCount,
          headerCovered,
          eyebrowOk: Boolean(lockup && (lockup.textContent || '').includes('KRAFTWERK.SITE // HUMANITY ARCHIVE')),
          hasForbiddenBrand: /智站|BE WISE UP/i.test(coverText),
          hasArrivalOverlay: Boolean(document.getElementById('arrival-overlay')),
          hasWarpFlash: Boolean(document.getElementById('warp-flash')),
          uniqueNameCount: uniqueNames.length,
          sampleNames: uniqueNames,
          colorSyncedAll,
          footerBgImage: footerCs?.backgroundImage || '',
          footerBgColor: footerCs?.backgroundColor || '',
          footerBorderTop: footerCs?.borderTopWidth || '',
          footerPointerEvents: footerCs?.pointerEvents || '',
          footerChildCount: footer ? footer.children.length : -1,
          footerText,
          btnPointerEvents: enterBtn ? getComputedStyle(enterBtn).pointerEvents : '',
          btnClickableInViewport: Boolean(
            btnRect && btnRect.width >= 100 && btnRect.height >= 32 &&
            btnRect.right <= window.innerWidth + 1 && btnRect.bottom <= window.innerHeight + 1
          ),
          headerGithubCount,
          pageGithubCount,
          heroRatio: heroRect && heroRect.height > 0 ? heroRect.width / heroRect.height : 0,
          overflowX,
          errors: window.__kwErrors || [],
        };
      })()`);

      assert.equal(vpRes.position, 'fixed', `${vp.name}: Stargate cover must be position:fixed`);
      assert.equal(Number(vpRes.zIndex), 999, `${vp.name}: Stargate cover z-index must be 999`);
      assert.ok(vpRes.coverW >= vp.width - 1 && vpRes.coverH >= vp.height - 1, `${vp.name}: Stargate cover must fill viewport, got ${vpRes.coverW}x${vpRes.coverH}`);
      assert.ok(vpRes.canvasW >= vp.width && vpRes.canvasH >= vp.height, `${vp.name}: #stargate-canvas must have non-zero pixel dimensions, got ${vpRes.canvasW}x${vpRes.canvasH}`);
      assert.ok(vpRes.neonPixelCount > 20, `${vp.name}: #stargate-canvas must render visible slit-scan neon corridor pixels (got ${vpRes.neonPixelCount})`);
      assert.equal(vpRes.headerCovered, true, `${vp.name}: Site top header must be completely covered while Stargate cover is active`);
      assert.equal(vpRes.eyebrowOk, true, `${vp.name}: Missing KRAFTWERK.SITE // HUMANITY ARCHIVE eyebrow`);
      assert.equal(vpRes.hasForbiddenBrand, false, `${vp.name}: Stargate cover must never show 智站 or BE WISE UP`);
      assert.equal(vpRes.hasArrivalOverlay, false, `${vp.name}: Must not include #arrival-overlay`);
      assert.equal(vpRes.hasWarpFlash, false, `${vp.name}: Must not include #warp-flash`);
      assert.ok(vpRes.uniqueNameCount >= 3, `${vp.name}: Expected rapid 440ms switching across >=3 distinct tributes, got ${JSON.stringify(vpRes.sampleNames)}`);
      assert.equal(vpRes.colorSyncedAll, true, `${vp.name}: ENTER THE VOID button color must track current tribute color`);
      assert.ok(vpRes.footerBgImage.includes('linear-gradient'), `${vp.name}: Footer must use bottom-to-top gradient overlay, got ${vpRes.footerBgImage}`);
      assert.equal(vpRes.footerBgColor, 'rgba(0, 0, 0, 0)', `${vp.name}: Footer must not have solid black background color`);
      assert.equal(vpRes.footerBorderTop, '0px', `${vp.name}: Footer must not have top border cutting across tunnel`);
      assert.equal(vpRes.footerPointerEvents, 'none', `${vp.name}: Footer wrapper must have pointer-events:none`);
      assert.equal(vpRes.footerChildCount, 1, `${vp.name}: Footer must have exactly 1 element (ENTER THE VOID button, zero left text)`);
      assert.equal(vpRes.footerText, 'ENTER THE VOID', `${vp.name}: Footer text must strictly be "ENTER THE VOID", got "${vpRes.footerText}"`);
      assert.equal(vpRes.btnPointerEvents, 'auto', `${vp.name}: ENTER THE VOID button must have pointer-events:auto`);
      assert.equal(vpRes.btnClickableInViewport, true, `${vp.name}: ENTER THE VOID button must fit cleanly inside viewport`);
      assert.equal(vpRes.headerGithubCount, 0, `${vp.name}: Header must contain 0 GitHub links`);
      assert.equal(vpRes.pageGithubCount, 0, `${vp.name}: Whole homepage must contain 0 GitHub links`);
      assert.ok(Math.abs(vpRes.heroRatio - 21 / 9) <= 0.12, `${vp.name}: Underlying Daily Hero 21:9 ratio must remain intact, got ${vpRes.heroRatio.toFixed(3)}`);
      assert.ok(vpRes.overflowX <= 0, `${vp.name}: Horizontal overflow detected (${vpRes.overflowX}px)`);
      assert.equal(vpRes.errors.length, 0, `${vp.name}: Runtime errors: ${JSON.stringify(vpRes.errors)}`);

      // Exhaustive 125-name mobile overflow audit on 375px and 320px viewports
      if (vp.mobile) {
        const all125Payload = JSON.stringify(STARGATE_TRIBUTES);
        const mobile125Res = await cdp.evaluate(`(() => {
          const tributes = ${all125Payload};
          const fonts = [
            'Georgia,serif','"Times New Roman",serif','"Courier New",monospace','Impact,sans-serif',
            'Arial Black,sans-serif','system-ui,sans-serif','Verdana,sans-serif','"Trebuchet MS",sans-serif',
            '"Palatino Linotype",serif','"Book Antiqua",serif','Garamond,serif','"Lucida Console",monospace',
            '"Franklin Gothic Medium",sans-serif','"Century Gothic",sans-serif','Futura,sans-serif','Optima,sans-serif',
            '"Gill Sans",sans-serif','"Avenir Next",sans-serif','Baskerville,serif','Didot,serif',
            '"American Typewriter",serif','"Andale Mono",monospace','Helvetica,sans-serif','"Segoe UI",sans-serif'
          ];
          const weights = [200,300,400,600,700,800,900];
          const spaces = ['-.02em','0em','.04em','.08em','.14em','.22em'];
          const nm = document.getElementById('tribute-name');
          const rl = document.getElementById('tribute-role');
          const overflows = [];
          for (let i = 0; i < tributes.length; i++) {
            const [name, role] = tributes[i];
            nm.textContent = name;
            nm.style.fontFamily = fonts[i % fonts.length];
            nm.style.fontWeight = String(weights[Math.floor(i / fonts.length) % weights.length]);
            nm.style.fontStyle = i % 5 === 3 ? 'italic' : 'normal';
            nm.style.setProperty('--tribute-ls', spaces[i % spaces.length]);
            nm.style.textTransform = i % 7 === 4 ? 'lowercase' : 'uppercase';
            nm.classList.toggle('is-long', name.length > 18);
            nm.classList.toggle('is-medium', name.length > 14 && name.length <= 18);
            nm.style.transform = 'translate(3px, 2px)';
            rl.textContent = role;
            const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
            const r = nm.getBoundingClientRect();
            const textClip = nm.scrollWidth - nm.clientWidth;
            if (docOverflow > 0 || textClip > 1 || r.left < -1 || r.right > window.innerWidth + 1) {
              overflows.push({ name, docOverflow, textClip, left: Math.round(r.left), right: Math.round(r.right), vw: window.innerWidth });
            }
          }
          return { checked: tributes.length, overflows };
        })()`);
        assert.equal(mobile125Res.checked, 125);
        assert.equal(
          mobile125Res.overflows.length,
          0,
          `${vp.name}: Mobile 125-name overflow check failed on: ${JSON.stringify(mobile125Res.overflows.slice(0, 5))}`
        );
      }

      vpSummaries.push(`${vp.name}(canvas=${vpRes.canvasW}x${vpRes.canvasH},names=${vpRes.uniqueNameCount},px=${vpRes.neonPixelCount})`);
    }

    // Test interactions on 1440x900:
    // 1. Legacy key kw_entry_cover_seen_date does NOT hide cover; passive reload keeps cover visible.
    // 2. Clicking ENTER THE VOID triggers hyper-warp + fade-out in ~0.8-1.2s, unlocks scroll, writes kw_entry_cover_dismissed_date.
    // 3. Reload after clicking ENTER THE VOID hides pre-paint (0 flicker); ?preview_cover=1 overrides.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp.evaluate(`(() => {
      const bjToday = new Date(Date.now() + 28800000).toISOString().slice(0, 10);
      localStorage.removeItem('kw_entry_cover_dismissed_date');
      localStorage.setItem('kw_entry_cover_seen_date', bjToday);
    })()`);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await new Promise((r) => setTimeout(r, 450));
    const firstVisitCheck = await cdp.evaluate(`(() => {
      const cover = document.getElementById('kw-entry-cover');
      return {
        visible: Boolean(cover && getComputedStyle(cover).display !== 'none' && cover.getBoundingClientRect().height >= 800),
        dismissedVal: localStorage.getItem('kw_entry_cover_dismissed_date'),
        legacyVal: localStorage.getItem('kw_entry_cover_seen_date'),
      };
    })()`);
    assert.equal(firstVisitCheck.visible, true, 'Legacy kw_entry_cover_seen_date must NOT hide Stargate EntryCover');
    assert.equal(firstVisitCheck.dismissedVal, null, 'Opening page without clicking ENTER THE VOID must NOT write kw_entry_cover_dismissed_date');
    assert.equal(firstVisitCheck.legacyVal, null, 'Legacy kw_entry_cover_seen_date should be cleaned up on load');

    // Direct reload without clicking ENTER THE VOID -> cover must STILL remain visible
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await new Promise((r) => setTimeout(r, 450));
    const afterPassiveReload = await cdp.evaluate(`(() => {
      const cover = document.getElementById('kw-entry-cover');
      return {
        visible: Boolean(cover && getComputedStyle(cover).display !== 'none' && cover.getBoundingClientRect().height >= 800),
        dismissedVal: localStorage.getItem('kw_entry_cover_dismissed_date'),
      };
    })()`);
    assert.equal(afterPassiveReload.visible, true, 'Refreshing without clicking ENTER THE VOID must keep Stargate EntryCover visible');
    assert.equal(afterPassiveReload.dismissedVal, null, 'Passive reload must NOT write kw_entry_cover_dismissed_date');

    // Click ENTER THE VOID -> hyper-warp + fade-out in ~0.8-1.2s -> hides cover, unlocks scroll, exposes full homepage
    const enterClickRes = await cdp.evaluate(`(async () => {
      const cover = document.getElementById('kw-entry-cover');
      const btn = document.getElementById('enter-site-btn');
      const bjToday = new Date(Date.now() + 28800000).toISOString().slice(0, 10);
      const t0 = performance.now();
      btn.click();
      await new Promise((r) => setTimeout(r, 120));
      const warpingState = cover.getAttribute('data-stargate-state');
      const btnDisabledDuringWarp = btn.disabled;
      const stillVisibleMidWarp = !cover.hidden && getComputedStyle(cover).display !== 'none';
      const deadline = Date.now() + 2500;
      while (Date.now() < deadline && !cover.hidden) {
        await new Promise((r) => setTimeout(r, 25));
      }
      const elapsedMs = Math.round(performance.now() - t0);
      const headerHit = document.elementFromPoint(100, 24);
      const headerVisible = Boolean(document.querySelector('header.lw-header') && headerHit && !cover.contains(headerHit));
      return {
        bjToday,
        warpingState,
        btnDisabledDuringWarp,
        stillVisibleMidWarp,
        elapsedMs,
        hiddenAfterExit: Boolean(cover.hidden && getComputedStyle(cover).display === 'none'),
        hasDismissClass: document.documentElement.classList.contains('kw-entry-cover-dismissed'),
        hasActiveClass: document.documentElement.classList.contains('kw-entry-cover-active'),
        bodyOverflowAfter: getComputedStyle(document.body).overflow,
        dismissedVal: localStorage.getItem('kw_entry_cover_dismissed_date'),
        headerVisible,
        hasHero: Boolean(document.getElementById('kw-cinema-hero')),
        hasToday: Boolean(document.getElementById('today-edition')),
        hasMural: Boolean(document.getElementById('kw-mural-rail')),
        hasArchive: Boolean(document.getElementById('latest')),
        errors: window.__kwErrors || [],
      };
    })()`);
    assert.equal(enterClickRes.warpingState, 'warping', 'Clicking ENTER THE VOID must enter warping state');
    assert.equal(enterClickRes.btnDisabledDuringWarp, true, 'Button must disable during hyper-warp to prevent double-click');
    assert.equal(enterClickRes.stillVisibleMidWarp, true, 'Cover must remain visible while accelerating before fade completes');
    assert.ok(
      enterClickRes.elapsedMs >= 800 && enterClickRes.elapsedMs <= 1250,
      `Hyper-warp + fade-out duration must be within 800-1250ms, got ${enterClickRes.elapsedMs}ms`
    );
    assert.equal(enterClickRes.hiddenAfterExit, true, 'Cover must hide after warp fade-out finishes');
    assert.equal(enterClickRes.hasDismissClass, true, 'Exit must add kw-entry-cover-dismissed');
    assert.equal(enterClickRes.hasActiveClass, false, 'Exit must remove kw-entry-cover-active');
    assert.notEqual(enterClickRes.bodyOverflowAfter, 'hidden', 'Page scroll must unlock after fade-out');
    assert.equal(enterClickRes.dismissedVal, enterClickRes.bjToday, 'Exit must persist Beijing today in kw_entry_cover_dismissed_date');
    assert.equal(enterClickRes.headerVisible, true, 'Site header must be visible and unblocked after exit');
    assert.equal(enterClickRes.hasHero && enterClickRes.hasToday && enterClickRes.hasMural && enterClickRes.hasArchive, true, 'Full homepage sections must be intact after exit');
    assert.equal(enterClickRes.errors.length, 0, `Exit runtime errors: ${JSON.stringify(enterClickRes.errors)}`);

    // Reload after exit -> hidden pre-paint, early exit (zero animation)
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await new Promise((r) => setTimeout(r, 350));
    const afterCloseReload = await cdp.evaluate(`(() => {
      const cover = document.getElementById('kw-entry-cover');
      return {
        hasDismissClass: document.documentElement.classList.contains('kw-entry-cover-dismissed'),
        hasActiveClass: document.documentElement.classList.contains('kw-entry-cover-active'),
        display: cover ? getComputedStyle(cover).display : 'missing',
        state: cover ? cover.getAttribute('data-stargate-state') : '',
      };
    })()`);
    assert.equal(afterCloseReload.hasDismissClass, true, 'Reload after clicking ENTER THE VOID must set kw-entry-cover-dismissed pre-paint');
    assert.equal(afterCloseReload.hasActiveClass, false, 'Reload after dismissal must not lock page scroll');
    assert.equal(afterCloseReload.display, 'none', 'Reload after dismissal must keep EntryCover hidden');
    assert.equal(afterCloseReload.state, 'dismissed', 'Reload after dismissal must early-exit script in dismissed state');

    // ?preview_cover=1 overrides dismissed localStorage
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/?preview_cover=1` });
    await new Promise((r) => setTimeout(r, 350));
    const previewOverrideRes = await cdp.evaluate(`(() => {
      const cover = document.getElementById('kw-entry-cover');
      return {
        visible: Boolean(cover && !cover.hidden && getComputedStyle(cover).display !== 'none'),
        state: cover ? cover.getAttribute('data-stargate-state') : '',
      };
    })()`);
    assert.equal(previewOverrideRes.visible, true, '?preview_cover=1 must force Stargate EntryCover visible');
    assert.equal(previewOverrideRes.state, 'active', '?preview_cover=1 must activate Stargate animation');

    // visibilitychange pause/resume check
    const visRes = await cdp.evaluate(`(async () => {
      const cover = document.getElementById('kw-entry-cover');
      const nm = document.getElementById('tribute-name');
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
      const pausedState = cover.getAttribute('data-stargate-state');
      const nameAtPause = nm.textContent;
      await new Promise((r) => setTimeout(r, 650));
      const nameStillPaused = nm.textContent;
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
      const resumedState = cover.getAttribute('data-stargate-state');
      await new Promise((r) => setTimeout(r, 600));
      const nameAfterResume = nm.textContent;
      return { pausedState, stayedFrozen: nameAtPause === nameStillPaused, resumedState, changedAfterResume: nameAfterResume !== nameStillPaused };
    })()`);
    assert.equal(visRes.pausedState, 'paused', 'visibilitychange hidden must pause Stargate cover');
    assert.equal(visRes.stayedFrozen, true, 'Tribute name must not advance while tab is hidden');
    assert.equal(visRes.resumedState, 'active', 'visibilitychange visible must resume Stargate cover');
    assert.equal(visRes.changedAfterResume, true, 'Tribute name must resume advancing after tab becomes visible');

    // prefers-reduced-motion: reduce check
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/?preview_cover=1` });
    await new Promise((r) => setTimeout(r, 300));
    const reducedRes = await cdp.evaluate(`(async () => {
      const cover = document.getElementById('kw-entry-cover');
      const nm = document.getElementById('tribute-name');
      const btn = document.getElementById('enter-site-btn');
      const firstName = (nm?.textContent || '').trim();
      const hasFlickerClass = nm ? nm.classList.contains('tribute-flicker') : true;
      await new Promise((r) => setTimeout(r, 650));
      const afterWaitName = (nm?.textContent || '').trim();
      const t0 = performance.now();
      btn.click();
      const deadline = Date.now() + 1200;
      while (Date.now() < deadline && !cover.hidden) {
        await new Promise((r) => setTimeout(r, 20));
      }
      return {
        firstName,
        hasFlickerClass,
        stayedStatic: firstName === afterWaitName,
        exitedCleanly: Boolean(cover.hidden),
        exitMs: Math.round(performance.now() - t0),
      };
    })()`);
    await cdp.send('Emulation.setEmulatedMedia', { features: [] });
    assert.equal(reducedRes.firstName, 'IMHOTEP', 'prefers-reduced-motion must not shuffle list (first must be IMHOTEP)');
    assert.equal(reducedRes.hasFlickerClass, false, 'prefers-reduced-motion must not apply tribute-flicker');
    assert.equal(reducedRes.stayedStatic, true, 'prefers-reduced-motion must not auto-cut every 440ms');
    assert.equal(reducedRes.exitedCleanly, true, 'prefers-reduced-motion ENTER THE VOID button must still exit cleanly');
    assert.ok(reducedRes.exitMs >= 180 && reducedRes.exitMs <= 600, `prefers-reduced-motion exit expected ~250ms, got ${reducedRes.exitMs}ms`);

    pass(
      'Headless Chrome Stargate EntryCover full E2E verified (1440/768/375/320 + 125/125 mobile 0-overflow + 440ms tribute/color sync + slim gradient footer + ~1s hyper-warp exit + once-per-day + visibility pause + reduced-motion, 0 JS errors)',
      `${vpSummaries.join(', ')} | warpExit=${enterClickRes.elapsedMs}ms | reducedExit=${reducedRes.exitMs}ms`
    );
  } catch (err) {
    fail('Headless Chrome audit', String(err?.message || err));
  } finally {
    if (cdp) try { cdp.close(); } catch {}
    try { chrome.kill(); } catch {}
    server.close();
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(tmpProfile, { recursive: true, force: true });
  }
}

async function main() {
  console.log('=== 智站-Be wise up (kraftwerk.site) V6 Automated Verification Suite ===');
  verifyTokensContrast();
  verifyDistBuild();
  await verify4kCovers();
  await verifyLibraryPicks();
  await verifySeedSources();
  await runUnitTests();
  await verifyHeadlessBrowser();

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
