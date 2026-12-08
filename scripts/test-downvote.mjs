#!/usr/bin/env node
/**
 * Unit tests for "这篇不值 9 分" community downvote scoring algorithm (`src/lib/downvote.ts`),
 * Cloudflare Pages Functions (`/api/picks/downvote` & `/api/picks/downvotes`),
 * and public API middleware allowlist (`functions/api/_middleware.ts`).
 */

import assert from 'node:assert/strict';

import {
  computeAdjustedScore,
  computeDownvoteDelta,
  DOWNVOTE_VOTER_PREFIX,
} from '../src/lib/downvote.ts';
import {
  handlePicksDownvoteGet,
  handlePicksDownvotePost,
  onRequestGet as singularOnRequestGet,
  onRequestPost as singularOnRequestPost,
} from '../functions/api/picks/downvote.ts';
import {
  onRequestGet as pluralOnRequestGet,
  onRequestPost as pluralOnRequestPost,
} from '../functions/api/picks/downvotes.ts';
import { handleApiGate } from '../functions/api/_middleware.ts';

let passed = 0;
function ok(label) {
  passed += 1;
  console.log(`  [PASS] ${label}`);
}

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
      for (const name of store.keys()) {
        if (name.startsWith(prefix)) {
          keys.push({ name });
          if (keys.length >= limit) break;
        }
      }
      return { keys, list_complete: true };
    },
  };
}

