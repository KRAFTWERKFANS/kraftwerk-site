import {
  buildGuestbookModerationLinks,
  checkAndConsumeGuestbookRateLimit,
  createShortUuid,
  getGuestbookUser,
  isAllowedCommunityOrigin,
  isValidEmail,
  jsonNoStore,
  listApprovedGuestbookNotes,
  normalizeEmail,
  prependApprovedGuestbookNote,
  putGuestbookUser,
  sanitizeNoteColor,
  sendOwnerNotificationEmail,
  toPublicGuestbookNote,
  type CommunityEnv,
  type GuestbookNoteRecord,
} from '../../../src/lib/community-core.ts';

const MAX_NICKNAME_LEN = 32;
const MIN_CONTENT_LEN = 2;
const MAX_CONTENT_LEN = 300;
const MAX_RAW_BODY_BYTES = 12 * 1024;

export interface GuestbookNotesPostDeps {
  fetchImpl?: typeof fetch;
  nowMs?: number;
}

/**
 * GET /api/guestbook/notes — Public approved sticky notes (strictly strips all emails).
 */
export async function handleGuestbookNotesGet(
  _request: Request,
  env: CommunityEnv = {}
): Promise<Response> {
  const kvBound = Boolean(env.COMMUNITY_KV);
  const notes = await listApprovedGuestbookNotes(env.COMMUNITY_KV);
  return jsonNoStore({ ok: true, kvBound, approvedCount: notes.length, notes }, 200);
}

/**
 * POST /api/guestbook/notes — Single-step guestbook submission.
 *
 * Accepts `{ nickname, content, email?, color? }`:
 * - `nickname` (1..32 non-blank chars) and `content` (2..300 non-blank chars) are required.
 * - `email` is optional; when provided, it must be a valid email address.
 * - If `email` belongs to an already-approved user in `COMMUNITY_KV`, publishes immediately (HTTP 200).
 * - Otherwise (no email, or unverified/pending/rejected email), applies anti-spam rate limiting,
 *   writes to the `COMMUNITY_KV` pending moderation queue (`gb:pending:<id>` + `gb:note:<id>`),
 *   sends owner HMAC one-click moderation notification, and returns HTTP 202
 *   `{ ok: true, pending: true, id, message }`.
 * - Returns HTTP 503 `{ ok: false, code: 'KV_UNBOUND', ... }` if `COMMUNITY_KV` is not bound.
 */
