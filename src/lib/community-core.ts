/**
 * Shared Cloudflare KV community storage, HMAC moderation signing,
 * and owner email notification relay for kraftwerk.site.
 *
 * Security invariants:
 * - Visitor emails, feedback messages, and pending guestbook entries are stored
 *   strictly in private Cloudflare KV (`COMMUNITY_KV`), NEVER in public GitHub repos.
 * - Public `GET /api/guestbook/notes` strips all email addresses and returns only
 *   approved display fields (`id`, `nickname`, `content`, `color`, `createdAt`).
 * - One-click email moderation links are authenticated with HMAC-SHA256 derived
 *   from `PUBLISH_TOKEN` and verified in constant time.
 */

import { constantTimeEqual } from './publish-core.ts';
import type { ScoreBreakdown, ScoreEvidenceMap } from './rubric-core.ts';

export const FEEDBACK_RECIPIENT = 'zoggieliu@gmail.com';
export const SITE_ORIGIN = 'https://kraftwerk.site';
export const NOTE_COLORS = ['pink', 'blue', 'yellow', 'mint', 'lavender'] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export interface KVListResult {
  keys: Array<{ name: string; expiration?: number; metadata?: unknown }>;
  list_complete?: boolean;
  cursor?: string;
}

export interface KVNamespaceLike {
  get(key: string): Promise<string | null>;
  put(
    key: string,
    value: string,
    options?: { expirationTtl?: number; metadata?: unknown }
  ): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<KVListResult>;
}

export interface CommunityEnv {
  COMMUNITY_KV?: KVNamespaceLike;
  PUBLISH_TOKEN?: string;
  RESEND_API_KEY?: string;
  FEEDBACK_FROM_EMAIL?: string;
  GITHUB_TOKEN?: string;
  GITHUB_REPO?: string;
  GITHUB_BRANCH?: string;
  PUBLISH_MODE?: 'direct' | 'pr';
  PAGES_DEPLOY_HOOK_URL?: string;
}

export interface FeedbackRecord {
  id: string;
  submittedAt: string;
  name: string;
  email: string;
  message: string;
  deliveryStatus: 'delivered' | 'pending_activation' | 'saved_only';
  channel: string;
}

export interface PickFeedbackRecord {
  id: string;
  url: string;
  domain: string;
  title: string;
  sourceName: string;
  count: number;
  firstDownvotedAt: string;
  lastDownvotedAt: string;
}

export interface CuratorTelemetrySnapshot {
  lastRunAt: string;
  trigger?: string;
  ok: boolean;
  committed: boolean;
  reason: string;
  selectedPicksCount: number;
  addedCount?: number;
  replacedCount?: number;
  queuedForReviewCount?: number;
  scannedSources: number;
  evaluatedCandidates: number;
  subrequestsUsed: number;
  shardIndex?: number;
  shardCount?: number;
  editionDate: string;
  error: string | null;
  alertSent?: boolean;
  alertAt?: string | null;
}

export type CurationReviewSource =
  | 'daily-curator'
  | 'research-draft'
  | 'telegram-research'
  | 'wechat-research';

export type CurationReviewTarget = 'picks' | 'research-draft';

export interface PendingCurationReviewRecord {
  id: string;
  kvKey: string;
  source: CurationReviewSource;
  target: CurationReviewTarget;
  kind: 'article' | 'video';
  title: string;
  url: string;
  author: string;
  sourceName: string;
  sourceDomain: string;
  tier: 'mainstream' | 'indie';
  domain: string;
  publishedAt: string;
  score: number;
  breakdown: ScoreBreakdown;
  quotes: ScoreEvidenceMap;
  capReasons?: string[];
  curatorNote: string;
  excerpt: string;
  satireScene?: string;
  readingMinutes?: number;
  contentCharCount?: number;
  researchQuery?: string;
  providerUsed?: string;
  createdAt: string;
  status: 'pending' | 'approved' | 'rejected';
}

export interface GuestbookUserRecord {
  email: string;
  nickname: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  updatedAt: string;
}

export interface GuestbookNoteRecord {
  id: string;
  email: string;
  nickname: string;
  content: string;
  color: NoteColor;
  createdAt: string;
  status: 'pending' | 'approved' | 'rejected';
  moderatedAt?: string;
}

export interface PublicGuestbookNote {
  id: string;
  nickname: string;
  content: string;
  color: NoteColor;
  createdAt: string;
}

