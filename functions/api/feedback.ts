import {
  createShortUuid,
  FEEDBACK_RECIPIENT,
  isAllowedCommunityOrigin,
  isValidEmail,
  jsonNoStore,
  sendOwnerNotificationEmail,
  type CommunityEnv,
  type FeedbackRecord,
} from '../../src/lib/community-core.ts';

export { FEEDBACK_RECIPIENT };

const MIN_MESSAGE_LEN = 5;
const MAX_MESSAGE_LEN = 4000;
const MAX_NAME_LEN = 80;
const MAX_EMAIL_LEN = 120;
const MAX_RAW_BODY_BYTES = 16 * 1024;

export interface FeedbackEnv extends CommunityEnv {}

export function isAllowedFeedbackOrigin(rawUrl: string | null): boolean {
  return isAllowedCommunityOrigin(rawUrl);
}

/**
 * Public visitor feedback handler (`POST /api/feedback`).
 * 1. Persists every valid feedback into private Cloudflare KV (`COMMUNITY_KV`) under
 *    `feedback:<iso>:<uuid>` so nothing is ever lost and the owner can also read it in /studio.
 *    NEVER writes visitor feedback to any public GitHub repository.
 * 2. Relays via Resend API (when RESEND_API_KEY is configured) or FormSubmit AJAX gateway
 *    to zoggieliu@gmail.com.
 * 3. Gracefully handles FormSubmit first-time "needs Activation" responses with HTTP 200 +
 *    `ok: true, status: "pending_activation"`, never returning a misleading 502 failure.
 */
export async function handleFeedbackPost(
  request: Request,
  env: FeedbackEnv = {},
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonNoStore({ ok: false, error: 'Method not allowed.' }, 405);
  }

  const originHeader = request.headers.get('Origin');
  const refererHeader = request.headers.get('Referer');
  if (originHeader && !isAllowedFeedbackOrigin(originHeader)) {
    return jsonNoStore({ ok: false, error: '请求来源不被允许。' }, 403);
  }
  if (!originHeader && refererHeader && !isAllowedFeedbackOrigin(refererHeader)) {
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

  // Honeypot anti-spam trap: silently acknowledge without saving or emailing
  const honeypot = typeof payload.website === 'string' ? payload.website.trim() : '';
  if (honeypot.length > 0) {
    return jsonNoStore(
      { ok: true, status: 'delivered', message: '意见已发送至站长邮箱，感谢反馈！' },
      200
    );
  }

  const message = typeof payload.message === 'string' ? payload.message.trim() : '';
  const name = typeof payload.name === 'string' ? payload.name.trim() : '';
  const email = typeof payload.email === 'string' ? payload.email.trim() : '';

  if (message.length < MIN_MESSAGE_LEN) {
    return jsonNoStore(
      { ok: false, error: `反馈内容至少需要 ${MIN_MESSAGE_LEN} 个字符。` },
      400
    );
  }
  if (message.length > MAX_MESSAGE_LEN) {
    return jsonNoStore(
      { ok: false, error: `反馈内容不能超过 ${MAX_MESSAGE_LEN} 个字符。` },
      400
    );
  }
  if (name.length > MAX_NAME_LEN) {
    return jsonNoStore({ ok: false, error: `称呼不能超过 ${MAX_NAME_LEN} 个字符。` }, 400);
  }
  if (email.length > 0 && (email.length > MAX_EMAIL_LEN || !isValidEmail(email))) {
    return jsonNoStore({ ok: false, error: '联系邮箱格式不正确。' }, 400);
  }

  const id = createShortUuid();
  const submittedAt = new Date().toISOString();
  const kvKey = `feedback:${submittedAt}:${id}`;
  const subject = '[智站-Be wise up] 新访客反馈';
  const emailBody = [
    '站点：智站-Be wise up (https://kraftwerk.site/feedback/)',
    `时间：${submittedAt}`,
    `称呼：${name || '匿名访客'}`,
    `联系邮箱：${email || '未提供'}`,
    '',
    '反馈内容：',
    message,
  ].join('\n');

  let savedToKv = false;
  if (env.COMMUNITY_KV) {
    try {
      const initialRecord: FeedbackRecord = {
        id,
        submittedAt,
        name: name || '匿名访客',
        email,
        message,
        deliveryStatus: 'saved_only',
        channel: 'kv',
      };
      await env.COMMUNITY_KV.put(kvKey, JSON.stringify(initialRecord));
      savedToKv = true;
    } catch {
      savedToKv = false;
    }
  }

  const emailRes = await sendOwnerNotificationEmail({
    subject,
    text: emailBody,
    name: name || '匿名访客',
    replyTo: email || undefined,
    refererPath: '/feedback/',
    env,
    fetchImpl,
  });

  if (env.COMMUNITY_KV && savedToKv) {
    try {
      const updatedRecord: FeedbackRecord = {
        id,
        submittedAt,
        name: name || '匿名访客',
        email,
        message,
        deliveryStatus:
          emailRes.status === 'delivered'
            ? 'delivered'
            : emailRes.status === 'pending_activation'
              ? 'pending_activation'
              : 'saved_only',
        channel: emailRes.ok ? emailRes.channel : 'kv',
      };
      await env.COMMUNITY_KV.put(kvKey, JSON.stringify(updatedRecord));
    } catch {}
  }

  if (emailRes.status === 'delivered') {
    return jsonNoStore(
      {
        ok: true,
        status: 'delivered',
        channel: emailRes.channel,
        savedToKv,
        message: '意见已发送至站长邮箱，感谢反馈！',
      },
      200
    );
  }

  if (emailRes.status === 'pending_activation') {
    return jsonNoStore(
      {
        ok: true,
        status: 'pending_activation',
        channel: emailRes.channel,
        savedToKv,
        message:
          '反馈已私密保存；站长点击 zoggieliu@gmail.com 中的 FormSubmit 激活链接后将自动实时投递至邮箱。',
      },
      200
    );
  }

  if (savedToKv) {
    return jsonNoStore(
      {
        ok: true,
        status: 'saved_only',
        channel: 'kv',
        savedToKv: true,
        message: '反馈已私密保存至站长队列（邮件网关暂缓），感谢反馈！',
      },
      200
    );
  }

  return jsonNoStore({ ok: false, error: '反馈投递网关暂时不可用，请稍后重试。' }, 502);
}

export const onRequestPost: PagesFunction<FeedbackEnv> = (context) =>
  handleFeedbackPost(context.request, context.env);
