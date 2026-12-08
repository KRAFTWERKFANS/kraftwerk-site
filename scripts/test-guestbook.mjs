#!/usr/bin/env node
/**
 * Unit tests for low-friction single-step Guestbook API:
 * - POST /api/guestbook/notes validation (required nickname/content, optional email, KV_UNBOUND 503)
 * - Email-less pending submission -> HTTP 202 + KV pending queue + HMAC notification
 * - Unverified email single-step submission -> HTTP 202 (no 403 UNREGISTERED)
 * - Approved email direct publish -> HTTP 200 (compatible with existing fast path)
 * - Sliding-window anti-spam rate limiting (IP & unverified email) -> HTTP 429 + Retry-After + window reset
 * - Email-less & email-bearing moderation via GET /api/guestbook/moderate (HMAC) and POST /api/studio/moderation
 */

import assert from 'node:assert/strict';

import {
  createModerationSignature,
  GUESTBOOK_RATE_LIMIT_MAX_REQUESTS,
  GUESTBOOK_RATE_LIMIT_WINDOW_SECONDS,
} from '../src/lib/community-core.ts';
import {
  handleGuestbookNotesGet,
  handleGuestbookNotesPost,
} from '../functions/api/guestbook/notes.ts';
import { handleGuestbookRegisterPost } from '../functions/api/guestbook/register.ts';
import { handleGuestbookModerateGet } from '../functions/api/guestbook/moderate.ts';
import {
  handleStudioModerationGet,
  handleStudioModerationPost,
} from '../functions/api/studio/moderation.ts';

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