export interface OwnerEmailResult {
  ok: boolean;
  status: 'delivered' | 'pending_activation' | 'failed';
  channel: 'resend' | 'formsubmit';
  detail?: string;
}

export function jsonNoStore(
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      ...(extraHeaders || {}),
    },
  });
}

export function htmlNoStore(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

export function isAllowedCommunityOrigin(rawUrl: string | null): boolean {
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

export function normalizeEmail(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

export function isValidEmail(raw: string): boolean {
  const clean = normalizeEmail(raw);
  return clean.length > 0 && clean.length <= 120 && EMAIL_RE.test(clean);
}

export function sanitizeNoteColor(raw: unknown): NoteColor {
  if (typeof raw === 'string' && (NOTE_COLORS as readonly string[]).includes(raw)) {
    return raw as NoteColor;
  }
  return 'yellow';
}

export function createShortUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function escapeHtml(input: string): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function signHmac(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return toBase64Url(new Uint8Array(sig));
}

export async function createModerationSignature(
  secret: string,
  action: 'approve' | 'reject',
  noteId: string,
  normalizedEmail = ''
): Promise<string> {
  const cleanSecret = secret.trim();
  if (cleanSecret.length < 8) {
    throw new Error('PUBLISH_TOKEN is not configured.');
  }
  const cleanEmail = normalizeEmail(normalizedEmail);
  return signHmac(cleanSecret, `kw-gb-mod:${action}:${noteId.trim()}:${cleanEmail}`);
}

export async function verifyModerationSignature(
  secret: string | undefined,
  action: string,
  noteId: string,
  normalizedEmail: string,
  providedSig: string
): Promise<boolean> {
  if (action !== 'approve' && action !== 'reject') return false;
  if (!secret || secret.trim().length < 8) return false;
  const cleanNoteId = String(noteId || '').trim();
  const cleanSig = String(providedSig || '').trim();
  if (!cleanNoteId || !cleanSig) return false;
  const cleanEmail = normalizeEmail(normalizedEmail || '');
  const expected = await createModerationSignature(secret, action, cleanNoteId, cleanEmail);
  return constantTimeEqual(cleanSig, expected);
}

export async function buildGuestbookModerationLinks(
  secret: string | undefined,
  noteId: string,
  normalizedEmail = ''
): Promise<{ approveUrl: string; rejectUrl: string }> {
  const fallback = `${SITE_ORIGIN}/studio`;
  const cleanSecret = secret?.trim();
  if (!cleanSecret || cleanSecret.length < 8) {
    return { approveUrl: fallback, rejectUrl: fallback };
  }
  const cleanEmail = normalizeEmail(normalizedEmail);
  const approveSig = await createModerationSignature(cleanSecret, 'approve', noteId, cleanEmail);
  const rejectSig = await createModerationSignature(cleanSecret, 'reject', noteId, cleanEmail);
  const base = `${SITE_ORIGIN}/api/guestbook/moderate`;
  const emailParam = cleanEmail ? `&email=${encodeURIComponent(cleanEmail)}` : '';
  return {
    approveUrl: `${base}?action=approve&id=${encodeURIComponent(noteId)}${emailParam}&sig=${encodeURIComponent(approveSig)}`,
    rejectUrl: `${base}?action=reject&id=${encodeURIComponent(noteId)}${emailParam}&sig=${encodeURIComponent(rejectSig)}`,
  };
}

export const GUESTBOOK_RATE_LIMIT_PREFIX = 'gb:rl:';
export const GUESTBOOK_RATE_LIMIT_WINDOW_SECONDS = 10 * 60;
export const GUESTBOOK_RATE_LIMIT_MAX_REQUESTS = 3;

export function extractRequestClientIp(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP')?.trim();
  if (cfIp) return cfIp;
  const xff = request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim();
  if (xff) return xff;
  const realIp = request.headers.get('X-Real-IP')?.trim();
  if (realIp) return realIp;
  return 'unknown-ip';
}

async function sha256ShortHex(material: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < 16; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function parseRateLimitTimestamps(raw: string | null, cutoffMs: number, maxAllowedMs: number): number[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { timestamps?: unknown };
    if (!parsed || !Array.isArray(parsed.timestamps)) return [];
    return parsed.timestamps
      .filter((t): t is number => typeof t === 'number' && Number.isFinite(t) && t > cutoffMs && t <= maxAllowedMs)
      .sort((a, b) => a - b);
  } catch {
    return [];
  }
}

export type GuestbookRateLimitResult =
  | { allowed: true; remaining: number }
  | { allowed: false; retryAfterSeconds: number; scope: 'ip' | 'email' };

/**
 * Sliding-window anti-spam rate limiter for pending guestbook submissions backed by `COMMUNITY_KV`.
 * Enforces `maxRequests` within `windowSeconds` per client IP (and per unverified email if provided).
 */
export async function checkAndConsumeGuestbookRateLimit(
  kv: KVNamespaceLike,
  opts: {
    request: Request;
    normalizedEmail?: string;
    nowMs?: number;
    maxRequests?: number;
    windowSeconds?: number;
  }
): Promise<GuestbookRateLimitResult> {
  const nowMs = typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const maxRequests = Math.max(1, Math.floor(opts.maxRequests ?? GUESTBOOK_RATE_LIMIT_MAX_REQUESTS));
  const windowSeconds = Math.max(60, Math.floor(opts.windowSeconds ?? GUESTBOOK_RATE_LIMIT_WINDOW_SECONDS));
  const windowMs = windowSeconds * 1000;
  const cutoffMs = nowMs - windowMs;
  const maxAllowedMs = nowMs + 60_000;

  const clientIp = extractRequestClientIp(opts.request);
  const ipHash = await sha256ShortHex(`gb-ip:${clientIp}`);
  const buckets: Array<{ scope: 'ip' | 'email'; key: string }> = [
    { scope: 'ip', key: `${GUESTBOOK_RATE_LIMIT_PREFIX}ip:${ipHash}` },
  ];

  const cleanEmail = normalizeEmail(opts.normalizedEmail || '');
  if (cleanEmail) {
    const emailHash = await sha256ShortHex(`gb-email:${cleanEmail}`);
    buckets.push({ scope: 'email', key: `${GUESTBOOK_RATE_LIMIT_PREFIX}email:${emailHash}` });
  }

  const rawValues = await Promise.all(buckets.map((b) => kv.get(b.key).catch(() => null)));
  const activeLists = rawValues.map((raw) => parseRateLimitTimestamps(raw, cutoffMs, maxAllowedMs));

  for (let i = 0; i < buckets.length; i += 1) {
    const active = activeLists[i];
    if (active.length >= maxRequests) {
      const oldest = active[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
      return {
        allowed: false,
        retryAfterSeconds,
        scope: buckets[i].scope,
      };
    }
  }

  let minRemaining = maxRequests;
  await Promise.all(
    buckets.map((b, i) => {
      const nextTimestamps = [...activeLists[i], nowMs].slice(-maxRequests);
      minRemaining = Math.min(minRemaining, Math.max(0, maxRequests - nextTimestamps.length));
      return kv.put(b.key, JSON.stringify({ timestamps: nextTimestamps }), {
        expirationTtl: windowSeconds,
      });
    })
  );

  return { allowed: true, remaining: minRemaining };
}

export async function sendOwnerNotificationEmail(options: {
  subject: string;
  text: string;
  name?: string;
  replyTo?: string;
  refererPath?: string;
  env: CommunityEnv;
  fetchImpl?: typeof fetch;
}): Promise<OwnerEmailResult> {
  const { subject, text, name, replyTo, refererPath = '/feedback/', env, fetchImpl = fetch } = options;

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
          text,
          ...(replyTo ? { reply_to: replyTo } : {}),
        }),
      });
      if (res.ok) {
        return { ok: true, status: 'delivered', channel: 'resend' };
      }
      const errText = await res.text().catch(() => '');
      return {
        ok: false,
        status: 'failed',
        channel: 'resend',
        detail: `Resend HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ''}`,
      };
    } catch (err) {
      return {
        ok: false,
        status: 'failed',
        channel: 'resend',
        detail: err instanceof Error ? err.message : 'Resend network error',
      };
    }
  }

  // Fallback channel: FormSubmit AJAX gateway directly targeting zoggieliu@gmail.com
  try {
    const res = await fetchImpl(`https://formsubmit.co/ajax/${FEEDBACK_RECIPIENT}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: SITE_ORIGIN,
        Referer: `${SITE_ORIGIN}${refererPath}`,
      },
      body: JSON.stringify({
        name: name || '匿名访客',
        email: replyTo || 'noreply@kraftwerk.site',
        message: text,
        _subject: subject,
        _template: 'table',
        _captcha: 'false',
        ...(replyTo ? { _replyto: replyTo } : {}),
      }),
    });

    const resData = (await res.json().catch(() => ({}))) as {
      success?: boolean | string;
      message?: string;
    };
    const msgStr = String(resData.message || '');
    const isPendingActivation =
      /needs\s+activation|activate\s+form|activation/i.test(msgStr);

    if (res.ok && isPendingActivation) {
      return {
        ok: true,
        status: 'pending_activation',
        channel: 'formsubmit',
        detail: msgStr,
      };
    }

    if (res.ok && resData.success !== false && resData.success !== 'false') {
      return { ok: true, status: 'delivered', channel: 'formsubmit' };
    }

    return {
      ok: false,
      status: 'failed',
      channel: 'formsubmit',
      detail: msgStr || `FormSubmit HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 'failed',
      channel: 'formsubmit',
      detail: err instanceof Error ? err.message : 'FormSubmit network error',
    };
  }
}

