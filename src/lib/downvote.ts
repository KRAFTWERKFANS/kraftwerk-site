/**
 * Shared "这篇不值 9 分" community downvote scoring algorithm & KV key helpers.
 *
 * Formula:
 *  - count <= 0: delta = 0
 *  - count > 0:  delta = -Math.min(2.5, Number((0.08 * Math.sqrt(count) + 0.02 * Math.log2(count + 1)).toFixed(2)))
 *  - adjustedScore = Math.max(6.0, Number((baseScore + delta).toFixed(2)))
 */

export const MAX_DOWNVOTE_DELTA = 2.5;
export const MIN_ADJUSTED_SCORE = 6.0;
export const DEFAULT_BASE_SCORE = 9.0;

export const DOWNVOTE_RECORD_PREFIX = 'pick-downvote:';
export const DOWNVOTE_VOTER_PREFIX = 'pick-downvote-voter:';
export const DOWNVOTE_VOTER_TTL_SECONDS = 90 * 24 * 60 * 60;

export const PICK_ID_RE = /^[a-zA-Z0-9._:-]{2,160}$/;

export interface DownvoteScoreResult {
  count: number;
  baseScore: number;
  adjustedScore: number;
  delta: number;
}

export interface DownvoteKvRecord {
  pickId: string;
  count: number;
  baseScore: number;
  firstDownvotedAt: string;
  lastDownvotedAt: string;
}

/**
 * Computes the negative score adjustment for a given downvote count.
 * Returns 0 for count <= 0, and caps magnitude at -2.5.
 */
export function computeDownvoteDelta(count: number): number {
  const safeCount = Number.isFinite(count) ? Math.floor(count) : 0;
  if (safeCount <= 0) return 0;
  const raw = Number((0.08 * Math.sqrt(safeCount) + 0.02 * Math.log2(safeCount + 1)).toFixed(2));
  const clamped = Math.min(MAX_DOWNVOTE_DELTA, raw);
  return clamped === 0 ? 0 : -clamped;
}

/**
 * Computes the community-adjusted score from an article's base score and downvote count.
 * Floors adjustedScore at 6.0.
 */
export function computeAdjustedScore(baseScore: number, count: number): DownvoteScoreResult {
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  const safeBase = Number.isFinite(baseScore) ? Number(baseScore.toFixed(2)) : DEFAULT_BASE_SCORE;
  const delta = computeDownvoteDelta(safeCount);
  const adjustedScore = Math.max(MIN_ADJUSTED_SCORE, Number((safeBase + delta).toFixed(2)));
  return {
    count: safeCount,
    baseScore: safeBase,
    adjustedScore,
    delta,
  };
}

export function normalizePickId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!PICK_ID_RE.test(trimmed)) return null;
  return trimmed;
}

export function normalizeBaseScore(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  if (raw <= 0 || raw > 10) return null;
  return Number(raw.toFixed(2));
}

export function buildDownvoteRecordKey(pickId: string): string {
  return `${DOWNVOTE_RECORD_PREFIX}${pickId}`;
}

export function buildDownvoteVoterKey(pickId: string, fingerprint: string): string {
  return `${DOWNVOTE_VOTER_PREFIX}${pickId}:${fingerprint}`;
}

export function parseDownvoteKvRecord(raw: string | null): DownvoteKvRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DownvoteKvRecord>;
    if (!parsed || typeof parsed !== 'object') return null;
    const pickId = normalizePickId(parsed.pickId);
    const baseScore = normalizeBaseScore(parsed.baseScore);
    const count =
      typeof parsed.count === 'number' && Number.isFinite(parsed.count)
        ? Math.max(0, Math.floor(parsed.count))
        : null;
    if (!pickId || baseScore === null || count === null) return null;
    return {
      pickId,
      count,
      baseScore,
      firstDownvotedAt:
        typeof parsed.firstDownvotedAt === 'string' ? parsed.firstDownvotedAt : '',
      lastDownvotedAt: typeof parsed.lastDownvotedAt === 'string' ? parsed.lastDownvotedAt : '',
    };
  } catch {
    return null;
  }
}

export function extractClientIp(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP')?.trim();
  if (cfIp) return cfIp;
  const xff = request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim();
  if (xff) return xff;
  const realIp = request.headers.get('X-Real-IP')?.trim();
  if (realIp) return realIp;
  return 'unknown-ip';
}

/**
 * Computes a privacy-preserving SHA-256 visitor fingerprint (32 hex chars)
 * from client IP + User-Agent + pickId for anti-spam vote deduplication.
 */
export async function computeVisitorFingerprint(request: Request, pickId: string): Promise<string> {
  const ip = extractClientIp(request);
  const ua = (request.headers.get('User-Agent') || 'unknown-ua').trim().slice(0, 300);
  const material = `${ip}\n${ua}\n${pickId}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 16; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}
