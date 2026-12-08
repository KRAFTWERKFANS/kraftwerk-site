import {
  isAllowedCommunityOrigin,
  jsonNoStore,
  type CommunityEnv,
} from '../../../src/lib/community-core.ts';
import {
  buildDownvoteRecordKey,
  buildDownvoteVoterKey,
  computeAdjustedScore,
  computeVisitorFingerprint,
  DOWNVOTE_RECORD_PREFIX,
  DOWNVOTE_VOTER_TTL_SECONDS,
  normalizeBaseScore,
  normalizePickId,
  parseDownvoteKvRecord,
  type DownvoteKvRecord,
  type DownvoteScoreResult,
} from '../../../src/lib/downvote.ts';

const MAX_RAW_BODY_BYTES = 4 * 1024;
const MAX_IDS_FILTER = 200;
const MAX_LIST_KEYS = 500;

/**
 * Public "这篇不值 9 分" community downvote read endpoint:
 *  - GET /api/picks/downvote (and alias /api/picks/downvotes)
 *  - Optional `?ids=id1,id2` (or repeated `?ids=id1&ids=id2`) filter.
 *  - Returns `{ ok: true, kvBound, items: { [pickId]: { count, baseScore, adjustedScore, delta } } }`.
 */
export async function handlePicksDownvoteGet(
  request: Request,
  env: CommunityEnv = {}
): Promise<Response> {
  if (request.method !== 'GET') {
    return jsonNoStore({ ok: false, error: 'METHOD_NOT_ALLOWED' }, 405);
  }

  const kv = env.COMMUNITY_KV;
  if (!kv) {
    return jsonNoStore({ ok: true, kvBound: false, items: {} }, 200);
  }

  const url = new URL(request.url);
  const hasIdsParam = url.searchParams.has('ids');
  const items: Record<string, DownvoteScoreResult> = {};

  if (hasIdsParam) {
    const rawValues = url.searchParams.getAll('ids');
    const uniqueIds: string[] = [];
    const seen = new Set<string>();
    for (const raw of rawValues) {
      for (const piece of raw.split(',')) {
        const id = normalizePickId(piece);
        if (id && !seen.has(id)) {
          seen.add(id);
          uniqueIds.push(id);
          if (uniqueIds.length >= MAX_IDS_FILTER) break;
        }
      }
      if (uniqueIds.length >= MAX_IDS_FILTER) break;
    }

    const raws = await Promise.all(
      uniqueIds.map((id) => kv.get(buildDownvoteRecordKey(id)).catch(() => null))
    );
    for (const raw of raws) {
      const rec = parseDownvoteKvRecord(raw);
      if (!rec) continue;
      items[rec.pickId] = computeAdjustedScore(rec.baseScore, rec.count);
    }

    return jsonNoStore({ ok: true, kvBound: true, items }, 200);
  }

  // Unfiltered: list all aggregate pick-downvote:* keys (paginated up to MAX_LIST_KEYS)
  const keyNames: string[] = [];
  let cursor: string | undefined;
  while (keyNames.length < MAX_LIST_KEYS) {
    const remaining = MAX_LIST_KEYS - keyNames.length;
    const listed = await kv.list({
      prefix: DOWNVOTE_RECORD_PREFIX,
      limit: Math.min(1000, remaining),
      ...(cursor ? { cursor } : {}),
    });
    for (const entry of listed.keys) {
      keyNames.push(entry.name);
      if (keyNames.length >= MAX_LIST_KEYS) break;
    }
    if (listed.list_complete !== false || !listed.cursor) break;
    cursor = listed.cursor;
  }

  const raws = await Promise.all(keyNames.map((name) => kv.get(name).catch(() => null)));
  for (const raw of raws) {
    const rec = parseDownvoteKvRecord(raw);
    if (!rec) continue;
    items[rec.pickId] = computeAdjustedScore(rec.baseScore, rec.count);
  }

  return jsonNoStore({ ok: true, kvBound: true, items }, 200);
}

/**
 * Public "这篇不值 9 分" community downvote vote endpoint:
 *  - POST /api/picks/downvote (and alias /api/picks/downvotes)
 *  - Body: `{ pickId: string, baseScore: number }`
 *  - Validates parameters, requires `COMMUNITY_KV` binding (503 `KV_UNBOUND` if missing),
 *    deduplicates per visitor fingerprint (IP + UA hash), increments & persists count,
 *    and returns `{ ok: true, pickId, count, baseScore, adjustedScore, delta, alreadyVoted }`.
 */
