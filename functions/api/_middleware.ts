import { verifyRequestAuth } from '../../src/lib/publish-core.ts';

export interface ApiGateEnv {
  PUBLISH_TOKEN?: string;
}

/**
 * Protects all /api/* endpoints in Cloudflare Pages production.
 * Publicly allowed ONLY:
 *  - GET /api/daily-manifest (public same-origin R2 daily manifest proxy; preserves public cache header on 200)
 *  - POST / DELETE /api/auth (studio login/logout)
 *  - POST /api/feedback (public visitor feedback)
 *  - POST /api/pick-feedback (legacy pick quality feedback)
 *  - GET / POST /api/picks/downvote & /api/picks/downvotes (public community downvote score API)
 *  - GET /api/guestbook/notes (public approved guestbook notes — zero emails)
 *  - POST /api/guestbook/register (visitor email registration + pending note submission)
 *  - POST /api/guestbook/notes (single-step visitor posting: approved email publishes immediately; email-less or unverified email enters rate-limited pending moderation queue)
 *  - GET /api/guestbook/moderate (HMAC-SHA256 signed one-click email moderation link)
 *  - POST /api/telegram/webhook (Telegram Bot webhook — gated internally by constant-time
 *    X-Telegram-Bot-Api-Secret-Token header + TELEGRAM_ALLOWED_USER_ID whitelist)
 *  - GET / POST /api/wechat/webhook (WeChat Official Account / WeCom webhook — gated internally
 *    by constant-time SHA-1 WECHAT_TOKEN signature verification + WECHAT_ALLOWED_OPENIDS whitelist)
 *
 * All other endpoints (GET /api/auth, GET /api/feedback, POST /api/publish,
 * POST /api/upload-image, POST /api/research-draft, GET/POST /api/studio/moderation,
 * GET /api/telegram/webhook, etc.) require a valid signed session cookie or
 * Authorization: Bearer <PUBLISH_TOKEN>, else HTTP 401 no-store.
 */
export async function handleApiGate(
  request: Request,
  env: ApiGateEnv,
  next: () => Promise<Response>
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  const isPublicAllowed =
    (path === '/api/daily-manifest' && method === 'GET') ||
    (path === '/api/auth' && (method === 'POST' || method === 'DELETE')) ||
    (path === '/api/feedback' && method === 'POST') ||
    (path === '/api/pick-feedback' && method === 'POST') ||
    ((path === '/api/picks/downvote' || path === '/api/picks/downvotes') &&
      (method === 'GET' || method === 'POST')) ||
    (path === '/api/guestbook/notes' && (method === 'GET' || method === 'POST')) ||
    (path === '/api/guestbook/register' && method === 'POST') ||
    (path === '/api/guestbook/moderate' && method === 'GET') ||
    (path === '/api/telegram/webhook' && method === 'POST') ||
    (path === '/api/wechat/webhook' && (method === 'GET' || method === 'POST'));

  if (!isPublicAllowed) {
    const auth = await verifyRequestAuth(request, undefined, env.PUBLISH_TOKEN);
    if (!auth.authorized) {
      return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), {
        status: 401,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Robots-Tag': 'noindex, nofollow',
        },
      });
    }
  }

  const upstream = await next();
  const headers = new Headers(upstream.headers);
  const preservePublicCache =
    path === '/api/daily-manifest' && method === 'GET' && headers.has('Cache-Control');
  if (!preservePublicCache) {
    headers.set('Cache-Control', 'no-store');
  }
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

export const onRequest: PagesFunction<ApiGateEnv> = (context) =>
  handleApiGate(context.request, context.env, () => context.next());
