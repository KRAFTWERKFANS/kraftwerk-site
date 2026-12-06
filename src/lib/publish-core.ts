/**
 * Shared publish, upload & private studio authentication core.
 * Used by:
 *  - Cloudflare Pages Functions (functions/api/auth.ts, publish.ts, upload-image.ts)
 *  - Cloudflare Pages Middleware (functions/studio/_middleware.ts, functions/api/_middleware.ts)
 *  - Astro local dev middleware (astro.config.mjs)
 *  - Unit tests (scripts/verify.mjs)
 */

export interface PublishPayload {
  title: string;
  slug: string;
  date?: string;
  category: string;
  tags?: string[] | string;
  summary: string;
  body: string;
  draft?: boolean;
  sample?: boolean;
  token?: string;
}

export interface SafeImageResult {
  ok: true;
  safeFilename: string;
  relativeRepoPath: string;
  publicUrl: string;
}

export interface ValidationError {
  ok: false;
  status: number;
  error: string;
}

export const SESSION_COOKIE_NAME = 'kw_studio_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ALLOWED_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'svg']);
const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB

export function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function signHmacSha256(secret: string, message: string): Promise<string> {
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

export async function createSessionToken(
  secret: string,
  nowMs: number = Date.now(),
  ttlSeconds: number = SESSION_TTL_SECONDS
): Promise<string> {
  const exp = Math.floor(nowMs / 1000) + ttlSeconds;
  const sig = await signHmacSha256(secret.trim(), `kw-studio:${exp}`);
  return `${exp}.${sig}`;
}

export async function verifySessionToken(
  token: string | null | undefined,
  secret: string | undefined,
  nowMs: number = Date.now()
): Promise<boolean> {
  if (!token || !secret || secret.trim().length < 8) return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const expStr = token.slice(0, dot);
  const providedSig = token.slice(dot + 1);
  if (!/^\d+$/.test(expStr) || !providedSig) return false;
  const exp = Number(expStr);
  const nowSec = Math.floor(nowMs / 1000);
  if (!Number.isFinite(exp) || exp <= nowSec) return false;
  const expectedSig = await signHmacSha256(secret.trim(), `kw-studio:${exp}`);
  return constantTimeEqual(providedSig, expectedSig);
}

export function parseCookieHeader(cookieHeader: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

export function buildSessionSetCookie(
  sessionValue: string,
  maxAgeSeconds: number = SESSION_TTL_SECONDS,
  secure = true
): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionValue)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

export function verifyPublishAuth(
  authHeader: string | null | undefined,
  bodyToken: string | null | undefined,
  expectedToken: string | undefined
): { authorized: boolean; reason?: string } {
  if (!expectedToken || expectedToken.trim().length < 8) {
    return { authorized: false, reason: 'Server PUBLISH_TOKEN is not configured.' };
  }
  let candidate = '';
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    candidate = authHeader.replace(/^Bearer\s+/i, '').trim();
  } else if (typeof bodyToken === 'string' && bodyToken.trim().length > 0) {
    candidate = bodyToken.trim();
  }
  if (!candidate) {
    return { authorized: false, reason: 'Missing Authorization Bearer token or passphrase.' };
  }
  if (!constantTimeEqual(candidate, expectedToken.trim())) {
    return { authorized: false, reason: 'Invalid publish token.' };
  }
  return { authorized: true };
}

export async function verifyRequestAuth(
  request: Pick<Request, 'headers'>,
  bodyToken: string | null | undefined,
  expectedToken: string | undefined
): Promise<{ authorized: boolean; method?: 'cookie' | 'bearer' | 'token'; reason?: string }> {
  if (!expectedToken || expectedToken.trim().length < 8) {
    return { authorized: false, reason: 'Server PUBLISH_TOKEN is not configured.' };
  }

  const cookies = parseCookieHeader(request.headers.get('Cookie'));
  const sessionCookie = cookies[SESSION_COOKIE_NAME];
  if (sessionCookie && (await verifySessionToken(sessionCookie, expectedToken))) {
    return { authorized: true, method: 'cookie' };
  }

  const direct = verifyPublishAuth(request.headers.get('Authorization'), bodyToken, expectedToken);
  if (direct.authorized) {
    return {
      authorized: true,
      method: request.headers.get('Authorization') ? 'bearer' : 'token',
    };
  }
  return { authorized: false, reason: direct.reason || 'Unauthorized' };
}

