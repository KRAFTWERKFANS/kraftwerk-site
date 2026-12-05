#!/usr/bin/env node
/**
 * build-mural.mjs
 * Calibrates the paper white point of the 4 vertical 9:16 scroll illustrations
 * to pure #FFFFFF (so mix-blend-mode: multiply embeds ink & sage-green watercolor
 * seamlessly onto the page paper with zero rectangular frame), sharpens linework,
 * and exports 900x1600 WebP assets to public/mural/edifice-01..04.webp.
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

const PANELS = [
  {
    src: path.join(SRC_DIR, 'edifice_panel_1_stickfigure_v2_1796477471126.jpg'),
    out: 'edifice-01.webp',
    label: 'Panel 01 · Paleolithic -> Sumer -> Athens',
  },
  {
    src: path.join(SRC_DIR, 'edifice_aqueduct_press_margin_v2_1796477480016.jpg'),
    out: 'edifice-02.webp',
    label: 'Panel 02 · Aqueduct -> Monty Python Foot -> Gutenberg Press',
  },
  {
    src: path.join(SRC_DIR, 'editorial_margin_vertical_history_1796477450680.jpg'),
    out: 'edifice-03.webp',
    label: 'Panel 03 · Moon Telescope -> Vinyl Newton -> Bauhaus 35mm',
  },
  {
    src: path.join(SRC_DIR, 'editorial_margin_edifice_9x16_1796477448914.jpg'),
    out: 'edifice-04.webp',
    label: 'Panel 04 · Synth Butterflies -> Headphones & Flying Fish -> Paper Tower',
  },
];

async function measureBorderWhitePoint(filePath) {
  const { data, info } = await sharp(filePath).raw().toBuffer({ resolveWithObject: true });
  const rVals = [];
  const gVals = [];
  const bVals = [];
  for (let y = 0; y < info.height; y += 6) {
    for (const x of [3, 10, info.width - 11, info.width - 4]) {
      const idx = (y * info.width + x) * info.channels;
      rVals.push(data[idx]);
      gVals.push(data[idx + 1]);
      bVals.push(data[idx + 2]);
    }
  }
  rVals.sort((a, b) => a - b);
  gVals.sort((a, b) => a - b);
  bVals.sort((a, b) => a - b);
  // 20th percentile of border pixels ensures virtually all paper background lifts to pure #FFFFFF
  const p = 0.2;
  return [
    Math.max(210, rVals[Math.floor(rVals.length * p)] - 3),
    Math.max(210, gVals[Math.floor(gVals.length * p)] - 3),
    Math.max(210, bVals[Math.floor(bVals.length * p)] - 3),
  ];
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  for (const panel of PANELS) {
    if (!fs.existsSync(panel.src)) {
      throw new Error(`Missing mural source image: ${panel.src}`);
    }

    const [wpR, wpG, wpB] = await measureBorderWhitePoint(panel.src);
    const bp = 4;
    const mult = [255 / (wpR - bp), 255 / (wpG - bp), 255 / (wpB - bp)];
    const offset = [-bp * mult[0], -bp * mult[1], -bp * mult[2]];

    const outPath = path.join(OUT_DIR, panel.out);
    await sharp(panel.src)
      .linear(mult, offset)
      .modulate({ saturation: 1.12 })
      .resize(900, 1600, {
        fit: 'cover',
        position: 'centre',
        kernel: sharp.kernel.lanczos3,
      })
      .sharpen({ sigma: 0.75, m1: 0.7, m2: 1.5 })
      .webp({ quality: 86, effort: 5, smartSubsample: true })
      .toFile(outPath);

    // Verify exported border pixels are pure white (#FFFFFF)
    const { data, info } = await sharp(outPath).raw().toBuffer({ resolveWithObject: true });
    let whiteCount = 0;
    let total = 0;
    for (let y = 0; y < info.height; y += 16) {
      for (const x of [4, info.width - 5]) {
        const idx = (y * info.width + x) * info.channels;
        total += 1;
        if (data[idx] >= 253 && data[idx + 1] >= 253 && data[idx + 2] >= 253) whiteCount += 1;
      }
    }
    const bytes = fs.statSync(outPath).size;
    console.log(
      `[OK] ${panel.out} | ${info.width}x${info.height} (${(bytes / 1024).toFixed(1)} KB) | wp=[${wpR},${wpG},${wpB}] | border pure-white=${Math.round((whiteCount / total) * 100)}%`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
