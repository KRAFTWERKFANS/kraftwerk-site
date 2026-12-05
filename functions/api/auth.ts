import {
  buildSessionSetCookie,
  constantTimeEqual,
  createSessionToken,
  SESSION_TTL_SECONDS,
  verifyRequestAuth,
} from '../../src/lib/publish-core.ts';

export interface AuthEnv {
  PUBLISH_TOKEN?: string;
}

function jsonNoStore(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      ...extraHeaders,
    },
  });
}

export async function handleAuthGet(request: Request, env: AuthEnv): Promise<Response> {
  const check = await verifyRequestAuth(request, undefined, env.PUBLISH_TOKEN);
  if (!check.authorized) {
    return jsonNoStore({ ok: false, authenticated: false }, 401);
  }
  return jsonNoStore({ ok: true, authenticated: true, method: check.method }, 200);
}

export async function handleAuthPost(request: Request, env: AuthEnv): Promise<Response> {
  const expected = env.PUBLISH_TOKEN?.trim();
  if (!expected || expected.length < 8) {
    return jsonNoStore({ ok: false, error: 'PUBLISH_TOKEN is not configured.' }, 500);
  }

  let candidate = '';
  const authHeader = request.headers.get('Authorization');
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    candidate = authHeader.replace(/^Bearer\s+/i, '').trim();
  } else {
    const body = (await request.json().catch(() => ({}))) as { token?: string };
    candidate = typeof body?.token === 'string' ? body.token.trim() : '';
  }

  if (!candidate || !constantTimeEqual(candidate, expected)) {
    return jsonNoStore({ ok: false, error: 'Invalid passphrase.' }, 401);
  }

  const sessionToken = await createSessionToken(expected);
  const isHttps = new URL(request.url).protocol === 'https:';
  const cookie = buildSessionSetCookie(sessionToken, SESSION_TTL_SECONDS, isHttps);

  return jsonNoStore(
    { ok: true, authenticated: true, expiresInSeconds: SESSION_TTL_SECONDS },
    200,
    { 'Set-Cookie': cookie }
  );
}

export async function handleAuthDelete(request: Request): Promise<Response> {
  const isHttps = new URL(request.url).protocol === 'https:';
  const expiredCookie = buildSessionSetCookie('', 0, isHttps);
  return jsonNoStore({ ok: true, authenticated: false }, 200, { 'Set-Cookie': expiredCookie });
}

export const onRequestGet: PagesFunction<AuthEnv> = (context) =>
  handleAuthGet(context.request, context.env);

export const onRequestPost: PagesFunction<AuthEnv> = (context) =>
  handleAuthPost(context.request, context.env);

export const onRequestDelete: PagesFunction<AuthEnv> = (context) =>
  handleAuthDelete(context.request);
