#!/usr/bin/env node
/**
 * build-mural-eras.mjs
 * White-point calibrates the 12 dedicated 4:3 absurdist pen-and-watercolor
 * illustrations to pure #FFFFFF paper background (preserving deep ink linework
 * and sage-green watercolor washes) and exports crisp 800x600 WebP assets to
 * public/mural/era-01.webp .. public/mural/era-12.webp.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'public', 'mural');
const SRC_DIR =
  'C:\\Users\\admin\\.gemini\\antigravity-cli\\brain\\4ce70e4f-5c69-4455-a90e-0014e1a3bb47';

const ERAS = [
  {
    src: path.join(SRC_DIR, 'era01_fire_tools_vignette_v2_1796521457755.jpg'),
    out: 'era-01.webp',
    label: '01 · 40,000 BC · 火与工具',
  },
  {
    src: path.join(SRC_DIR, 'era02_clay_tablets_ziggurat_1796521443463.jpg'),
    out: 'era-02.webp',
    label: '02 · 3200 BC · 泥板与书写',
  },
  {
    src: path.join(SRC_DIR, 'era_03_classical_agora_dialectic_1796521442714.jpg'),
    out: 'era-03.webp',
    label: '03 · 400 BC · 广场与辩证法',
  },
  {
    src: path.join(SRC_DIR, 'roman_aqueduct_tea_vignette_1796521441656.jpg'),
    out: 'era-04.webp',
    label: '04 · 100 AD · 工程与法权',
  },
  {
    src: path.join(SRC_DIR, 'era_05_medieval_scholasticism_v2_1796521456752.jpg'),
    out: 'era-05.webp',
    label: '05 · 1250 · 经院与手抄本',
  },
  {
    src: path.join(SRC_DIR, 'era06_gutenberg_printing_press_1796521444386.jpg'),
    out: 'era-06.webp',
    label: '06 · 1450 · 活字印刷',
  },
  {
    src: path.join(SRC_DIR, 'era07_telescope_observation_1796521446959.jpg'),
    out: 'era-07.webp',
    label: '07 · 1609 · 望远镜与观测',
  },
  {
    src: path.join(SRC_DIR, 'era_08_gravity_modern_finance_1796521450642.jpg'),
    out: 'era-08.webp',
    label: '08 · 1687 · 定律与现代金融',
  },
  {
    src: path.join(SRC_DIR, 'era09_cinema_modernism_vignette_1796521450139.jpg'),
    out: 'era-09.webp',
    label: '09 · 1927 · 电影与现代主义',
  },
  {
    src: path.join(SRC_DIR, 'era10_analog_synthesis_vignette_1796521447718.jpg'),
    out: 'era-10.webp',
    label: '10 · 1974 · 电子合成与信息论',
  },
  {
    src: path.join(SRC_DIR, 'era11_consciousness_vignette_1796521448021.jpg'),
    out: 'era-11.webp',
    label: '11 · 1990s · 意识与认知前沿',
  },
  {
    src: path.join(SRC_DIR, 'era12_independent_pages_vignette_1796521449478.jpg'),
    out: 'era-12.webp',
    label: '12 · NOW · 独立纸页与长久思考',
  },
];

async function measureBorderWhitePoint(filePath) {
  const { data, info } = await sharp(filePath).raw().toBuffer({ resolveWithObject: true });
  const rVals = [];
  const gVals = [];
  const bVals = [];
  const sample = (x, y) => {
    const idx = (y * info.width + x) * info.channels;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    if (r > 180 && g > 180 && b > 180) {
      rVals.push(r);
      gVals.push(g);
      bVals.push(b);
    }
  };
  for (let y = 0; y < info.height; y += 6) {
    for (const x of [3, 10, info.width - 11, info.width - 4]) sample(x, y);
  }
  for (let x = 0; x < info.width; x += 6) {
    for (const y of [3, 10, info.height - 11, info.height - 4]) sample(x, y);
  }
  rVals.sort((a, b) => a - b);
  gVals.sort((a, b) => a - b);
  bVals.sort((a, b) => a - b);
  // 10th percentile of bright border pixels capped at 249 pulls subtle paper grain to pure #FFFFFF
  const p = 0.1;
  const pick = (arr) => Math.max(215, Math.min(249, arr[Math.floor(arr.length * p)] - 3));
  return [pick(rVals), pick(gVals), pick(bVals)];
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  for (const era of ERAS) {
    if (!fs.existsSync(era.src)) {
      throw new Error(`Missing era source image: ${era.src}`);
    }

    const [wpR, wpG, wpB] = await measureBorderWhitePoint(era.src);
    const bp = 4;
    const mult = [255 / (wpR - bp), 255 / (wpG - bp), 255 / (wpB - bp)];
    const offset = [-bp * mult[0], -bp * mult[1], -bp * mult[2]];

    const outPath = path.join(OUT_DIR, era.out);
    await sharp(era.src)
      .linear(mult, offset)
      .modulate({ saturation: 1.12 })
      .resize(800, 600, {
        fit: 'cover',
        position: 'centre',
        kernel: sharp.kernel.lanczos3,
      })
      .sharpen({ sigma: 0.7, m1: 0.65, m2: 1.4 })
      .webp({ quality: 86, effort: 5, smartSubsample: true })
      .toFile(outPath);

    const { data, info } = await sharp(outPath).raw().toBuffer({ resolveWithObject: true });
    let whiteCount = 0;
    let total = 0;
    const check = (x, y) => {
      const idx = (y * info.width + x) * info.channels;
      total += 1;
      if (data[idx] >= 253 && data[idx + 1] >= 253 && data[idx + 2] >= 253) whiteCount += 1;
    };
    for (let y = 0; y < info.height; y += 12) {
      check(4, y);
      check(info.width - 5, y);
    }
    for (let x = 0; x < info.width; x += 12) {
      check(x, 4);
      check(x, info.height - 5);
    }
    const bytes = fs.statSync(outPath).size;
    console.log(
      `[OK] ${era.out} | ${info.width}x${info.height} (${(bytes / 1024).toFixed(1)} KB) | wp=[${wpR},${wpG},${wpB}] | border pure-white=${Math.round((whiteCount / total) * 100)}% | ${era.label}`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
