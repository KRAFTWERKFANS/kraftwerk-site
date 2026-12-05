#!/usr/bin/env node
/**
 * fetch-real-covers.mjs
 * Downloads real archival film stills (FILM-GRAB / Wikimedia Commons) and
 * live music photography (Wikimedia Commons), processes each into crisp
 * 16:9 4K (3840x2160) and 1080p (1920x1080) WebP assets in public/covers/,
 * removes legacy AI-generated covers, and writes src/data/covers.json.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'public', 'covers');
const MANIFEST_PATH = path.join(ROOT, 'src', 'data', 'covers.json');

const WIKI_UA =
  'kraftwerk.site-archival-covers/3.0 (https://kraftwerk.site/about; archival editorial photography)';
const WEB_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function fetchBuffer(url, extraHeaders = {}) {
  const isWiki = url.includes('wikimedia.org');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35000);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': isWiki ? WIKI_UA : WEB_UA,
        Accept: 'image/avif,image/webp,image/apng,image/jpeg,image/*,*/*;q=0.8',
        ...extraHeaders,
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${url}`);
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.startsWith('image/') && !url.match(/\.(jpe?g|png|webp)$/i)) {
      throw new Error(`Non-image content-type "${contentType}" for ${url}`);
    }
    const ab = await res.arrayBuffer();
    const buf = Buffer.from(ab);
    if (buf.length < 15000) {
      throw new Error(`Image too small (${buf.length} bytes) for ${url}`);
    }
    return buf;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchHtml(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': WEB_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching HTML ${url}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function extractFilmGrabImages(html) {
  const urls = new Set();
  const re = /https?:\/\/film-grab\.com\/wp-content\/uploads\/[^"'\s<>)]+\.(?:jpe?g|png|webp)/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const u = m[0];
    // Skip thumbnails and tiny resized derivatives
    if (/\/thumb\//i.test(u)) continue;
    if (/-\d{2,3}x\d{2,3}\.(?:jpe?g|png|webp)$/i.test(u)) continue;
    urls.add(u);
  }
  return Array.from(urls);
}

async function pickBestFilmGrabCandidate(candidateUrls, referer) {
  let best = null;
  for (const url of candidateUrls) {
    try {
      const buf = await fetchBuffer(url, referer ? { Referer: referer } : {});
      const meta = await sharp(buf).metadata();
      const w = meta.width || 0;
      const h = meta.height || 0;
      if (w < 800 || h < 400) continue;
      const aspect = w / h;
      const area = w * h;
      // Prefer wide cinematic frames (>= 1.55 aspect) with largest area
      const score = area * (aspect >= 1.55 ? 1.2 : 0.85);
      console.log(`    candidate OK: ${url} (${w}x${h}, ${(buf.length / 1024).toFixed(1)} KB)`);
      if (!best || score > best.score) {
        best = { url, buf, meta, score };
      }
    } catch (err) {
      console.log(`    candidate skip: ${url} (${err.message})`);
    }
  }
  return best;
}

async function resolveParisTexas() {
  const directCandidates = [
    'https://film-grab.com/wp-content/uploads/photo-gallery/Paris,_Texas_01.jpg',
    'https://film-grab.com/wp-content/uploads/photo-gallery/Paris,_Texas_02.jpg',
    'https://film-grab.com/wp-content/uploads/photo-gallery/Paris,_Texas_03.jpg',
    'https://film-grab.com/wp-content/uploads/2010/06/Paris-Texas-49.jpg',
  ];
  let best = await pickBestFilmGrabCandidate(
    directCandidates,
    'https://film-grab.com/2010/06/18/paris-texas/'
  );
  if (!best) {
    const html = await fetchHtml('https://film-grab.com/2010/06/18/paris-texas/');
    const scraped = extractFilmGrabImages(html).slice(0, 8);
    best = await pickBestFilmGrabCandidate(
      scraped,
      'https://film-grab.com/2010/06/18/paris-texas/'
    );
  }
  if (!best) throw new Error('Unable to fetch any real FILM-GRAB still for Paris, Texas');
  return {
    id: 'paris-texas',
    base: 'cover-01-paris-texas',
    title: 'Paris, Texas',
    titleZh: '德州巴黎',
    creator: 'Wim Wenders',
    year: '1984',
    categoryTag: '文艺电影剧照 · CINEMA',
    ratings: 'Letterboxd 4.4 · 豆瓣 8.4 · IMDb 8.1',
    sourceName: 'FILM-GRAB Archive',
    sourceUrl: best.url,
    credit: 'Wim Wenders / Road Movies Filmproduktion · via FILM-GRAB Archive',
    alt: '《德州巴黎》(1984) 实拍电影宽幅剧照，维姆·文德斯执导，罗比·穆勒摄影',
    position: 'centre',
    buf: best.buf,
    meta: best.meta,
  };
}

async function resolveStalkerOrFallback() {
  try {
    const stalkerPage = 'https://film-grab.com/2012/07/31/stalker/';
    const html = await fetchHtml(stalkerPage);
    const scraped = extractFilmGrabImages(html);
    // Pick representative mid-film iconic stills from the gallery as well as first few
    const sample = Array.from(
      new Set([
        ...scraped.slice(0, 4),
        ...scraped.filter((u) => /_(?:01|05|12|18|24|30|42)\./i.test(u)),
      ])
    ).slice(0, 8);
    const best = await pickBestFilmGrabCandidate(sample, stalkerPage);
    if (best) {
      return {
        id: 'stalker',
        base: 'cover-03-stalker',
        title: 'Stalker',
        titleZh: '潜行者',
        creator: 'Andrei Tarkovsky',
        year: '1979',
        categoryTag: '文艺电影剧照 · CINEMA',
        ratings: 'Letterboxd 4.4 · 豆瓣 8.4 · IMDb 8.0',
        sourceName: 'FILM-GRAB Archive',
        sourceUrl: best.url,
        credit: 'Andrei Tarkovsky / Mosfilm · via FILM-GRAB Archive',
        alt: '《潜行者》(1979) 实拍电影剧照，安德烈·塔可夫斯基执导，亚历山大·克尼亚任斯基摄影',
        position: 'centre',
        buf: best.buf,
        meta: best.meta,
      };
    }
  } catch (err) {
    console.log(`  Stalker scrape failed (${err.message}), trying In the Mood for Love fallback...`);
  }

  const itmflPage = 'https://film-grab.com/2013/03/09/in-the-mood-for-love/';
  const html = await fetchHtml(itmflPage);
  const scraped = extractFilmGrabImages(html).slice(0, 8);
  const best = await pickBestFilmGrabCandidate(scraped, itmflPage);
  if (!best) {
    throw new Error('Unable to fetch Stalker or In the Mood for Love from FILM-GRAB');
  }
  return {
    id: 'in-the-mood-for-love',
    base: 'cover-03-in-the-mood-for-love',
    title: 'In the Mood for Love',
    titleZh: '花样年华',
    creator: 'Wong Kar-wai',
    year: '2000',
    categoryTag: '文艺电影剧照 · CINEMA',
    ratings: 'Letterboxd 4.4 · 豆瓣 8.8 · IMDb 8.1',
    sourceName: 'FILM-GRAB Archive',
    sourceUrl: best.url,
    credit: 'Wong Kar-wai / Block 2 Pictures · via FILM-GRAB Archive',
    alt: '《花样年华》(2000) 实拍电影剧照，王家卫执导，杜可风与李屏宾摄影',
    position: 'centre',
    buf: best.buf,
    meta: best.meta,
  };
}

async function fetchDirectCover(spec) {
  const buf = await fetchBuffer(spec.sourceUrl);
  const meta = await sharp(buf).metadata();
  return { ...spec, buf, meta };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  console.log('Downloading real archival film stills & live music photography...\n');

  const items = [];

  console.log('[1/7] Paris, Texas (1984 · Wim Wenders)');
  items.push(await resolveParisTexas());

  console.log('[2/7] The Seventh Seal (1957 · Ingmar Bergman)');
  items.push(
    await fetchDirectCover({
      id: 'the-seventh-seal',
      base: 'cover-02-seventh-seal',
      title: 'The Seventh Seal',
      titleZh: '第七封印',
      creator: 'Ingmar Bergman',
      year: '1957',
      categoryTag: '文艺电影剧照 · CINEMA',
      ratings: 'Letterboxd 4.2 · 豆瓣 8.4 · IMDb 8.1',
      sourceName: 'Wikimedia Commons',
      sourceUrl: 'https://upload.wikimedia.org/wikipedia/commons/7/7f/Sjunde_inseglet_1957.jpg',
      credit: 'AB Svensk Filmindustri / Gunnar Fischer · Wikimedia Commons (Public Domain)',
      alt: '《第七封印》(1957) 真实黑白历史剧照，英格玛·伯格曼执导，马克斯·冯·叙多夫与本特·埃克罗特对弈',
      position: 'centre',
    })
  );

  console.log('[3/7] Stalker (1979 · Andrei Tarkovsky)');
  items.push(await resolveStalkerOrFallback());

  console.log('[4/7] The Strokes (Live at L’Olympia, Paris)');
  items.push(
    await fetchDirectCover({
      id: 'the-strokes',
      base: 'cover-04-the-strokes',
      title: 'The Strokes',
      titleZh: '巴黎奥林匹亚现场',
      creator: 'Live at L’Olympia, Paris',
      year: '2020',
      categoryTag: '摇滚现场实拍 · ROCK',
      ratings: '原生 5.9K 实拍 · Wikimedia Commons (CC BY-SA 4.0)',
      sourceName: 'Wikimedia Commons',
      sourceUrl: 'https://upload.wikimedia.org/wikipedia/commons/a/af/StrokesLolympia180220-38.jpg',
      credit: 'Raph_PH · Live at L’Olympia, Paris (2020) · Wikimedia Commons (CC BY-SA 4.0)',
      alt: 'The Strokes 乐队 2020 年巴黎奥林匹亚剧院现场实拍高清摄影',
      position: 'centre',
    })
  );

  console.log('[5/7] Joni Mitchell (Newport / 2023 Portrait)');
  items.push(
    await fetchDirectCover({
      id: 'joni-mitchell',
      base: 'cover-05-joni-mitchell',
      title: 'Joni Mitchell',
      titleZh: '民谣传奇实拍',
      creator: 'Gershwin Prize / Live Portrait',
      year: '2023',
      categoryTag: '民谣现场实拍 · FOLK',
      ratings: '原生 6K 实拍 · Wikimedia Commons (Public Domain)',
      sourceName: 'Wikimedia Commons',
      sourceUrl: 'https://upload.wikimedia.org/wikipedia/commons/0/01/Joni_Mitchell_2023.jpg',
      credit: 'Shawn Miller / Library of Congress (2023) · Wikimedia Commons',
      alt: 'Joni Mitchell 2023 年原生 6K 实拍高清摄影肖像',
      position: 'north',
    })
  );

  console.log('[6/7] Aphex Twin (Live Performance 2008)');
  items.push(
    await fetchDirectCover({
      id: 'aphex-twin',
      base: 'cover-06-aphex-twin',
      title: 'Aphex Twin',
      titleZh: '理查德·D·詹姆斯现场',
      creator: 'Richard D. James · Live Set',
      year: '2008',
      categoryTag: '电子音乐实拍 · ELECTRONIC',
      ratings: '演出现场实拍 · Wikimedia Commons (CC BY 2.0)',
      sourceName: 'Wikimedia Commons',
      sourceUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/17/Aphex_Twin%2C_2008.jpg',
      credit: 'Live performance photography (2008) · Wikimedia Commons (CC BY 2.0)',
      alt: 'Aphex Twin 2008 年演出现场实拍摄影',
      position: sharp.strategy.attention,
    })
  );

  console.log('[7/7] Kraftwerk (Live in Kyiv)');
  items.push(
    await fetchDirectCover({
      id: 'kraftwerk',
      base: 'cover-07-kraftwerk',
      title: 'Kraftwerk',
      titleZh: '发电站乐队现场',
      creator: 'Live in Kyiv · 3-D Concert',
      year: '2008',
      categoryTag: '电子音乐实拍 · ELECTRONIC',
      ratings: '原生 3.2K 现场实拍 · Wikimedia Commons (CC BY-SA 3.0)',
      sourceName: 'Wikimedia Commons',
      sourceUrl: 'https://upload.wikimedia.org/wikipedia/commons/a/af/KRAFTWERK_im_Kiew_01.jpg',
      credit: 'Kraftwerk live in Kyiv · Wikimedia Commons (CC BY-SA 3.0)',
      alt: 'Kraftwerk 发电站乐队基辅演出现场实拍高清摄影',
      position: 'centre',
    })
  );

  // Remove all previous files in public/covers/ (eliminating legacy AI-generated covers)
  for (const existing of fs.readdirSync(OUT_DIR)) {
    fs.unlinkSync(path.join(OUT_DIR, existing));
  }

  const manifestCovers = [];
  console.log('\nProcessing 16:9 4K (3840x2160) & 1080p (1920x1080) WebP assets...');

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const indexStr = String(i + 1).padStart(2, '0');
    const file4k = `${item.base}-4k.webp`;
    const file1080 = `${item.base}-1080p.webp`;
    const out4k = path.join(OUT_DIR, file4k);
    const out1080 = path.join(OUT_DIR, file1080);

    await sharp(item.buf)
      .rotate()
      .resize(3840, 2160, {
        fit: 'cover',
        position: item.position || 'centre',
        kernel: sharp.kernel.lanczos3,
      })
      .sharpen({ sigma: 0.65, m1: 0.5, m2: 1.2 })
      .webp({ quality: 84, effort: 5, smartSubsample: true })
      .toFile(out4k);

    await sharp(item.buf)
      .rotate()
      .resize(1920, 1080, {
        fit: 'cover',
        position: item.position || 'centre',
        kernel: sharp.kernel.lanczos3,
      })
      .sharpen({ sigma: 0.45, m1: 0.4, m2: 0.9 })
      .webp({ quality: 82, effort: 5, smartSubsample: true })
      .toFile(out1080);

    const m4k = await sharp(out4k).metadata();
    const m1080 = await sharp(out1080).metadata();
    const b4k = fs.statSync(out4k).size;
    const b1080 = fs.statSync(out1080).size;

    console.log(
      `  [OK] ${indexStr} ${item.title} | orig=${item.meta.width}x${item.meta.height} -> 4K=${m4k.width}x${m4k.height} (${(b4k / 1024).toFixed(1)} KB) | 1080p=${m1080.width}x${m1080.height} (${(b1080 / 1024).toFixed(1)} KB) | src=${item.sourceUrl}`
    );

    manifestCovers.push({
      id: item.id,
      index: indexStr,
      title: item.title,
      titleZh: item.titleZh,
      creator: item.creator,
      year: item.year,
      categoryTag: item.categoryTag,
      ratings: item.ratings,
      sourceName: item.sourceName,
      sourceUrl: item.sourceUrl,
      credit: item.credit,
      originalDimensions: `${item.meta.width}x${item.meta.height}`,
      image4k: `/covers/${file4k}`,
      image1080: `/covers/${file1080}`,
      alt: item.alt,
    });
  }

  const manifest = {
    schemaVersion: '3.0',
    description:
      'kraftwerk.site Full-bleed 4K Archival Entry Covers — authentic film stills (FILM-GRAB & Wikimedia Commons) and live concert photography (Wikimedia Commons), locally hosted in 3840x2160 & 1920x1080 WebP.',
    covers: manifestCovers,
  };

  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`\nWrote ${manifestCovers.length} real archival covers to ${MANIFEST_PATH}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