// ---------------------------------------------------------------------------
// Cloudflare KV Helpers (Feedback & Guestbook)
// ---------------------------------------------------------------------------

export const APPROVED_NOTES_KEY = 'gb:approved_notes';
export const MAX_PUBLIC_NOTES = 200;

export function toPublicGuestbookNote(note: GuestbookNoteRecord): PublicGuestbookNote {
  return {
    id: note.id,
    nickname: note.nickname,
    content: note.content,
    color: note.color,
    createdAt: note.createdAt,
  };
}

export async function listApprovedGuestbookNotes(
  kv: KVNamespaceLike | undefined
): Promise<PublicGuestbookNote[]> {
  if (!kv) return [];
  try {
    const raw = await kv.get(APPROVED_NOTES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item === 'object' && typeof item.content === 'string')
      .map((item) => ({
        id: String(item.id || ''),
        nickname: String(item.nickname || '访客'),
        content: String(item.content || ''),
        color: sanitizeNoteColor(item.color),
        createdAt: String(item.createdAt || ''),
      }));
  } catch {
    return [];
  }
}

export async function prependApprovedGuestbookNote(
  kv: KVNamespaceLike,
  note: PublicGuestbookNote
): Promise<PublicGuestbookNote[]> {
  const existing = await listApprovedGuestbookNotes(kv);
  const deduped = [note, ...existing.filter((n) => n.id !== note.id)].slice(0, MAX_PUBLIC_NOTES);
  await kv.put(APPROVED_NOTES_KEY, JSON.stringify(deduped));
  return deduped;
}

