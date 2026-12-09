import { getBeijingCalendarDate } from '../../src/lib/editorial-date.ts';

export const DEFAULT_R2_PUBLIC_BASE = 'https://images.kraftwerk.site';
export const DEFAULT_FETCH_TIMEOUT_MS = 5_000;
export const PUBLIC_CACHE_CONTROL = 'public, max-age=60, stale-while-revalidate=30';

export interface DailyManifestEnv {
  R2_PUBLIC_BASE?: string;
}

export interface DailyManifestHandlerOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  nowMs?: number;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validate strict YYYY-MM-DD format and verify it represents a real calendar date.
 */
export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const [yearStr, monthStr, dayStr] = value.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Resolve R2 public base URL from env with safe fallback to https://images.kraftwerk.site.
 */
export function resolveR2PublicBase(rawBase?: string): string {
  const trimmed = (rawBase || '').trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_R2_PUBLIC_BASE;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return trimmed;
    }
  } catch {
    // Fall back to default base URL when env value is malformed.
  }
  return DEFAULT_R2_PUBLIC_BASE;
}

function jsonResponse(
  body: unknown,
  status: number,
  cacheControl: string = 'no-store'
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
      'Access-Control-Allow-Origin': '*',
    },
  });
}

function manifestNotFoundResponse(date: string): Response {
  return jsonResponse({ ok: false, error: 'MANIFEST_NOT_FOUND', date }, 404, 'no-store');
}

/**
 * Public same-origin R2 daily manifest proxy:
 *   GET /api/daily-manifest?date=YYYY-MM-DD
 *
 * - Validates `date` as strict calendar `YYYY-MM-DD` (defaults to Asia/Shanghai today; returns 400 on invalid input).
 * - Fetches `(env.R2_PUBLIC_BASE || https://images.kraftwerk.site)/daily/<date>/manifest.json` with timeout protection.
 * - On HTTP 200 with valid JSON object, passes the payload through verbatim with
 *   `Cache-Control: public, max-age=60, stale-while-revalidate=30` and `Access-Control-Allow-Origin: *`.
 * - On 404, timeout, invalid JSON, or any upstream error, returns HTTP 404
 *   `{ ok: false, error: 'MANIFEST_NOT_FOUND', date }` with `Cache-Control: no-store`.
 */
export async function handleDailyManifestGet(
  request: Request,
  env: DailyManifestEnv = {},
  options: DailyManifestHandlerOptions = {}
): Promise<Response> {
  if (request.method.toUpperCase() !== 'GET') {
    return jsonResponse({ ok: false, error: 'METHOD_NOT_ALLOWED' }, 405, 'no-store');
  }

  const url = new URL(request.url);
  const rawDate = url.searchParams.get('date');
  const trimmedDate = rawDate === null ? '' : rawDate.trim();
  const date = trimmedDate || getBeijingCalendarDate(options.nowMs ?? Date.now());

  if (trimmedDate && !isValidIsoDate(trimmedDate)) {
    return jsonResponse(
      {
        ok: false,
        error: 'INVALID_DATE',
        message: 'Invalid date parameter; expected YYYY-MM-DD.',
      },
      400,
      'no-store'
    );
  }

  const baseUrl = resolveR2PublicBase(env.R2_PUBLIC_BASE);
  const upstreamUrl = `${baseUrl}/daily/${date}/manifest.json`;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_FETCH_TIMEOUT_MS;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const upstream = await fetchImpl(upstreamUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
      signal: controller.signal,
    });

    if (upstream.status !== 200) {
      return manifestNotFoundResponse(date);
    }

    const rawText = await upstream.text();
    if (!rawText || !rawText.trim()) {
      return manifestNotFoundResponse(date);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return manifestNotFoundResponse(date);
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return manifestNotFoundResponse(date);
    }

    return new Response(rawText, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': PUBLIC_CACHE_CONTROL,
        'Access-Control-Allow-Origin': '*',
      },
    });
  } catch {
    return manifestNotFoundResponse(date);
  } finally {
    clearTimeout(timer);
  }
}

export const onRequestGet: PagesFunction<DailyManifestEnv> = (context) =>
  handleDailyManifestGet(context.request, context.env);
