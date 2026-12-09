#!/usr/bin/env node
/**
 * Unit & integration tests for same-origin R2 daily manifest proxy:
 *  - `functions/api/daily-manifest.ts` (`GET /api/daily-manifest?date=YYYY-MM-DD`)
 *  - `functions/api/_middleware.ts` public allowlist & Cache-Control preservation
 */

import assert from 'node:assert/strict';
import http from 'node:http';

import {
  DEFAULT_R2_PUBLIC_BASE,
  handleDailyManifestGet,
  isValidIsoDate,
  PUBLIC_CACHE_CONTROL,
  resolveR2PublicBase,
} from '../functions/api/daily-manifest.ts';
import { handleApiGate } from '../functions/api/_middleware.ts';

let passed = 0;
function ok(label) {
  passed += 1;
  console.log(`  [PASS] ${label}`);
}

const LIVE_R2_MANIFEST = {
  date: '2026-12-09',
  issue: 'NO. 005',
  images: [
    { file: 'hero.webp', kind: 'hero', url: 'https://images.kraftwerk.site/daily/2026-12-09/hero.webp' },
    { file: '01.webp', kind: 'article', url: 'https://images.kraftwerk.site/daily/2026-12-09/01.webp' },
    { file: 'panel-NOW.webp', kind: 'panel', url: 'https://images.kraftwerk.site/daily/2026-12-09/panel-NOW.webp' },
    { file: 'panel-01.webp', kind: 'panel', url: 'https://images.kraftwerk.site/daily/2026-12-09/panel-01.webp' },
  ],
};