export async function handleGuestbookNotesPost(
  request: Request,
  env: CommunityEnv = {},
  fetchImplOrDeps?: typeof fetch | GuestbookNotesPostDeps
): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonNoStore({ ok: false, error: 'Method not allowed.' }, 405);
  }

  const originHeader = request.headers.get('Origin');
  const refererHeader = request.headers.get('Referer');
  if (originHeader && !isAllowedCommunityOrigin(originHeader)) {
    return jsonNoStore({ ok: false, error: '请求来源不被允许。' }, 403);
  }
  if (!originHeader && refererHeader && !isAllowedCommunityOrigin(refererHeader)) {
    return jsonNoStore({ ok: false, error: '请求来源不被允许。' }, 403);
  }

  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    return jsonNoStore({ ok: false, error: '无法读取请求内容。' }, 400);
  }
  if (new TextEncoder().encode(rawText).byteLength > MAX_RAW_BODY_BYTES) {
    return jsonNoStore({ ok: false, error: '提交内容过大。' }, 413);
  }

  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonNoStore({ ok: false, error: '请求格式无效。' }, 400);
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return jsonNoStore({ ok: false, error: 'JSON 解析失败。' }, 400);
  }

  // Honeypot trap
  const honeypot = typeof payload.website === 'string' ? payload.website.trim() : '';
  if (honeypot.length > 0) {
    return jsonNoStore(
      {
        ok: true,
        pending: true,
        id: createShortUuid(),
        message: '留言已提交审核，站长通过后将自动展示在留言墙。',
      },
      202
    );
  }

  const nickname = typeof payload.nickname === 'string' ? payload.nickname.trim() : '';
  const content = typeof payload.content === 'string' ? payload.content.trim() : '';
  const color = sanitizeNoteColor(payload.color);

  if (payload.email !== undefined && payload.email !== null && typeof payload.email !== 'string') {
    return jsonNoStore(
      { ok: false, code: 'INVALID_EMAIL', error: '请填写有效的邮箱地址，或留空后直接提交。' },
      400
    );
  }
  const rawEmail = typeof payload.email === 'string' ? payload.email.trim() : '';

  if (nickname.length < 1 || nickname.length > MAX_NICKNAME_LEN) {
    return jsonNoStore(
      {
        ok: false,
        code: 'INVALID_NICKNAME',
        error: `昵称长度需在 1–${MAX_NICKNAME_LEN} 个字符之间，且不能为空白。`,
      },
      400
    );
  }
  if (content.length < MIN_CONTENT_LEN || content.length > MAX_CONTENT_LEN) {
    return jsonNoStore(
      {
        ok: false,
        code: 'INVALID_CONTENT',
        error: `便签内容需在 ${MIN_CONTENT_LEN}–${MAX_CONTENT_LEN} 个字符之间，且不能为空白。`,
      },
      400
    );
  }
  if (rawEmail.length > 0 && !isValidEmail(rawEmail)) {
    return jsonNoStore(
      { ok: false, code: 'INVALID_EMAIL', error: '请填写有效的邮箱地址，或留空后直接提交。' },
      400
    );
  }

  if (!env.COMMUNITY_KV) {
    return jsonNoStore(
      {
        ok: false,
        code: 'KV_UNBOUND',
        error: '留言墙存储服务尚未绑定，请稍后再试。',
      },
      503
    );
  }

  const deps: GuestbookNotesPostDeps =
    typeof fetchImplOrDeps === 'function' ? { fetchImpl: fetchImplOrDeps } : fetchImplOrDeps || {};
  const fetchImpl = deps.fetchImpl ?? fetch;
  const nowMs = typeof deps.nowMs === 'number' && Number.isFinite(deps.nowMs) ? deps.nowMs : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const noteId = createShortUuid();
  const normalizedEmail = rawEmail.length > 0 ? normalizeEmail(rawEmail) : '';

  const existingUser = normalizedEmail
    ? await getGuestbookUser(env.COMMUNITY_KV, normalizedEmail)
    : null;

  // Approved-email fast path: publish directly (compatible with existing direct-publish flow)
  if (normalizedEmail && existingUser && existingUser.status === 'approved') {
    const note: GuestbookNoteRecord = {
      id: noteId,
      email: normalizedEmail,
      nickname,
      content,
      color,
      createdAt: nowIso,
      status: 'approved',
      moderatedAt: nowIso,
    };

    await env.COMMUNITY_KV.put(`gb:note:${noteId}`, JSON.stringify(note));
    if (existingUser.nickname !== nickname) {
      await putGuestbookUser(env.COMMUNITY_KV, {
        ...existingUser,
        nickname,
        updatedAt: nowIso,
      });
    }

    const publicNote = toPublicGuestbookNote(note);
    await prependApprovedGuestbookNote(env.COMMUNITY_KV, publicNote);

    return jsonNoStore(
      {
        ok: true,
        pending: false,
        id: noteId,
        note: publicNote,
        message: '便签已贴上留言墙！',
      },
      200
    );
  }

  // Pending moderation path (no email OR unverified/pending/rejected email):
  // Apply sliding-window anti-spam rate limit before persisting to COMMUNITY_KV.
  const rateLimit = await checkAndConsumeGuestbookRateLimit(env.COMMUNITY_KV, {
    request,
    normalizedEmail,
    nowMs,
  });
  if (!rateLimit.allowed) {
    return jsonNoStore(
      {
        ok: false,
        code: 'RATE_LIMITED',
        retryAfterSeconds: rateLimit.retryAfterSeconds,
        error: `提交过于频繁，请 ${rateLimit.retryAfterSeconds} 秒后再试。`,
      },
      429,
      { 'Retry-After': String(rateLimit.retryAfterSeconds) }
    );
  }

  const pendingNote: GuestbookNoteRecord = {
    id: noteId,
    email: normalizedEmail,
    nickname,
    content,
    color,
    createdAt: nowIso,
    status: 'pending',
  };

  if (normalizedEmail) {
    await putGuestbookUser(env.COMMUNITY_KV, {
      email: normalizedEmail,
      nickname,
      status: 'pending',
      createdAt: existingUser?.createdAt || nowIso,
      updatedAt: nowIso,
    });
  }
  await env.COMMUNITY_KV.put(`gb:note:${noteId}`, JSON.stringify(pendingNote));
  await env.COMMUNITY_KV.put(`gb:pending:${noteId}`, JSON.stringify(pendingNote));

  const { approveUrl, rejectUrl } = await buildGuestbookModerationLinks(
    env.PUBLISH_TOKEN,
    noteId,
    normalizedEmail
  );

  const subject = normalizedEmail
    ? `[智站-Be wise up] 留言墙新待审便签：${nickname}`
    : `[智站-Be wise up] 留言墙新待审便签（免邮箱）：${nickname}`;
  const emailBody = [
    normalizedEmail
      ? '智站留言墙收到一条新的待审便签（附访客邮箱）：'
      : '智站留言墙收到一条新的免邮箱待审便签：',
    '',
    `访客昵称：${nickname}`,
    `访客邮箱：${normalizedEmail || '（未留邮箱）'}`,
    `便签纸色：${color}`,
    `提交时间：${nowIso}`,
    '',
    '便签内容：',
    content,
    '',
    '—— 一键点击审核（HMAC-SHA256 签名直通） ——',
    `【批准并发布】：${approveUrl}`,
    `【拒绝并移除】：${rejectUrl}`,
    '',
    normalizedEmail
      ? '说明：批准后该便签会自动展示在 kraftwerk.site 留言墙，且该邮箱后续可直接贴便签；也可登录 /studio 后台一键审核。'
      : '说明：批准后该便签会自动展示在 kraftwerk.site 留言墙；也可登录 /studio 后台一键审核。',
  ].join('\n');

  const emailRes = await sendOwnerNotificationEmail({
    subject,
    text: emailBody,
    name: nickname,
    ...(normalizedEmail ? { replyTo: normalizedEmail } : {}),
    refererPath: '/',
    env,
    fetchImpl,
  });

  const message = normalizedEmail
    ? '留言已提交审核，站长通过后将自动展示在留言墙（审核通过后该邮箱后续可直接留言）。'
    : '留言已提交审核，站长通过后将自动展示在留言墙。';

  return jsonNoStore(
    {
      ok: true,
      pending: true,
      id: noteId,
      status: 'pending',
      emailStatus: emailRes.status,
      channel: emailRes.ok ? emailRes.channel : 'kv',
      message,
    },
    202
  );
}

export const onRequestGet: PagesFunction<CommunityEnv> = (context) =>
  handleGuestbookNotesGet(context.request, context.env);

export const onRequestPost: PagesFunction<CommunityEnv> = (context) =>
  handleGuestbookNotesPost(context.request, context.env);
