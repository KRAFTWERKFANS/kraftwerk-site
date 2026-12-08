/**
 * Shared client-side downvote score algorithm & state helpers.
 *
 * Strictly synchronized with backend `functions/api/picks/downvote.ts`:
 * - Monotonic sublinear score decay driven by click count
 * - Max reduction capped at -2.50, floor clamped at 6.00
 * - Zero dependencies so both Astro SSR/client bundles and Node unit tests can import directly
 */

export interface DownvoteScoreResult {
  count: number;
  baseScore: number;
  adjustedScore: number;
  delta: number;
}

export interface DownvoteApiItem {
  count: number;
  baseScore?: number;
  adjustedScore?: number;
  delta?: number;
}

export function computeDownvotedScore(baseScore: number, count: number): DownvoteScoreResult {
  const safeCount = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
  const safeBase = Number.isFinite(baseScore) ? baseScore : 9.0;
  if (safeCount === 0) {
    return {
      count: 0,
      baseScore: safeBase,
      adjustedScore: Number(safeBase.toFixed(2)),
      delta: 0,
    };
  }
  const delta = -Math.min(
    2.5,
    Number((0.08 * Math.sqrt(safeCount) + 0.02 * Math.log2(safeCount + 1)).toFixed(2))
  );
  const adjustedScore = Number(Math.max(6.0, safeBase + delta).toFixed(2));
  return {
    count: safeCount,
    baseScore: safeBase,
    adjustedScore,
    delta,
  };
}

export function formatDownvoteButtonLabel(count: number, voted: boolean): string {
  const safeCount = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
  if (voted) {
    return safeCount > 0 ? `已踩 · ${safeCount}` : '已踩';
  }
  return safeCount > 0 ? `这篇不值 9 分 (${safeCount})` : '这篇不值 9 分';
}

export function formatDownvoteDeltaLabel(baseScore: number, delta: number): string {
  if (!(delta < 0)) return '';
  return `原 ${baseScore.toFixed(2)} · ${delta.toFixed(2)}`;
}

export function normalizeDownvoteItemsPayload(
  payload: unknown
): Record<string, DownvoteApiItem> {
  const out: Record<string, DownvoteApiItem> = {};
  if (!payload || typeof payload !== 'object') return out;
  const rawItems = (payload as { items?: unknown }).items;
  if (!rawItems || typeof rawItems !== 'object') return out;

  if (Array.isArray(rawItems)) {
    for (const entry of rawItems) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const id = typeof rec.pickId === 'string' ? rec.pickId : typeof rec.id === 'string' ? rec.id : '';
      if (!id) continue;
      const count = Math.max(0, Math.floor(Number(rec.count || 0)));
      out[id] = {
        count,
        baseScore: Number.isFinite(Number(rec.baseScore)) ? Number(rec.baseScore) : undefined,
        adjustedScore: Number.isFinite(Number(rec.adjustedScore)) ? Number(rec.adjustedScore) : undefined,
        delta: Number.isFinite(Number(rec.delta)) ? Number(rec.delta) : undefined,
      };
    }
    return out;
  }

  for (const [id, val] of Object.entries(rawItems as Record<string, unknown>)) {
    if (!id || !val || typeof val !== 'object') continue;
    const rec = val as Record<string, unknown>;
    const count = Math.max(0, Math.floor(Number(rec.count || 0)));
    out[id] = {
      count,
      baseScore: Number.isFinite(Number(rec.baseScore)) ? Number(rec.baseScore) : undefined,
      adjustedScore: Number.isFinite(Number(rec.adjustedScore)) ? Number(rec.adjustedScore) : undefined,
      delta: Number.isFinite(Number(rec.delta)) ? Number(rec.delta) : undefined,
    };
  }
  return out;
}
