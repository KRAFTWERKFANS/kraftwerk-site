import { verifyRequestAuth } from '../../src/lib/publish-core.ts';

export interface ApiGateEnv {
  PUBLISH_TOKEN?: string;
}

/**
 * Protects all /api/* endpoints in Cloudflare Pages production.
 * Allows POST/DELETE /api/auth to perform login/logout and POST /api/feedback
 * for public visitor feedback; all other GET/POST/etc. requests (including
 * GET /api/auth, POST /api/publish, POST /api/upload-image, GET /api/feedback)
 * must present a valid signed session cookie or Authorization: Bearer <PUBLISH_TOKEN>.
 * Every response enforces Cache-Control: no-store.
 */
export async function handleApiGate(
  request: Request,
  env: ApiGateEnv,
  next: () => Promise<Response>
): Promise<Response> {
  const url = new URL(request.url);
  const isLoginOrLogout =
    url.pathname === '/api/auth' && (request.method === 'POST' || request.method === 'DELETE');
  const isPublicFeedback =
    url.pathname === '/api/feedback' && request.method === 'POST';

  if (!isLoginOrLogout && !isPublicFeedback) {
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
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

export const onRequest: PagesFunction<ApiGateEnv> = (context) =>
  handleApiGate(context.request, context.env, () => context.next());
