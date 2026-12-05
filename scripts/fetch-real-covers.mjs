#!/usr/bin/env node
/**
 * fetch-real-covers.mjs (V4)
 * Downloads real archival film stills (FILM-GRAB / Wikimedia Commons),
 * live music photography (Wikimedia Commons), and historical event photography
 * (Wikimedia Commons / NASA), processes each into crisp 16:9 4K (3840x2160)
 * and 1080p (1920x1080) WebP assets in public/covers/, and writes src/data/covers.json.
 *
 * Pass `--force` to re-download and re-encode all 11 covers from scratch.
 * By default, already-encoded valid local WebP pairs in public/covers/ are preserved
 * while missing covers (e.g. newly added historical archive entries) are fetched fresh.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'public', 'covers');
const MANIFEST_PATH = path.join(ROOT, 'src', 'data', 'covers.json');

const FORCE = process.argv.includes('--force');

const WIKI_UA =
  'kraftwerk.site-archival-covers/4.0 (https://kraftwerk.site/about; archival editorial photography)';
const WEB_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function fetchBuffer(url, extraHeaders = {}) {
  const isWiki = url.includes('wikimedia.org');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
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
    sourceUrl: best.url,
    buf: best.buf,
    meta: best.meta,
  };
}

async function resolveInTheMoodForLove() {
  const itmflPage = 'https://film-grab.com/2013/03/09/in-the-mood-for-love/';
  const direct = ['https://film-grab.com/wp-content/uploads/2013/03/30.jpg'];
  let best = await pickBestFilmGrabCandidate(direct, itmflPage);
  if (!best) {
    const html = await fetchHtml(itmflPage);
    const scraped = extractFilmGrabImages(html).slice(0, 8);
    best = await pickBestFilmGrabCandidate(scraped, itmflPage);
  }
  if (!best) {
    throw new Error('Unable to fetch In the Mood for Love from FILM-GRAB');
  }
  return {
    sourceUrl: best.url,
    buf: best.buf,
    meta: best.meta,
  };
}

const COVER_SPECS = [
  {
    id: 'paris-texas',
    base: 'cover-01-paris-texas',
    kind: 'film',
    kindLabel: '电影经典',
    title: 'Paris, Texas',
    titleZh: '德州巴黎',
    creator: 'Wim Wenders',
    year: '1984',
    categoryTag: '电影经典 · CINEMA',
    ratings: 'Letterboxd 4.4 · 豆瓣 8.4 · IMDb 8.1',
    sourceName: 'FILM-GRAB Archive',
    sourceUrl: 'https://film-grab.com/wp-content/uploads/photo-gallery/Paris,_Texas_01.jpg',
    credit: 'Wim Wenders / Road Movies Filmproduktion · via FILM-GRAB Archive',
    alt: '《德州巴黎》(1984) 实拍电影宽幅剧照，维姆·文德斯执导，罗比·穆勒摄影',
    position: 'centre',
    customFetch: resolveParisTexas,
  },
  {
    id: 'the-seventh-seal',
    base: 'cover-02-seventh-seal',
    kind: 'film',
    kindLabel: '电影经典',
    title: 'The Seventh Seal',
    titleZh: '第七封印',
    creator: 'Ingmar Bergman',
    year: '1957',
    categoryTag: '电影经典 · CINEMA',
    ratings: 'Letterboxd 4.2 · 豆瓣 8.4 · IMDb 8.1',
    sourceName: 'Wikimedia Commons',
    sourceUrl: 'https://upload.wikimedia.org/wikipedia/commons/7/7f/Sjunde_inseglet_1957.jpg',
    credit: 'AB Svensk Filmindustri / Gunnar Fischer · Wikimedia Commons (Public Domain)',
    alt: '《第七封印》(1957) 真实黑白历史剧照，英格玛·伯格曼执导，马克斯·冯·叙多夫与本特·埃克罗特对弈',
    position: 'centre',
  },
  {
    id: 'in-the-mood-for-love',
    base: 'cover-03-in-the-mood-for-love',
    kind: 'film',
    kindLabel: '电影经典',
    title: 'In the Mood for Love',
    titleZh: '花样年华',
    creator: 'Wong Kar-wai',
    year: '2000',
    categoryTag: '电影经典 · CINEMA',
    ratings: 'Letterboxd 4.4 · 豆瓣 8.8 · IMDb 8.1',
    sourceName: 'FILM-GRAB Archive',
    sourceUrl: 'https://film-grab.com/wp-content/uploads/2013/03/30.jpg',
    credit: 'Wong Kar-wai / Block 2 Pictures · via FILM-GRAB Archive',
    alt: '《花样年华》(2000) 实拍电影剧照，王家卫执导，杜可风与李屏宾摄影',
    position: 'centre',
    customFetch: resolveInTheMoodForLove,
  },
  {
    id: 'the-strokes',
    base: 'cover-04-the-strokes',
    kind: 'music',
    kindLabel: '音乐人',
    title: 'The Strokes',
    titleZh: '巴黎奥林匹亚现场',
    creator: 'Live at L’Olympia, Paris',
    year: '2020',
    categoryTag: '音乐人 · ROCK LIVE',
    ratings: '原生 5.9K 实拍 · Wikimedia Commons (CC BY-SA 4.0)',
    sourceName: 'Wikimedia Commons',
    sourceUrl: 'https://upload.wikimedia.org/wikipedia/commons/a/af/StrokesLolympia180220-38.jpg',
    credit: 'Raph_PH · Live at L’Olympia, Paris (2020) · Wikimedia Commons (CC BY-SA 4.0)',
    alt: 'The Strokes 乐队 2020 年巴黎奥林匹亚剧院现场实拍高清摄影',
    position: 'centre',
  },
  {
    id: 'joni-mitchell',
    base: 'cover-05-joni-mitchell',
    kind: 'music',
    kindLabel: '音乐人',
    title: 'Joni Mitchell',
    titleZh: '民谣传奇实拍',
    creator: 'Gershwin Prize / Live Portrait',
    year: '2023',
    categoryTag: '音乐人 · FOLK',
    ratings: '原生 6K 实拍 · Wikimedia Commons (Public Domain)',
    sourceName: 'Wikimedia Commons',
    sourceUrl: 'https://upload.wikimedia.org/wikipedia/commons/0/01/Joni_Mitchell_2023.jpg',
    credit: 'Shawn Miller / Library of Congress (2023) · Wikimedia Commons',
    alt: 'Joni Mitchell 2023 年原生 6K 实拍高清摄影肖像',
    position: 'north',
  },
  {
    id: 'aphex-twin',
    base: 'cover-06-aphex-twin',
    kind: 'music',
    kindLabel: '音乐人',
    title: 'Aphex Twin',
    titleZh: '理查德·D·詹姆斯现场',
    creator: 'Richard D. James · Live Set',
    year: '2008',
    categoryTag: '音乐人 · ELECTRONIC',
    ratings: '演出现场实拍 · Wikimedia Commons (CC BY 2.0)',
    sourceName: 'Wikimedia Commons',
    sourceUrl: 'https://upload.wikimedia.org/wikipedia/commons/1/17/Aphex_Twin%2C_2008.jpg',
    credit: 'Live performance photography (2008) · Wikimedia Commons (CC BY 2.0)',
    alt: 'Aphex Twin 2008 年演出现场实拍摄影',
    position: sharp.strategy.attention,
  },
  {
    id: 'kraftwerk',
    base: 'cover-07-kraftwerk',
    kind: 'music',
    kindLabel: '音乐人',
    title: 'Kraftwerk',
    titleZh: '发电站乐队现场',
    creator: 'Live in Kyiv · 3-D Concert',
    year: '2008',
    categoryTag: '音乐人 · ELECTRONIC',
    ratings: '原生 3.2K 现场实拍 · Wikimedia Commons (CC BY-SA 3.0)',
    sourceName: 'Wikimedia Commons',
    sourceUrl: 'https://upload.wikimedia.org/wikipedia/commons/a/af/KRAFTWERK_im_Kiew_01.jpg',
    credit: 'Kraftwerk live in Kyiv · Wikimedia Commons (CC BY-SA 3.0)',
    alt: 'Kraftwerk 发电站乐队基辅演出现场实拍高清摄影',
    position: 'centre',
  },
  {
    id: 'solvay-conference-1927',
    base: 'cover-08-solvay-1927',
    kind: 'history',
    kindLabel: '历史事件',
    title: 'Fifth Solvay Conference',
    titleZh: '第五届索尔维物理学会议',
    creator: 'Benjamin Couprie · Brussels',
    year: '1927',
    categoryTag: '历史事件 · HISTORY',
    ratings: '爱因斯坦、玻尔、居里夫人与薛定谔齐聚布鲁塞尔 · 量子力学奠基合影',
    sourceName: 'Wikimedia Commons',
    sourceUrl: 'https://upload.wikimedia.org/wikipedia/commons/6/6e/Solvay_conference_1927.jpg',
    credit: 'Benjamin Couprie / Institut International de Physique Solvay (1927) · Wikimedia Commons (Public Domain)',
    alt: '1927 年布鲁塞尔第五届索尔维物理学会议历史合影，爱因斯坦、玻尔、居里夫人与薛定谔等齐聚一堂',
    position: 'centre',
  },
  {
    id: 'berlin-wall-1989',
    base: 'cover-09-berlin-wall-1989',
    kind: 'history',
    kindLabel: '历史事件',
    title: 'Berlin Wall, April 1989',
    titleZh: '柏林墙前夜',
    creator: 'Berlin · Historical Archive',
    year: '1989',
    categoryTag: '历史事件 · HISTORY',
    ratings: '柏林墙倒塌前七个月的冷战边界实拍 · 原生 4.6K 胶片档案',
    sourceName: 'Wikimedia Commons',
    sourceUrl: 'https://upload.wikimedia.org/wikipedia/commons/e/e6/Berlin_Wall_April_1989_56.JPG',
    credit: 'Berlin Wall in April 1989 · Wikimedia Commons (CC BY-SA 4.0)',
    alt: '1989 年 4 月柏林墙前夜实拍历史摄影，原生 4.6K 高清档案',
    position: 'centre',
  },
  {
    id: 'woodstock-1969',
    base: 'cover-10-woodstock-1969',
    kind: 'history',
    kindLabel: '历史事件',
    title: 'Woodstock Festival',
    titleZh: '伍德斯托克音乐节',
    creator: 'Bethel, New York · 35mm Film',
    year: '1969',
    categoryTag: '历史事件 · HISTORY',
    ratings: '纽约贝塞尔牧场四十万人的三天和平与音乐 · 真实胶片实拍',
    sourceName: 'Wikimedia Commons',
    sourceUrl: 'https://upload.wikimedia.org/wikipedia/commons/4/4d/Blanket_tent_and_the_crowd_awaits.jpg',
    credit: 'Derek Redmond & Paul Campbell · Bethel, NY (August 1969) · Wikimedia Commons (CC BY 2.0)',
    alt: '1969 年 8 月纽约贝塞尔伍德斯托克音乐节现场毛毯帐篷与人群真实胶片摄影',
    position: 'centre',
  },
  {
    id: 'apollo-11-earthrise',
    base: 'cover-11-apollo-earthrise',
    kind: 'history',
    kindLabel: '历史事件',
    title: 'Apollo 11 & Earthrise',
    titleZh: '阿波罗 11 号与地出',
    creator: 'NASA Scientific Visualization Studio',
    year: '1969',
    categoryTag: '历史事件 · HISTORY',
    ratings: '阿波罗 11 号指令舱飞掠月球地平线与蓝色地出 · NASA 原生 4K 档案',
    sourceName: 'Wikimedia Commons / NASA',
    sourceUrl:
      'https://upload.wikimedia.org/wikipedia/commons/1/1d/Artemis_Science-_Visualizing_NASA%E2%80%99s_Next_Lunar_Flyby_%28SVS14938_-_Apollo-11-CSM-Earthrise-V8-Thumbnail%29.jpg',
    credit: 'NASA SVS 14938 · Apollo 11 CSM Earthrise · Wikimedia Commons (Public Domain)',
    alt: 'NASA 阿波罗 11 号指令舱与月球地平线上的蓝色地出（Earthrise）原生 4K 影像',
    position: 'centre',
  },
];

async function hasValidPair(out4k, out1080) {
  if (!fs.existsSync(out4k) || !fs.existsSync(out1080)) return false;
  try {
    const [m4k, m1080] = await Promise.all([sharp(out4k).metadata(), sharp(out1080).metadata()]);
    return (
      m4k.format === 'webp' &&
      m4k.width === 3840 &&
      m4k.height === 2160 &&
      m1080.format === 'webp' &&
      m1080.width === 1920 &&
      m1080.height === 1080
    );
  } catch {
    return false;
  }
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const existingManifestById = new Map();
  if (fs.existsSync(MANIFEST_PATH)) {
    try {
      const prev = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
      for (const c of prev.covers || []) existingManifestById.set(c.id, c);
    } catch {
      // ignore malformed previous manifest
    }
  }

  console.log(
    `Preparing ${COVER_SPECS.length} real 4K archival covers (film / music / history)${FORCE ? ' [FORCE REBUILD]' : ''}...\n`
  );

  const expectedFiles = new Set();
  const manifestCovers = [];

  for (let i = 0; i < COVER_SPECS.length; i++) {
    const spec = COVER_SPECS[i];
    const indexStr = String(i + 1).padStart(2, '0');
    const file4k = `${spec.base}-4k.webp`;
    const file1080 = `${spec.base}-1080p.webp`;
    const out4k = path.join(OUT_DIR, file4k);
    const out1080 = path.join(OUT_DIR, file1080);
    expectedFiles.add(file4k);
    expectedFiles.add(file1080);

    let sourceUrl = spec.sourceUrl;
    let originalDimensions = existingManifestById.get(spec.id)?.originalDimensions || '';

    const reuseExisting = !FORCE && (await hasValidPair(out4k, out1080));
    if (reuseExisting) {
      const b4k = fs.statSync(out4k).size;
      const b1080 = fs.statSync(out1080).size;
      console.log(
        `  [KEEP] ${indexStr}/${COVER_SPECS.length} [${spec.kind}] ${spec.title} | orig=${originalDimensions || '?'} | 4K=${(b4k / 1024).toFixed(1)} KB | 1080p=${(b1080 / 1024).toFixed(1)} KB`
      );
    } else {
      console.log(`  [FETCH] ${indexStr}/${COVER_SPECS.length} [${spec.kind}] ${spec.title}...`);
      let buf;
      let meta;
      if (spec.customFetch) {
        const fetched = await spec.customFetch();
        buf = fetched.buf;
        meta = fetched.meta;
        sourceUrl = fetched.sourceUrl;
      } else {
        buf = await fetchBuffer(spec.sourceUrl);
        meta = await sharp(buf).metadata();
      }
      originalDimensions = `${meta.width}x${meta.height}`;

      await sharp(buf)
        .rotate()
        .resize(3840, 2160, {
          fit: 'cover',
          position: spec.position || 'centre',
          kernel: sharp.kernel.lanczos3,
        })
        .sharpen({ sigma: 0.65, m1: 0.5, m2: 1.2 })
        .webp({ quality: 84, effort: 5, smartSubsample: true })
        .toFile(out4k);

      await sharp(buf)
        .rotate()
        .resize(1920, 1080, {
          fit: 'cover',
          position: spec.position || 'centre',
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
        `  [OK]   ${indexStr}/${COVER_SPECS.length} [${spec.kind}] ${spec.title} | orig=${originalDimensions} -> 4K=${m4k.width}x${m4k.height} (${(b4k / 1024).toFixed(1)} KB) | 1080p=${m1080.width}x${m1080.height} (${(b1080 / 1024).toFixed(1)} KB)`
      );
    }

    manifestCovers.push({
      id: spec.id,
      index: indexStr,
      kind: spec.kind,
      kindLabel: spec.kindLabel,
      title: spec.title,
      titleZh: spec.titleZh,
      creator: spec.creator,
      year: spec.year,
      categoryTag: spec.categoryTag,
      ratings: spec.ratings,
      sourceName: spec.sourceName,
      sourceUrl,
      credit: spec.credit,
      originalDimensions: originalDimensions || '3840x2160',
      image4k: `/covers/${file4k}`,
      image1080: `/covers/${file1080}`,
      alt: spec.alt,
    });
  }

  // Remove any stale/legacy files not in the 11-cover pool
  for (const existing of fs.readdirSync(OUT_DIR)) {
    if (!expectedFiles.has(existing)) {
      fs.unlinkSync(path.join(OUT_DIR, existing));
      console.log(`  [CLEAN] removed stale cover file: ${existing}`);
    }
  }

  const manifest = {
    schemaVersion: '4.0',
    description:
      'kraftwerk.site Full-bleed 4K Daily Archival Entry Covers — 11 authentic film stills, live musician portraits, and landmark historical photographs (FILM-GRAB & Wikimedia Commons / NASA), locally hosted in 3840x2160 & 1920x1080 WebP.',
    kinds: {
      film: '电影经典',
      music: '音乐人',
      history: '历史事件',
    },
    covers: manifestCovers,
  };

  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`\nWrote ${manifestCovers.length} real archival covers to ${MANIFEST_PATH}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