export function validateSlugAndPath(
  rawSlug: string
): { ok: true; slug: string; repoPath: string } | ValidationError {
  if (typeof rawSlug !== 'string') {
    return { ok: false, status: 400, error: 'Slug must be a string.' };
  }
  const trimmed = rawSlug.trim();
  if (
    !trimmed ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0') ||
    trimmed.length > 96 ||
    !SLUG_RE.test(trimmed)
  ) {
    return {
      ok: false,
      status: 400,
      error: 'Invalid slug: use lowercase letters, digits, and hyphens only (no path traversal).',
    };
  }
  return {
    ok: true,
    slug: trimmed,
    repoPath: `src/content/writing/${trimmed}.md`,
  };
}

export function validateImageUpload(
  originalName: string,
  byteLength: number,
  now: Date = new Date()
): SafeImageResult | ValidationError {
  if (typeof originalName !== 'string' || !originalName.trim()) {
    return { ok: false, status: 400, error: 'Missing image filename.' };
  }
  if (
    originalName.includes('..') ||
    originalName.includes('/') ||
    originalName.includes('\\') ||
    originalName.includes('\0')
  ) {
    return { ok: false, status: 400, error: 'Unsafe filename rejected (path traversal attempt).' };
  }
  if (byteLength <= 0 || byteLength > MAX_IMAGE_BYTES) {
    return { ok: false, status: 413, error: 'Image size must be between 1 byte and 8 MB.' };
  }
  const dotIdx = originalName.lastIndexOf('.');
  const ext = dotIdx > 0 ? originalName.slice(dotIdx + 1).toLowerCase() : '';
  if (!ALLOWED_IMAGE_EXTS.has(ext)) {
    return {
      ok: false,
      status: 400,
      error: `Unsupported image extension ".${ext}". Allowed: ${Array.from(ALLOWED_IMAGE_EXTS).join(', ')}`,
    };
  }
  const rawBase = dotIdx > 0 ? originalName.slice(0, dotIdx) : originalName;
  const cleanBase =
    rawBase
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'image';
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const stamp = now.getTime().toString(36);
  const safeFilename = `${cleanBase}-${stamp}.${ext}`;
  return {
    ok: true,
    safeFilename,
    relativeRepoPath: `public/uploads/${yyyy}/${mm}/${safeFilename}`,
    publicUrl: `/uploads/${yyyy}/${mm}/${safeFilename}`,
  };
}

function yamlEscape(val: string): string {
  return JSON.stringify(String(val ?? '').trim());
}

export function buildMarkdownDocument(
  payload: PublishPayload
): { ok: true; slug: string; repoPath: string; markdown: string } | ValidationError {
  const slugCheck = validateSlugAndPath(payload.slug);
  if (!slugCheck.ok) return slugCheck;

  const title = String(payload.title ?? '').trim();
  const summary = String(payload.summary ?? '').trim();
  const category = String(payload.category ?? '随笔').trim() || '随笔';
  const body = String(payload.body ?? '').trim();
  if (!title) return { ok: false, status: 400, error: 'Title is required.' };
  if (!summary) return { ok: false, status: 400, error: 'Summary is required.' };
  if (!body) return { ok: false, status: 400, error: 'Markdown body is required.' };

  const dateStr =
    payload.date && /^\d{4}-\d{2}-\d{2}$/.test(payload.date.trim())
      ? payload.date.trim()
      : new Date().toISOString().slice(0, 10);

  const rawTags = Array.isArray(payload.tags)
    ? payload.tags
    : typeof payload.tags === 'string'
      ? payload.tags.split(/[,，]/)
      : [];
  const tags = rawTags
    .map((t) => String(t).trim())
    .filter(Boolean)
    .slice(0, 12);

  const frontmatter = [
    '---',
    `title: ${yamlEscape(title)}`,
    `date: ${dateStr}`,
    `category: ${yamlEscape(category)}`,
    `tags: [${tags.map(yamlEscape).join(', ')}]`,
    `summary: ${yamlEscape(summary)}`,
    `draft: ${Boolean(payload.draft)}`,
    ...(payload.sample ? ['sample: true'] : []),
    '---',
    '',
  ].join('\n');

  return {
    ok: true,
    slug: slugCheck.slug,
    repoPath: slugCheck.repoPath,
    markdown: `${frontmatter}${body}\n`,
  };
}

