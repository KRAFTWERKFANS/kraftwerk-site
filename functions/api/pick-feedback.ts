import {
  isAllowedCommunityOrigin,
  jsonNoStore,
  recordPickDownvote,
  type CommunityEnv,
} from '../../src/lib/community-core.ts';

const MAX_RAW_BODY_BYTES = 4 * 1024;
const ALLOWED_DOMAINS = new Set([
  'art-music',
  'film',
  'finance',
  'tech',
  'science',
  'psychology',
  'consciousness',
  'politics',
  'history',
]);

/**
 * Public one-click article quality feedback (`POST /api/pick-feedback`).
 * Records "这篇不值 9 分" downvotes privately in Cloudflare KV (`COMMUNITY_KV`)
 * under `pick-feedback:<id>` so `/studio` displays them and `workers/daily-curator/`
 * feeds them back into Gemini rubric calibration. Never touches public GitHub repos.
 */
export async function handlePickFeedbackPost(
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

  const id = typeof payload.id === 'string' ? payload.id.trim().slice(0, 120) : '';
  const url = typeof payload.url === 'string' ? payload.url.trim().slice(0, 500) : '';
  const title = typeof payload.title === 'string' ? payload.title.trim().slice(0, 220) : '';
  const rawDomain = typeof payload.domain === 'string' ? payload.domain.trim() : '';
  const sourceName =
    typeof payload.sourceName === 'string' ? payload.sourceName.trim().slice(0, 100) : '';

  if (!id || id.length < 2) {
    return jsonNoStore({ ok: false, error: '缺少文章标识 id。' }, 400);
  }
  if (!/^https?:\/\/[^\s]+$/i.test(url)) {
    return jsonNoStore({ ok: false, error: '无效的文章链接 url。' }, 400);
  }
  if (!title || title.length < 2) {
    return jsonNoStore({ ok: false, error: '缺少文章标题 title。' }, 400);
  }
  const normalizedDomain = rawDomain === 'emerging' || rawDomain === 'new-things' ? 'tech' : rawDomain;
  const domain = ALLOWED_DOMAINS.has(normalizedDomain) ? normalizedDomain : 'tech';

  const result = await recordPickDownvote(env.COMMUNITY_KV, {
    id,
    url,
    domain,
    title,
    sourceName,
  });

  return jsonNoStore(
    {
      ok: true,
      id: result.record.id,
      count: result.record.count,
      savedToKv: result.savedToKv,
      message: '已记录反馈，将回流用于校准后续评分标准。',
    },
    200
  );
}

export const onRequestPost: PagesFunction<CommunityEnv> = (context) =>
  handlePickFeedbackPost(context.request, context.env);
