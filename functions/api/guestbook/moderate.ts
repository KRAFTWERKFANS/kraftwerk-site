import {
  escapeHtml,
  htmlNoStore,
  moderateGuestbookNote,
  normalizeEmail,
  verifyModerationSignature,
  type CommunityEnv,
} from '../../../src/lib/community-core.ts';

function renderModerationPage(opts: {
  ok: boolean;
  title: string;
  subtitle: string;
  badge: string;
  details?: Array<{ label: string; value: string }>;
}): string {
  const detailsHtml = (opts.details || [])
    .map(
      (d) =>
        `<div class="row"><span class="label">${escapeHtml(d.label)}</span><span class="val">${escapeHtml(d.value)}</span></div>`
    )
    .join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>${escapeHtml(opts.title)} — 智站-Be wise up</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 1.5rem;
      background: linear-gradient(155deg, #F6EFE8 0%, #FBF7F2 60%, #F2EAE1 100%);
      color: #24211E;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", sans-serif;
    }
    .card {
      width: min(480px, 100%);
      background: rgba(255, 252, 248, 0.94);
      border: 1px solid #E6DDD3;
      border-radius: 20px;
      padding: 1.8rem 1.9rem;
      box-shadow: 0 14px 36px rgba(64, 48, 34, 0.08);
    }
    .badge {
      display: inline-block;
      padding: 0.22rem 0.65rem;
      border-radius: 999px;
      font-size: 0.76rem;
      font-weight: 600;
      background: ${opts.ok ? '#E6F2E8' : '#FBEAE8'};
      color: ${opts.ok ? '#2E5B36' : '#A5281E'};
      margin-bottom: 0.85rem;
    }
    h1 {
      margin: 0 0 0.45rem;
      font-size: 1.35rem;
      line-height: 1.35;
    }
    p.sub {
      margin: 0 0 1.25rem;
      color: #58524C;
      font-size: 0.92rem;
      line-height: 1.65;
    }
    .details {
      background: #FAF6F0;
      border: 1px solid #EBE2D8;
      border-radius: 12px;
      padding: 0.9rem 1rem;
      display: flex;
      flex-direction: column;
      gap: 0.55rem;
      margin-bottom: 1.35rem;
    }
    .row { display: flex; gap: 0.75rem; font-size: 0.88rem; line-height: 1.55; }
    .label { flex: 0 0 72px; color: #756E66; }
    .val { flex: 1; color: #24211E; word-break: break-word; }
    .actions { display: flex; gap: 0.75rem; flex-wrap: wrap; }
    a.btn {
      display: inline-flex;
      align-items: center;
      padding: 0.55rem 1.05rem;
      border-radius: 10px;
      text-decoration: none;
      font-size: 0.86rem;
      font-weight: 600;
      background: #426C46;
      color: #FFFFFF;
    }
    a.btn.secondary {
      background: #EFE8DF;
      color: #3A342E;
    }
  </style>
</head>
<body>
  <main class="card">
    <span class="badge">${escapeHtml(opts.badge)}</span>
    <h1>${escapeHtml(opts.title)}</h1>
    <p class="sub">${escapeHtml(opts.subtitle)}</p>
    ${detailsHtml ? `<div class="details">${detailsHtml}</div>` : ''}
    <div class="actions">
      <a class="btn" href="https://kraftwerk.site/#guestbook">查看留言墙</a>
      <a class="btn secondary" href="https://kraftwerk.site/">返回智站首页</a>
    </div>
  </main>
</body>
</html>`;
}

/**
 * One-click HMAC-SHA256 signed guestbook moderation endpoint (`GET /api/guestbook/moderate`).
 * Query parameters: `action=approve|reject`, `id=<noteId>`, `email=<email>`, `sig=<hmac>`.
 */
export async function handleGuestbookModerateGet(
  request: Request,
  env: CommunityEnv = {}
): Promise<Response> {
  if (request.method !== 'GET') {
    return htmlNoStore(
      renderModerationPage({
        ok: false,
        badge: '请求无效',
        title: '不支持的请求方式',
        subtitle: '请直接点击站长审核邮件中的链接完成操作。',
      }),
      405
    );
  }

  const url = new URL(request.url);
  const action = (url.searchParams.get('action') || '').trim().toLowerCase();
  const noteId = (url.searchParams.get('id') || '').trim();
  const rawEmail = (url.searchParams.get('email') || '').trim();
  const sig = (url.searchParams.get('sig') || '').trim();
  const normalizedEmail = normalizeEmail(rawEmail);

  const validSig = await verifyModerationSignature(
    env.PUBLISH_TOKEN,
    action,
    noteId,
    normalizedEmail,
    sig
  );

  if (!validSig) {
    return htmlNoStore(
      renderModerationPage({
        ok: false,
        badge: '签名校验失败 · HTTP 403',
        title: '审核链接无效或已被篡改',
        subtitle: '该操作需要站长邮件中的有效 HMAC-SHA256 签名令牌。未通过校验，未做任何修改。',
      }),
      403
    );
  }

  if (!env.COMMUNITY_KV) {
    return htmlNoStore(
      renderModerationPage({
        ok: false,
        badge: '存储未绑定',
        title: '暂时无法访问留言墙存储',
        subtitle: 'COMMUNITY_KV 未绑定到当前环境，请检查 wrangler.toml 配置。',
      }),
      503
    );
  }

  const result = await moderateGuestbookNote(env.COMMUNITY_KV, {
    action: action as 'approve' | 'reject',
    noteId,
    expectedEmail: normalizedEmail,
  });

  if (!result.ok) {
    return htmlNoStore(
      renderModerationPage({
        ok: false,
        badge: `处理失败 · HTTP ${result.status}`,
        title: '未能完成审核操作',
        subtitle: result.error,
      }),
      result.status
    );
  }

  const hasEmail = Boolean(normalizeEmail(result.note.email || ''));
  const displayEmail = hasEmail ? result.note.email : '（未留邮箱）';

  if (result.action === 'approve') {
    return htmlNoStore(
      renderModerationPage({
        ok: true,
        badge: result.alreadyProcessed ? '此前已批准' : '批准成功 · 已上线',
        title: '已批准并发布至留言墙',
        subtitle: hasEmail
          ? '该访客邮箱已加入白名单，其便签现已实时展示在 kraftwerk.site 留言墙上；今后该邮箱可直接留言。'
          : '该免邮箱便签已批准，现已实时展示在 kraftwerk.site 留言墙上。',
        details: [
          { label: '访客昵称', value: result.note.nickname },
          { label: '访客邮箱', value: displayEmail },
          { label: '便签内容', value: result.note.content },
        ],
      }),
      200
    );
  }

  return htmlNoStore(
    renderModerationPage({
      ok: true,
      badge: result.alreadyProcessed ? '此前已拒绝' : '已拒绝并移除',
      title: '已拒绝该待审留言',
      subtitle: '该待审便签已从队列移除，不会在公开留言墙展示。',
      details: [
        { label: '访客昵称', value: result.note.nickname },
        { label: '访客邮箱', value: displayEmail },
        { label: '便签内容', value: result.note.content },
      ],
    }),
    200
  );
}

export const onRequestGet: PagesFunction<CommunityEnv> = (context) =>
  handleGuestbookModerateGet(context.request, context.env);
