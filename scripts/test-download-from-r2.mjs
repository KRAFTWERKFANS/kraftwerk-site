#!/usr/bin/env node
/**
 * Unit & integration tests for `scripts/download-from-r2.py` using a real local mock HTTP server:
 *  1. Strict sequential download order (hero -> picks/articles -> mural panels) & dict schema
 *  2. Array schema compatibility (`articles` array + top-level `panels` array, `picks` array + `mural.panels` array)
 *  3. Magic-byte validation (PNG / WebP / JPEG) & HTML error page / empty-file interception (zero disk writes)
 *  4. Manifest HTTP 404 -> strict exit code 2 with zero fake files / no output dir creation
 *  5. Manifest HTTP 200 HTML error page -> exit code 1 with zero files created
 *  6. `R2_PUBLIC_BASE` resolution precedence (--base-url > env > .env > default https://images.kraftwerk.site)
 *  7. Unsafe path-traversal filename defense
 *  8. `.env.example` presence check (no secrets)
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCRIPT_PATH = path.join(ROOT, 'scripts', 'download-from-r2.py');

// Valid minimal image byte fixtures with real PNG / WebP / JPEG headers
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

const VALID_WEBP = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x14, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from('VP8 ', 'ascii'),
  Buffer.from([0x08, 0x00, 0x00, 0x00, 0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a, 0x01, 0x00]),
]);

const VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);

const HTML_ERROR_PAGE = Buffer.from(
  '<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body><h1>Cloudflare Error</h1></body></html>',
  'utf8'
);

let passed = 0;
function ok(label) {
  passed += 1;
  console.log(`  [PASS] ${label}`);
}

function detectPythonCommand() {
  const candidates =
    process.platform === 'win32'
      ? [
          { cmd: 'python', prefix: [] },
          { cmd: 'py', prefix: ['-3'] },
          { cmd: 'python3', prefix: [] },
        ]
      : [
          { cmd: 'python3', prefix: [] },
          { cmd: 'python', prefix: [] },
        ];

  for (const c of candidates) {
    const res = spawnSync(c.cmd, [...c.prefix, '--version'], { encoding: 'utf8' });
    if (res.status === 0 && /Python 3\./i.test(`${res.stdout}${res.stderr}`)) {
      return c;
    }
  }
  throw new Error('Python 3 executable not found in PATH.');
}

const PYTHON = detectPythonCommand();

function runDownloader(args, { cwd = ROOT, envOverrides = {}, removeEnv = [] } = {}) {
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
  for (const k of removeEnv) delete env[k];
  Object.assign(env, envOverrides);

  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON.cmd, [...PYTHON.prefix, SCRIPT_PATH, ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ status: code ?? -1, stdout, stderr });
    });
  });
}

function runPythonInline(code, { cwd = ROOT, envOverrides = {}, removeEnv = [] } = {}) {
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
  for (const k of removeEnv) delete env[k];
  Object.assign(env, envOverrides);

  const res = spawnSync(PYTHON.cmd, [...PYTHON.prefix, '-c', code], {
    cwd,
    env,
    encoding: 'utf8',
  });
  return { status: res.status ?? -1, stdout: res.stdout || '', stderr: res.stderr || '' };
}

async function withMockServer(routes, fn) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    requests.push(urlPath);

    const route = routes[urlPath];
    if (!route) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const status = route.status ?? 200;
    const headers = { 'Content-Type': route.contentType || 'application/octet-stream', ...(route.headers || {}) };
    const body =
      typeof route.body === 'string' || Buffer.isBuffer(route.body)
        ? route.body
        : Buffer.from(JSON.stringify(route.body), 'utf8');

    res.writeHead(status, headers);
    res.end(body);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    return await fn({ baseUrl, requests });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function runTests() {
  console.log(`Running R2 Artwork Downloader Tests (${PYTHON.cmd} ${PYTHON.prefix.join(' ')})...\n`);

  const tempDirs = [];
  const createTmp = (name) => {
    const dir = makeTempDir(`kw-r2-${name}-`);
    tempDirs.push(dir);
    return dir;
  };

  try {
    // -----------------------------------------------------------------------
    // (1) Strict sequential download order + dict schema (picks + mural.panels) + PNG/WebP/JPEG
    // -----------------------------------------------------------------------
    {
      const tmp = createTmp('dict-order');
      const outDir = path.join(tmp, 'out-2026-12-09');
      const manifest = {
        issueDate: '2026-12-09',
        updatedAt: '2026-12-09T12:00:00Z',
        hero: {
          src: '/daily/2026-12-09/hero.png',
          alt: 'Hero panorama',
          width: 2000,
          height: 857,
        },
        picks: {
          'pick-alpha': { src: '/daily/2026-12-09/pick-01-alpha.webp', alt: 'Alpha' },
          'pick-beta': { src: '/daily/2026-12-09/pick-02-beta.jpg', alt: 'Beta' },
        },
        mural: {
          rotatedPanel: 2,
          nowPanel: 12,
          panels: {
            // Intentionally out of numeric order to verify numeric sort (2 before 12)
            '12': { src: '/daily/2026-12-09/mural-panel-12-now.webp', seed: 20261209, caption: 'NOW' },
            '2': { src: '/daily/2026-12-09/mural-panel-02.png', seed: 20260002, caption: 'Panel 2' },
          },
        },
      };

      await withMockServer(
        {
          '/daily/2026-12-09/manifest.json': { contentType: 'application/json', body: manifest },
          '/daily/2026-12-09/hero.png': { contentType: 'image/png', body: VALID_PNG },
          '/daily/2026-12-09/pick-01-alpha.webp': { contentType: 'image/webp', body: VALID_WEBP },
          '/daily/2026-12-09/pick-02-beta.jpg': { contentType: 'image/jpeg', body: VALID_JPEG },
          '/daily/2026-12-09/mural-panel-02.png': { contentType: 'application/octet-stream', body: VALID_PNG },
          '/daily/2026-12-09/mural-panel-12-now.webp': { contentType: 'image/webp', body: VALID_WEBP },
        },
        async ({ baseUrl, requests }) => {
          const res = await runDownloader(
            ['--date', '2026-12-09', '--base-url', baseUrl, '--out-dir', outDir, '--json', '--retries', '0'],
            { cwd: tmp, removeEnv: ['R2_PUBLIC_BASE'] }
          );
          assert.equal(res.status, 0, `Expected exit 0, got ${res.status}: ${res.stderr} ${res.stdout}`);

          // Strict HTTP arrival order: manifest -> hero -> picks -> mural panels (numeric order)
          assert.deepEqual(requests, [
            '/daily/2026-12-09/manifest.json',
            '/daily/2026-12-09/hero.png',
            '/daily/2026-12-09/pick-01-alpha.webp',
            '/daily/2026-12-09/pick-02-beta.jpg',
            '/daily/2026-12-09/mural-panel-02.png',
            '/daily/2026-12-09/mural-panel-12-now.webp',
          ]);

          const report = JSON.parse(res.stdout);
          assert.equal(report.ok, true);
          assert.equal(report.exitCode, 0);
          assert.deepEqual(report.counts, { hero: 1, picks: 2, mural: 2, total: 5 });
          assert.deepEqual(report.order, [
            'hero:hero',
            'pick:pick-alpha',
            'pick:pick-beta',
            'mural:2',
            'mural:12',
          ]);

          // Byte-exact disk verification
          assert.deepEqual(fs.readFileSync(path.join(outDir, 'hero.png')), VALID_PNG);
          assert.deepEqual(fs.readFileSync(path.join(outDir, 'pick-01-alpha.webp')), VALID_WEBP);
          assert.deepEqual(fs.readFileSync(path.join(outDir, 'pick-02-beta.jpg')), VALID_JPEG);
          assert.deepEqual(fs.readFileSync(path.join(outDir, 'mural-panel-02.png')), VALID_PNG);
          assert.deepEqual(fs.readFileSync(path.join(outDir, 'mural-panel-12-now.webp')), VALID_WEBP);

          const savedManifest = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
          assert.equal(savedManifest.issueDate, '2026-12-09');
          assert.equal(savedManifest.hero.format, 'png');
          assert.equal(savedManifest.picks['pick-alpha'].format, 'webp');
          assert.equal(savedManifest.picks['pick-beta'].format, 'jpeg');
          assert.equal(savedManifest.mural.rotatedPanel, 2);
          assert.equal(savedManifest.mural.panels['2'].format, 'png');
          assert.equal(savedManifest.mural.panels['12'].format, 'webp');
          assert.equal(savedManifest.downloadOrder.length, 5);
          assert.equal(savedManifest.downloadOrder[0].group, 'hero');
          assert.equal(savedManifest.downloadOrder[1].group, 'pick');
          assert.equal(savedManifest.downloadOrder[3].group, 'mural');
        }
      );
      ok('Dict manifest (picks + mural.panels): strict hero -> picks -> mural order, PNG/WebP/JPEG verified, normalized manifest written');
    }

    // -----------------------------------------------------------------------
    // (2) Array schema compatibility: `articles` array + top-level `panels` array + `--manifest-url`
    // -----------------------------------------------------------------------
    {
      const tmp = createTmp('array-articles-panels');
      const outDir = path.join(tmp, 'out-2026-12-10');

      await withMockServer(
        {
          '/custom/2026-12-10/manifest.json': {
            contentType: 'application/json',
            body: {
              date: '2026-12-10',
              hero: 'hero.png',
              articles: [
                { id: 'art-01', url: 'pick-01.jpg', alt: 'Article 1' },
                { slug: 'art-02', src: '/daily/2026-12-10/pick-02.webp', alt: 'Article 2' },
              ],
              panels: [
                { panelNumber: 3, src: 'mural-panel-03.png', caption: 'Era 3' },
                { panel: 12, url: '/daily/2026-12-10/mural-panel-12-now.png', caption: 'NOW' },
              ],
            },
          },
          '/custom/2026-12-10/hero.png': { contentType: 'image/png', body: VALID_PNG },
          '/custom/2026-12-10/pick-01.jpg': { contentType: 'image/jpeg', body: VALID_JPEG },
          '/daily/2026-12-10/pick-02.webp': { contentType: 'image/webp', body: VALID_WEBP },
          '/custom/2026-12-10/mural-panel-03.png': { contentType: 'image/png', body: VALID_PNG },
          '/daily/2026-12-10/mural-panel-12-now.png': { contentType: 'image/png', body: VALID_PNG },
        },
        async ({ baseUrl, requests }) => {
          const manifestUrl = `${baseUrl}/custom/2026-12-10/manifest.json`;
          const res = await runDownloader(
            ['--manifest-url', manifestUrl, '--out-dir', outDir, '--json', '--retries', '0'],
            { cwd: tmp, removeEnv: ['R2_PUBLIC_BASE'] }
          );
          assert.equal(res.status, 0, `Expected exit 0, got ${res.status}: ${res.stderr} ${res.stdout}`);

          assert.deepEqual(requests, [
            '/custom/2026-12-10/manifest.json',
            '/custom/2026-12-10/hero.png',
            '/custom/2026-12-10/pick-01.jpg',
            '/daily/2026-12-10/pick-02.webp',
            '/custom/2026-12-10/mural-panel-03.png',
            '/daily/2026-12-10/mural-panel-12-now.png',
          ]);

          const report = JSON.parse(res.stdout);
          assert.equal(report.date, '2026-12-10');
          assert.deepEqual(report.counts, { hero: 1, picks: 2, mural: 2, total: 5 });

          const saved = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
          assert.ok(saved.picks['art-01']);
          assert.ok(saved.picks['art-02']);
          assert.equal(saved.mural.panels['3'].panel, 3);
          assert.equal(saved.mural.panels['12'].panel, 12);
        }
      );
      ok('Array manifest (articles + top-level panels) & --manifest-url override verified');
    }

    // -----------------------------------------------------------------------
    // (3) Array schema compatibility: `picks` array + `mural.panels` array
    // -----------------------------------------------------------------------
    {
      const tmp = createTmp('array-picks-mural');
      const outDir = path.join(tmp, 'out-2026-12-11');

      await withMockServer(
        {
          '/daily/2026-12-11/manifest.json': {
            contentType: 'application/json',
            body: {
              issueDate: '2026-12-11',
              hero: { filename: 'hero.webp', src: '/daily/2026-12-11/hero.webp' },
              picks: [{ id: 'p1', src: '/daily/2026-12-11/p1.png' }],
              mural: {
                rotatedPanel: 4,
                nowPanel: 12,
                panels: [{ key: 'mural-04', src: '/daily/2026-12-11/mural-04.jpg' }],
              },
            },
          },
          '/daily/2026-12-11/hero.webp': { contentType: 'image/webp', body: VALID_WEBP },
          '/daily/2026-12-11/p1.png': { contentType: 'image/png', body: VALID_PNG },
          '/daily/2026-12-11/mural-04.jpg': { contentType: 'image/jpeg', body: VALID_JPEG },
        },
        async ({ baseUrl, requests }) => {
          const res = await runDownloader(
            ['--date', '2026-12-11', '--base-url', baseUrl, '--out-dir', outDir, '--json', '--retries', '0'],
            { cwd: tmp, removeEnv: ['R2_PUBLIC_BASE'] }
          );
          assert.equal(res.status, 0, `Expected exit 0, got ${res.status}: ${res.stderr}`);
          assert.deepEqual(requests, [
            '/daily/2026-12-11/manifest.json',
            '/daily/2026-12-11/hero.webp',
            '/daily/2026-12-11/p1.png',
            '/daily/2026-12-11/mural-04.jpg',
          ]);
          const saved = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
          assert.ok(saved.picks.p1);
          assert.ok(saved.mural.panels['4']);
        }
      );
      ok('Array manifest (picks array + mural.panels array) verified');
    }

    // -----------------------------------------------------------------------
    // (4) Magic-byte check rejects HTML error page (text/html AND spoofed image/png)
    // -----------------------------------------------------------------------
    {
      const tmp = createTmp('html-reject');
      const outDir1 = path.join(tmp, 'out-html-pick');
      const outDir2 = path.join(tmp, 'out-html-spoofed');

      await withMockServer(
        {
          '/daily/2026-12-12/manifest.json': {
            contentType: 'application/json',
            body: {
              hero: { src: '/daily/2026-12-12/hero.png' },
              picks: { p1: { src: '/daily/2026-12-12/pick-01.png' } },
              mural: { panels: { '12': { src: '/daily/2026-12-12/mural-12.png' } } },
            },
          },
          '/daily/2026-12-12/hero.png': { contentType: 'image/png', body: VALID_PNG },
          '/daily/2026-12-12/pick-01.png': { contentType: 'text/html; charset=utf-8', body: HTML_ERROR_PAGE },
          '/daily/2026-12-12/mural-12.png': { contentType: 'image/png', body: VALID_PNG },

          '/daily/2026-12-13/manifest.json': {
            contentType: 'application/json',
            body: {
              hero: { src: '/daily/2026-12-13/hero.png' },
            },
          },
          // Spoofed Content-Type: image/png with HTML body
          '/daily/2026-12-13/hero.png': { contentType: 'image/png', body: HTML_ERROR_PAGE },
        },
        async ({ baseUrl }) => {
          const res1 = await runDownloader(
            ['--date', '2026-12-12', '--base-url', baseUrl, '--out-dir', outDir1, '--json', '--retries', '0'],
            { cwd: tmp, removeEnv: ['R2_PUBLIC_BASE'] }
          );
          assert.equal(res1.status, 1, 'HTML error page for pick must exit 1');
          const err1 = JSON.parse(res1.stdout);
          assert.equal(err1.ok, false);
          assert.equal(err1.errorCode, 'INVALID_IMAGE_MAGIC');
          assert.equal(err1.details.detectedHtml, true);
          assert.equal(fs.existsSync(path.join(outDir1, 'pick-01.png')), false, 'HTML page must NEVER be written to disk');
          assert.equal(fs.existsSync(path.join(outDir1, 'manifest.json')), false, 'manifest.json must NOT be written on partial failure');

          const res2 = await runDownloader(
            ['--date', '2026-12-13', '--base-url', baseUrl, '--out-dir', outDir2, '--json', '--retries', '0'],
            { cwd: tmp, removeEnv: ['R2_PUBLIC_BASE'] }
          );
          assert.equal(res2.status, 1, 'Spoofed Content-Type HTML must exit 1');
          const err2 = JSON.parse(res2.stdout);
          assert.equal(err2.errorCode, 'INVALID_IMAGE_MAGIC');
          assert.equal(fs.existsSync(outDir2), false, 'Output dir must not be created when first asset fails magic check');
        }
      );
      ok('Magic-byte validation blocks HTML error pages (text/html & spoofed image/png) with zero HTML files written');
    }

    // -----------------------------------------------------------------------
    // (5) Empty file (0 bytes) rejected
    // -----------------------------------------------------------------------
    {
      const tmp = createTmp('empty-image');
      const outDir = path.join(tmp, 'out-empty');

      await withMockServer(
        {
          '/daily/2026-12-14/manifest.json': {
            contentType: 'application/json',
            body: { hero: { src: '/daily/2026-12-14/hero.png' } },
          },
          '/daily/2026-12-14/hero.png': { contentType: 'image/png', body: Buffer.alloc(0) },
        },
        async ({ baseUrl }) => {
          const res = await runDownloader(
            ['--date', '2026-12-14', '--base-url', baseUrl, '--out-dir', outDir, '--json', '--retries', '0'],
            { cwd: tmp, removeEnv: ['R2_PUBLIC_BASE'] }
          );
          assert.equal(res.status, 1);
          const payload = JSON.parse(res.stdout);
          assert.equal(payload.errorCode, 'EMPTY_IMAGE');
          assert.equal(fs.existsSync(outDir), false, 'Empty image must not create output directory or file');
        }
      );
      ok('Empty (0-byte) image payload rejected with exit 1 and zero disk writes');
    }

    // -----------------------------------------------------------------------
    // (6) Manifest HTTP 404 -> strict exit code 2, clear wait message, NO fake files
    // -----------------------------------------------------------------------
    {
      const tmp = createTmp('manifest-404');
      const outDir = path.join(tmp, 'should-not-exist');

      await withMockServer({}, async ({ baseUrl }) => {
        const resJson = await runDownloader(
          ['--date', '2026-12-25', '--base-url', baseUrl, '--out-dir', outDir, '--json', '--retries', '0'],
          { cwd: tmp, removeEnv: ['R2_PUBLIC_BASE'] }
        );
        assert.equal(resJson.status, 2, `Manifest 404 must exit 2, got ${resJson.status}`);
        const payload = JSON.parse(resJson.stdout);
        assert.equal(payload.ok, false);
        assert.equal(payload.exitCode, 2);
        assert.equal(payload.errorCode, 'MANIFEST_NOT_READY');
        assert.equal(payload.httpStatus, 404);
        assert.equal(fs.existsSync(outDir), false, '404 must NOT create outDir or fake files');

        const resText = await runDownloader(
          ['--date', '2026-12-25', '--base-url', baseUrl, '--out-dir', outDir, '--retries', '0'],
          { cwd: tmp, removeEnv: ['R2_PUBLIC_BASE'] }
        );
        assert.equal(resText.status, 2, 'Text mode manifest 404 must also exit 2');
        assert.match(resText.stderr, /404/);
        assert.equal(fs.existsSync(outDir), false, 'Text mode 404 must NOT create outDir or fake files');
      });
      ok('Manifest HTTP 404 returns strict exit code 2 (JSON & text) with zero fake files created');
    }

    // -----------------------------------------------------------------------
    // (7) Manifest HTTP 200 HTML error page -> exit code 1
    // -----------------------------------------------------------------------
    {
      const tmp = createTmp('manifest-html');
      const outDir = path.join(tmp, 'out-html-manifest');

      await withMockServer(
        {
          '/daily/2026-12-26/manifest.json': { contentType: 'text/html', body: HTML_ERROR_PAGE },
        },
        async ({ baseUrl }) => {
          const res = await runDownloader(
            ['--date', '2026-12-26', '--base-url', baseUrl, '--out-dir', outDir, '--json', '--retries', '0'],
            { cwd: tmp, removeEnv: ['R2_PUBLIC_BASE'] }
          );
          assert.equal(res.status, 1);
          const payload = JSON.parse(res.stdout);
          assert.equal(payload.errorCode, 'INVALID_MANIFEST');
          assert.equal(fs.existsSync(outDir), false);
        }
      );
      ok('Manifest HTTP 200 HTML error page rejected with exit code 1 and zero files created');
    }

    // -----------------------------------------------------------------------
    // (8) R2_PUBLIC_BASE resolution precedence: --base-url > env > .env > default
    // -----------------------------------------------------------------------
    {
      const tmp = createTmp('base-url-precedence');
      const manifestBody = { hero: { src: '/daily/2026-12-15/hero.png' } };
      const routes = {
        '/daily/2026-12-15/manifest.json': { contentType: 'application/json', body: manifestBody },
        '/daily/2026-12-15/hero.png': { contentType: 'image/png', body: VALID_PNG },
      };

      await withMockServer(routes, async (dotenvServer) => {
        await withMockServer(routes, async (envServer) => {
          await withMockServer(routes, async (cliServer) => {
            // Write local .env in isolated cwd (with comment & quotes)
            fs.writeFileSync(
              path.join(tmp, '.env'),
              `# local override\nR2_PUBLIC_BASE="${dotenvServer.baseUrl}/"\n`,
              'utf8'
            );

            // (8a) .env fallback + default --out-dir (`assets/daily/<date>`)
            const resDotenv = await runDownloader(['--date', '2026-12-15', '--json', '--retries', '0'], {
              cwd: tmp,
              removeEnv: ['R2_PUBLIC_BASE'],
            });
            assert.equal(resDotenv.status, 0, resDotenv.stderr);
            const rDotenv = JSON.parse(resDotenv.stdout);
            assert.equal(rDotenv.baseUrl, dotenvServer.baseUrl);
            assert.equal(rDotenv.baseUrlSource, 'dotenv:.env');
            assert.equal(fs.existsSync(path.join(tmp, 'assets', 'daily', '2026-12-15', 'hero.png')), true);
            assert.equal(fs.existsSync(path.join(tmp, 'assets', 'daily', '2026-12-15', 'manifest.json')), true);

            // (8b) env R2_PUBLIC_BASE overrides .env
            const outEnv = path.join(tmp, 'out-env');
            const resEnv = await runDownloader(['--date', '2026-12-15', '--out-dir', outEnv, '--json', '--retries', '0'], {
              cwd: tmp,
              envOverrides: { R2_PUBLIC_BASE: `${envServer.baseUrl}/` },
            });
            assert.equal(resEnv.status, 0, resEnv.stderr);
            const rEnv = JSON.parse(resEnv.stdout);
            assert.equal(rEnv.baseUrl, envServer.baseUrl);
            assert.equal(rEnv.baseUrlSource, 'env');

            // (8c) --base-url overrides env R2_PUBLIC_BASE and .env
            const outCli = path.join(tmp, 'out-cli');
            const resCli = await runDownloader(
              ['--date', '2026-12-15', '--base-url', `${cliServer.baseUrl}/`, '--out-dir', outCli, '--json', '--retries', '0'],
              {
                cwd: tmp,
                envOverrides: { R2_PUBLIC_BASE: envServer.baseUrl },
              }
            );
            assert.equal(resCli.status, 0, resCli.stderr);
            const rCli = JSON.parse(resCli.stdout);
            assert.equal(rCli.baseUrl, cliServer.baseUrl);
            assert.equal(rCli.baseUrlSource, 'cli');
          });
        });
      });

      // (8d) Default fallback https://images.kraftwerk.site when neither --base-url, env, nor .env is set
      const emptyDir = createTmp('default-base');
      const pyCheck = runPythonInline(
        `
import importlib.util, json
from pathlib import Path
spec = importlib.util.spec_from_file_location("dl", ${JSON.stringify(SCRIPT_PATH)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
url, src = mod.resolve_base_url(None, env={}, cwd=Path(${JSON.stringify(emptyDir)}))
print(json.dumps({"url": url, "source": src}))
`,
        { cwd: emptyDir, removeEnv: ['R2_PUBLIC_BASE'] }
      );
      assert.equal(pyCheck.status, 0, pyCheck.stderr);
      const defResult = JSON.parse(pyCheck.stdout);
      assert.equal(defResult.url, 'https://images.kraftwerk.site');
      assert.equal(defResult.source, 'default');
      ok('R2_PUBLIC_BASE precedence (--base-url > env > .env > default https://images.kraftwerk.site) & default out-dir verified');
    }

    // -----------------------------------------------------------------------
    // (9) Path traversal filename defense
    // -----------------------------------------------------------------------
    {
      const tmp = createTmp('traversal');
      const outDir = path.join(tmp, 'nested', 'out');

      await withMockServer(
        {
          '/daily/2026-12-16/manifest.json': {
            contentType: 'application/json',
            body: {
              hero: { src: '/daily/2026-12-16/hero.png', filename: '../../evil.png' },
            },
          },
          '/daily/2026-12-16/hero.png': { contentType: 'image/png', body: VALID_PNG },
        },
        async ({ baseUrl }) => {
          const res = await runDownloader(
            ['--date', '2026-12-16', '--base-url', baseUrl, '--out-dir', outDir, '--json', '--retries', '0'],
            { cwd: tmp, removeEnv: ['R2_PUBLIC_BASE'] }
          );
          assert.equal(res.status, 1);
          const payload = JSON.parse(res.stdout);
          assert.equal(payload.errorCode, 'UNSAFE_FILENAME');
          assert.equal(fs.existsSync(path.join(tmp, 'evil.png')), false, 'Must never write outside outDir');
        }
      );
      ok('Unsafe path-traversal filename rejected with exit 1 and zero writes outside outDir');
    }

    // -----------------------------------------------------------------------
    // (10) Live R2 flat `images` schema: { date, issue, images: [{ file, kind, url }] }
    //      kind in (hero / article / panel), shuffled input -> strict hero -> article -> panel order
    // -----------------------------------------------------------------------
    {
      const tmp = createTmp('live-r2-images');
      const outDir = path.join(tmp, 'out-2026-12-09');
      const outDirBadMagic = path.join(tmp, 'out-2026-12-09-bad-magic');
      const outDirBadKind = path.join(tmp, 'out-2026-12-09-bad-kind');

      await withMockServer(
        {
          '/daily/2026-12-09/hero.webp': { contentType: 'image/webp', body: VALID_WEBP },
          '/daily/2026-12-09/01.webp': { contentType: 'image/webp', body: VALID_WEBP },
          '/daily/2026-12-09/02.webp': { contentType: 'image/png', body: VALID_PNG },
          '/daily/2026-12-09/03.webp': { contentType: 'image/jpeg', body: VALID_JPEG },
          '/daily/2026-12-09/panel-NOW.webp': { contentType: 'image/webp', body: VALID_WEBP },
          '/daily/2026-12-09/panel-01.webp': { contentType: 'image/png', body: VALID_PNG },
        },
        async ({ baseUrl }) => {
          // Intentionally shuffle panel / article / hero entries in manifest to prove strict hero -> article -> panel ordering
          const liveManifest = {
            date: '2026-12-09',
            issue: 'NO. 005',
            images: [
              { file: 'panel-NOW.webp', kind: 'panel', url: `${baseUrl}/daily/2026-12-09/panel-NOW.webp` },
              { file: '01.webp', kind: 'article', url: `${baseUrl}/daily/2026-12-09/01.webp` },
              { file: 'hero.webp', kind: 'hero', url: `${baseUrl}/daily/2026-12-09/hero.webp` },
              { file: '02.webp', kind: 'article', url: `${baseUrl}/daily/2026-12-09/02.webp` },
              { file: 'panel-01.webp', kind: 'panel', url: `${baseUrl}/daily/2026-12-09/panel-01.webp` },
              // Relative `file`-only entry (without explicit `url`) must also resolve cleanly
              { file: '03.webp', kind: 'article' },
            ],
          };

          await withMockServer(
            {
              '/daily/2026-12-09/manifest.json': { contentType: 'application/json', body: liveManifest },
              '/daily/2026-12-09/hero.webp': { contentType: 'image/webp', body: VALID_WEBP },
              '/daily/2026-12-09/01.webp': { contentType: 'image/webp', body: VALID_WEBP },
              '/daily/2026-12-09/02.webp': { contentType: 'image/png', body: VALID_PNG },
              '/daily/2026-12-09/03.webp': { contentType: 'image/jpeg', body: VALID_JPEG },
              '/daily/2026-12-09/panel-NOW.webp': { contentType: 'image/webp', body: VALID_WEBP },
              '/daily/2026-12-09/panel-01.webp': { contentType: 'image/png', body: VALID_PNG },
              '/daily/2026-12-19/manifest.json': {
                contentType: 'application/json',
                body: {
                  date: '2026-12-19',
                  issue: 'NO. 006',
                  images: [
                    { file: 'hero.webp', kind: 'hero', url: '/daily/2026-12-09/hero.webp' },
                    { file: 'panel-01.webp', kind: 'panel', url: '/daily/2026-12-19/panel-01.webp' },
                  ],
                },
              },
              '/daily/2026-12-19/panel-01.webp': { contentType: 'image/webp', body: HTML_ERROR_PAGE },
              '/daily/2026-12-20/manifest.json': {
                contentType: 'application/json',
                body: {
                  date: '2026-12-20',
                  issue: 'NO. 007',
                  images: [{ file: 'weird.webp', kind: 'unknown-kind', url: '/daily/2026-12-09/hero.webp' }],
                },
              },
            },
            async ({ baseUrl: mBase, requests: mRequests }) => {
              // Rewrite absolute URLs in manifest to mBase so all traffic hits mRequests in exact arrival order
              liveManifest.images[0].url = `${mBase}/daily/2026-12-09/panel-NOW.webp`;
              liveManifest.images[1].url = `${mBase}/daily/2026-12-09/01.webp`;
              liveManifest.images[2].url = `${mBase}/daily/2026-12-09/hero.webp`;
              liveManifest.images[3].url = `${mBase}/daily/2026-12-09/02.webp`;
              liveManifest.images[4].url = `${mBase}/daily/2026-12-09/panel-01.webp`;

              const res = await runDownloader(
                ['--date', '2026-12-09', '--base-url', mBase, '--out-dir', outDir, '--json', '--retries', '0'],
                { cwd: tmp, removeEnv: ['R2_PUBLIC_BASE'] }
              );
              assert.equal(res.status, 0, `Expected exit 0, got ${res.status}: ${res.stderr} ${res.stdout}`);

              // Strict hero -> article -> panel HTTP fetch order despite shuffled manifest
              assert.deepEqual(mRequests, [
                '/daily/2026-12-09/manifest.json',
                '/daily/2026-12-09/hero.webp',
                '/daily/2026-12-09/01.webp',
                '/daily/2026-12-09/02.webp',
                '/daily/2026-12-09/03.webp',
                '/daily/2026-12-09/panel-NOW.webp',
                '/daily/2026-12-09/panel-01.webp',
              ]);

              const report = JSON.parse(res.stdout);
              assert.equal(report.ok, true);
              assert.deepEqual(report.counts, { hero: 1, picks: 3, mural: 2, total: 6 });
              assert.deepEqual(report.order, [
                'hero:hero',
                'pick:pick-01',
                'pick:pick-02',
                'pick:pick-03',
                'mural:12',
                'mural:1',
              ]);
              assert.deepEqual(
                report.files.map((f) => ({ file: f.file, kind: f.kind })),
                [
                  { file: 'hero.webp', kind: 'hero' },
                  { file: '01.webp', kind: 'article' },
                  { file: '02.webp', kind: 'article' },
                  { file: '03.webp', kind: 'article' },
                  { file: 'panel-NOW.webp', kind: 'panel' },
                  { file: 'panel-01.webp', kind: 'panel' },
                ]
              );

              // Byte-exact disk verification
              assert.deepEqual(fs.readFileSync(path.join(outDir, 'hero.webp')), VALID_WEBP);
              assert.deepEqual(fs.readFileSync(path.join(outDir, '01.webp')), VALID_WEBP);
              assert.deepEqual(fs.readFileSync(path.join(outDir, '02.webp')), VALID_PNG);
              assert.deepEqual(fs.readFileSync(path.join(outDir, '03.webp')), VALID_JPEG);
              assert.deepEqual(fs.readFileSync(path.join(outDir, 'panel-NOW.webp')), VALID_WEBP);
              assert.deepEqual(fs.readFileSync(path.join(outDir, 'panel-01.webp')), VALID_PNG);

              const saved = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
              assert.equal(saved.date, '2026-12-09');
              assert.equal(saved.issue, 'NO. 005');
              assert.equal(saved.hero.filename, 'hero.webp');
              assert.equal(saved.hero.format, 'webp');
              assert.equal(saved.picks['pick-01'].filename, '01.webp');
              assert.equal(saved.picks['pick-02'].filename, '02.webp');
              assert.equal(saved.picks['pick-03'].filename, '03.webp');
              assert.equal(saved.mural.panels['12'].filename, 'panel-NOW.webp');
              assert.equal(saved.mural.panels['12'].panel, 12);
              assert.equal(saved.mural.panels['1'].filename, 'panel-01.webp');
              assert.equal(saved.mural.panels['1'].panel, 1);
              assert.deepEqual(
                saved.images.map((img) => ({ file: img.file, kind: img.kind })),
                [
                  { file: 'hero.webp', kind: 'hero' },
                  { file: '01.webp', kind: 'article' },
                  { file: '02.webp', kind: 'article' },
                  { file: '03.webp', kind: 'article' },
                  { file: 'panel-NOW.webp', kind: 'panel' },
                  { file: 'panel-01.webp', kind: 'panel' },
                ]
              );

              // Magic-byte rejection on panel entry inside `{ date, issue, images }`
              const badMagicRes = await runDownloader(
                ['--date', '2026-12-19', '--base-url', mBase, '--out-dir', outDirBadMagic, '--json', '--retries', '0'],
                { cwd: tmp, removeEnv: ['R2_PUBLIC_BASE'] }
              );
              assert.equal(badMagicRes.status, 1);
              const badMagicPayload = JSON.parse(badMagicRes.stdout);
              assert.equal(badMagicPayload.errorCode, 'INVALID_IMAGE_MAGIC');
              assert.equal(fs.existsSync(path.join(outDirBadMagic, 'panel-01.webp')), false);
              assert.equal(fs.existsSync(path.join(outDirBadMagic, 'manifest.json')), false);

              // Unsupported `kind` rejected with INVALID_MANIFEST
              const badKindRes = await runDownloader(
                ['--date', '2026-12-20', '--base-url', mBase, '--out-dir', outDirBadKind, '--json', '--retries', '0'],
                { cwd: tmp, removeEnv: ['R2_PUBLIC_BASE'] }
              );
              assert.equal(badKindRes.status, 1);
              const badKindPayload = JSON.parse(badKindRes.stdout);
              assert.equal(badKindPayload.errorCode, 'INVALID_MANIFEST');
              assert.equal(fs.existsSync(outDirBadKind), false);
            }
          );
        }
      );
      ok('Live R2 schema { date, issue, images: [{ file, kind, url }] }: strict hero -> article -> panel order, panel-NOW/panel-01 keys, magic-byte & invalid-kind guards verified');
    }

    // -----------------------------------------------------------------------
    // (11) `.env.example` & `DEPLOY.md` contract check
    // -----------------------------------------------------------------------
    {
      const envExample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
      assert.match(envExample, /^R2_PUBLIC_BASE=https:\/\/images\.kraftwerk\.site\s*$/m);
      assert.doesNotMatch(envExample, /R2_SECRET|R2_ACCESS_KEY|CLOUDFLARE_API_TOKEN/i);

      const deployMd = fs.readFileSync(path.join(ROOT, 'DEPLOY.md'), 'utf8');
      assert.match(deployMd, /scripts\/download-from-r2\.py/);
      assert.match(deployMd, /R2_PUBLIC_BASE/);
      ok('.env.example (R2_PUBLIC_BASE without secrets) and DEPLOY.md R2 guide verified');
    }

    console.log(`\nAll ${passed} R2 downloader tests passed (0 failures).`);
  } finally {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

runTests().catch((err) => {
  console.error('\n[FAIL] R2 downloader test failed:', err);
  process.exit(1);
});
