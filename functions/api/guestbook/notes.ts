import {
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
  toPublicGuestbookNote,
  type CommunityEnv,
  type GuestbookNoteRecord,
} from '../../../src/lib/community-core.ts';

const MAX_NICKNAME_LEN = 32;
const MIN_CONTENT_LEN = 2;
const MAX_CONTENT_LEN = 300;
const MAX_RAW_BODY_BYTES = 12 * 1024;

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
 * POST /api/guestbook/notes — Verified-email guestbook posting.
 * Strictly checks `COMMUNITY_KV` for `gb:user:<email>` with `status === 'approved'`.
 * Unregistered or still-pending visitors receive HTTP 403 and can never bypass moderation.
 */
export async function handleGuestbookNotesPost(
  request: Request,
  env: CommunityEnv = {}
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

  const honeypot = typeof payload.website === 'string' ? payload.website.trim() : '';
  if (honeypot.length > 0) {
    return jsonNoStore({ ok: true, message: '便签已贴上留言墙！' }, 200);
  }

  const rawEmail = typeof payload.email === 'string' ? payload.email.trim() : '';
  const nickname = typeof payload.nickname === 'string' ? payload.nickname.trim() : '';
  const content = typeof payload.content === 'string' ? payload.content.trim() : '';
  const color = sanitizeNoteColor(payload.color);

  if (!isValidEmail(rawEmail)) {
    return jsonNoStore({ ok: false, error: '请填写有效的已审核邮箱地址。' }, 400);
  }
  if (nickname.length < 1 || nickname.length > MAX_NICKNAME_LEN) {
    return jsonNoStore(
      { ok: false, error: `昵称长度需在 1–${MAX_NICKNAME_LEN} 个字符之间。` },
      400
    );
  }
  if (content.length < MIN_CONTENT_LEN || content.length > MAX_CONTENT_LEN) {
    return jsonNoStore(
      { ok: false, error: `便签内容需在 ${MIN_CONTENT_LEN}–${MAX_CONTENT_LEN} 个字符之间。` },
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

  const normalizedEmail = normalizeEmail(rawEmail);
  const user = await getGuestbookUser(env.COMMUNITY_KV, normalizedEmail);

  if (!user) {
    return jsonNoStore(
      {
        ok: false,
        code: 'UNREGISTERED',
        error: '该邮箱尚未注册，请先选择「首次注册并提交审核」，站长邮件批准后即可直接贴便签。',
      },
      403
    );
  }

  if (user.status === 'pending') {
    return jsonNoStore(
      {
        ok: false,
        code: 'PENDING_APPROVAL',
        error: '该邮箱正在等待站长邮件审核；站长批准后你的首条便签会自动上线，届时即可直接留言。',
      },
      403
    );
  }

  if (user.status !== 'approved') {
    return jsonNoStore(
      {
        ok: false,
        code: 'REJECTED',
        error: '该邮箱暂未获得留言权限；如需重新申请，请使用「首次注册并提交审核」。',
      },
      403
    );
  }

  const nowIso = new Date().toISOString();
  const noteId = createShortUuid();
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
  if (user.nickname !== nickname) {
    await putGuestbookUser(env.COMMUNITY_KV, {
      ...user,
      nickname,
      updatedAt: nowIso,
    });
  }

  const publicNote = toPublicGuestbookNote(note);
  await prependApprovedGuestbookNote(env.COMMUNITY_KV, publicNote);

  return jsonNoStore(
    {
      ok: true,
      note: publicNote,
      message: '便签已贴上留言墙！',
    },
    200
  );
}

export const onRequestGet: PagesFunction<CommunityEnv> = (context) =>
  handleGuestbookNotesGet(context.request, context.env);

export const onRequestPost: PagesFunction<CommunityEnv> = (context) =>
  handleGuestbookNotesPost(context.request, context.env);
