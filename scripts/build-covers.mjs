#!/usr/bin/env node
/**
 * build-covers.mjs
 * Processes the 4 curated 16:9 entry cover stills into true 4K (3840x2160)
 * and 1080p (1920x1080) WebP assets in public/covers/ using Lanczos3 + subtle sharpening.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'public', 'covers');
const SRC_DIR =
  'C:\\Users\\admin\\.gemini\\antigravity-cli\\brain\\4ce70e4f-5c69-4455-a90e-0014e1a3bb47';

const JOBS = [
  {
    src: path.join(SRC_DIR, 'paris_texas_twilight_motel_homage_v2_1796474879693.jpg'),
    base: 'cover-01-paris-texas',
  },
  {
    src: path.join(SRC_DIR, 'stalker_homage_still_1796474860650.jpg'),
    base: 'cover-02-stalker',
  },
  {
    src: path.join(SRC_DIR, 'electronic_vinyl_sleeve_synth_1796474866438.jpg'),
    base: 'cover-03-electronic',
  },
  {
    src: path.join(SRC_DIR, 'laurel_canyon_nyc_vinyl_homage_1796474857917.jpg'),
    base: 'cover-04-folk-rock',
  },
];

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  for (const job of JOBS) {
    if (!fs.existsSync(job.src)) {
      throw new Error(`Missing source image: ${job.src}`);
    }
    const meta = await sharp(job.src).metadata();
    const out4k = path.join(OUT_DIR, `${job.base}-4k.webp`);
    const out1080 = path.join(OUT_DIR, `${job.base}-1080p.webp`);

    await sharp(job.src)
      .resize(3840, 2160, {
        fit: 'cover',
        position: 'centre',
        kernel: sharp.kernel.lanczos3,
      })
      .sharpen({ sigma: 0.7, m1: 0.6, m2: 1.4 })
      .webp({ quality: 84, effort: 5, smartSubsample: true })
      .toFile(out4k);

    await sharp(job.src)
      .resize(1920, 1080, {
        fit: 'cover',
        position: 'centre',
        kernel: sharp.kernel.lanczos3,
      })
      .sharpen({ sigma: 0.5, m1: 0.5, m2: 1.0 })
      .webp({ quality: 82, effort: 5, smartSubsample: true })
      .toFile(out1080);

    const m4k = await sharp(out4k).metadata();
    const m1080 = await sharp(out1080).metadata();
    const b4k = fs.statSync(out4k).size;
    const b1080 = fs.statSync(out1080).size;

    console.log(
      `[OK] ${job.base} | src=${meta.width}x${meta.height} -> 4K=${m4k.width}x${m4k.height} (${(b4k / 1024).toFixed(1)} KB) | 1080p=${m1080.width}x${m1080.height} (${(b1080 / 1024).toFixed(1)} KB)`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
