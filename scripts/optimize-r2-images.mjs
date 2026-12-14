#!/usr/bin/env node
/**
 * Build-time R2 display-size WebP same-origin mirror for kraftwerk.site.
 *
 * Fetches canonical R2 daily manifests & source images for all issues in
 * `src/data/picks/*.json` (respecting `public/daily/r2-overrides.json`),
 * resizes them with high-quality Lanczos3 + WebP via `sharp` into 2x Retina
 * display variants under `public/_r2opt/<date>/<stem>-<hash8>.webp`, and writes
 * `public/_r2opt/manifest.json` mapping `canonicalR2Url -> { src, width, height, bytes, originalBytes }`.
 *
 * Graceful degradation:
 *  - When `R2_DISABLE_FETCH=1` or R2 is offline/unreachable (e.g. Mode C
 *    `R2_PUBLIC_BASE=http://127.0.0.1:1`), writes an empty manifest, removes
 *    stale generated WebPs in `public/_r2opt/`, and exits 0 so the 4-level
 *    fallback chain remains completely intact.
 *
 * Local build cache:
 *  - Stored under `.cache/r2-opt/` (gitignored) and revalidated with ETag /
 *    Last-Modified conditional requests (`304 Not Modified`) to avoid redundant
 *    downloads and re-encoding across repeated local builds.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(__dirname, '..');
const DEFAULT_R2_BASE = 'https://images.kraftwerk.site';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_MANIFEST_TIMEOUT_MS = 5000;
const DEFAULT_IMAGE_TIMEOUT_MS = 20000;
const DEFAULT_CONCURRENCY = 6;

const HERO_TARGET_WIDTH = 1600;
const ENTRY_COVER_TARGET_WIDTH = 1080;
const CARD_PANEL_TARGET_WIDTH = 760;
const ENTRY_COVER_FILE_RE = /^entry-cover\.[a-z0-9]+$/i;
const ENTRY_COVER_ALT_RE = /^entry-cover[-_]/i;
const DEFAULT_ENTRY_COVER_DATE = '2026-12-10';
const WEBP_OPTIONS = {
  quality: 80,
  effort: 4,
  smartSubsample: true,
};
const ENTRY_COVER_WEBP_OPTIONS = {
  quality: 83,
  effort: 4,
  smartSubsample: true,
};

function normalizeR2Base(rawBase) {
  const trimmed = typeof rawBase === 'string' ? rawBase.trim().replace(/\/+$/, '') : '';
  return trimmed || DEFAULT_R2_BASE;
}

function isTruthyEnv(val) {
  if (!val) return false;
  const s = String(val).trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes';
}

function getBasename(filePath) {
  const clean = String(filePath || '').split('?')[0].split('#')[0].trim();
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return idx === -1 ? clean : clean.slice(idx + 1);
}

function sanitizeStem(baseName) {
  const dot = baseName.lastIndexOf('.');
  const rawStem = dot > 0 ? baseName.slice(0, dot) : baseName;
  const cleaned = rawStem
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || 'image';
}

function applyCacheBustVersion(url, version) {
  const trimmedUrl = typeof url === 'string' ? url.trim() : '';
  const trimmedVer = typeof version === 'string' ? version.trim() : '';
  if (!trimmedUrl || !trimmedVer) return trimmedUrl;

  const hashIdx = trimmedUrl.indexOf('#');
  const beforeHash = hashIdx === -1 ? trimmedUrl : trimmedUrl.slice(0, hashIdx);
  const hashPart = hashIdx === -1 ? '' : trimmedUrl.slice(hashIdx);

  const queryIdx = beforeHash.indexOf('?');
  const pathPart = queryIdx === -1 ? beforeHash : beforeHash.slice(0, queryIdx);
  const queryPart = queryIdx === -1 ? '' : beforeHash.slice(queryIdx + 1);

  const encodedVer = encodeURIComponent(trimmedVer);
  if (!queryPart) {
    return `${pathPart}?v=${encodedVer}${hashPart}`;
  }

  const pairs = queryPart.split('&').filter(Boolean);
  const nextPairs = [];
  let replaced = false;
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    const key = eqIdx === -1 ? pair : pair.slice(0, eqIdx);
    if (key === 'v') {
      if (!replaced) {
        nextPairs.push(`v=${encodedVer}`);
        replaced = true;
      }
      continue;
    }
    nextPairs.push(pair);
  }
  if (!replaced) {
    nextPairs.push(`v=${encodedVer}`);
  }
  return `${pathPart}?${nextPairs.join('&')}${hashPart}`;
}

function resolveManifestAssetUrl(rawUrl, file, date, r2Base) {
  const urlStr = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  const fileStr = typeof file === 'string' ? file.trim() : '';
  const base = normalizeR2Base(r2Base);
  const cleanDate = typeof date === 'string' ? date.trim() : '';

  if (urlStr) {
    if (/^https?:\/\//i.test(urlStr)) return urlStr;
    if (urlStr.startsWith('//')) return `https:${urlStr}`;
    if (urlStr.startsWith('/')) return `${base}${urlStr}`;
    if (urlStr.startsWith('daily/')) return `${base}/${urlStr}`;
    if (cleanDate) return `${base}/daily/${cleanDate}/${urlStr}`;
    return `${base}/${urlStr}`;
  }

  if (fileStr) {
    const cleanFile = fileStr.replace(/^\/+/, '');
    if (/^https?:\/\//i.test(cleanFile)) return cleanFile;
    if (cleanFile.startsWith('daily/')) return `${base}/${cleanFile}`;
    if (cleanDate) return `${base}/daily/${cleanDate}/${cleanFile}`;
    return `${base}/${cleanFile}`;
  }

  return '';
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isValidImageMagic(buf) {
  if (!buf || buf.length < 12) return false;
  // WebP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return true;
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return true;
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return true;
  }
  // AVIF / HEIF: ....ftyp
  if (buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
    return true;
  }
  return false;
}

function collectIssueDates(picksDir, publicDir, options = {}) {
  const dates = new Set();
  try {
    if (fs.existsSync(picksDir)) {
      for (const entry of fs.readdirSync(picksDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const stem = entry.name.slice(0, -5);
        if (DATE_RE.test(stem)) {
          dates.add(stem);
        }
      }
    }
  } catch {
    // ignore
  }

  const latestJson = readJsonSafe(path.join(publicDir, 'daily', 'latest.json'));
  const latestDate = String(latestJson?.issueDate || latestJson?.date || '').trim();
  if (DATE_RE.test(latestDate)) {
    dates.add(latestDate);
  }

  const includeDynamicDefaults = options.includeEntryCoverDefaults ?? !options.fetchImpl;
  if (includeDynamicDefaults) {
    dates.add(DEFAULT_ENTRY_COVER_DATE);
    const activeEditorialDate = new Date(Date.now() - 12 * 3_600_000).toISOString().slice(0, 10);
    if (DATE_RE.test(activeEditorialDate)) {
      dates.add(activeEditorialDate);
    }
  }

  if (Array.isArray(options.extraDates)) {
    for (const d of options.extraDates) {
      if (typeof d === 'string' && DATE_RE.test(d.trim())) {
        dates.add(d.trim());
      }
    }
  }

  return Array.from(dates).sort();
}

function extractCanonicalR2Items(raw, { date, r2Base, overrides, ignoreOverrides }) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const issueDate = String(raw.date || raw.issueDate || date || '').trim();
  if (!DATE_RE.test(issueDate)) return [];

  const skipSet = new Set();
  const cacheBustMap = new Map();
  if (!ignoreOverrides && overrides && typeof overrides === 'object') {
    const skips = overrides.skipByDate?.[issueDate];
    if (Array.isArray(skips)) {
      for (const name of skips) {
        if (typeof name === 'string' && name.trim()) {
          skipSet.add(getBasename(name).toLowerCase());
        }
      }
    }
    const busts = overrides.cacheBustByDate?.[issueDate];
    if (busts && typeof busts === 'object' && !Array.isArray(busts)) {
      for (const [name, ver] of Object.entries(busts)) {
        if (typeof name === 'string' && name.trim() && typeof ver === 'string' && ver.trim()) {
          cacheBustMap.set(getBasename(name).toLowerCase(), ver.trim());
        }
      }
    }
  }

  const items = [];
  const pushItem = (rawUrl, file, explicitKind) => {
    const resolved = resolveManifestAssetUrl(rawUrl, file, issueDate, r2Base);
    if (!resolved || !/^https?:\/\//i.test(resolved)) return;
    const baseName = getBasename(file || resolved);
    const baseNameLower = baseName.toLowerCase();
    if (!baseName || skipSet.has(baseNameLower)) return;
    if (ENTRY_COVER_ALT_RE.test(baseName)) return;

    const ver = cacheBustMap.get(baseNameLower);
    const canonicalUrl = ver ? applyCacheBustVersion(resolved, ver) : resolved;
    const rawKind = String(explicitKind || '').trim().toLowerCase();
    let kind = 'article';
    if (rawKind === 'entry-cover' || ENTRY_COVER_FILE_RE.test(baseName)) {
      kind = 'entry-cover';
    } else if (rawKind === 'hero' || (!rawKind && /^hero(?:[._-]|$)/i.test(baseName))) {
      kind = 'hero';
    } else if (
      rawKind === 'panel' ||
      rawKind === 'mural' ||
      (!rawKind && /^(?:mural[-_]?)?panel[-_]/i.test(baseName))
    ) {
      kind = 'panel';
    }

    items.push({
      date: issueDate,
      kind,
      baseName,
      stem: sanitizeStem(baseName),
      canonicalUrl,
    });
  };

  if (Array.isArray(raw.images)) {
    for (const entry of raw.images) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const file = String(entry.file || entry.filename || '').trim();
      const rawUrl = entry.url ?? entry.src ?? entry.r2Url ?? entry.publicUrl;
      pushItem(rawUrl, file, entry.kind);
    }
    return items;
  }

  // Legacy schema compatibility if an R2 manifest uses { hero, entryCover, picks, mural }
  if (raw.hero && typeof raw.hero === 'object') {
    pushItem(raw.hero.src ?? raw.hero.url, raw.hero.file, 'hero');
  }
  if (raw.entryCover && typeof raw.entryCover === 'object') {
    pushItem(raw.entryCover.src ?? raw.entryCover.url, raw.entryCover.file, 'entry-cover');
  }
  if (raw.picks && typeof raw.picks === 'object') {
    for (const val of Object.values(raw.picks)) {
      if (val && typeof val === 'object') {
        pushItem(val.src ?? val.url, val.file, 'article');
      }
    }
  }
  if (raw.mural?.panels && typeof raw.mural.panels === 'object') {
    for (const val of Object.values(raw.mural.panels)) {
      if (val && typeof val === 'object') {
        pushItem(val.src ?? val.url, val.file, 'panel');
      }
    }
  }
  return items;
}

async function fetchWithTimeout(url, fetchImpl, options = {}, timeoutMs = DEFAULT_MANIFEST_TIMEOUT_MS) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetchImpl(url, {
      method: 'GET',
      ...options,
      signal: controller?.signal,
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function mapConcurrent(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));

  async function runWorker() {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

function cleanStaleOutputFiles(outDir, keepAbsPaths) {
  if (!fs.existsSync(outDir)) return;
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        try {
          if (fs.readdirSync(full).length === 0) {
            fs.rmdirSync(full);
          }
        } catch {
          // ignore
        }
      } else if (!keepAbsPaths.has(path.resolve(full))) {
        try {
          fs.unlinkSync(full);
        } catch {
          // ignore
        }
      }
    }
  }
  walk(outDir);
}

function writeEmptyManifest(outDir, r2Base, reason) {
  fs.mkdirSync(outDir, { recursive: true });
  const manifestPath = path.join(outDir, 'manifest.json');
  const payload = {
    version: 1,
    generatedAt: new Date().toISOString(),
    r2Base,
    degradedReason: reason,
    stats: {
      totalImages: 0,
      optimizedCount: 0,
      cacheHits: 0,
      failedCount: 0,
      originalBytes: 0,
      optimizedBytes: 0,
    },
    entries: {},
  };
  cleanStaleOutputFiles(outDir, new Set([path.resolve(manifestPath)]));
  fs.writeFileSync(manifestPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return payload;
}

function formatKB(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function formatMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function optimizeR2Images(options = {}) {
  const rootDir = path.resolve(options.rootDir || DEFAULT_ROOT);
  const publicDir = path.resolve(options.publicDir || path.join(rootDir, 'public'));
  const picksDir = path.resolve(options.picksDir || path.join(rootDir, 'src', 'data', 'picks'));
  const outDir = path.join(publicDir, '_r2opt');
  const cacheDir = path.resolve(options.cacheDir || path.join(rootDir, '.cache', 'r2-opt'));
  const cacheIndexPath = path.join(cacheDir, 'index.json');
  const cacheBlobsDir = path.join(cacheDir, 'blobs');

  const r2Base = normalizeR2Base(options.r2Base ?? process.env.R2_PUBLIC_BASE);
  const disableFetch = options.disableR2 ?? isTruthyEnv(process.env.R2_DISABLE_FETCH);
  const ignoreOverrides = options.ignoreOverrides ?? isTruthyEnv(process.env.R2_IGNORE_OVERRIDES);
  const envTimeout = Number.parseInt(process.env.R2_FETCH_TIMEOUT_MS || '', 10);
  const manifestTimeoutMs =
    options.timeoutMs ?? (Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : DEFAULT_MANIFEST_TIMEOUT_MS);
  const imageTimeoutMs =
    options.imageTimeoutMs ??
    (Number.isFinite(envTimeout) && envTimeout > 0 ? Math.max(envTimeout, 4000) : DEFAULT_IMAGE_TIMEOUT_MS);
  const concurrency = Math.max(
    1,
    options.concurrency ?? (Number.parseInt(process.env.R2_OPT_CONCURRENCY || '', 10) || DEFAULT_CONCURRENCY)
  );
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const silent = Boolean(options.silent);

  if (disableFetch) {
    const empty = writeEmptyManifest(outDir, r2Base, 'R2_DISABLE_FETCH enabled');
    if (!silent) console.log('[r2-opt] R2_DISABLE_FETCH enabled — wrote empty _r2opt/manifest.json (graceful skip).');
    return empty;
  }

  if (typeof fetchImpl !== 'function') {
    const empty = writeEmptyManifest(outDir, r2Base, 'global fetch unavailable');
    if (!silent) console.log('[r2-opt] fetch unavailable — wrote empty _r2opt/manifest.json (graceful skip).');
    return empty;
  }

  let sharp;
  try {
    const mod = await import('sharp');
    sharp = mod.default || mod;
  } catch (err) {
    const empty = writeEmptyManifest(outDir, r2Base, `sharp unavailable: ${err?.message || err}`);
    if (!silent) console.warn(`[r2-opt] sharp unavailable (${err?.message || err}) — wrote empty _r2opt/manifest.json.`);
    return empty;
  }

  const dates = collectIssueDates(picksDir, publicDir, options);
  if (dates.length === 0) {
    const empty = writeEmptyManifest(outDir, r2Base, 'no issue dates found');
    if (!silent) console.log('[r2-opt] No issue dates found — wrote empty _r2opt/manifest.json.');
    return empty;
  }

  const overrides =
    options.overrides !== undefined
      ? options.overrides
      : ignoreOverrides
        ? null
        : readJsonSafe(path.join(publicDir, 'daily', 'r2-overrides.json'));

  const manifestResults = await mapConcurrent(dates, concurrency, async (date) => {
    const url = `${r2Base}/daily/${date}/manifest.json`;
    try {
      const res = await fetchWithTimeout(
        url,
        fetchImpl,
        { headers: { Accept: 'application/json' } },
        manifestTimeoutMs
      );
      if (!res || !res.ok) return { date, raw: null };
      const text = await res.text();
      if (!text || !text.trim()) return { date, raw: null };
      return { date, raw: JSON.parse(text) };
    } catch {
      return { date, raw: null };
    }
  });

  const extractedByManifest = [];
  let latestEntryCoverDate = '';
  for (const { date, raw } of manifestResults) {
    if (!raw) continue;
    const extracted = extractCanonicalR2Items(raw, { date, r2Base, overrides, ignoreOverrides });
    extractedByManifest.push(...extracted);
    for (const item of extracted) {
      if (item.kind === 'entry-cover' && item.date > latestEntryCoverDate) {
        latestEntryCoverDate = item.date;
      }
    }
  }

  const itemMap = new Map();
  for (const item of extractedByManifest) {
    if (
      item.kind === 'entry-cover' &&
      item.date !== latestEntryCoverDate &&
      item.date !== DEFAULT_ENTRY_COVER_DATE
    ) {
      continue;
    }
    if (!itemMap.has(item.canonicalUrl)) {
      itemMap.set(item.canonicalUrl, item);
    }
  }

  const uniqueItems = Array.from(itemMap.values());
  if (uniqueItems.length === 0) {
    const empty = writeEmptyManifest(outDir, r2Base, 'R2 unreachable or no manifests returned');
    if (!silent) {
      console.log(`[r2-opt] R2 unreachable or 0 images across ${dates.length} dates (${r2Base}) — graceful offline fallback.`);
    }
    return empty;
  }

  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(cacheBlobsDir, { recursive: true });

  const prevCache = readJsonSafe(cacheIndexPath);
  const cacheEntries = prevCache && typeof prevCache.entries === 'object' && prevCache.entries ? { ...prevCache.entries } : {};

  let cacheHits = 0;
  let failedCount = 0;
  let originalBytesTotal = 0;
  let optimizedBytesTotal = 0;

  const processed = await mapConcurrent(uniqueItems, concurrency, async (item) => {
    const targetWidth =
      item.kind === 'hero'
        ? HERO_TARGET_WIDTH
        : item.kind === 'entry-cover'
          ? ENTRY_COVER_TARGET_WIDTH
          : CARD_PANEL_TARGET_WIDTH;
    const webpOptions = item.kind === 'entry-cover' ? ENTRY_COVER_WEBP_OPTIONS : WEBP_OPTIONS;
    const cached = cacheEntries[item.canonicalUrl];
    const cachedBlobPath = cached?.blobRel ? path.join(cacheBlobsDir, cached.blobRel) : '';
    const hasUsableCache = Boolean(
      cached &&
        cached.targetWidth === targetWidth &&
        cached.quality === webpOptions.quality &&
        cached.fileName &&
        cachedBlobPath &&
        fs.existsSync(cachedBlobPath)
    );

    const reqHeaders = {};
    if (hasUsableCache) {
      if (cached.etag) reqHeaders['If-None-Match'] = cached.etag;
      if (cached.lastModified) reqHeaders['If-Modified-Since'] = cached.lastModified;
    }

    const emitFromBuffer = (webpBuf, meta) => {
      const hash8 = crypto.createHash('sha256').update(webpBuf).digest('hex').slice(0, 8);
      const fileName = `${item.stem}-${hash8}.webp`;
      const relOut = path.posix.join(item.date, fileName);
      const absOut = path.join(outDir, item.date, fileName);
      fs.mkdirSync(path.dirname(absOut), { recursive: true });
      fs.writeFileSync(absOut, webpBuf);

      const blobRel = path.posix.join(item.date, fileName);
      const absBlob = path.join(cacheBlobsDir, item.date, fileName);
      fs.mkdirSync(path.dirname(absBlob), { recursive: true });
      fs.writeFileSync(absBlob, webpBuf);

      const entry = {
        src: `/_r2opt/${relOut}`,
        date: item.date,
        kind: item.kind,
        width: meta.width,
        height: meta.height,
        bytes: webpBuf.length,
        originalBytes: meta.originalBytes,
        originalWidth: meta.originalWidth,
        originalHeight: meta.originalHeight,
      };

      cacheEntries[item.canonicalUrl] = {
        etag: meta.etag || '',
        lastModified: meta.lastModified || '',
        targetWidth,
        quality: webpOptions.quality,
        fileName,
        blobRel,
        entry,
      };

      return { canonicalUrl: item.canonicalUrl, absOut, entry, hit: false };
    };

    try {
      let res = await fetchWithTimeout(item.canonicalUrl, fetchImpl, { headers: reqHeaders }, imageTimeoutMs);

      if (res && res.status === 304 && hasUsableCache) {
        const fileName = cached.fileName;
        const absOut = path.join(outDir, item.date, fileName);
        fs.mkdirSync(path.dirname(absOut), { recursive: true });
        fs.copyFileSync(cachedBlobPath, absOut);
        return {
          canonicalUrl: item.canonicalUrl,
          absOut,
          entry: cached.entry,
          hit: true,
        };
      }

      if ((!res || !res.ok) && hasUsableCache && (reqHeaders['If-None-Match'] || reqHeaders['If-Modified-Since'])) {
        // Retry cleanly without conditional headers if upstream disliked them
        res = await fetchWithTimeout(item.canonicalUrl, fetchImpl, {}, imageTimeoutMs);
      }

      if (!res || !res.ok) {
        if (hasUsableCache) {
          const absOut = path.join(outDir, item.date, cached.fileName);
          fs.mkdirSync(path.dirname(absOut), { recursive: true });
          fs.copyFileSync(cachedBlobPath, absOut);
          return {
            canonicalUrl: item.canonicalUrl,
            absOut,
            entry: cached.entry,
            hit: true,
          };
        }
        return { failed: true, canonicalUrl: item.canonicalUrl, reason: `HTTP ${res?.status || 'ERR'}` };
      }

      const arrayBuf = await res.arrayBuffer();
      const rawBuf = Buffer.from(arrayBuf);
      if (!isValidImageMagic(rawBuf)) {
        return { failed: true, canonicalUrl: item.canonicalUrl, reason: 'invalid image magic bytes' };
      }

      const sourceMeta = await sharp(rawBuf).metadata();
      const { data: webpBuf, info } = await sharp(rawBuf)
        .resize({
          width: targetWidth,
          withoutEnlargement: true,
          kernel: sharp.kernel.lanczos3,
        })
        .webp(webpOptions)
        .toBuffer({ resolveWithObject: true });

      return emitFromBuffer(webpBuf, {
        width: info.width,
        height: info.height,
        originalBytes: rawBuf.length,
        originalWidth: sourceMeta.width || info.width,
        originalHeight: sourceMeta.height || info.height,
        etag: res.headers?.get?.('etag') || '',
        lastModified: res.headers?.get?.('last-modified') || '',
      });
    } catch (err) {
      if (hasUsableCache) {
        const absOut = path.join(outDir, item.date, cached.fileName);
        fs.mkdirSync(path.dirname(absOut), { recursive: true });
        fs.copyFileSync(cachedBlobPath, absOut);
        return {
          canonicalUrl: item.canonicalUrl,
          absOut,
          entry: cached.entry,
          hit: true,
        };
      }
      return { failed: true, canonicalUrl: item.canonicalUrl, reason: err?.message || String(err) };
    }
  });

  const entries = {};
  const manifestPath = path.join(outDir, 'manifest.json');
  const keepPaths = new Set([path.resolve(manifestPath)]);

  for (const res of processed) {
    if (!res || res.failed) {
      failedCount += 1;
      if (!silent && res?.reason) {
        console.warn(`[r2-opt] skip ${res.canonicalUrl}: ${res.reason}`);
      }
      continue;
    }
    if (res.hit) cacheHits += 1;
    entries[res.canonicalUrl] = res.entry;
    keepPaths.add(path.resolve(res.absOut));
    originalBytesTotal += Number(res.entry.originalBytes || 0);
    optimizedBytesTotal += Number(res.entry.bytes || 0);
  }

  cleanStaleOutputFiles(outDir, keepPaths);

  const optimizedCount = Object.keys(entries).length;
  const manifestPayload = {
    version: 1,
    generatedAt: new Date().toISOString(),
    r2Base,
    stats: {
      totalImages: uniqueItems.length,
      optimizedCount,
      cacheHits,
      failedCount,
      originalBytes: originalBytesTotal,
      optimizedBytes: optimizedBytesTotal,
    },
    entries,
  };

  fs.writeFileSync(manifestPath, JSON.stringify(manifestPayload, null, 2) + '\n', 'utf8');
  try {
    fs.writeFileSync(
      cacheIndexPath,
      JSON.stringify({ version: 1, updatedAt: manifestPayload.generatedAt, entries: cacheEntries }, null, 2) + '\n',
      'utf8'
    );
  } catch {
    // non-fatal cache write error
  }

  if (!silent) {
    const ratio = optimizedBytesTotal > 0 ? (originalBytesTotal / optimizedBytesTotal).toFixed(2) : '0.00';
    const savedPct =
      originalBytesTotal > 0
        ? (((originalBytesTotal - optimizedBytesTotal) / originalBytesTotal) * 100).toFixed(1)
        : '0.0';
    console.log(
      `[r2-opt] ${optimizedCount}/${uniqueItems.length} images optimized (${cacheHits} cache hits, ${failedCount} skipped): ` +
        `${formatMB(originalBytesTotal)} -> ${formatMB(optimizedBytesTotal)} (${ratio}x smaller, -${savedPct}%)`
    );
    const heroEntries = Object.values(entries).filter((e) => e.kind === 'hero');
    const entryCoverEntries = Object.values(entries).filter((e) => e.kind === 'entry-cover');
    const cardEntries = Object.values(entries).filter((e) => e.kind !== 'hero' && e.kind !== 'entry-cover');
    if (heroEntries.length > 0) {
      const avgHero = Math.round(heroEntries.reduce((s, e) => s + e.bytes, 0) / heroEntries.length);
      console.log(`[r2-opt]   hero (${heroEntries.length}): avg ${formatKB(avgHero)} (target width ${HERO_TARGET_WIDTH}px)`);
    }
    if (entryCoverEntries.length > 0) {
      const avgCover = Math.round(entryCoverEntries.reduce((s, e) => s + e.bytes, 0) / entryCoverEntries.length);
      console.log(
        `[r2-opt]   entry-cover (${entryCoverEntries.length}): avg ${formatKB(avgCover)} (target width ${ENTRY_COVER_TARGET_WIDTH}px, q=${ENTRY_COVER_WEBP_OPTIONS.quality})`
      );
    }
    if (cardEntries.length > 0) {
      const avgCard = Math.round(cardEntries.reduce((s, e) => s + e.bytes, 0) / cardEntries.length);
      console.log(
        `[r2-opt]   article/panel (${cardEntries.length}): avg ${formatKB(avgCard)} (target width ${CARD_PANEL_TARGET_WIDTH}px)`
      );
    }
  }

  return manifestPayload;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  optimizeR2Images().catch((err) => {
    console.warn(`[r2-opt] unexpected error (degrading gracefully): ${err?.message || err}`);
    try {
      const outDir = path.join(DEFAULT_ROOT, 'public', '_r2opt');
      writeEmptyManifest(outDir, normalizeR2Base(process.env.R2_PUBLIC_BASE), err?.message || 'unexpected error');
    } catch {
      // ignore
    }
    process.exit(0);
  });
}
