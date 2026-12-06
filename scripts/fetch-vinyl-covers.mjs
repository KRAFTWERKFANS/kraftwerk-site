#!/usr/bin/env node
/**
 * fetch-vinyl-covers.mjs
 *
 * Fetches official album sleeve art for every entry in `src/data/vinyl-albums.json`
 * strictly via open, compliant public APIs:
 *   1. MusicBrainz API (`https://musicbrainz.org/ws/2/release-group/`)
 *      with polite User-Agent & strict >= 1.15s rate-limit between calls.
 *   2. Cover Art Archive (`https://coverartarchive.org/release-group/<mbid>/front-500`).
 *   3. Official Apple iTunes Search API (`https://itunes.apple.com/search?entity=album`)
 *      when archive.org (CAA redirect host) is unreachable or lacks a sleeve.
 *   4. Bespoke vinyl center-label SVG -> 320x320 WebP fallback if no artwork exists,
 *      guaranteeing 100% valid local WebP covers with zero broken images.
 *
 * Usage:
 *   node scripts/fetch-vinyl-covers.mjs          # fetch missing covers only
 *   node scripts/fetch-vinyl-covers.mjs --force  # re-fetch all covers
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_PATH = path.join(ROOT, 'src', 'data', 'vinyl-albums.json');
const OUT_DIR = path.join(ROOT, 'public', 'vinyl');

const FORCE = process.argv.includes('--force');
const MB_USER_AGENT = 'KraftwerkSite/2.0 (https://kraftwerk.site)';
const MB_RATE_LIMIT_MS = 1150;

let lastMbRequestAt = 0;
let archiveOrgTimedOutCount = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeMatch(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g, ' ')
    .trim();
}

async function mbRateLimitedFetch(url) {
  const now = Date.now();
  const wait = Math.max(0, MB_RATE_LIMIT_MS - (now - lastMbRequestAt));
  if (wait > 0) await sleep(wait);
  lastMbRequestAt = Date.now();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    return await fetch(url, {
      headers: {
        'User-Agent': MB_USER_AGENT,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchImageBuffer(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: {
        'User-Agent': MB_USER_AGENT,
        Accept: 'image/webp,image/jpeg,image/png,image/*,*/*;q=0.8',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct && !ct.startsWith('image/') && !ct.includes('octet-stream')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 2500) return null;
    return buf;
  } catch (err) {
    if (url.includes('coverartarchive.org') || url.includes('archive.org')) {
      archiveOrgTimedOutCount += 1;
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildFallbackVinylSvg(album) {
  const accent = /^#[0-9a-fA-F]{6}$/.test(album.accentColor || '') ? album.accentColor : '#3E6742';
  const titleLine = escapeXml(album.album.length > 22 ? album.album.slice(0, 21) + '…' : album.album);
  const artistLine = escapeXml(album.artist.length > 22 ? album.artist.slice(0, 21) + '…' : album.artist);
  const yearLine = escapeXml(album.year || '');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320" viewBox="0 0 320 320">
  <defs>
    <radialGradient id="bg" cx="35%" cy="30%" r="80%">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.96"/>
      <stop offset="100%" stop-color="#1E1C1A" stop-opacity="1"/>
    </radialGradient>
  </defs>
  <rect width="320" height="320" fill="url(#bg)"/>
  <circle cx="160" cy="160" r="134" fill="none" stroke="rgba(255,252,248,0.22)" stroke-width="1.5"/>
  <circle cx="160" cy="160" r="118" fill="none" stroke="rgba(255,252,248,0.12)" stroke-width="1"/>
  <circle cx="160" cy="160" r="64" fill="#F6EFE8" fill-opacity="0.92"/>
  <text x="160" y="92" text-anchor="middle" font-family="Georgia, serif" font-size="14" letter-spacing="3" fill="#FFFCF8" fill-opacity="0.86">${yearLine}</text>
  <text x="160" y="152" text-anchor="middle" font-family="Georgia, serif" font-size="13" font-weight="700" fill="#1E1C1A">${artistLine}</text>
  <text x="160" y="176" text-anchor="middle" font-family="Georgia, serif" font-size="11" fill="#433E38">${titleLine}</text>
  <circle cx="160" cy="160" r="10" fill="#1E1C1A"/>
</svg>`;
}

const MB_QUERY_HINTS = {
  'fishmans-long-season': 'releasegroup:"LONG SEASON" AND artist:Fishmans',
  'ichiko-aoba-windswept-adan': 'releasegroup:"Windswept Adan" AND artist:"青葉市子"',
  'mid-air-thief-crumbling': 'releasegroup:"Crumbling" AND artist:"공중도둑"',
  'haruomi-hosono-hosono-house': 'releasegroup:"HOSONO HOUSE" AND artist:"細野晴臣"',
  'sweet-trip-velocity-design-comfort': 'releasegroup:"velocity : design : comfort" AND artist:"Sweet Trip"',
  'aphex-twin-saw-85-92': 'releasegroup:"Selected Ambient Works 85-92" AND artist:"Aphex Twin"',
  'angelo-badalamenti-twin-peaks': 'releasegroup:"Soundtrack From Twin Peaks" AND artist:"Angelo Badalamenti"',
  'lamp-for-lovers': 'releasegroup:"恋人へ" AND artist:Lamp',
};

const ITUNES_QUERY_HINTS = {
  'fishmans-long-season': ['Fishmans Long Season', 'フィッシュマンズ LONG SEASON'],
  'ichiko-aoba-windswept-adan': ['Ichiko Aoba Windswept Adan', '青葉市子 アダンの風'],
  'mid-air-thief-crumbling': ['Mid-Air Thief Crumbling', '공중도둑 무너지기'],
  'lamp-for-lovers': ['Lamp For Lovers', 'Lamp 恋人へ'],
  'haruomi-hosono-hosono-house': ['Haruomi Hosono Hosono House', '細野晴臣 HOSONO HOUSE'],
  'sweet-trip-velocity-design-comfort': ['Sweet Trip Velocity Design Comfort'],
  'aphex-twin-saw-85-92': ['Aphex Twin Selected Ambient Works 85-92'],
  'angelo-badalamenti-twin-peaks': ['Angelo Badalamenti Soundtrack from Twin Peaks', 'Twin Peaks Angelo Badalamenti'],
  'sigur-ros-agaetis-byrjun': ['Sigur Ros Agaetis byrjun'],
};

async function searchMusicBrainzReleaseGroup(album) {
  const cleanTitle = album.album.replace(/["']/g, '');
  const cleanArtist = album.artist.replace(/["']/g, '');
  const query = MB_QUERY_HINTS[album.id] || `releasegroup:"${cleanTitle}" AND artist:"${cleanArtist}"`;
  const url = `https://musicbrainz.org/ws/2/release-group/?query=${encodeURIComponent(query)}&fmt=json&limit=3`;

  try {
    let res = await mbRateLimitedFetch(url);
    if (res.status === 503 || res.status === 429) {
      await sleep(2200);
      res = await mbRateLimitedFetch(url);
    }
    if (!res.ok) return null;
    const data = await res.json();
    const first = Array.isArray(data['release-groups']) ? data['release-groups'][0] : null;
    return first?.id ? { id: first.id, title: first.title || '' } : null;
  } catch {
    return null;
  }
}

async function fetchCoverFromCaa(releaseGroupId) {
  // Circuit-break archive.org attempts if the host consistently times out in this network
  if (archiveOrgTimedOutCount >= 2) return null;
  const buf = await fetchImageBuffer(
    `https://coverartarchive.org/release-group/${releaseGroupId}/front-500`,
    5000
  );
  return buf;
}

async function fetchCoverFromItunes(album) {
  const terms = ITUNES_QUERY_HINTS[album.id] || [`${album.artist} ${album.album}`];
  const targetArtist = normalizeMatch(album.artist);
  const targetAlbum = normalizeMatch(album.album);
  const albumWords = targetAlbum.split(' ').filter((w) => w.length >= 3);

  for (const term of terms) {
    const countries = ['US', 'JP'];
    for (const country of countries) {
      const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=album&country=${country}&limit=6`;
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': MB_USER_AGENT, Accept: 'application/json' },
          signal: AbortSignal.timeout(10000),
        });
        if (!res.ok) continue;
        const data = await res.json();
        const results = Array.isArray(data.results) ? data.results : [];
        if (results.length === 0) continue;

        // Score candidates to pick the exact original album over compilations/tributes
        const ranked = results
          .filter((r) => r.artworkUrl100)
          .map((r) => {
            const rArtist = normalizeMatch(r.artistName);
            const rAlbum = normalizeMatch(r.collectionName);
            let score = 0;
            if (rArtist === targetArtist || rArtist.includes(targetArtist) || targetArtist.includes(rArtist)) {
              score += 5;
            }
            if (rAlbum === targetAlbum || rAlbum.includes(targetAlbum) || targetAlbum.includes(rAlbum)) {
              score += 6;
            } else {
              const wordHits = albumWords.filter((w) => rAlbum.includes(w)).length;
              score += wordHits * 1.5;
            }
            if (r.releaseDate && String(r.releaseDate).startsWith(String(album.year))) {
              score += 2;
            }
            if (/tribute|karaoke|instrumental|cover|lullaby/i.test(r.collectionName || '')) {
              score -= 10;
            }
            return { r, score };
          })
          .sort((a, b) => b.score - a.score);

        const best = ranked[0];
        if (!best || best.score < 2) continue;
        const hiResUrl = best.r.artworkUrl100.replace(/100x100bb\.(jpg|png)$/i, '600x600bb.$1');
        const buf = await fetchImageBuffer(hiResUrl, 12000);
        if (buf) return { buf, matched: `${best.r.artistName} — ${best.r.collectionName}` };
      } catch {
        continue;
      }
    }
  }
  return null;
}

async function isValidLocalWebp(filePath) {
  if (!fs.existsSync(filePath)) return false;
  try {
    const meta = await sharp(filePath).metadata();
    return meta.format === 'webp' && meta.width === 320 && meta.height === 320;
  } catch {
    return false;
  }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const raw = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
  const albums = Array.isArray(raw.albums) ? raw.albums : [];
  if (albums.length === 0) {
    throw new Error('No albums found in src/data/vinyl-albums.json');
  }

  console.log(`=== Fetching 320x320 Vinyl Covers for ${albums.length} albums ===`);
  let caaCount = 0;
  let itunesCount = 0;
  let cachedCount = 0;
  let fallbackCount = 0;

  for (let i = 0; i < albums.length; i++) {
    const album = albums[i];
    const outPath = path.join(OUT_DIR, `${album.id}.webp`);

    if (!FORCE && (await isValidLocalWebp(outPath))) {
      cachedCount += 1;
      console.log(`[${i + 1}/${albums.length}] [CACHED]   ${album.artist} — ${album.album}`);
      continue;
    }

    // Step 1: Verify canonical release-group via MusicBrainz official API (1.15s rate-limited)
    const mb = await searchMusicBrainzReleaseGroup(album);
    let imgBuf = null;
    let sourceTag = '';

    // Step 2: Try Cover Art Archive first
    if (mb?.id) {
      imgBuf = await fetchCoverFromCaa(mb.id);
      if (imgBuf) {
        sourceTag = `CAA:${mb.id.slice(0, 8)}`;
        caaCount += 1;
      }
    }

    // Step 3: Compliant iTunes Search API fallback when archive.org is unreachable
    if (!imgBuf) {
      const itunes = await fetchCoverFromItunes(album);
      if (itunes?.buf) {
        imgBuf = itunes.buf;
        sourceTag = `MB:${mb?.id ? mb.id.slice(0, 8) : 'none'}+iTunes`;
        itunesCount += 1;
      }
    }

    if (imgBuf) {
      try {
        await sharp(imgBuf)
          .resize(320, 320, { fit: 'cover', position: 'centre' })
          .webp({ quality: 86, effort: 5 })
          .toFile(outPath);
        console.log(
          `[${i + 1}/${albums.length}] [OK]       ${album.artist} — ${album.album} (${sourceTag})`
        );
        continue;
      } catch {
        // Fall through to bespoke SVG fallback
      }
    }

    const svg = buildFallbackVinylSvg(album);
    await sharp(Buffer.from(svg))
      .resize(320, 320)
      .webp({ quality: 88 })
      .toFile(outPath);
    fallbackCount += 1;
    console.log(`[${i + 1}/${albums.length}] [FALLBACK] ${album.artist} — ${album.album} (bespoke vinyl label)`);
  }

  console.log(
    `\nDone: ${caaCount} CAA, ${itunesCount} MB+iTunes, ${cachedCount} cached, ${fallbackCount} fallback. Total: ${albums.length}.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
