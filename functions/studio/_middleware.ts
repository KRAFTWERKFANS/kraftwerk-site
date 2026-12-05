import { verifyRequestAuth } from '../../src/lib/publish-core.ts';

export interface StudioGateEnv {
  PUBLISH_TOKEN?: string;
}

export function renderMinimalUnlockPage(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Restricted</title>
  <style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: #F8F8F8;
      color: #1F1F1F;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    @media (prefers-color-scheme: dark) {
      body { background: #141413; color: #EBEAE4; }
      input { background: #1B1B19; color: #EBEAE4; border-color: #2C2C29; }
      button { background: #5F9B65; color: #141413; }
    }
    form {
      width: min(320px, 88vw);
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
    }
    input {
      width: 100%;
      padding: 0.65rem 0.8rem;
      border: 1px solid #E6E6E6;
      background: #FFFFFF;
      color: #1F1F1F;
      font: inherit;
      font-size: 0.9rem;
    }
    input:focus { outline: 2px solid #426C46; outline-offset: 1px; }
    button {
      padding: 0.6rem 0.9rem;
      border: 0;
      background: #426C46;
      color: #FFFFFF;
      font: inherit;
      font-size: 0.82rem;
      letter-spacing: 0.06em;
      cursor: pointer;
    }
    #err { min-height: 1.2em; font-size: 0.78rem; color: #B01A12; margin: 0; }
  </style>
</head>
<body>
  <form id="unlock-form" autocomplete="off">
    <input id="pass" type="password" required autofocus placeholder="Passphrase" aria-label="Passphrase" />
    <button type="submit">UNLOCK</button>
    <p id="err" role="alert"></p>
  </form>
  <script>
    (function () {
      var form = document.getElementById('unlock-form');
      var pass = document.getElementById('pass');
      var err = document.getElementById('err');
      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        err.textContent = '';
        try {
          var res = await fetch('/api/auth', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: pass.value.trim() })
          });
          if (res.ok) {
            window.location.reload();
          } else {
            err.textContent = 'Access denied.';
            pass.value = '';
            pass.focus();
          }
        } catch (ex) {
          err.textContent = 'Network error.';
        }
      });
    })();
  </script>
</body>
</html>`;
}

export async function handleStudioGate(
  request: Request,
  env: StudioGateEnv,
  next: () => Promise<Response>
): Promise<Response> {
  const auth = await verifyRequestAuth(request, undefined, env.PUBLISH_TOKEN);
  if (!auth.authorized) {
    return new Response(renderMinimalUnlockPage(), {
      status: 401,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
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

export const onRequest: PagesFunction<StudioGateEnv> = (context) =>
  handleStudioGate(context.request, context.env, () => context.next());