async function runTests() {
  console.log('Running Downvote Scoring Algorithm & API Tests...\n');

  // -------------------------------------------------------------------------
  // (1) Pure scoring formula: delta & adjustedScore
  // -------------------------------------------------------------------------
  assert.equal(computeDownvoteDelta(0), 0);
  assert.equal(Object.is(computeDownvoteDelta(0), -0), false, 'count=0 must return +0, not -0');
  assert.equal(computeDownvoteDelta(-5), 0);
  assert.equal(computeDownvoteDelta(NaN), 0);

  // count = 1: -(0.08 * 1 + 0.02 * log2(2)) = -0.10
  assert.equal(computeDownvoteDelta(1), -0.1);
  // count = 4: -(0.08 * 2 + 0.02 * log2(5)) = -(0.16 + 0.046438...) = -0.21
  assert.equal(computeDownvoteDelta(4), -0.21);
  // count = 10: -(0.08 * sqrt(10) + 0.02 * log2(11)) = -(0.25298 + 0.06919) = -0.32
  assert.equal(computeDownvoteDelta(10), -0.32);
  // count = 100: -(0.08 * 10 + 0.02 * log2(101)) = -(0.8 + 0.13316) = -0.93
  assert.equal(computeDownvoteDelta(100), -0.93);
  // count = 1000: capped strictly at -2.5
  assert.equal(computeDownvoteDelta(1000), -2.5);
  assert.equal(computeDownvoteDelta(100000), -2.5);

  assert.deepEqual(computeAdjustedScore(9.4, 0), {
    count: 0,
    baseScore: 9.4,
    adjustedScore: 9.4,
    delta: 0,
  });
  assert.deepEqual(computeAdjustedScore(9.4, 1), {
    count: 1,
    baseScore: 9.4,
    adjustedScore: 9.3,
    delta: -0.1,
  });
  assert.deepEqual(computeAdjustedScore(9.4, 1000), {
    count: 1000,
    baseScore: 9.4,
    adjustedScore: 6.9,
    delta: -2.5,
  });
  // Floor at 6.0
  assert.deepEqual(computeAdjustedScore(7.8, 1000), {
    count: 1000,
    baseScore: 7.8,
    adjustedScore: 6.0,
    delta: -2.5,
  });
  ok('Downvote formula (delta curve, -2.5 cap, 6.0 floor, count<=0 zero) verified');

  // -------------------------------------------------------------------------
  // (2) Route re-export parity (/api/picks/downvote <-> /api/picks/downvotes)
  // -------------------------------------------------------------------------
  assert.equal(pluralOnRequestGet, singularOnRequestGet, 'downvotes.ts must re-export onRequestGet');
  assert.equal(pluralOnRequestPost, singularOnRequestPost, 'downvotes.ts must re-export onRequestPost');
  ok('Route compatibility: functions/api/picks/downvotes.ts re-exports onRequestGet & onRequestPost');

  // -------------------------------------------------------------------------
  // (3) Unbound KV behavior: GET -> 200 kvBound:false, POST -> 503 KV_UNBOUND
  // -------------------------------------------------------------------------
  const unboundGetRes = await handlePicksDownvoteGet(
    new Request('https://kraftwerk.site/api/picks/downvote', { method: 'GET' }),
    {}
  );
  assert.equal(unboundGetRes.status, 200);
  assert.deepEqual(await unboundGetRes.json(), { ok: true, kvBound: false, items: {} });

  const unboundPostRes = await handlePicksDownvotePost(
    new Request('https://kraftwerk.site/api/picks/downvote', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://kraftwerk.site',
        'CF-Connecting-IP': '203.0.113.10',
        'User-Agent': 'Mozilla/5.0 TestBrowser/1.0',
      },
      body: JSON.stringify({ pickId: '2026-12-07-01-henrikkarlsson-xyz', baseScore: 9.4 }),
    }),
    {}
  );
  assert.equal(unboundPostRes.status, 503);
  const unboundPostJson = await unboundPostRes.json();
  assert.equal(unboundPostJson.ok, false);
  assert.equal(unboundPostJson.error, 'KV_UNBOUND');
  ok('Unbound KV degrades cleanly on GET (200 kvBound:false) and returns 503 KV_UNBOUND on POST');

  // -------------------------------------------------------------------------
  // (4) Parameter & security validation on POST
  // -------------------------------------------------------------------------
  const kv = createMockKV();
  const env = { COMMUNITY_KV: kv, PUBLISH_TOKEN: 'test-secret-token' };

  const badOriginRes = await handlePicksDownvotePost(
    new Request('https://kraftwerk.site/api/picks/downvote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ pickId: '2026-12-07-01-henrikkarlsson-xyz', baseScore: 9.4 }),
    }),
    env
  );
  assert.equal(badOriginRes.status, 403);

  const badPickIdRes = await handlePicksDownvotePost(
    new Request('https://kraftwerk.site/api/picks/downvote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://kraftwerk.site' },
      body: JSON.stringify({ pickId: '../bad id!', baseScore: 9.4 }),
    }),
    env
  );
  assert.equal(badPickIdRes.status, 400);
  assert.equal((await badPickIdRes.json()).error, 'INVALID_PICK_ID');

  const badScoreRes = await handlePicksDownvotePost(
    new Request('https://kraftwerk.site/api/picks/downvote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://kraftwerk.site' },
      body: JSON.stringify({ pickId: '2026-12-07-01-henrikkarlsson-xyz', baseScore: 15 }),
    }),
    env
  );
  assert.equal(badScoreRes.status, 400);
  assert.equal((await badScoreRes.json()).error, 'INVALID_BASE_SCORE');

  const badJsonRes = await handlePicksDownvotePost(
    new Request('https://kraftwerk.site/api/picks/downvote', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://kraftwerk.site' },
      body: '{invalid-json',
    }),
    env
  );
  assert.equal(badJsonRes.status, 400);
  ok('POST validation rejects bad origin (403), invalid pickId/baseScore/JSON (400)');

  // -------------------------------------------------------------------------
  // (5) Anti-spam visitor fingerprint deduplication + KV persistence + GET filtering
  // -------------------------------------------------------------------------
  const pickA = '2026-12-07-01-henrikkarlsson-xyz';
  const pickB = '2026-12-07-03-propublica-org';

  // Visitor 1 votes on pickA
  const vote1Res = await handlePicksDownvotePost(
    new Request('https://kraftwerk.site/api/picks/downvote', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://kraftwerk.site',
        'CF-Connecting-IP': '198.51.100.1',
        'User-Agent': 'Mozilla/5.0 (Macintosh) Safari/605.1',
      },
      body: JSON.stringify({ pickId: pickA, baseScore: 9.4 }),
    }),
    env
  );
  assert.equal(vote1Res.status, 200);
  assert.deepEqual(await vote1Res.json(), {
    ok: true,
    pickId: pickA,
    count: 1,
    baseScore: 9.4,
    adjustedScore: 9.3,
    delta: -0.1,
    alreadyVoted: false,
  });

  // Same visitor (identical IP + UA) votes again -> alreadyVoted: true, count stays 1
  const dupVoteRes = await handlePicksDownvotePost(
    new Request('https://kraftwerk.site/api/picks/downvotes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://kraftwerk.site',
        'CF-Connecting-IP': '198.51.100.1',
        'User-Agent': 'Mozilla/5.0 (Macintosh) Safari/605.1',
      },
      body: JSON.stringify({ pickId: pickA, baseScore: 9.4 }),
    }),
    env
  );
  assert.equal(dupVoteRes.status, 200);
  assert.deepEqual(await dupVoteRes.json(), {
    ok: true,
    pickId: pickA,
    count: 1,
    baseScore: 9.4,
    adjustedScore: 9.3,
    delta: -0.1,
    alreadyVoted: true,
  });

  // Visitor 2 (different IP) votes on pickA -> count increments to 2
  const vote2Res = await handlePicksDownvotePost(
    new Request('https://kraftwerk.site/api/picks/downvote', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://kraftwerk.site',
        'CF-Connecting-IP': '198.51.100.2',
        'User-Agent': 'Mozilla/5.0 (Macintosh) Safari/605.1',
      },
      body: JSON.stringify({ pickId: pickA, baseScore: 9.4 }),
    }),
    env
  );
  assert.equal(vote2Res.status, 200);
  const expectedCount2 = computeAdjustedScore(9.4, 2);
  assert.deepEqual(await vote2Res.json(), {
    ok: true,
    pickId: pickA,
    ...expectedCount2,
    alreadyVoted: false,
  });

  // Visitor 1 CAN still vote on a different article (pickB)
  const voteBRes = await handlePicksDownvotePost(
    new Request('https://kraftwerk.site/api/picks/downvote', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://kraftwerk.site',
        'CF-Connecting-IP': '198.51.100.1',
        'User-Agent': 'Mozilla/5.0 (Macintosh) Safari/605.1',
      },
      body: JSON.stringify({ pickId: pickB, baseScore: 9.25 }),
    }),
    env
  );
  assert.equal(voteBRes.status, 200);
  const voteBData = await voteBRes.json();
  assert.equal(voteBData.alreadyVoted, false);
  assert.equal(voteBData.count, 1);
  assert.equal(voteBData.adjustedScore, 9.15);

  // Verify voter dedup keys are stored separately and not leaked by GET
  const voterKeys = Array.from(kv.store.keys()).filter((k) => k.startsWith(DOWNVOTE_VOTER_PREFIX));
  assert.equal(voterKeys.length, 3, 'Should store 3 distinct voter dedup keys');

  // Unfiltered GET returns both pickA and pickB
  const getAllRes = await handlePicksDownvoteGet(
    new Request('https://kraftwerk.site/api/picks/downvote', { method: 'GET' }),
    env
  );
  assert.equal(getAllRes.status, 200);
  const getAllData = await getAllRes.json();
  assert.equal(getAllData.ok, true);
  assert.equal(getAllData.kvBound, true);
  assert.deepEqual(Object.keys(getAllData.items).sort(), [pickA, pickB]);
  assert.deepEqual(getAllData.items[pickA], expectedCount2);
  assert.deepEqual(getAllData.items[pickB], {
    count: 1,
    baseScore: 9.25,
    adjustedScore: 9.15,
    delta: -0.1,
  });

  // Filtered GET ?ids=... returns only requested existing picks
  const getFilteredRes = await handlePicksDownvoteGet(
    new Request(`https://kraftwerk.site/api/picks/downvotes?ids=${pickA},nonexistent-pick`, {
      method: 'GET',
    }),
    env
  );
  assert.equal(getFilteredRes.status, 200);
  const getFilteredData = await getFilteredRes.json();
  assert.equal(getFilteredData.ok, true);
  assert.equal(getFilteredData.kvBound, true);
  assert.deepEqual(Object.keys(getFilteredData.items), [pickA]);
  assert.deepEqual(getFilteredData.items[pickA], expectedCount2);
  ok('Fingerprint dedup, KV persistence, unfiltered GET & ?ids=... filtered GET verified');

  // -------------------------------------------------------------------------
  // (6) Middleware public allowlist for both /api/picks/downvote & /api/picks/downvotes
  // -------------------------------------------------------------------------
  for (const route of ['/api/picks/downvote', '/api/picks/downvotes']) {
    const gateGet = await handleApiGate(
      new Request(`https://kraftwerk.site${route}`, { method: 'GET' }),
      env,
      () => handlePicksDownvoteGet(new Request(`https://kraftwerk.site${route}`, { method: 'GET' }), env)
    );
    assert.equal(gateGet.status, 200, `Middleware must allow public GET ${route}`);
    assert.equal(gateGet.headers.get('Cache-Control'), 'no-store');

    const gatePost = await handleApiGate(
      new Request(`https://kraftwerk.site${route}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://kraftwerk.site',
          'CF-Connecting-IP': '198.51.100.99',
          'User-Agent': 'GateCheck/1.0',
        },
        body: JSON.stringify({ pickId: pickB, baseScore: 9.25 }),
      }),
      env,
      () =>
        handlePicksDownvotePost(
          new Request(`https://kraftwerk.site${route}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: 'https://kraftwerk.site',
              'CF-Connecting-IP': '198.51.100.99',
              'User-Agent': 'GateCheck/1.0',
            },
            body: JSON.stringify({ pickId: pickB, baseScore: 9.25 }),
          }),
          env
        )
    );
    assert.equal(gatePost.status, 200, `Middleware must allow public POST ${route}`);
    assert.equal(gatePost.headers.get('Cache-Control'), 'no-store');

    const gateDelete = await handleApiGate(
      new Request(`https://kraftwerk.site${route}`, { method: 'DELETE' }),
      env,
      async () => new Response('ok')
    );
    assert.equal(gateDelete.status, 401, `Middleware must block unauthenticated DELETE ${route}`);
  }
  ok('API gate middleware allows public GET/POST on both /api/picks/downvote & /api/picks/downvotes');

  console.log(`\nAll ${passed} downvote scoring & API tests passed!`);
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
