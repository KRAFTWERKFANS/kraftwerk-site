import {
  createModerationSignature,
  createShortUuid,
  getGuestbookUser,
  isAllowedCommunityOrigin,
  isValidEmail,
  jsonNoStore,
  normalizeEmail,
  prependApprovedGuestbookNote,
  putGuestbookUser,
  sanitizeNoteColor,
  sendOwnerNotificationEmail,
  SITE_ORIGIN,
  toPublicGuestbookNote,
  type CommunityEnv,
  type GuestbookNoteRecord,
} from '../../../src/lib/community-core.ts';

const MAX_NICKNAME_LEN = 32;
const MIN_CONTENT_LEN = 2;
const MAX_CONTENT_LEN = 300;
const MAX_RAW_BODY_BYTES = 12 * 1024;

/**
 * First-time visitor guestbook registration + pending note submission (`POST /api/guestbook/register`).
 * - Stores visitor + pending note in private Cloudflare KV (`COMMUNITY_KV`).
 * - Generates HMAC-SHA256 signed one-click approve/reject moderation links derived from `PUBLISH_TOKEN`.
 * - Emails the moderation request to `zoggieliu@gmail.com`.
 * - If the email is ALREADY approved in KV, directly publishes the note and notifies the user.
 */
export async function handleGuestbookRegisterPost(
  request: Request,
  env: CommunityEnv = {},
  fetchImpl: typeof fetch = fetch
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
        status: 'pending',
        message: '已提交注册审核，审核邮件已发送至站长邮箱。',
      },
      200
    );
  }

  const rawEmail = typeof payload.email === 'string' ? payload.email.trim() : '';
  const nickname = typeof payload.nickname === 'string' ? payload.nickname.trim() : '';
  const content = typeof payload.content === 'string' ? payload.content.trim() : '';
  const color = sanitizeNoteColor(payload.color);

  if (!isValidEmail(rawEmail)) {
    return jsonNoStore({ ok: false, error: '请填写有效的邮箱地址。' }, 400);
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
    return jsonNoStore({ ok: false, error: '留言墙存储服务尚未绑定，请稍后再试。' }, 503);
  }

  const normalizedEmail = normalizeEmail(rawEmail);
  const nowIso = new Date().toISOString();
  const noteId = createShortUuid();

  const existingUser = await getGuestbookUser(env.COMMUNITY_KV, normalizedEmail);

  // If visitor is already approved, post immediately without re-waiting!
  if (existingUser && existingUser.status === 'approved') {
    const approvedNote: GuestbookNoteRecord = {
      id: noteId,
      email: normalizedEmail,
      nickname,
      content,
      color,
      createdAt: nowIso,
      status: 'approved',
      moderatedAt: nowIso,
    };
    await env.COMMUNITY_KV.put(`gb:note:${noteId}`, JSON.stringify(approvedNote));
    await putGuestbookUser(env.COMMUNITY_KV, {
      ...existingUser,
      nickname,
      updatedAt: nowIso,
    });
    const publicNote = toPublicGuestbookNote(approvedNote);
    await prependApprovedGuestbookNote(env.COMMUNITY_KV, publicNote);

    return jsonNoStore(
      {
        ok: true,
        status: 'approved',
        note: publicNote,
        message: '你的邮箱已通过站长审核，便签已直接贴上留言墙！',
      },
      200
    );
  }

  // Save pending user + pending note in private Cloudflare KV
  const pendingNote: GuestbookNoteRecord = {
    id: noteId,
    email: normalizedEmail,
    nickname,
    content,
    color,
    createdAt: nowIso,
    status: 'pending',
  };

  await putGuestbookUser(env.COMMUNITY_KV, {
    email: normalizedEmail,
    nickname,
    status: 'pending',
    createdAt: existingUser?.createdAt || nowIso,
    updatedAt: nowIso,
  });
  await env.COMMUNITY_KV.put(`gb:note:${noteId}`, JSON.stringify(pendingNote));
  await env.COMMUNITY_KV.put(`gb:pending:${noteId}`, JSON.stringify(pendingNote));

  let approveUrl = `${SITE_ORIGIN}/studio`;
  let rejectUrl = `${SITE_ORIGIN}/studio`;
  const secret = env.PUBLISH_TOKEN?.trim();
  if (secret && secret.length >= 8) {
    const approveSig = await createModerationSignature(secret, 'approve', noteId, normalizedEmail);
    const rejectSig = await createModerationSignature(secret, 'reject', noteId, normalizedEmail);
    const base = `${SITE_ORIGIN}/api/guestbook/moderate`;
    approveUrl = `${base}?action=approve&id=${encodeURIComponent(noteId)}&email=${encodeURIComponent(normalizedEmail)}&sig=${encodeURIComponent(approveSig)}`;
    rejectUrl = `${base}?action=reject&id=${encodeURIComponent(noteId)}&email=${encodeURIComponent(normalizedEmail)}&sig=${encodeURIComponent(rejectSig)}`;
  }

  const subject = `[智站-Be wise up] 留言墙新访客注册审核：${nickname}`;
  const emailBody = [
    '智站留言墙收到一条新的访客注册与首条待审便签：',
    '',
    `访客昵称：${nickname}`,
    `访客邮箱：${normalizedEmail}`,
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
    '说明：批准后该便签会自动展示在 kraftwerk.site 留言墙，且该邮箱后续可直接贴便签。',
  ].join('\n');

  const emailRes = await sendOwnerNotificationEmail({
    subject,
    text: emailBody,
    name: nickname,
    replyTo: normalizedEmail,
    refererPath: '/',
    env,
    fetchImpl,
  });

  const baseMessage =
    '已提交注册审核，审核邮件已发送至站长邮箱；站长通过后你的便签将自动贴上留言墙，之后使用该邮箱即可直接留言。';
  const pendingActivationHint =
    '已提交注册并私密保存至待审队列；站长点击 zoggieliu@gmail.com 中的 FormSubmit 激活链接或在私密后台批准后，你的便签将自动贴上留言墙。';

  return jsonNoStore(
    {
      ok: true,
      status: 'pending',
      noteId,
      emailStatus: emailRes.status,
      channel: emailRes.ok ? emailRes.channel : 'kv',
      message: emailRes.status === 'pending_activation' ? pendingActivationHint : baseMessage,
    },
    200
  );
}

export const onRequestPost: PagesFunction<CommunityEnv> = (context) =>
  handleGuestbookRegisterPost(context.request, context.env);
