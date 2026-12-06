export const FEEDBACK_RECIPIENT = 'zoggieliu@gmail.com';
const MIN_MESSAGE_LEN = 5;
const MAX_MESSAGE_LEN = 4000;
const MAX_NAME_LEN = 80;
const MAX_EMAIL_LEN = 120;
const MAX_RAW_BODY_BYTES = 16 * 1024;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export interface FeedbackEnv {
  RESEND_API_KEY?: string;
  FEEDBACK_FROM_EMAIL?: string;
}

function jsonNoStore(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

export function isAllowedFeedbackOrigin(rawUrl: string | null): boolean {
  if (!rawUrl) return true;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'kraftwerk.site' ||
      host === 'www.kraftwerk.site' ||
      host.endsWith('.pages.dev') ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '[::1]'
    );
  } catch {
    return false;
  }
}

/**
 * Public visitor feedback handler (`POST /api/feedback`).
 * Never writes visitor messages to the public GitHub repository;
 * delivers strictly via email to zoggieliu@gmail.com using:
 *   1. Resend API when RESEND_API_KEY is configured in Pages env
 *   2. FormSubmit AJAX gateway fallback when RESEND_API_KEY is unset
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

  // Honeypot anti-spam trap: silently acknowledge without sending email
  const honeypot = typeof payload.website === 'string' ? payload.website.trim() : '';
  if (honeypot.length > 0) {
    return jsonNoStore({ ok: true, message: '意见已发送，感谢反馈。' }, 200);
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
  if (email.length > 0 && (email.length > MAX_EMAIL_LEN || !EMAIL_RE.test(email))) {
    return jsonNoStore({ ok: false, error: '联系邮箱格式不正确。' }, 400);
  }

  const submittedAt = new Date().toISOString();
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

  const resendKey = env.RESEND_API_KEY?.trim();
  if (resendKey) {
    const fromEmail = env.FEEDBACK_FROM_EMAIL?.trim() || 'onboarding@resend.dev';
    try {
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromEmail,
          to: [FEEDBACK_RECIPIENT],
          subject,
          text: emailBody,
          ...(email ? { reply_to: email } : {}),
        }),
      });
      if (!res.ok) {
        return jsonNoStore({ ok: false, error: '邮件服务发送失败，请稍后重试。' }, 502);
      }
      return jsonNoStore({ ok: true, channel: 'resend', message: '意见已发送，感谢反馈。' }, 200);
    } catch {
      return jsonNoStore({ ok: false, error: '邮件服务连接失败，请稍后重试。' }, 502);
    }
  }

  // Fallback channel: FormSubmit AJAX gateway directly targeting zoggieliu@gmail.com
  try {
    const res = await fetchImpl(`https://formsubmit.co/ajax/${FEEDBACK_RECIPIENT}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: 'https://kraftwerk.site',
        Referer: 'https://kraftwerk.site/feedback/',
      },
      body: JSON.stringify({
        name: name || '匿名访客',
        email: email || 'noreply@kraftwerk.site',
        message: emailBody,
        _subject: subject,
        _template: 'table',
        _captcha: 'false',
        ...(email ? { _replyto: email } : {}),
      }),
    });

    if (!res.ok) {
      return jsonNoStore({ ok: false, error: '反馈投递网关暂时不可用，请稍后重试。' }, 502);
    }

    const resData = (await res.json().catch(() => ({}))) as { success?: boolean | string };
    if (resData.success === false || resData.success === 'false') {
      return jsonNoStore({ ok: false, error: '反馈投递未能确认，请稍后重试。' }, 502);
    }

    return jsonNoStore({ ok: true, channel: 'formsubmit', message: '意见已发送，感谢反馈。' }, 200);
  } catch {
    return jsonNoStore({ ok: false, error: '反馈投递网关连接异常，请稍后重试。' }, 502);
  }
}

export const onRequestPost: PagesFunction<FeedbackEnv> = (context) =>
  handleFeedbackPost(context.request, context.env);