export async function removeApprovedGuestbookNote(
  kv: KVNamespaceLike,
  noteId: string
): Promise<PublicGuestbookNote[]> {
  const existing = await listApprovedGuestbookNotes(kv);
  const filtered = existing.filter((n) => n.id !== noteId);
  await kv.put(APPROVED_NOTES_KEY, JSON.stringify(filtered));
  return filtered;
}

export async function getGuestbookUser(
  kv: KVNamespaceLike | undefined,
  normalizedEmail: string
): Promise<GuestbookUserRecord | null> {
  if (!kv || !normalizedEmail) return null;
  try {
    const raw = await kv.get(`gb:user:${normalizedEmail}`);
    if (!raw) return null;
    return JSON.parse(raw) as GuestbookUserRecord;
  } catch {
    return null;
  }
}

export async function putGuestbookUser(
  kv: KVNamespaceLike,
  record: GuestbookUserRecord
): Promise<void> {
  const cleanEmail = normalizeEmail(record.email);
  if (!cleanEmail) return;
  await kv.put(`gb:user:${cleanEmail}`, JSON.stringify({ ...record, email: cleanEmail }));
}

export async function moderateGuestbookNote(
  kv: KVNamespaceLike,
  params: { action: 'approve' | 'reject'; noteId: string; expectedEmail?: string }
): Promise<
  | { ok: true; action: 'approve' | 'reject'; note: GuestbookNoteRecord; alreadyProcessed: boolean }
  | { ok: false; status: number; error: string }