export function encodeBase64Utf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function encodeBase64Bytes(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export interface GitHubCommitOptions {
  repo: string;
  baseBranch: string;
  token: string;
  mode: 'direct' | 'pr';
  filePath: string;
  contentBase64: string;
  commitMessage: string;
  prTitle?: string;
  prBody?: string;
  branchPrefix?: string;
  fetchImpl?: typeof fetch;
}

export async function commitFileToGitHub(opts: GitHubCommitOptions): Promise<{
  mode: 'direct' | 'pr';
  branch: string;
  path: string;
  commitUrl?: string;
  prUrl?: string;
}> {
  const fetcher = opts.fetchImpl ?? fetch;
  const apiBase = `https://api.github.com/repos/${opts.repo}`;
  const headers = {
    Authorization: `Bearer ${opts.token}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'kraftwerk.site-studio/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  let targetBranch = opts.baseBranch || 'main';

  if (opts.mode === 'pr') {
    const refRes = await fetcher(`${apiBase}/git/ref/heads/${encodeURIComponent(targetBranch)}`, {
      headers,
    });
    if (!refRes.ok) {
      throw new Error(`Failed to fetch base branch ref (${refRes.status}): ${await refRes.text()}`);
    }
    const refData = (await refRes.json()) as { object: { sha: string } };
    const newBranch = `${opts.branchPrefix || 'studio'}/${Date.now().toString(36)}`;
    const createRefRes = await fetcher(`${apiBase}/git/refs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ref: `refs/heads/${newBranch}`,
        sha: refData.object.sha,
      }),
    });
    if (!createRefRes.ok) {
      throw new Error(`Failed to create PR branch (${createRefRes.status}): ${await createRefRes.text()}`);
    }
    targetBranch = newBranch;
  }

  let existingSha: string | undefined;
  const checkRes = await fetcher(
    `${apiBase}/contents/${opts.filePath}?ref=${encodeURIComponent(targetBranch)}`,
    { headers }
  );
  if (checkRes.ok) {
    const existing = (await checkRes.json()) as { sha?: string };
    existingSha = existing.sha;
  }

  const putRes = await fetcher(`${apiBase}/contents/${opts.filePath}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      message: opts.commitMessage,
      content: opts.contentBase64,
      branch: targetBranch,
      ...(existingSha ? { sha: existingSha } : {}),
    }),
  });
  if (!putRes.ok) {
    throw new Error(`GitHub Contents API write failed (${putRes.status}): ${await putRes.text()}`);
  }
  const putData = (await putRes.json()) as { commit?: { html_url?: string } };

  let prUrl: string | undefined;
  if (opts.mode === 'pr') {
    const prRes = await fetcher(`${apiBase}/pulls`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: opts.prTitle || opts.commitMessage,
        head: targetBranch,
        base: opts.baseBranch || 'main',
        body: opts.prBody || 'Published via private writer workbench.',
      }),
    });
    if (!prRes.ok) {
      throw new Error(`Failed to open GitHub PR (${prRes.status}): ${await prRes.text()}`);
    }
    const prData = (await prRes.json()) as { html_url?: string };
    prUrl = prData.html_url;
  }

  return {
    mode: opts.mode,
    branch: targetBranch,
    path: opts.filePath,
    commitUrl: putData.commit?.html_url,
    prUrl,
  };
}