export async function handlePicksDownvotePost(
  request: Request,
  env: CommunityEnv = {}
): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonNoStore({ ok: false, error: 'METHOD_NOT_ALLOWED' }, 405);
  }

  const originHeader = request.headers.get('Origin');
  const refererHeader = request.headers.get('Referer');
  if (originHeader && !isAllowedCommunityOrigin(originHeader)) {
    return jsonNoStore({ ok: false, error: 'FORBIDDEN_ORIGIN', message: '请求来源不被允许。' }, 403);
  }
  if (!originHeader && refererHeader && !isAllowedCommunityOrigin(refererHeader)) {
    return jsonNoStore({ ok: false, error: 'FORBIDDEN_ORIGIN', message: '请求来源不被允许。' }, 403);
  }

  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    return jsonNoStore({ ok: false, error: 'INVALID_BODY', message: '无法读取请求内容。' }, 400);
  }

  if (new TextEncoder().encode(rawText).byteLength > MAX_RAW_BODY_BYTES) {
    return jsonNoStore({ ok: false, error: 'PAYLOAD_TOO_LARGE', message: '提交内容过大。' }, 413);
  }

  let payload: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonNoStore({ ok: false, error: 'INVALID_JSON', message: '请求格式无效。' }, 400);
    }
    payload = parsed as Record<string, unknown>;
  } catch {
    return jsonNoStore({ ok: false, error: 'INVALID_JSON', message: 'JSON 解析失败。' }, 400);
  }

  const pickId = normalizePickId(payload.pickId);
  if (!pickId) {
    return jsonNoStore(
      { ok: false, error: 'INVALID_PICK_ID', message: '缺少或无效的文章标识 pickId。' },
      400
    );
  }

  const baseScore = normalizeBaseScore(payload.baseScore);
  if (baseScore === null) {
    return jsonNoStore(
      { ok: false, error: 'INVALID_BASE_SCORE', message: '缺少或无效的基准分 baseScore（需为 0~10 数值）。' },
      400
    );
  }

  const kv = env.COMMUNITY_KV;
  if (!kv) {
    return jsonNoStore(
      {
        ok: false,
        error: 'KV_UNBOUND',
        kvBound: false,
        message: 'COMMUNITY_KV 未绑定，暂无法保存降分反馈。',
      },
      503
    );
  }

  const fingerprint = await computeVisitorFingerprint(request, pickId);
  const recordKey = buildDownvoteRecordKey(pickId);
  const voterKey = buildDownvoteVoterKey(pickId, fingerprint);

  const [existingVoter, rawRecord] = await Promise.all([
    kv.get(voterKey),
    kv.get(recordKey),
  ]);
  const existingRecord = parseDownvoteKvRecord(rawRecord);

  if (existingVoter !== null) {
    const effectiveCount = existingRecord ? existingRecord.count : 1;
    const effectiveBase = existingRecord ? existingRecord.baseScore : baseScore;
    const computed = computeAdjustedScore(effectiveBase, effectiveCount);
    return jsonNoStore(
      {
        ok: true,
        pickId,
        count: computed.count,
        baseScore: computed.baseScore,
        adjustedScore: computed.adjustedScore,
        delta: computed.delta,
        alreadyVoted: true,
      },
      200
    );
  }

  const nowIso = new Date().toISOString();
  const nextCount = (existingRecord?.count ?? 0) + 1;
  const nextRecord: DownvoteKvRecord = {
    pickId,
    count: nextCount,
    baseScore,
    firstDownvotedAt: existingRecord?.firstDownvotedAt || nowIso,
    lastDownvotedAt: nowIso,
  };

  await Promise.all([
    kv.put(recordKey, JSON.stringify(nextRecord)),
    kv.put(voterKey, nowIso, { expirationTtl: DOWNVOTE_VOTER_TTL_SECONDS }),
  ]);

  const computed = computeAdjustedScore(baseScore, nextCount);
  return jsonNoStore(
    {
      ok: true,
      pickId,
      count: computed.count,
      baseScore: computed.baseScore,
      adjustedScore: computed.adjustedScore,
      delta: computed.delta,
      alreadyVoted: false,
    },
    200
  );
}

export const onRequestGet: PagesFunction<CommunityEnv> = (context) =>
  handlePicksDownvoteGet(context.request, context.env);

export const onRequestPost: PagesFunction<CommunityEnv> = (context) =>
  handlePicksDownvotePost(context.request, context.env);