> {
  const rawNote =
    (await kv.get(`gb:note:${params.noteId}`)) || (await kv.get(`gb:pending:${params.noteId}`));
  if (!rawNote) {
    return { ok: false, status: 404, error: '未找到对应的待审便签记录（可能已被处理或删除）。' };
  }

  let note: GuestbookNoteRecord;
  try {
    note = JSON.parse(rawNote) as GuestbookNoteRecord;
  } catch {
    return { ok: false, status: 500, error: '待审记录格式损坏。' };
  }

  const normalizedEmail = normalizeEmail(note.email || '');
  if (
    params.expectedEmail !== undefined &&
    normalizedEmail !== normalizeEmail(params.expectedEmail)
  ) {
    return { ok: false, status: 403, error: '邮箱与待审记录不匹配。' };
  }

  const nowIso = new Date().toISOString();
  const targetStatus = params.action === 'approve' ? 'approved' : 'rejected';
  const alreadyProcessed = note.status === targetStatus;

  const updatedNote: GuestbookNoteRecord = {
    ...note,
    email: normalizedEmail,
    status: targetStatus,
    moderatedAt: nowIso,
  };
  await kv.put(`gb:note:${note.id}`, JSON.stringify(updatedNote));
  await kv.delete(`gb:pending:${note.id}`);

  if (params.action === 'approve') {
    if (normalizedEmail) {
      const existingUser = await getGuestbookUser(kv, normalizedEmail);
      await putGuestbookUser(kv, {
        email: normalizedEmail,
        nickname: note.nickname || existingUser?.nickname || '访客',
        status: 'approved',
        createdAt: existingUser?.createdAt || note.createdAt,
        updatedAt: nowIso,
      });
    }
    await prependApprovedGuestbookNote(kv, toPublicGuestbookNote(updatedNote));
  } else {
    if (normalizedEmail) {
      const existingUser = await getGuestbookUser(kv, normalizedEmail);
      // Only mark user rejected if they were not already approved previously
      if (!existingUser || existingUser.status !== 'approved') {
        await putGuestbookUser(kv, {
          email: normalizedEmail,
          nickname: note.nickname || existingUser?.nickname || '访客',
          status: 'rejected',
          createdAt: existingUser?.createdAt || note.createdAt,
          updatedAt: nowIso,
        });
      }
    }
    await removeApprovedGuestbookNote(kv, note.id);
  }

  return { ok: true, action: params.action, note: updatedNote, alreadyProcessed };
}

export async function listPendingGuestbookNotes(
  kv: KVNamespaceLike | undefined
): Promise<GuestbookNoteRecord[]> {
  if (!kv) return [];
  const listed = await kv.list({ prefix: 'gb:pending:', limit: 50 });
  const records: GuestbookNoteRecord[] = [];
  for (const k of listed.keys) {
    const raw = await kv.get(k.name);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as GuestbookNoteRecord;
      records.push({
        ...parsed,
        email: typeof parsed.email === 'string' ? parsed.email : '',
      });
    } catch {}
  }
  return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function listRecentFeedbacks(
  kv: KVNamespaceLike | undefined,
  limit = 50
): Promise<Array<FeedbackRecord & { kvKey: string }>> {
  if (!kv) return [];
  const listed = await kv.list({ prefix: 'feedback:', limit });
  const records: Array<FeedbackRecord & { kvKey: string }> = [];
  for (const k of listed.keys) {
    const raw = await kv.get(k.name);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as FeedbackRecord;
      records.push({ ...parsed, kvKey: k.name });
    } catch {}
  }
  return records.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
}

// ---------------------------------------------------------------------------
// Pick Quality Downvote Feedback ("这篇不值 9 分") & Curator Telemetry KV
// ---------------------------------------------------------------------------

export const PICK_FEEDBACK_PREFIX = 'pick-feedback:';
export const CURATOR_TELEMETRY_KEY = 'curator:last-run';
export const CURATOR_HISTORY_KEY = 'curator:history';
export const CURATOR_ALERT_KEY = 'curator:last-alert';