function makeNotesPostRequest(body, ip = '203.0.113.1', origin = 'https://kraftwerk.site') {
  const headers = {
    'Content-Type': 'application/json',
    'CF-Connecting-IP': ip,
  };
  if (origin) headers.Origin = origin;
  return new Request('https://kraftwerk.site/api/guestbook/notes', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

function createMockMailFetch(captured) {
  return async (_input, init) => {
    const parsed = JSON.parse(String(init?.body || '{}'));
    captured.push(parsed);
    return new Response(JSON.stringify({ success: 'true' }), { status: 200 });
  };
}

async function runTests() {
  console.log('Running Guestbook Low-Friction API Unit Tests...\n');

  const PUBLISH_TOKEN = 'test-publish-token-secret-12345';

  // -------------------------------------------------------------------------
  // (1) Input validation & KV_UNBOUND 503
  // -------------------------------------------------------------------------
  {
    const kv = createMockKV();
    const env = { COMMUNITY_KV: kv, PUBLISH_TOKEN };

    // Blank/whitespace nickname -> 400
    const blankNick = await handleGuestbookNotesPost(
      makeNotesPostRequest({ nickname: '   ', content: '有效留言内容' }),
      env
    );
    assert.equal(blankNick.status, 400);
    assert.equal((await blankNick.json()).code, 'INVALID_NICKNAME');

    // Too long nickname (>32) -> 400
    const longNick = await handleGuestbookNotesPost(
      makeNotesPostRequest({ nickname: 'a'.repeat(33), content: '有效留言内容' }),
      env
    );
    assert.equal(longNick.status, 400);
    assert.equal((await longNick.json()).code, 'INVALID_NICKNAME');

    // Blank/whitespace content -> 400
    const blankContent = await handleGuestbookNotesPost(
      makeNotesPostRequest({ nickname: '路人甲', content: '  \n\t  ' }),
      env
    );
    assert.equal(blankContent.status, 400);
    assert.equal((await blankContent.json()).code, 'INVALID_CONTENT');

    // Too short content (<2) -> 400
    const shortContent = await handleGuestbookNotesPost(
      makeNotesPostRequest({ nickname: '路人甲', content: '好' }),
      env
    );
    assert.equal(shortContent.status, 400);
    assert.equal((await shortContent.json()).code, 'INVALID_CONTENT');

    // Too long content (>300) -> 400
    const longContent = await handleGuestbookNotesPost(
      makeNotesPostRequest({ nickname: '路人甲', content: '字'.repeat(301) }),
      env
    );
    assert.equal(longContent.status, 400);
    assert.equal((await longContent.json()).code, 'INVALID_CONTENT');

    // Invalid email when provided -> 400
    const badEmail = await handleGuestbookNotesPost(
      makeNotesPostRequest({ nickname: '路人甲', content: '很棒的网站', email: 'not-an-email' }),
      env
    );
    assert.equal(badEmail.status, 400);
    assert.equal((await badEmail.json()).code, 'INVALID_EMAIL');

    // Non-string email -> 400
    const nonStrEmail = await handleGuestbookNotesPost(
      makeNotesPostRequest({ nickname: '路人甲', content: '很棒的网站', email: 12345 }),
      env
    );
    assert.equal(nonStrEmail.status, 400);
    assert.equal((await nonStrEmail.json()).code, 'INVALID_EMAIL');

    // Disallowed origin -> 403
    const badOrigin = await handleGuestbookNotesPost(
      makeNotesPostRequest({ nickname: '路人甲', content: '很棒的网站' }, '203.0.113.1', 'https://evil.example'),
      env
    );
    assert.equal(badOrigin.status, 403);

    // Unbound COMMUNITY_KV -> 503 KV_UNBOUND (without email)
    const unboundNoEmail = await handleGuestbookNotesPost(
      makeNotesPostRequest({ nickname: '路人甲', content: '没有绑定 KV 的匿名提交' }),
      { PUBLISH_TOKEN }
    );
    assert.equal(unboundNoEmail.status, 503);
    assert.equal((await unboundNoEmail.json()).code, 'KV_UNBOUND');

    // Honeypot trap -> 202 without writing KV or sending email
    const honeypotMails = [];
    const honeypotRes = await handleGuestbookNotesPost(
      makeNotesPostRequest({
        nickname: 'Bot',
        content: 'Buy spam links now',
        website: 'https://spam.example',
      }),
      env,
      createMockMailFetch(honeypotMails)
    );
    assert.equal(honeypotRes.status, 202);
    const honeypotJson = await honeypotRes.json();
    assert.equal(honeypotJson.ok, true);
    assert.equal(honeypotJson.pending, true);
    assert.equal(kv.store.size, 0, 'Honeypot must not persist anything to KV');
    assert.equal(honeypotMails.length, 0, 'Honeypot must not send owner email');

    ok('Validation (nickname/content length & whitespace, optional email format, origin, 503 KV_UNBOUND, honeypot)');
  }

  // -------------------------------------------------------------------------
  // (2) Single-step email-less submission -> HTTP 202 + HMAC & /studio moderation
  // -------------------------------------------------------------------------
  {
    const kv = createMockKV();
    const env = { COMMUNITY_KV: kv, PUBLISH_TOKEN };
    const mails = [];

    // Submit email-less note #1 (color omitted -> defaults to yellow)
    const res1 = await handleGuestbookNotesPost(
      makeNotesPostRequest({ nickname: '无邮箱旅人', content: '无需注册邮箱就能留便签，太丝滑了！' }, '198.51.100.10'),
      env,
      createMockMailFetch(mails)
    );
    assert.equal(res1.status, 202);
    const json1 = await res1.json();
    assert.equal(json1.ok, true);
    assert.equal(json1.pending, true);
    assert.ok(typeof json1.id === 'string' && json1.id.length > 0);
    assert.ok(typeof json1.message === 'string' && json1.message.length > 0);

    // Saved to gb:note:<id> and gb:pending:<id>, NO gb:user: key written
    const savedNote1 = JSON.parse(await kv.get(`gb:note:${json1.id}`));
    assert.equal(savedNote1.email, '');
    assert.equal(savedNote1.color, 'yellow');
    assert.equal(savedNote1.status, 'pending');
    assert.ok(await kv.get(`gb:pending:${json1.id}`), 'Pending key must exist');
    assert.equal(
      [...kv.store.keys()].filter((k) => k.startsWith('gb:user:')).length,
      0,
      'Email-less submission must never create a gb:user: record'
    );

    // Owner email contains valid HMAC approve/reject links without email query param
    assert.equal(mails.length, 1);
    const mailBody1 = String(mails[0].message || '');
    const approveMatch = mailBody1.match(/https:\/\/kraftwerk\.site\/api\/guestbook\/moderate\?action=approve[^\s]+/);
    const rejectMatch = mailBody1.match(/https:\/\/kraftwerk\.site\/api\/guestbook\/moderate\?action=reject[^\s]+/);
    assert.ok(approveMatch, 'Email must include signed HMAC approve link');
    assert.ok(rejectMatch, 'Email must include signed HMAC reject link');
    assert.ok(!approveMatch[0].includes('&email='), 'Email-less moderation link should not carry non-empty email');

    // Public GET still has 0 notes before moderation
    const beforeApprove = await (
      await handleGuestbookNotesGet(new Request('https://kraftwerk.site/api/guestbook/notes'), env)
    ).json();
    assert.equal(beforeApprove.notes.length, 0);

    // Tampered HMAC signature rejected with 403
    const tampered = await handleGuestbookModerateGet(
      new Request(`https://kraftwerk.site/api/guestbook/moderate?action=approve&id=${encodeURIComponent(json1.id)}&sig=tampered`),
      env
    );
    assert.equal(tampered.status, 403);

    // Cross-email tamper rejected with 403
    const forgedEmailSig = await createModerationSignature(PUBLISH_TOKEN, 'approve', json1.id, 'attacker@example.com');
    const forgedEmailMod = await handleGuestbookModerateGet(
      new Request(
        `https://kraftwerk.site/api/guestbook/moderate?action=approve&id=${encodeURIComponent(json1.id)}&email=attacker%40example.com&sig=${encodeURIComponent(forgedEmailSig)}`
      ),
      env
    );
    assert.equal(forgedEmailMod.status, 403);

    // Approve email-less note #1 via the exact HMAC URL from owner email
    const hmacApproveRes = await handleGuestbookModerateGet(new Request(approveMatch[0]), env);
    assert.equal(hmacApproveRes.status, 200);
    const hmacApproveHtml = await hmacApproveRes.text();
    assert.ok(hmacApproveHtml.includes('已批准并发布至留言墙'));
    assert.ok(hmacApproveHtml.includes('（未留邮箱）'));

    // Verify pending removed, public wall updated, still zero gb:user: keys
    assert.equal(await kv.get(`gb:pending:${json1.id}`), null);
    assert.equal([...kv.store.keys()].filter((k) => k.startsWith('gb:user:')).length, 0);
    const afterHmacApprove = await (
      await handleGuestbookNotesGet(new Request('https://kraftwerk.site/api/guestbook/notes'), env)
    ).json();
    assert.equal(afterHmacApprove.notes.length, 1);
    assert.equal(afterHmacApprove.notes[0].id, json1.id);
    assert.equal(afterHmacApprove.notes[0].nickname, '无邮箱旅人');
    assert.equal(afterHmacApprove.notes[0].email, undefined);

    // Submit email-less note #2 (blank email string) & note #3, moderate via /studio API
    const res2 = await handleGuestbookNotesPost(
      makeNotesPostRequest({ nickname: '后台审核批准', content: '测试 Studio 一键批准无邮箱留言', email: '   ', color: 'mint' }, '198.51.100.11'),
      env,
      createMockMailFetch(mails)
    );
    assert.equal(res2.status, 202);
    const json2 = await res2.json();

    const res3 = await handleGuestbookNotesPost(
      makeNotesPostRequest({ nickname: '后台审核拒绝', content: '测试 Studio 一键拒绝无邮箱留言', color: 'pink' }, '198.51.100.12'),
      env,
      createMockMailFetch(mails)
    );
    assert.equal(res3.status, 202);
    const json3 = await res3.json();

    // /studio GET lists both pending notes with empty string email (never undefined)
    const studioListRes = await handleStudioModerationGet(
      new Request('https://kraftwerk.site/api/studio/moderation', {
        headers: { Authorization: `Bearer ${PUBLISH_TOKEN}` },
      }),
      env
    );
    assert.equal(studioListRes.status, 200);
    const studioList = await studioListRes.json();
    assert.equal(studioList.pendingNotes.length, 2);
    for (const item of studioList.pendingNotes) {
      assert.equal(item.email, '');
    }

    // /studio POST approve email-less note #2
    const studioApproveRes = await handleStudioModerationPost(
      new Request('https://kraftwerk.site/api/studio/moderation', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${PUBLISH_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'approve', id: json2.id }),
      }),
      env
    );
    assert.equal(studioApproveRes.status, 200);
    const studioApproveJson = await studioApproveRes.json();
    assert.equal(studioApproveJson.ok, true);
    assert.equal(studioApproveJson.note.status, 'approved');

    // /studio POST reject email-less note #3
    const studioRejectRes = await handleStudioModerationPost(
      new Request('https://kraftwerk.site/api/studio/moderation', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${PUBLISH_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'reject', id: json3.id }),
      }),
      env
    );
    assert.equal(studioRejectRes.status, 200);
    const studioRejectJson = await studioRejectRes.json();
    assert.equal(studioRejectJson.ok, true);
    assert.equal(studioRejectJson.note.status, 'rejected');

    // Verify public wall has note #2 and #1 (NOT #3), and zero gb:user: keys
    const finalNotes = await (
      await handleGuestbookNotesGet(new Request('https://kraftwerk.site/api/guestbook/notes'), env)
    ).json();
    assert.equal(finalNotes.notes.length, 2);
    assert.deepEqual(
      finalNotes.notes.map((n) => n.id),
      [json2.id, json1.id]
    );
    assert.equal([...kv.store.keys()].filter((k) => k.startsWith('gb:user:')).length, 0);

    // Also verify HMAC reject on a fresh email-less note
    const res4 = await handleGuestbookNotesPost(
      makeNotesPostRequest({ nickname: '邮件拒绝测试', content: '测试通过 HMAC 链接拒绝无邮箱留言' }, '198.51.100.13'),
      env,
      createMockMailFetch(mails)
    );
    assert.equal(res4.status, 202);
    const json4 = await res4.json();
    const rejectSig4 = await createModerationSignature(PUBLISH_TOKEN, 'reject', json4.id, '');
    const hmacRejectRes = await handleGuestbookModerateGet(
      new Request(
        `https://kraftwerk.site/api/guestbook/moderate?action=reject&id=${encodeURIComponent(json4.id)}&sig=${encodeURIComponent(rejectSig4)}`
      ),
      env
    );
    assert.equal(hmacRejectRes.status, 200);
    assert.ok((await hmacRejectRes.text()).includes('已拒绝该待审留言'));
    assert.equal(await kv.get(`gb:pending:${json4.id}`), null);

    ok('Email-less single-step submission -> 202 pending + HMAC approve/reject + /studio approve/reject');
  }

  // -------------------------------------------------------------------------
  // (3) Unverified email single-step -> 202 -> approve -> direct publish 200
  // -------------------------------------------------------------------------
  {
    const kv = createMockKV();
    const env = { COMMUNITY_KV: kv, PUBLISH_TOKEN };
    const mails = [];

    // First submission with unregistered email via POST /api/guestbook/notes -> 202 (NOT 403 UNREGISTERED!)
    const unregRes = await handleGuestbookNotesPost(
      makeNotesPostRequest(
        {
          nickname: '新朋友小周',
          content: '第一次带邮箱留言，直接进待审队列。',
          email: 'Zhou@Example.com',
          color: 'lavender',
        },
        '198.51.100.20'
      ),
      env,
      createMockMailFetch(mails)
    );
    assert.equal(unregRes.status, 202, 'Unregistered email must return 202 pending, not 403 UNREGISTERED');
    const unregJson = await unregRes.json();
    assert.equal(unregJson.ok, true);
    assert.equal(unregJson.pending, true);
    assert.ok(unregJson.id);

    // User saved as pending under normalized email
    const pendingUser = JSON.parse(await kv.get('gb:user:zhou@example.com'));
    assert.equal(pendingUser.status, 'pending');

    // Second submission while still pending also returns 202 (NOT 403)
    const stillPendingRes = await handleGuestbookNotesPost(
      makeNotesPostRequest(
        {
          nickname: '新朋友小周',
          content: '审核前补充一句，依然友好进入待审。',
          email: 'zhou@example.com',
          color: 'blue',
        },
        '198.51.100.20'
      ),
      env,
      createMockMailFetch(mails)
    );
    assert.equal(stillPendingRes.status, 202);

    // Approve first note via HMAC -> whitelists zhou@example.com
    const approveSig = await createModerationSignature(
      PUBLISH_TOKEN,
      'approve',
      unregJson.id,
      'zhou@example.com'
    );
    const modRes = await handleGuestbookModerateGet(
      new Request(
        `https://kraftwerk.site/api/guestbook/moderate?action=approve&id=${encodeURIComponent(unregJson.id)}&email=zhou%40example.com&sig=${encodeURIComponent(approveSig)}`
      ),
      env
    );
    assert.equal(modRes.status, 200);
    assert.equal(JSON.parse(await kv.get('gb:user:zhou@example.com')).status, 'approved');

    // Approved email now publishes directly -> HTTP 200 (compatible with original direct-publish logic)
    const directRes = await handleGuestbookNotesPost(
      makeNotesPostRequest(
        {
          nickname: '老朋友小周',
          content: '邮箱已审核，这条便签直接发布上线！',
          email: 'ZHOU@EXAMPLE.COM',
          color: 'mint',
        },
        '198.51.100.20'
      ),
      env,
      createMockMailFetch(mails)
    );
    assert.equal(directRes.status, 200);
    const directJson = await directRes.json();
    assert.equal(directJson.ok, true);
    assert.equal(directJson.pending, false);
    assert.ok(directJson.id);
    assert.equal(directJson.note.nickname, '老朋友小周');
    assert.equal(directJson.note.email, undefined, 'Direct publish response must never expose email');

    // Public wall has 2 approved notes, newest first, zero email leakage
    const publicWall = await (
      await handleGuestbookNotesGet(new Request('https://kraftwerk.site/api/guestbook/notes'), env)
    ).json();
    assert.equal(publicWall.notes.length, 2);
    assert.equal(publicWall.notes[0].id, directJson.id);
    assert.equal(publicWall.notes[0].email, undefined);

    // Legacy POST /api/guestbook/register still works for already-approved email -> 200 direct publish
    const legacyApprovedRes = await handleGuestbookRegisterPost(
      new Request('https://kraftwerk.site/api/guestbook/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://kraftwerk.site',
          'CF-Connecting-IP': '198.51.100.20',
        },
        body: JSON.stringify({
          email: 'zhou@example.com',
          nickname: '老朋友小周',
          content: '兼容旧注册接口的已审核直发路径',
          color: 'yellow',
        }),
      }),
      env,
      createMockMailFetch(mails)
    );
    assert.equal(legacyApprovedRes.status, 200);

    ok('Unverified email -> 202 pending -> HMAC approve -> approved email direct publish (200) & register compatibility');
  }

  // -------------------------------------------------------------------------
  // (4) Anti-spam sliding-window rate limiting (per-IP, per-email, window expiry)
  // -------------------------------------------------------------------------
  {
    const kv = createMockKV();
    const env = { COMMUNITY_KV: kv, PUBLISH_TOKEN };
    const mails = [];
    const baseTimeMs = 1_760_000_000_000;

    // Same IP can submit up to GUESTBOOK_RATE_LIMIT_MAX_REQUESTS pending notes
    for (let i = 0; i < GUESTBOOK_RATE_LIMIT_MAX_REQUESTS; i += 1) {
      const res = await handleGuestbookNotesPost(
        makeNotesPostRequest(
          { nickname: `访客${i + 1}`, content: `第 ${i + 1} 条正常匿名待审留言` },
          '203.0.113.77'
        ),
        env,
        { fetchImpl: createMockMailFetch(mails), nowMs: baseTimeMs + i * 1000 }
      );
      assert.equal(res.status, 202, `Request #${i + 1} within limit must return 202`);
    }

    const pendingCountBefore429 = [...kv.store.keys()].filter((k) => k.startsWith('gb:pending:')).length;
    assert.equal(pendingCountBefore429, GUESTBOOK_RATE_LIMIT_MAX_REQUESTS);

    // Next submission from same IP within window -> HTTP 429 RATE_LIMITED + Retry-After
    const blockedRes = await handleGuestbookNotesPost(
      makeNotesPostRequest({ nickname: '刷屏者', content: '超过限流窗口的第四条留言' }, '203.0.113.77'),
      env,
      { fetchImpl: createMockMailFetch(mails), nowMs: baseTimeMs + 5000 }
    );
    assert.equal(blockedRes.status, 429);
    const blockedJson = await blockedRes.json();
    assert.equal(blockedJson.ok, false);
    assert.equal(blockedJson.code, 'RATE_LIMITED');
    assert.ok(blockedJson.retryAfterSeconds > 0);
    assert.equal(blockedRes.headers.get('Retry-After'), String(blockedJson.retryAfterSeconds));

    // Blocked request must NOT enqueue pending note or send email
    assert.equal(
      [...kv.store.keys()].filter((k) => k.startsWith('gb:pending:')).length,
      pendingCountBefore429
    );
    assert.equal(mails.length, GUESTBOOK_RATE_LIMIT_MAX_REQUESTS);

    // Different IP is unaffected and returns 202
    const otherIpRes = await handleGuestbookNotesPost(
      makeNotesPostRequest({ nickname: '另一位访客', content: '不同 IP 的正常留言' }, '203.0.113.88'),
      env,
      { fetchImpl: createMockMailFetch(mails), nowMs: baseTimeMs + 6000 }
    );
    assert.equal(otherIpRes.status, 202);

    // Same unverified email rotating across different IPs is still rate-limited by email bucket
    for (let i = 0; i < GUESTBOOK_RATE_LIMIT_MAX_REQUESTS; i += 1) {
      const res = await handleGuestbookNotesPost(
        makeNotesPostRequest(
          {
            nickname: '同邮箱换IP',
            content: `同邮箱第 ${i + 1} 条留言`,
            email: 'spammer@example.com',
          },
          `203.0.113.${100 + i}`
        ),
        env,
        { fetchImpl: createMockMailFetch(mails), nowMs: baseTimeMs + 10_000 + i * 1000 }
      );
      assert.equal(res.status, 202);
    }
    const emailRateLimited = await handleGuestbookNotesPost(
      makeNotesPostRequest(
        {
          nickname: '同邮箱换IP',
          content: '同邮箱第 4 条应触发限流',
          email: 'spammer@example.com',
        },
        '203.0.113.199'
      ),
      env,
      { fetchImpl: createMockMailFetch(mails), nowMs: baseTimeMs + 20_000 }
    );
    assert.equal(emailRateLimited.status, 429);
    assert.equal((await emailRateLimited.json()).code, 'RATE_LIMITED');

    // After sliding window elapses, original IP can submit again -> HTTP 202
    const afterWindowRes = await handleGuestbookNotesPost(
      makeNotesPostRequest({ nickname: '恢复访客', content: '窗口过期后再次正常提交' }, '203.0.113.77'),
      env,
      {
        fetchImpl: createMockMailFetch(mails),
        nowMs: baseTimeMs + GUESTBOOK_RATE_LIMIT_WINDOW_SECONDS * 1000 + 1000,
      }
    );
    assert.equal(afterWindowRes.status, 202);

    ok('Anti-spam rate limiting (per-IP 429 + Retry-After, IP isolation, per-email bucket, window recovery)');
  }

  console.log(`\nAll ${passed} guestbook unit test suites passed.`);
}

runTests().catch((err) => {
  console.error('\nGuestbook unit test failed:', err);
  process.exit(1);
});