async function runTests() {
  console.log('Running /api/daily-manifest Proxy API & Middleware Tests...\n');

  // -------------------------------------------------------------------------
  // (1) Pure helpers: ISO calendar date validation & R2_PUBLIC_BASE resolution
  // -------------------------------------------------------------------------
  assert.equal(isValidIsoDate('2026-12-09'), true);
  assert.equal(isValidIsoDate('2024-02-29'), true, 'Leap year Feb 29 must be valid');
  assert.equal(isValidIsoDate('2026-02-29'), false, 'Non-leap year Feb 29 must be rejected');
  assert.equal(isValidIsoDate('2026-02-30'), false);
  assert.equal(isValidIsoDate('2026-13-01'), false);
  assert.equal(isValidIsoDate('2026-00-10'), false);
  assert.equal(isValidIsoDate('2026-12-9'), false);
  assert.equal(isValidIsoDate('2026/12/09'), false);
  assert.equal(isValidIsoDate('../2026-12-09'), false);

  assert.equal(resolveR2PublicBase(undefined), DEFAULT_R2_PUBLIC_BASE);
  assert.equal(resolveR2PublicBase('   '), DEFAULT_R2_PUBLIC_BASE);
  assert.equal(resolveR2PublicBase('https://cdn.example.com///'), 'https://cdn.example.com');
  assert.equal(resolveR2PublicBase('ftp://invalid.example.com'), DEFAULT_R2_PUBLIC_BASE);
  ok('Date validation (strict calendar YYYY-MM-DD) & R2_PUBLIC_BASE normalization verified');

  // -------------------------------------------------------------------------
  // (2) Valid 200 JSON verbatim passthrough + headers + default R2 base
  // -------------------------------------------------------------------------
  {
    const rawJson = JSON.stringify(LIVE_R2_MANIFEST, null, 2);
    const seenUrls = [];
    const mockFetch = async (url, init) => {
      seenUrls.push({ url: String(url), method: init?.method, hasSignal: Boolean(init?.signal) });
      return new Response(rawJson, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const res = await handleDailyManifestGet(
      new Request('https://kraftwerk.site/api/daily-manifest?date=2026-12-09', { method: 'GET' }),
      {},
      { fetchImpl: mockFetch }
    );

    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Content-Type'), 'application/json; charset=utf-8');
    assert.equal(res.headers.get('Cache-Control'), PUBLIC_CACHE_CONTROL);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
    const bodyText = await res.text();
    assert.equal(bodyText, rawJson, 'Valid 200 JSON response must be passed through verbatim');
    assert.deepEqual(JSON.parse(bodyText), LIVE_R2_MANIFEST);
    assert.deepEqual(seenUrls, [
      {
        url: 'https://images.kraftwerk.site/daily/2026-12-09/manifest.json',
        method: 'GET',
        hasSignal: true,
      },
    ]);
    ok('200 valid JSON verbatim passthrough with Cache-Control & CORS headers verified');
  }

  // -------------------------------------------------------------------------
  // (3) Default date uses Asia/Shanghai (UTC+8) today & respects env.R2_PUBLIC_BASE
  // -------------------------------------------------------------------------
  {
    // 2026-12-09T16:30:00Z == 2026-12-10 00:30:00 Asia/Shanghai
    const fixedNowMs = Date.parse('2026-12-09T16:30:00Z');
    const seenUrls = [];
    const mockFetch = async (url) => {
      seenUrls.push(String(url));
      return new Response(JSON.stringify({ date: '2026-12-10', issue: 'NO. 006', images: [] }), {
        status: 200,
      });
    };

    const res = await handleDailyManifestGet(
      new Request('https://kraftwerk.site/api/daily-manifest', { method: 'GET' }),
      { R2_PUBLIC_BASE: 'https://r2-custom.kraftwerk.site/' },
      { fetchImpl: mockFetch, nowMs: fixedNowMs }
    );

    assert.equal(res.status, 200);
    assert.deepEqual(seenUrls, ['https://r2-custom.kraftwerk.site/daily/2026-12-10/manifest.json']);
    ok('Missing ?date defaults to Asia/Shanghai (UTC+8) calendar date & respects env.R2_PUBLIC_BASE');
  }

  // -------------------------------------------------------------------------
  // (4) Invalid ?date returns HTTP 400 without calling upstream fetch
  // -------------------------------------------------------------------------
  {
    let fetchCalled = 0;
    const mockFetch = async () => {
      fetchCalled += 1;
      return new Response('{}', { status: 200 });
    };

    for (const bad of ['2026-13-01', '2026-02-30', '2026-02-29', 'not-a-date', '../etc', '2026-12-9']) {
      const res = await handleDailyManifestGet(
        new Request(`https://kraftwerk.site/api/daily-manifest?date=${encodeURIComponent(bad)}`, {
          method: 'GET',
        }),
        {},
        { fetchImpl: mockFetch }
      );
      assert.equal(res.status, 400, `Expected 400 for date=${bad}`);
      assert.equal(res.headers.get('Cache-Control'), 'no-store');
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
      const data = await res.json();
      assert.equal(data.ok, false);
      assert.equal(data.error, 'INVALID_DATE');
    }
    assert.equal(fetchCalled, 0, 'Invalid dates must never trigger upstream R2 fetch');
    ok('Invalid ?date inputs return HTTP 400 no-store with zero upstream fetches');
  }

  // -------------------------------------------------------------------------
  // (5) Upstream 404, 5xx, invalid JSON / HTML 200, network error -> 404 MANIFEST_NOT_FOUND (no-store)
  // -------------------------------------------------------------------------
  {
    const cases = [
      {
        name: 'upstream 404',
        fetchImpl: async () => new Response('Not Found', { status: 404 }),
      },
      {
        name: 'upstream 502',
        fetchImpl: async () => new Response('Bad Gateway', { status: 502 }),
      },
      {
        name: 'upstream 200 HTML error page',
        fetchImpl: async () =>
          new Response('<!DOCTYPE html><html><body>Error</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
      },
      {
        name: 'upstream 200 empty body',
        fetchImpl: async () => new Response('', { status: 200 }),
      },
      {
        name: 'upstream 200 non-object JSON array',
        fetchImpl: async () => new Response('[1, 2, 3]', { status: 200 }),
      },
      {
        name: 'upstream network error',
        fetchImpl: async () => {
          throw new TypeError('fetch failed');
        },
      },
    ];

    for (const c of cases) {
      const res = await handleDailyManifestGet(
        new Request('https://kraftwerk.site/api/daily-manifest?date=2026-12-08', { method: 'GET' }),
        {},
        { fetchImpl: c.fetchImpl }
      );
      assert.equal(res.status, 404, `${c.name} must map to HTTP 404`);
      assert.equal(res.headers.get('Cache-Control'), 'no-store', `${c.name} must be no-store`);
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
      const body = await res.json();
      assert.deepEqual(body, {
        ok: false,
        error: 'MANIFEST_NOT_FOUND',
        date: '2026-12-08',
      });
    }
    ok('Upstream 404 / 5xx / HTML 200 / empty / non-object JSON / network error all return 404 MANIFEST_NOT_FOUND (no-store)');
  }

  // -------------------------------------------------------------------------
  // (6) Timeout protection (real AbortController abort on hung upstream)
  // -------------------------------------------------------------------------
  {
    let aborted = false;
    const hungFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });

    const start = Date.now();
    const res = await handleDailyManifestGet(
      new Request('https://kraftwerk.site/api/daily-manifest?date=2026-12-09', { method: 'GET' }),
      {},
      { fetchImpl: hungFetch, timeoutMs: 40 }
    );
    const elapsed = Date.now() - start;

    assert.equal(aborted, true, 'Timeout must abort the AbortSignal');
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await res.json(), {
      ok: false,
      error: 'MANIFEST_NOT_FOUND',
      date: '2026-12-09',
    });
    assert.ok(elapsed < 2000, `Timed-out request should fail fast (took ${elapsed}ms)`);
    ok('Timeout protection aborts hung upstream fetch and returns 404 MANIFEST_NOT_FOUND (no-store)');
  }

  // -------------------------------------------------------------------------
  // (7) Real local HTTP server end-to-end test (200 & 404 over real fetch)
  // -------------------------------------------------------------------------
  {
    const server = http.createServer((req, res) => {
      if (req.url === '/daily/2026-12-09/manifest.json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(LIVE_R2_MANIFEST));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const localBase = `http://127.0.0.1:${addr.port}`;

    try {
      const okRes = await handleDailyManifestGet(
        new Request('https://kraftwerk.site/api/daily-manifest?date=2026-12-09', { method: 'GET' }),
        { R2_PUBLIC_BASE: localBase }
      );
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get('Cache-Control'), PUBLIC_CACHE_CONTROL);
      assert.deepEqual(await okRes.json(), LIVE_R2_MANIFEST);

      const missRes = await handleDailyManifestGet(
        new Request('https://kraftwerk.site/api/daily-manifest?date=2026-12-01', { method: 'GET' }),
        { R2_PUBLIC_BASE: localBase }
      );
      assert.equal(missRes.status, 404);
      assert.equal(missRes.headers.get('Cache-Control'), 'no-store');
      assert.deepEqual(await missRes.json(), {
        ok: false,
        error: 'MANIFEST_NOT_FOUND',
        date: '2026-12-01',
      });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    ok('End-to-end local HTTP server proxy test (200 passthrough & 404 fallback) verified');
  }

  // -------------------------------------------------------------------------
  // (8) Middleware integration: public GET allowlist, cache header preservation, non-GET 401
  // -------------------------------------------------------------------------
  {
    const gateEnv = { PUBLISH_TOKEN: 'secret-token-for-test' };

    // Public unauthenticated GET -> allowed & preserves public Cache-Control on 200
    const gateOk = await handleApiGate(
      new Request('https://kraftwerk.site/api/daily-manifest?date=2026-12-09', { method: 'GET' }),
      gateEnv,
      () =>
        handleDailyManifestGet(
          new Request('https://kraftwerk.site/api/daily-manifest?date=2026-12-09', { method: 'GET' }),
          {},
          {
            fetchImpl: async () => new Response(JSON.stringify(LIVE_R2_MANIFEST), { status: 200 }),
          }
        )
    );
    assert.equal(gateOk.status, 200);
    assert.equal(
      gateOk.headers.get('Cache-Control'),
      PUBLIC_CACHE_CONTROL,
      'Middleware must preserve public Cache-Control for GET /api/daily-manifest 200'
    );
    assert.equal(gateOk.headers.get('Access-Control-Allow-Origin'), '*');
    assert.equal(gateOk.headers.get('X-Robots-Tag'), 'noindex, nofollow');

    // Public unauthenticated GET 404 -> preserves no-store
    const gate404 = await handleApiGate(
      new Request('https://kraftwerk.site/api/daily-manifest?date=2026-12-01', { method: 'GET' }),
      gateEnv,
      () =>
        handleDailyManifestGet(
          new Request('https://kraftwerk.site/api/daily-manifest?date=2026-12-01', { method: 'GET' }),
          {},
          { fetchImpl: async () => new Response('Not Found', { status: 404 }) }
        )
    );
    assert.equal(gate404.status, 404);
    assert.equal(gate404.headers.get('Cache-Control'), 'no-store');

    // Non-GET methods remain blocked by API gate with 401 no-store
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const blocked = await handleApiGate(
        new Request('https://kraftwerk.site/api/daily-manifest', { method }),
        gateEnv,
        async () => new Response('should-not-run', { status: 200 })
      );
      assert.equal(blocked.status, 401, `${method} /api/daily-manifest must return 401`);
      assert.equal(blocked.headers.get('Cache-Control'), 'no-store');
    }

    // Direct non-GET call to handler returns 405
    const methodNotAllowed = await handleDailyManifestGet(
      new Request('https://kraftwerk.site/api/daily-manifest', { method: 'POST' })
    );
    assert.equal(methodNotAllowed.status, 405);
    assert.equal(methodNotAllowed.headers.get('Cache-Control'), 'no-store');

    ok('API middleware allowlists GET /api/daily-manifest, preserves 200 Cache-Control & 404 no-store, and blocks non-GET with 401');
  }

  console.log(`\nAll ${passed} daily-manifest API tests passed (0 failures).`);
}

runTests().catch((err) => {
  console.error('\n[FAIL] daily-manifest API test failed:', err);
  process.exit(1);
});