export function sanitizePickFeedbackKey(pickId: string): string {
  const safe = String(pickId || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
  return `${PICK_FEEDBACK_PREFIX}${safe || 'unknown'}`;
}

export async function recordPickDownvote(
  kv: KVNamespaceLike | undefined,
  input: { id: string; url: string; domain: string; title: string; sourceName?: string }
): Promise<{ record: PickFeedbackRecord; kvKey: string; savedToKv: boolean }> {
  const nowIso = new Date().toISOString();
  const kvKey = sanitizePickFeedbackKey(input.id);

  let existing: PickFeedbackRecord | null = null;
  if (kv) {
    try {
      const raw = await kv.get(kvKey);
      if (raw) existing = JSON.parse(raw) as PickFeedbackRecord;
    } catch {}
  }

  const record: PickFeedbackRecord = {
    id: input.id,
    url: input.url,
    domain: input.domain,
    title: input.title,
    sourceName: input.sourceName || existing?.sourceName || '',
    count: (existing?.count || 0) + 1,
    firstDownvotedAt: existing?.firstDownvotedAt || nowIso,
    lastDownvotedAt: nowIso,
  };

  let savedToKv = false;
  if (kv) {
    try {
      await kv.put(kvKey, JSON.stringify(record));
      savedToKv = true;
    } catch {
      savedToKv = false;
    }
  }

  return { record, kvKey, savedToKv };
}

export async function listPickFeedbacks(
  kv: KVNamespaceLike | undefined,
  limit = 50
): Promise<Array<PickFeedbackRecord & { kvKey: string }>> {
  if (!kv) return [];
  const listed = await kv.list({ prefix: PICK_FEEDBACK_PREFIX, limit });
  const records: Array<PickFeedbackRecord & { kvKey: string }> = [];
  for (const k of listed.keys) {
    const raw = await kv.get(k.name);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as PickFeedbackRecord;
      records.push({ ...parsed, kvKey: k.name });
    } catch {}
  }
  return records.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return (b.lastDownvotedAt || '').localeCompare(a.lastDownvotedAt || '');
  });
}

export async function getCuratorTelemetry(kv: KVNamespaceLike | undefined): Promise<{
  lastRun: CuratorTelemetrySnapshot | null;
  history: CuratorTelemetrySnapshot[];
  lastAlert: Record<string, unknown> | null;
}> {
  if (!kv) return { lastRun: null, history: [], lastAlert: null };
  let lastRun: CuratorTelemetrySnapshot | null = null;
  let history: CuratorTelemetrySnapshot[] = [];
  let lastAlert: Record<string, unknown> | null = null;
  try {
    const [rawLast, rawHist, rawAlert] = await Promise.all([
      kv.get(CURATOR_TELEMETRY_KEY),
      kv.get(CURATOR_HISTORY_KEY),
      kv.get(CURATOR_ALERT_KEY),
    ]);
    if (rawLast) lastRun = JSON.parse(rawLast) as CuratorTelemetrySnapshot;
    if (rawHist) {
      const parsed = JSON.parse(rawHist);
      if (Array.isArray(parsed)) history = parsed as CuratorTelemetrySnapshot[];
    }
    if (rawAlert) lastAlert = JSON.parse(rawAlert) as Record<string, unknown>;
  } catch {}
  return { lastRun, history, lastAlert };
}

// ---------------------------------------------------------------------------
// Rule 5: 8.5–9.2 Borderline Curation Manual Review Queue (/studio)
// ---------------------------------------------------------------------------

export const CURATION_REVIEW_PREFIX = 'curation:pending:';
const CURATION_REVIEW_TTL_SECONDS = 30 * 86_400; // 30 days

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function createCurationReviewId(rawUrl: string): string {
  const cleanUrl = String(rawUrl || '').trim().toLowerCase();
  let hostSlug = 'item';
  try {
    hostSlug = new URL(cleanUrl).hostname
      .replace(/^www\./, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'item';
  } catch {
    hostSlug = 'item';
  }
  return `rev-${fnv1aHex(cleanUrl)}-${hostSlug}`;
}

export function buildCurationReviewKey(idOrKey: string): string {
  const trimmed = String(idOrKey || '').trim();
  if (trimmed.startsWith(CURATION_REVIEW_PREFIX)) {
    const suffix = trimmed
      .slice(CURATION_REVIEW_PREFIX.length)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 96);
    return `${CURATION_REVIEW_PREFIX}${suffix || 'unknown'}`;
  }
  const safe = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
  return `${CURATION_REVIEW_PREFIX}${safe || 'unknown'}`;
}

export interface EnqueueCurationReviewInput {
  id?: string;
  source: CurationReviewSource;
  target: CurationReviewTarget;
  kind?: 'article' | 'video';
  title: string;
  url: string;
  author?: string;
  sourceName: string;
  sourceDomain?: string;
  tier?: 'mainstream' | 'indie';
  domain: string;
  publishedAt?: string;
  score: number;
  breakdown: ScoreBreakdown;
  quotes: ScoreEvidenceMap;
  capReasons?: string[];
  curatorNote: string;
  excerpt?: string;
  satireScene?: string;
  readingMinutes?: number;
  contentCharCount?: number;
  researchQuery?: string;
  providerUsed?: string;
  createdAt?: string;
}

export async function enqueueCurationReviewItem(
  kv: KVNamespaceLike | undefined,
  input: EnqueueCurationReviewInput
): Promise<{ saved: boolean; kvKey: string; record: PendingCurationReviewRecord }> {
  const id = input.id?.trim() || createCurationReviewId(input.url);
  const kvKey = buildCurationReviewKey(id);
  let sourceDomain = input.sourceDomain?.trim() || '';
  if (!sourceDomain) {
    try {
      sourceDomain = new URL(input.url).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      sourceDomain = 'web';
    }
  }

  const record: PendingCurationReviewRecord = {
    id,
    kvKey,
    source: input.source,
    target: input.target,
    kind: input.kind === 'video' ? 'video' : 'article',
    title: String(input.title || '').trim().slice(0, 220),
    url: String(input.url || '').trim(),
    author: String(input.author || input.sourceName || 'Unknown').trim().slice(0, 120),
    sourceName: String(input.sourceName || sourceDomain).trim().slice(0, 120),
    sourceDomain,
    tier: input.tier === 'mainstream' ? 'mainstream' : 'indie',
    domain: String(input.domain || 'tech').trim().toLowerCase(),
    publishedAt: String(input.publishedAt || new Date().toISOString().slice(0, 10)).slice(0, 32),
    score: Math.round(Number(input.score || 0) * 100) / 100,
    breakdown: { ...input.breakdown },
    quotes: { ...input.quotes },
    ...(input.capReasons && input.capReasons.length > 0 ? { capReasons: [...input.capReasons] } : {}),
    curatorNote: String(input.curatorNote || '').trim().slice(0, 360),
    excerpt: String(input.excerpt || '').trim().slice(0, 280),
    ...(input.satireScene ? { satireScene: input.satireScene } : {}),
    ...(typeof input.readingMinutes === 'number' ? { readingMinutes: input.readingMinutes } : {}),
    ...(typeof input.contentCharCount === 'number' ? { contentCharCount: input.contentCharCount } : {}),
    ...(input.researchQuery ? { researchQuery: input.researchQuery.slice(0, 240) } : {}),
    ...(input.providerUsed ? { providerUsed: input.providerUsed.slice(0, 80) } : {}),
    createdAt: input.createdAt || new Date().toISOString(),
    status: 'pending',
  };

  let saved = false;
  if (kv) {
    try {
      await kv.put(kvKey, JSON.stringify(record), { expirationTtl: CURATION_REVIEW_TTL_SECONDS });
      saved = true;
    } catch {
      saved = false;
    }
  }
  return { saved, kvKey, record };
}

export async function getPendingCurationReview(
  kv: KVNamespaceLike | undefined,
  idOrKey: string
): Promise<PendingCurationReviewRecord | null> {
  if (!kv || !idOrKey.trim()) return null;
  const kvKey = buildCurationReviewKey(idOrKey);
  try {
    const raw = await kv.get(kvKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingCurationReviewRecord;
    return parsed && typeof parsed === 'object' ? { ...parsed, kvKey } : null;
  } catch {
    return null;
  }
}

export async function listPendingCurationReviews(
  kv: KVNamespaceLike | undefined,
  limit = 60
): Promise<PendingCurationReviewRecord[]> {
  if (!kv) return [];
  const listed = await kv.list({ prefix: CURATION_REVIEW_PREFIX, limit });
  const records: PendingCurationReviewRecord[] = [];
  for (const k of listed.keys) {
    const raw = await kv.get(k.name);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as PendingCurationReviewRecord;
      if (parsed && parsed.url && parsed.title) {
        records.push({ ...parsed, kvKey: k.name });
      }
    } catch {}
  }
  return records.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.createdAt || '').localeCompare(a.createdAt || '');
  });
}

export async function deletePendingCurationReview(
  kv: KVNamespaceLike | undefined,
  idOrKey: string
): Promise<{ deleted: boolean; kvKey: string }> {
  const kvKey = buildCurationReviewKey(idOrKey);
  if (!kv) return { deleted: false, kvKey };
  try {
    await kv.delete(kvKey);
    return { deleted: true, kvKey };
  } catch {
    return { deleted: false, kvKey };
  }
}
