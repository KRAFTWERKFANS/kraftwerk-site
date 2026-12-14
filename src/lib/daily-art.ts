import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CuratedPick, DailyPickIssue, HistoryRailEra } from './picks';
import {
  adaptR2Manifest,
  isAbsoluteHttpUrl,
  normalizeR2PublicBase,
  R2_DEFAULT_PUBLIC_BASE,
  type AdaptManifestContext,
  type AdaptPickRef,
  type DailyEntryCoverArt,
  type DailyHeroArt,
  type DailyManifest,
  type DailyMuralPanelArt,
  type DailyPickArt,
  type MuralState,
  type R2OverridesConfig,
} from './daily-manifest-adapter.ts';
import { getActiveEditorialDate } from './editorial-date.ts';
import { resolveHeroCaption } from './hero-poems.ts';

export {
  adaptR2Manifest,
  isAbsoluteHttpUrl,
  normalizeR2PublicBase,
  R2_DEFAULT_PUBLIC_BASE,
  type AdaptManifestContext,
  type AdaptPickRef,
  type DailyEntryCoverArt,
  type DailyHeroArt,
  type DailyManifest,
  type DailyMuralPanelArt,
  type DailyPickArt,
  type MuralState,
  type R2OverridesConfig,
};

export interface LoadDailyManifestOptions {
  r2Base?: string;
  disableR2?: boolean;
  timeoutMs?: number;
  picks?: AdaptPickRef[];
  issue?: string;
  latestIssueDate?: string;
  muralBackfillDate?: string;
  allowLatestFallback?: boolean;
  overrides?: R2OverridesConfig | null;
  ignoreOverrides?: boolean;
  publicDir?: string;
  picksDir?: string;
  fetchImpl?: typeof fetch;
}

export interface R2OptimizedEntry {
  src: string;
  date?: string;
  kind?: string;
  width?: number;
  height?: number;
  bytes?: number;
  originalBytes?: number;
  originalWidth?: number;
  originalHeight?: number;
}

export interface R2OptimizedManifest {
  version?: number;
  generatedAt?: string;
  r2Base?: string;
  entries?: Record<string, R2OptimizedEntry>;
}

export interface ResolvedPickIllustration {
  src: string;
  originSrc?: string;
  alt: string;
  source: 'r2-manifest' | 'pick-field' | 'issue-manifest' | 'latest-manifest';
}

export interface ResolvedMuralPanelArt {
  src: string;
  originSrc?: string;
  alt?: string;
  isDailyMoebius: boolean;
  trimBorder?: boolean;
  source: 'r2-manifest' | 'panel-field' | 'mural-state' | 'issue-manifest' | 'latest-manifest';
}

export interface ResolveDailyEntryCoverOptions extends LoadDailyManifestOptions {
  activeEditorialDate?: string;
  maxLookbackDays?: number;
}

export interface ResolvedDailyEntryCover {
  src: string;
  originSrc: string;
  fallbackSrc: string;
  date: string;
  issue?: string;
  alt: string;
  width?: number;
  height?: number;
  source: 'r2-manifest' | 'local-manifest' | 'default-fallback';
}

export const EDIFICE_BACKFILL_R2_DATE = '2026-12-09';
export const DEFAULT_ENTRY_COVER_R2_DATE = '2026-12-10';
export const DEFAULT_ENTRY_COVER_R2_URL =
  'https://images.kraftwerk.site/daily/2026-12-10/entry-cover.webp';
const MAX_EDIFICE_INTERMEDIATE_DATES = 12;
const DEFAULT_ENTRY_COVER_LOOKBACK_DAYS = 7;

const DEFAULT_PUBLIC_DIR = path.resolve(process.cwd(), 'public');
const DEFAULT_PICKS_DIR = path.resolve(process.cwd(), 'src', 'data', 'picks');
const DEFAULT_R2_TIMEOUT_MS = 5000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const dailyFileHashCache = new Map<string, string>();
const r2ManifestPromiseCache = new Map<string, Promise<unknown | null>>();
const diskIssuePicksCache = new Map<string, AdaptPickRef[]>();
const r2OptManifestCache = new Map<string, R2OptimizedManifest | null>();
const issueDatesOnDiskCache = new Map<string, string[]>();

/**
 * Resolve R2 public base URL in precedence:
 *   1. Explicit override argument
 *   2. process.env.R2_PUBLIC_BASE
 *   3. import.meta.env.R2_PUBLIC_BASE
 *   4. Default https://images.kraftwerk.site
 */
export function getR2PublicBase(overrideBase?: string): string {
  const envFromProcess =
    typeof process !== 'undefined' && process.env ? process.env.R2_PUBLIC_BASE : undefined;
  const envFromMeta = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.R2_PUBLIC_BASE;
  return normalizeR2PublicBase(overrideBase ?? envFromProcess ?? envFromMeta ?? R2_DEFAULT_PUBLIC_BASE);
}

export function isR2FetchDisabled(options?: Pick<LoadDailyManifestOptions, 'disableR2'>): boolean {
  if (options?.disableR2 === true) return true;
  if (options?.disableR2 === false) return false;
  const envFlag =
    (typeof process !== 'undefined' && process.env ? process.env.R2_DISABLE_FETCH : undefined) ??
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.R2_DISABLE_FETCH;
  if (!envFlag) return false;
  const normalized = String(envFlag).trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

export function isR2OverridesIgnored(options?: Pick<LoadDailyManifestOptions, 'ignoreOverrides'>): boolean {
  if (options?.ignoreOverrides === true) return true;
  if (options?.ignoreOverrides === false) return false;
  const envFlag =
    (typeof process !== 'undefined' && process.env ? process.env.R2_IGNORE_OVERRIDES : undefined) ??
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.R2_IGNORE_OVERRIDES;
  if (!envFlag) return false;
  const normalized = String(envFlag).trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

export function getR2Overrides(
  options?: Pick<LoadDailyManifestOptions, 'publicDir' | 'overrides' | 'ignoreOverrides'>
): R2OverridesConfig | null {
  if (isR2OverridesIgnored(options)) return null;
  if (options?.overrides !== undefined) return options.overrides;
  return readJsonSafe<R2OverridesConfig>(path.join(getDailyDir(options), 'r2-overrides.json'));
}

function getR2TimeoutMs(overrideMs?: number): number {
  if (typeof overrideMs === 'number' && Number.isFinite(overrideMs) && overrideMs > 0) {
    return overrideMs;
  }
  const envVal =
    typeof process !== 'undefined' && process.env ? process.env.R2_FETCH_TIMEOUT_MS : undefined;
  const parsed = envVal ? Number.parseInt(envVal, 10) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_R2_TIMEOUT_MS;
}

export function clearDailyManifestCache(): void {
  r2ManifestPromiseCache.clear();
  dailyFileHashCache.clear();
  diskIssuePicksCache.clear();
  r2OptManifestCache.clear();
  issueDatesOnDiskCache.clear();
}

function getPublicDir(options?: Pick<LoadDailyManifestOptions, 'publicDir'>): string {
  return options?.publicDir ? path.resolve(options.publicDir) : DEFAULT_PUBLIC_DIR;
}

function getDailyDir(options?: Pick<LoadDailyManifestOptions, 'publicDir'>): string {
  return path.join(getPublicDir(options), 'daily');
}

function getPicksDir(options?: Pick<LoadDailyManifestOptions, 'picksDir'>): string {
  return options?.picksDir ? path.resolve(options.picksDir) : DEFAULT_PICKS_DIR;
}

/**
 * Append a build-time 8-char SHA-256 content hash (`?v=<sha256_8>`) to local `/daily/...`
 * asset URLs based on the actual file bytes under `public/`.
 * Safe no-op for external URLs (`https://...`), non-`/daily/` paths, URLs that already have `?v=`, or missing files.
 */
export function withDailyContentHash(src: string, publicDir = DEFAULT_PUBLIC_DIR): string {
  const trimmed = typeof src === 'string' ? src.trim() : '';
  if (!trimmed || /^https?:\/\//i.test(trimmed) || !trimmed.startsWith('/daily/')) {
    return trimmed;
  }

  const hashIdx = trimmed.indexOf('#');
  const beforeHash = hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx);
  const hashPart = hashIdx === -1 ? '' : trimmed.slice(hashIdx);

  const queryIdx = beforeHash.indexOf('?');
  const pathPart = queryIdx === -1 ? beforeHash : beforeHash.slice(0, queryIdx);
  const queryPart = queryIdx === -1 ? '' : beforeHash.slice(queryIdx + 1);

  if (queryPart && /(?:^|&)v=[^&]+/.test(queryPart)) {
    return trimmed;
  }

  const resolvedPublic = path.resolve(publicDir);
  const cleanRel = pathPart.replace(/^\/+/, '');
  const fullPath = path.resolve(resolvedPublic, cleanRel);
  const relToPublic = path.relative(resolvedPublic, fullPath);
  if (relToPublic.startsWith('..') || path.isAbsolute(relToPublic)) {
    return trimmed;
  }

  let hash = dailyFileHashCache.get(fullPath);
  if (!hash) {
    try {
      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
        return trimmed;
      }
      const bytes = fs.readFileSync(fullPath);
      hash = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 8);
      dailyFileHashCache.set(fullPath, hash);
    } catch {
      return trimmed;
    }
  }

  const nextQuery = queryPart ? `${queryPart}&v=${hash}` : `v=${hash}`;
  return `${pathPart}?${nextQuery}${hashPart}`;
}

/**
 * Normalize a daily artwork path or URL:
 * - Absolute HTTP(S) URLs (e.g. R2 `https://images.kraftwerk.site/daily/<date>/...`) are preserved verbatim
 *   without prepending `/daily/` or touching `fs.readFileSync`.
 * - Local `/daily/...` paths keep `?v=<sha256_8>` content-hash cache busting.
 * - Bare filenames resolve against `r2Base` (if provided) or local `/daily/<date>/...`.
 */
export function toDailyArt(
  src: string,
  options: { date?: string; r2Base?: string; publicDir?: string } = {}
): string {
  const trimmed = typeof src === 'string' ? src.trim() : '';
  if (!trimmed) return '';
  if (isAbsoluteHttpUrl(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith('/daily/')) {
    return withDailyContentHash(trimmed, options.publicDir ?? DEFAULT_PUBLIC_DIR);
  }
  if (trimmed.startsWith('/')) {
    return trimmed;
  }
  const clean = trimmed.replace(/^\/+/, '');
  if (options.r2Base) {
    const base = normalizeR2PublicBase(options.r2Base);
    if (clean.startsWith('daily/')) return `${base}/${clean}`;
    if (options.date) return `${base}/daily/${options.date}/${clean}`;
    return `${base}/${clean}`;
  }
  if (clean.startsWith('daily/')) {
    return withDailyContentHash(`/${clean}`, options.publicDir ?? DEFAULT_PUBLIC_DIR);
  }
  if (options.date) {
    return withDailyContentHash(`/daily/${options.date}/${clean}`, options.publicDir ?? DEFAULT_PUBLIC_DIR);
  }
  return trimmed;
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function isUsableAssetSrc(src: unknown, publicDir = DEFAULT_PUBLIC_DIR): src is string {
  if (typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (isAbsoluteHttpUrl(trimmed)) return true;
  if (!trimmed.startsWith('/')) return false;
  if (
    trimmed.startsWith('/_r2opt/') ||
    trimmed.startsWith('/daily/') ||
    trimmed.startsWith('/mural/') ||
    trimmed.startsWith('/covers/')
  ) {
    const cleanRel = trimmed.split('?')[0].split('#')[0].replace(/^\/+/, '');
    const fullPath = path.join(path.resolve(publicDir), cleanRel);
    try {
      return fs.existsSync(fullPath) && fs.statSync(fullPath).isFile();
    } catch {
      return false;
    }
  }
  return true;
}

export function getR2OptimizedManifest(publicDir = DEFAULT_PUBLIC_DIR): R2OptimizedManifest | null {
  const resolved = path.resolve(publicDir);
  if (r2OptManifestCache.has(resolved)) {
    return r2OptManifestCache.get(resolved) ?? null;
  }
  const parsed = readJsonSafe<R2OptimizedManifest>(path.join(resolved, '_r2opt', 'manifest.json'));
  r2OptManifestCache.set(resolved, parsed);
  return parsed;
}

export function lookupR2OptimizedAsset(
  canonicalUrl: string,
  publicDir = DEFAULT_PUBLIC_DIR
): R2OptimizedEntry | null {
  if (!isAbsoluteHttpUrl(canonicalUrl)) return null;
  const manifest = getR2OptimizedManifest(publicDir);
  const entry = manifest?.entries?.[canonicalUrl];
  if (!entry || typeof entry.src !== 'string' || !entry.src.startsWith('/_r2opt/')) {
    return null;
  }
  if (!isUsableAssetSrc(entry.src, publicDir)) {
    return null;
  }
  return entry;
}

function resolveOptimizedR2Asset(
  rawSrc: string,
  publicDir = DEFAULT_PUBLIC_DIR
): { src: string; originSrc?: string; width?: number; height?: number } {
  if (isAbsoluteHttpUrl(rawSrc)) {
    const opt = lookupR2OptimizedAsset(rawSrc, publicDir);
    if (opt) {
      return {
        src: opt.src,
        originSrc: rawSrc,
        ...(typeof opt.width === 'number' && opt.width > 0 ? { width: opt.width } : {}),
        ...(typeof opt.height === 'number' && opt.height > 0 ? { height: opt.height } : {}),
      };
    }
    return {
      src: rawSrc,
      originSrc: rawSrc,
    };
  }
  return {
    src: toDailyArt(rawSrc, { publicDir }),
  };
}

function findIssueDatesOnDisk(picksDir = DEFAULT_PICKS_DIR): string[] {
  const resolved = path.resolve(picksDir);
  if (issueDatesOnDiskCache.has(resolved)) {
    return issueDatesOnDiskCache.get(resolved) ?? [];
  }
  try {
    if (!fs.existsSync(resolved)) {
      issueDatesOnDiskCache.set(resolved, []);
      return [];
    }
    const dates = fs
      .readdirSync(resolved, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith('.json') && DATE_RE.test(d.name.slice(0, -5)))
      .map((d) => d.name.slice(0, -5))
      .sort((a, b) => b.localeCompare(a));
    issueDatesOnDiskCache.set(resolved, dates);
    return dates;
  } catch {
    issueDatesOnDiskCache.set(resolved, []);
    return [];
  }
}

function shiftIsoDate(date: string, deltaDays: number): string | null {
  if (!DATE_RE.test(date)) return null;
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

function pickR2MuralPanel(
  manifest: DailyManifest | null,
  key: string,
  publicDir: string,
  panel: Pick<HistoryRailEra, 'imageUrl' | 'alt'> | undefined
): ResolvedMuralPanelArt | null {
  const entry = manifest?.mural?.panels?.[key];
  if (
    !entry ||
    manifest?.source !== 'r2' ||
    !isAbsoluteHttpUrl(entry.originSrc || entry.src) ||
    !isUsableAssetSrc(entry.src, publicDir)
  ) {
    return null;
  }
  return {
    src: toDailyArt(entry.src, { publicDir }),
    ...(entry.originSrc ? { originSrc: entry.originSrc } : {}),
    alt: entry.alt || entry.caption || panel?.alt,
    isDailyMoebius: true,
    ...(entry.trimBorder ? { trimBorder: true } : {}),
    source: 'r2-manifest',
  };
}

function collectEdificeR2CandidateDates(
  issueDate: string,
  options: LoadDailyManifestOptions = {}
): string[] {
  const picksDir = getPicksDir(options);
  const diskDates = findIssueDatesOnDisk(picksDir);
  const effectiveLatestDate = options.latestIssueDate ?? diskDates[0] ?? null;
  const rawBackfill = options.muralBackfillDate;
  const backfillDate =
    rawBackfill === ''
      ? null
      : rawBackfill && DATE_RE.test(rawBackfill)
        ? rawBackfill
        : EDIFICE_BACKFILL_R2_DATE;

  const candidates: string[] = [];
  const push = (d: string | null | undefined) => {
    if (d && DATE_RE.test(d) && !candidates.includes(d)) {
      candidates.push(d);
    }
  };

  // 1. Target issueDate itself (newest wins when present)
  push(issueDate);

  // 2. Latest issue date (handles archived issues & when issueDate is older than latest)
  push(effectiveLatestDate);

  // 3. If target issueDate is newer than backfillDate (e.g. today before 20:00 CST returns 404),
  //    also probe the immediately preceding calendar day before falling back to backfillDate.
  if (DATE_RE.test(issueDate) && backfillDate && issueDate > backfillDate) {
    const prevDay = shiftIsoDate(issueDate, -1);
    if (prevDay && prevDay >= backfillDate) {
      push(prevDay);
    }
  }

  // 4. Recent intermediate issue dates on disk (newest-first, bounded to 1 rotation cycle)
  const validAnchors = [issueDate, effectiveLatestDate].filter((d): d is string =>
    Boolean(d && DATE_RE.test(d))
  );
  const upperBound = validAnchors.sort((a, b) => b.localeCompare(a))[0] ?? '';
  if (backfillDate && upperBound && upperBound > backfillDate) {
    let added = 0;
    for (const d of diskDates) {
      if (d > upperBound) continue;
      if (d <= backfillDate) break;
      if (!candidates.includes(d)) {
        candidates.push(d);
        added += 1;
        if (added >= MAX_EDIFICE_INTERMEDIATE_DATES) break;
      }
    }
  }

  // 5. Fixed full-set R2 backfill manifest (2026-12-09: panel-01..panel-11 + panel-NOW)
  push(backfillDate);

  return candidates;
}

/**
 * Read an issue's canonical pick list directly from `src/data/picks/<date>.json`
 * (sorted descending by score > 9.0, matching `src/lib/picks.ts`) without depending
 * on Vite's `import.meta.glob` so this module works identically in Astro and pure Node tests.
 */
function readIssuePicksFromDisk(
  issueDate?: string,
  picksDir = DEFAULT_PICKS_DIR
): AdaptPickRef[] {
  if (!issueDate || !DATE_RE.test(issueDate)) return [];
  const cacheKey = `${path.resolve(picksDir)}|${issueDate}`;
  const cached = diskIssuePicksCache.get(cacheKey);
  if (cached) return cached;

  const issueFile = path.join(path.resolve(picksDir), `${issueDate}.json`);
  const parsed = readJsonSafe<{ picks?: Array<Partial<CuratedPick>> }>(issueFile);
  if (!parsed || !Array.isArray(parsed.picks)) {
    diskIssuePicksCache.set(cacheKey, []);
    return [];
  }

  const refs = parsed.picks
    .filter((p) => p && typeof p.id === 'string' && Number(p.score ?? 0) > 9.0)
    .sort((a, b) => Number(b.score ?? 0) - Number(a.score ?? 0))
    .map((p) => ({
      id: String(p.id),
      slug: typeof p.slug === 'string' ? p.slug : undefined,
      title: typeof p.title === 'string' ? p.title : undefined,
      illustrationAlt: typeof p.illustrationAlt === 'string' ? p.illustrationAlt : undefined,
    }));

  diskIssuePicksCache.set(cacheKey, refs);
  return refs;
}

/**
 * Filter and content-hash a normalized manifest against the local filesystem (for local paths)
 * while leaving remote R2 absolute URLs untouched.
 */
function finalizeManifestAssets(
  manifest: DailyManifest | null,
  publicDir = DEFAULT_PUBLIC_DIR
): DailyManifest | null {
  if (!manifest) return null;

  let hero: DailyHeroArt | undefined;
  if (manifest.hero && isUsableAssetSrc(manifest.hero.src, publicDir)) {
    const resolved = resolveOptimizedR2Asset(manifest.hero.src, publicDir);
    hero = {
      ...manifest.hero,
      src: resolved.src,
      ...(resolved.originSrc ? { originSrc: resolved.originSrc } : {}),
      ...(resolved.width ? { width: resolved.width } : {}),
      ...(resolved.height ? { height: resolved.height } : {}),
    };
  }

  let entryCover: DailyEntryCoverArt | undefined;
  if (manifest.entryCover && isUsableAssetSrc(manifest.entryCover.src, publicDir)) {
    const resolved = resolveOptimizedR2Asset(manifest.entryCover.src, publicDir);
    entryCover = {
      ...manifest.entryCover,
      src: resolved.src,
      ...(resolved.originSrc ? { originSrc: resolved.originSrc } : {}),
      ...(resolved.width ? { width: resolved.width } : {}),
      ...(resolved.height ? { height: resolved.height } : {}),
    };
  }

  const picks: Record<string, DailyPickArt> = {};
  if (manifest.picks) {
    for (const [key, entry] of Object.entries(manifest.picks)) {
      if (entry && isUsableAssetSrc(entry.src, publicDir)) {
        const resolved = resolveOptimizedR2Asset(entry.src, publicDir);
        picks[key] = {
          ...entry,
          src: resolved.src,
          ...(resolved.originSrc ? { originSrc: resolved.originSrc } : {}),
        };
      }
    }
  }

  const articleImages: Array<DailyPickArt | undefined> = [];
  if (Array.isArray(manifest.articleImages)) {
    manifest.articleImages.forEach((entry, idx) => {
      if (entry && isUsableAssetSrc(entry.src, publicDir)) {
        const resolved = resolveOptimizedR2Asset(entry.src, publicDir);
        articleImages[idx] = {
          ...entry,
          src: resolved.src,
          ...(resolved.originSrc ? { originSrc: resolved.originSrc } : {}),
        };
      }
    });
  }

  const panels: Record<string, DailyMuralPanelArt> = {};
  if (manifest.mural?.panels) {
    for (const [key, entry] of Object.entries(manifest.mural.panels)) {
      if (entry && isUsableAssetSrc(entry.src, publicDir)) {
        const resolved = resolveOptimizedR2Asset(entry.src, publicDir);
        panels[key] = {
          ...entry,
          src: resolved.src,
          ...(resolved.originSrc ? { originSrc: resolved.originSrc } : {}),
        };
      }
    }
  }

  const hasAny =
    Boolean(hero) ||
    Boolean(entryCover) ||
    Object.keys(picks).length > 0 ||
    articleImages.some(Boolean) ||
    Object.keys(panels).length > 0;
  if (!hasAny) return null;

  return {
    ...manifest,
    hero,
    ...(entryCover ? { entryCover } : { entryCover: undefined }),
    ...(Object.keys(picks).length > 0 ? { picks } : { picks: undefined }),
    ...(articleImages.some(Boolean) ? { articleImages } : { articleImages: undefined }),
    ...(Object.keys(panels).length > 0
      ? {
          mural: {
            ...manifest.mural,
            panels,
          },
        }
      : { mural: undefined }),
  };
}

export function getDailyManifestForIssue(
  issueDate?: string,
  options?: Pick<LoadDailyManifestOptions, 'publicDir' | 'picksDir' | 'picks'>
): DailyManifest | null {
  if (!issueDate || !DATE_RE.test(issueDate)) return null;
  const publicDir = getPublicDir(options);
  const raw = readJsonSafe<unknown>(path.join(getDailyDir(options), issueDate, 'manifest.json'));
  if (!raw) return null;
  const picks = options?.picks ?? readIssuePicksFromDisk(issueDate, getPicksDir(options));
  const adapted = adaptR2Manifest(raw, {
    date: issueDate,
    picks,
    source: 'local',
  });
  return finalizeManifestAssets(adapted, publicDir);
}

export function getLatestDailyManifest(
  options?: Pick<LoadDailyManifestOptions, 'publicDir' | 'picksDir'>
): DailyManifest | null {
  const publicDir = getPublicDir(options);
  const raw = readJsonSafe<unknown>(path.join(getDailyDir(options), 'latest.json'));
  if (!raw) return null;
  const rawObj = raw as Record<string, unknown>;
  const targetDate = String(rawObj.issueDate || rawObj.date || '').trim();
  const picks = DATE_RE.test(targetDate)
    ? readIssuePicksFromDisk(targetDate, getPicksDir(options))
    : undefined;
  const adapted = adaptR2Manifest(raw, {
    date: targetDate || undefined,
    picks,
    source: 'local',
  });
  return finalizeManifestAssets(adapted, publicDir);
}

export function getDailyMuralState(
  options?: Pick<LoadDailyManifestOptions, 'publicDir'>
): MuralState | null {
  return readJsonSafe<MuralState>(path.join(getDailyDir(options), 'mural-state.json'));
}

/**
 * Scan local `public/daily/<YYYY-MM-DD>/manifest.json` newest-first and return the first
 * issue whose referenced local image files actually exist on disk.
 */
export function findNewestUsableLocalDailyManifest(
  options?: Pick<LoadDailyManifestOptions, 'publicDir' | 'picksDir'>
): DailyManifest | null {
  const dailyDir = getDailyDir(options);
  try {
    if (!fs.existsSync(dailyDir)) return null;
    const dateDirs = fs
      .readdirSync(dailyDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && DATE_RE.test(d.name))
      .map((d) => d.name)
      .sort((a, b) => b.localeCompare(a));

    for (const dateDir of dateDirs) {
      const manifest = getDailyManifestForIssue(dateDir, options);
      if (manifest) return manifest;
    }
  } catch {
    return null;
  }
  return null;
}

async function fetchRawR2Manifest(
  date: string,
  options: Pick<LoadDailyManifestOptions, 'r2Base' | 'disableR2' | 'timeoutMs' | 'fetchImpl'> = {}
): Promise<unknown | null> {
  if (!DATE_RE.test(date) || isR2FetchDisabled(options)) {
    return null;
  }

  const r2Base = getR2PublicBase(options.r2Base);
  const useCache = !options.fetchImpl;
  const cacheKey = `${r2Base}|${date}`;
  if (useCache) {
    const cached = r2ManifestPromiseCache.get(cacheKey);
    if (cached) return cached;
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') return null;

  const timeoutMs = getR2TimeoutMs(options.timeoutMs);
  const url = `${r2Base}/daily/${date}/manifest.json`;

  const promise = (async (): Promise<unknown | null> => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetchFn(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
        signal: controller?.signal,
      });
      if (!res || !res.ok) return null;
      const text = await res.text();
      if (!text || !text.trim()) return null;
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  })();

  if (useCache) {
    r2ManifestPromiseCache.set(cacheKey, promise);
  }
  return promise;
}

function getLocalFallbackMuralPanels(
  options?: Pick<LoadDailyManifestOptions, 'publicDir' | 'picksDir'>
): Record<string, DailyMuralPanelArt> {
  const publicDir = getPublicDir(options);
  const result: Record<string, DailyMuralPanelArt> = {};

  const muralState = getDailyMuralState(options);
  if (muralState?.panels) {
    for (const [key, entry] of Object.entries(muralState.panels)) {
      if (entry && isUsableAssetSrc(entry.src, publicDir)) {
        result[key] = { ...entry, src: toDailyArt(entry.src, { publicDir }) };
      }
    }
  }

  const latestLocal = getLatestDailyManifest(options) ?? findNewestUsableLocalDailyManifest(options);
  if (latestLocal?.mural?.panels) {
    for (const [key, entry] of Object.entries(latestLocal.mural.panels)) {
      if (!result[key] && entry && isUsableAssetSrc(entry.src, publicDir)) {
        result[key] = { ...entry, src: toDailyArt(entry.src, { publicDir }) };
      }
    }
  }

  return result;
}

/**
 * Load a daily artwork manifest with full fallback chain:
 *   Level 1: Remote R2 `<R2_PUBLIC_BASE>/daily/<date>/manifest.json` (with 5s timeout & Promise cache)
 *   Level 2: Local `public/daily/<date>/manifest.json`
 *   Level 3 (when `allowLatestFallback` is true):
 *     - Local `public/daily/latest.json` -> try R2 for its target date, else use its local files if on disk
 *     - If its target date has no local files on disk, scan newest usable `public/daily/<YYYY-MM-DD>/manifest.json`
 *   Level 4: null (caller applies static fallback: hero-stills.json, Moebius SVG vignettes, /data/mural-panel-XX.svg)
 */
export async function loadDailyManifest(
  date?: string,
  options: LoadDailyManifestOptions = {}
): Promise<DailyManifest | null> {
  const publicDir = getPublicDir(options);
  const picksDir = getPicksDir(options);
  const r2Base = getR2PublicBase(options.r2Base);
  const fallbackMuralPanels = getLocalFallbackMuralPanels({ publicDir, picksDir });
  const overrides = getR2Overrides(options);
  const ignoreOverrides = isR2OverridesIgnored(options);

  if (date && DATE_RE.test(date)) {
    const issuePicks = options.picks ?? readIssuePicksFromDisk(date, picksDir);

    // Level 1: Remote R2 manifest for target date
    const rawR2 = await fetchRawR2Manifest(date, options);
    if (rawR2) {
      const adapted = adaptR2Manifest(rawR2, {
        date,
        issue: options.issue,
        r2Base,
        picks: issuePicks,
        fallbackMuralPanels,
        overrides,
        ignoreOverrides,
        source: 'r2',
      });
      const finalized = finalizeManifestAssets(adapted, publicDir);
      if (finalized) return finalized;
    }

    // Level 2: Local public/daily/<date>/manifest.json
    const localIssue = getDailyManifestForIssue(date, { publicDir, picksDir, picks: issuePicks });
    if (localIssue) {
      return localIssue;
    }
  }

  // Level 3: Latest local pointer -> remote R2 or local files -> scan newest usable local dir
  if (options.allowLatestFallback) {
    const rawLatest = readJsonSafe<Record<string, unknown>>(path.join(getDailyDir(options), 'latest.json'));
    const latestPointerDate = rawLatest ? String(rawLatest.issueDate || rawLatest.date || '').trim() : '';

    if (latestPointerDate && DATE_RE.test(latestPointerDate) && latestPointerDate !== date) {
      const pointerPicks = readIssuePicksFromDisk(latestPointerDate, picksDir);
      const rawPointerR2 = await fetchRawR2Manifest(latestPointerDate, options);
      if (rawPointerR2) {
        const adapted = adaptR2Manifest(rawPointerR2, {
          date: latestPointerDate,
          r2Base,
          picks: pointerPicks,
          fallbackMuralPanels,
          overrides,
          ignoreOverrides,
          source: 'r2',
        });
        const finalized = finalizeManifestAssets(adapted, publicDir);
        if (finalized) return finalized;
      }
    }

    const localLatest = getLatestDailyManifest({ publicDir, picksDir });
    if (localLatest) return localLatest;

    const scannedLocal = findNewestUsableLocalDailyManifest({ publicDir, picksDir });
    if (scannedLocal) return scannedLocal;
  }

  return null;
}

function collectEntryCoverCandidateDates(
  issueDate?: string,
  options: ResolveDailyEntryCoverOptions = {}
): string[] {
  const picksDir = getPicksDir(options);
  const diskDates = findIssueDatesOnDisk(picksDir);
  const cleanIssueDate = issueDate && DATE_RE.test(issueDate) ? issueDate : '';
  const rawEditorial = options.activeEditorialDate ?? getActiveEditorialDate();
  const editorialDate = rawEditorial && DATE_RE.test(rawEditorial) ? rawEditorial : '';
  const maxLookback =
    typeof options.maxLookbackDays === 'number' && Number.isFinite(options.maxLookbackDays) && options.maxLookbackDays >= 0
      ? Math.floor(options.maxLookbackDays)
      : DEFAULT_ENTRY_COVER_LOOKBACK_DAYS;

  const candidates: string[] = [];
  const push = (d: string | null | undefined) => {
    if (d && DATE_RE.test(d) && !candidates.includes(d)) {
      candidates.push(d);
    }
  };

  // 1. Primary anchors newest-first (editorial rollover date vs issueDate)
  const anchors = [editorialDate, cleanIssueDate]
    .filter(Boolean)
    .sort((a, b) => b.localeCompare(a));
  for (const a of anchors) push(a);

  // 2. Step backward day-by-day from the newest anchor (gracefully handles pre-20:00 404s like 2026-12-14 -> 2026-12-13)
  const topAnchor = [anchors[0], diskDates[0]].filter(Boolean).sort((a, b) => b.localeCompare(a))[0] || '';
  const lowerFloor =
    cleanIssueDate && cleanIssueDate < DEFAULT_ENTRY_COVER_R2_DATE
      ? cleanIssueDate
      : DEFAULT_ENTRY_COVER_R2_DATE;
  if (topAnchor) {
    for (let delta = 1; delta <= maxLookback; delta += 1) {
      const prev = shiftIsoDate(topAnchor, -delta);
      if (!prev) break;
      if (prev < lowerFloor) break;
      push(prev);
    }
  }

  // 3. Remaining recent disk issue dates down to default entry-cover start date
  for (const d of diskDates) {
    if (d < DEFAULT_ENTRY_COVER_R2_DATE) break;
    push(d);
  }

  // 4. Guaranteed default entry-cover date
  push(DEFAULT_ENTRY_COVER_R2_DATE);

  return candidates;
}

/**
 * Resolve the latest available daily entry-cover artwork across R2 manifests with multi-level fallback:
 *   1. Candidate dates (active editorial date, issueDate, backward calendar steps, disk issue dates -> 2026-12-10)
 *      preferring `_r2opt` same-origin optimized WebP while preserving canonical `originSrc`.
 *   2. Guaranteed fallback to `DEFAULT_ENTRY_COVER_R2_URL` (preferring its `_r2opt` mirror when present).
 */
export async function resolveDailyEntryCover(
  issueDate?: string,
  options: ResolveDailyEntryCoverOptions = {}
): Promise<ResolvedDailyEntryCover> {
  const publicDir = getPublicDir(options);
  const candidates = collectEntryCoverCandidateDates(issueDate, options);

  for (const candidateDate of candidates) {
    const manifest = await loadDailyManifest(candidateDate, {
      ...options,
      allowLatestFallback: false,
    });
    const ec = manifest?.entryCover;
    if (ec && isUsableAssetSrc(ec.src, publicDir)) {
      const resolvedSrc = toDailyArt(ec.src, { publicDir });
      const originSrc =
        ec.originSrc && isAbsoluteHttpUrl(ec.originSrc)
          ? ec.originSrc
          : isAbsoluteHttpUrl(resolvedSrc)
            ? resolvedSrc
            : DEFAULT_ENTRY_COVER_R2_URL;
      const fallbackSrc =
        resolvedSrc !== originSrc && isAbsoluteHttpUrl(originSrc)
          ? originSrc
          : DEFAULT_ENTRY_COVER_R2_URL;
      return {
        src: resolvedSrc,
        originSrc,
        fallbackSrc,
        date: ec.date || manifest?.issueDate || candidateDate,
        ...(ec.issue || manifest?.issue ? { issue: ec.issue || manifest?.issue } : {}),
        alt: ec.alt || '智站 · 入站封面',
        ...(typeof ec.width === 'number' && ec.width > 0 ? { width: ec.width } : {}),
        ...(typeof ec.height === 'number' && ec.height > 0 ? { height: ec.height } : {}),
        source: manifest?.source === 'r2' ? 'r2-manifest' : 'local-manifest',
      };
    }
  }

  const resolvedDefault = resolveOptimizedR2Asset(DEFAULT_ENTRY_COVER_R2_URL, publicDir);
  return {
    src: resolvedDefault.src,
    originSrc: DEFAULT_ENTRY_COVER_R2_URL,
    fallbackSrc: DEFAULT_ENTRY_COVER_R2_URL,
    date: DEFAULT_ENTRY_COVER_R2_DATE,
    alt: '智站 · 入站封面',
    ...(resolvedDefault.width ? { width: resolvedDefault.width } : {}),
    ...(resolvedDefault.height ? { height: resolvedDefault.height } : {}),
    source: 'default-fallback',
  };
}

/**
 * Local-only Hero fallback URL (used as runtime `<img data-fallback-src>` safety net if R2 fails in browser).
 */
export function getLocalFallbackHeroSrc(
  issueDate?: string,
  options: Pick<LoadDailyManifestOptions, 'publicDir' | 'picksDir'> = {}
): string | null {
  const localIssue = getDailyManifestForIssue(issueDate, options);
  if (localIssue?.hero?.src) return localIssue.hero.src;
  const localLatest = getLatestDailyManifest(options) ?? findNewestUsableLocalDailyManifest(options);
  if (localLatest?.hero?.src) return localLatest.hero.src;
  return null;
}

/**
 * Local-only Mural panel fallback URL (used as runtime `<img data-fallback-src>` safety net).
 */
export function getLocalFallbackMuralPanelSrc(
  panelIndex: number,
  issueDate?: string,
  options: Pick<LoadDailyManifestOptions, 'publicDir' | 'picksDir'> = {}
): string {
  const key = String(panelIndex + 1);
  const publicDir = getPublicDir(options);
  const localIssue = getDailyManifestForIssue(issueDate, options);
  if (localIssue?.mural?.panels?.[key]?.src) {
    return localIssue.mural.panels[key].src;
  }
  const muralState = getDailyMuralState(options);
  if (muralState?.panels?.[key] && isUsableAssetSrc(muralState.panels[key].src, publicDir)) {
    return toDailyArt(muralState.panels[key].src, { publicDir });
  }
  const localLatest = getLatestDailyManifest(options) ?? findNewestUsableLocalDailyManifest(options);
  if (localLatest?.mural?.panels?.[key]?.src) {
    return localLatest.mural.panels[key].src;
  }
  return `/data/mural-panel-${String(panelIndex + 1).padStart(2, '0')}.svg`;
}

/**
 * Hero resolution precedence (4-level fallback):
 * 1. R2 manifest for `issue.date` -> hero
 * 2. Explicit `issue.heroImage` or local `public/daily/<issue.date>/manifest.json` -> hero
 * 3. (when isLatest) `public/daily/latest.json` (or newest usable local `public/daily/<date>/manifest.json`)
 * 4. null (caller falls back to `src/data/hero-stills.json` local `/covers/*.webp`)
 */
export async function resolveDailyHero(
  issue: DailyPickIssue | undefined,
  isLatest = true,
  options: LoadDailyManifestOptions = {}
): Promise<(DailyHeroArt & { source?: 'r2' | 'local' | 'issue-field' }) | null> {
  const publicDir = getPublicDir(options);
  const issueManifest = await loadDailyManifest(issue?.date, {
    ...options,
    issue: issue?.issueNumber,
    picks: options.picks ?? issue?.picks,
    allowLatestFallback: false,
  });

  if (issueManifest?.source === 'r2' && issueManifest.hero && isUsableAssetSrc(issueManifest.hero.src, publicDir)) {
    return {
      ...issueManifest.hero,
      alt: issueManifest.hero.alt || `${issue?.editionTitle || '今日精选'} — 墨比斯全景横幅`,
      caption: resolveHeroCaption({
        issueNumber: issue?.issueNumber || issueManifest.issue,
        date: issue?.date || issueManifest.issueDate,
        explicitCaption: issueManifest.hero.caption,
      }),
      source: 'r2',
    };
  }

  if (issue?.heroImage && isUsableAssetSrc(issue.heroImage.src, publicDir)) {
    return {
      src: toDailyArt(issue.heroImage.src, { publicDir }),
      alt: issue.heroImage.alt || `${issue.editionTitle} — 墨比斯全景横幅`,
      pickId: issue.heroImage.pickId,
      caption: resolveHeroCaption({
        issueNumber: issue.issueNumber,
        date: issue.date,
        explicitCaption: issue.heroImage.caption,
      }),
      source: 'issue-field',
    };
  }

  if (issueManifest?.hero && isUsableAssetSrc(issueManifest.hero.src, publicDir)) {
    return {
      ...issueManifest.hero,
      alt: issueManifest.hero.alt || `${issue?.editionTitle || '今日精选'} — 墨比斯全景横幅`,
      caption: resolveHeroCaption({
        issueNumber: issue?.issueNumber || issueManifest.issue,
        date: issue?.date || issueManifest.issueDate,
        explicitCaption: issueManifest.hero.caption,
      }),
      source: issueManifest.source ?? 'local',
    };
  }

  if (isLatest) {
    const latestManifest = await loadDailyManifest(undefined, {
      ...options,
      allowLatestFallback: true,
    });
    if (latestManifest?.hero && isUsableAssetSrc(latestManifest.hero.src, publicDir)) {
      return {
        ...latestManifest.hero,
        alt: latestManifest.hero.alt || `${issue?.editionTitle || '今日精选'} — 墨比斯全景横幅`,
        caption: resolveHeroCaption({
          issueNumber: issue?.issueNumber || latestManifest.issue,
          date: issue?.date || latestManifest.issueDate,
          explicitCaption: latestManifest.hero.caption,
        }),
        source: latestManifest.source ?? 'local',
      };
    }

    const localFallback =
      getLatestDailyManifest({ publicDir, picksDir: options.picksDir }) ??
      findNewestUsableLocalDailyManifest({ publicDir, picksDir: options.picksDir });
    if (localFallback?.hero && isUsableAssetSrc(localFallback.hero.src, publicDir)) {
      return {
        ...localFallback.hero,
        alt: localFallback.hero.alt || `${issue?.editionTitle || '今日精选'} — 墨比斯全景横幅`,
        caption: resolveHeroCaption({
          issueNumber: issue?.issueNumber || localFallback.issue,
          date: issue?.date || localFallback.issueDate,
          explicitCaption: localFallback.hero.caption,
        }),
        source: 'local',
      };
    }
  }

  return null;
}

function lookupPickInManifest(
  manifest: DailyManifest | null,
  pick: Pick<CuratedPick, 'id' | 'slug'>,
  publicDir = DEFAULT_PUBLIC_DIR
): DailyPickArt | null {
  if (!manifest?.picks || typeof manifest.picks !== 'object') return null;
  const keys = [pick.id, pick.slug].filter((k): k is string => Boolean(k && k.trim()));
  for (const key of keys) {
    const entry = manifest.picks[key];
    if (entry && isUsableAssetSrc(entry.src, publicDir)) {
      return entry;
    }
  }
  return null;
}

/**
 * Pick illustration resolution precedence:
 * 1. R2 manifest for `issueDate` (matched by pick ID/slug or 1-based article slot in issue order)
 * 2. Explicit `pick.illustrationUrl` / `pick.coverImage` or local `public/daily/<issueDate>/manifest.json`
 * 3. (when isLatest) `public/daily/latest.json` (matched by pick ID/slug)
 * 4. null (caller falls back to V8.2 bespoke Moebius SVG vignette — never blank)
 */
export async function resolvePickIllustration(
  pick: Pick<CuratedPick, 'id' | 'slug' | 'title' | 'illustrationUrl' | 'illustrationAlt' | 'coverImage'>,
  issueDate?: string,
  isLatest = false,
  options: LoadDailyManifestOptions = {}
): Promise<ResolvedPickIllustration | null> {
  const publicDir = getPublicDir(options);

  if (isUsableAssetSrc(pick.illustrationUrl, publicDir)) {
    const resolved = resolveOptimizedR2Asset(pick.illustrationUrl, publicDir);
    return {
      src: resolved.src,
      ...(resolved.originSrc ? { originSrc: resolved.originSrc } : {}),
      alt: pick.illustrationAlt || pick.title,
      source: 'pick-field',
    };
  }

  if (isUsableAssetSrc(pick.coverImage, publicDir)) {
    const resolved = resolveOptimizedR2Asset(pick.coverImage, publicDir);
    return {
      src: resolved.src,
      ...(resolved.originSrc ? { originSrc: resolved.originSrc } : {}),
      alt: pick.illustrationAlt || pick.title,
      source: 'pick-field',
    };
  }

  const issueManifest = await loadDailyManifest(issueDate, {
    ...options,
    allowLatestFallback: false,
  });
  const fromIssue = lookupPickInManifest(issueManifest, pick, publicDir);
  if (fromIssue) {
    return {
      src: toDailyArt(fromIssue.src, { publicDir }),
      ...(fromIssue.originSrc ? { originSrc: fromIssue.originSrc } : {}),
      alt: fromIssue.alt || pick.illustrationAlt || pick.title,
      source: issueManifest?.source === 'r2' ? 'r2-manifest' : 'issue-manifest',
    };
  }

  if (isLatest) {
    const latest = await loadDailyManifest(undefined, {
      ...options,
      allowLatestFallback: true,
    });
    const fromLatest = lookupPickInManifest(latest, pick, publicDir);
    if (fromLatest) {
      return {
        src: toDailyArt(fromLatest.src, { publicDir }),
        ...(fromLatest.originSrc ? { originSrc: fromLatest.originSrc } : {}),
        alt: fromLatest.alt || pick.illustrationAlt || pick.title,
        source: latest?.source === 'r2' ? 'r2-manifest' : 'latest-manifest',
      };
    }
  }

  return null;
}

/**
 * Mural panel resolution precedence (strictly by slot position 1..12 = panel-01..panel-11, panel-NOW):
 * 1a. R2 manifest for `issueDate` -> `mural.panels[key]` (newest wins on conflict)
 * 1b. R2 backfill merge by position: newest available R2 manifest (latest / prev day / recent cycle)
 *     down to fixed full-set backfill manifest `2026-12-09` (all 12 panels)
 * 2. Local `public/daily/<issueDate>/manifest.json` -> `mural.panels[key]`
 * 3. Carried-forward `panel.imageUrl` (non-legacy) -> `public/daily/mural-state.json` -> `latest.json` / newest local daily manifest
 * 4. null (caller falls back to `/data/mural-panel-01.svg`..`/data/mural-panel-12.svg`)
 */
export async function resolveDailyMuralPanel(
  panel: Pick<HistoryRailEra, 'imageUrl' | 'alt'> | undefined,
  panelIndex: number,
  issueDate: string,
  isLatest = false,
  options: LoadDailyManifestOptions = {}
): Promise<ResolvedMuralPanelArt | null> {
  const publicDir = getPublicDir(options);
  const key = String(panelIndex + 1);

  // Level 1a: Own R2 panel for this exact issueDate (overrides carried-forward local paths)
  const issueManifest = await loadDailyManifest(issueDate, {
    ...options,
    allowLatestFallback: false,
  });
  const fromIssueManifest = issueManifest?.mural?.panels?.[key];
  const ownR2Panel = pickR2MuralPanel(issueManifest, key, publicDir, panel);
  if (ownR2Panel) {
    return ownR2Panel;
  }

  // Level 1b: Position-based R2 merge (latest available / prev day / recent cycle -> fixed 2026-12-09 full-set backfill)
  if (!isR2FetchDisabled(options)) {
    const r2CandidateDates = collectEdificeR2CandidateDates(issueDate, options);
    for (const candidateDate of r2CandidateDates) {
      if (candidateDate === issueDate) continue;
      const candidateManifest = await loadDailyManifest(candidateDate, {
        ...options,
        allowLatestFallback: false,
      });
      const fromCandidateR2 = pickR2MuralPanel(candidateManifest, key, publicDir, panel);
      if (fromCandidateR2) {
        return fromCandidateR2;
      }
    }
  }

  // Level 2: Local manifest for this exact issueDate
  if (
    fromIssueManifest &&
    isUsableAssetSrc(fromIssueManifest.src, publicDir) &&
    fromIssueManifest.src.includes(`/daily/${issueDate}/`)
  ) {
    return {
      src: toDailyArt(fromIssueManifest.src, { publicDir }),
      alt: fromIssueManifest.alt || fromIssueManifest.caption || panel?.alt,
      isDailyMoebius: true,
      ...(fromIssueManifest.trimBorder ? { trimBorder: true } : {}),
      source: 'issue-manifest',
    };
  }

  // Level 3a: explicit non-legacy panel.imageUrl (e.g. carried-forward /daily/2026-12-07/mural-panel-*.png)
  if (
    panel &&
    isUsableAssetSrc(panel.imageUrl, publicDir) &&
    !panel.imageUrl.startsWith('/mural/era-') &&
    !panel.imageUrl.startsWith('/mural/editions/') &&
    !panel.imageUrl.startsWith('/data/mural-panel-')
  ) {
    return {
      src: toDailyArt(panel.imageUrl, { publicDir }),
      alt: panel.alt,
      isDailyMoebius: true,
      source: 'panel-field',
    };
  }

  // Level 3b: public/daily/mural-state.json (when latest or matching issueDate)
  const muralState = getDailyMuralState({ publicDir });
  if (muralState?.panels && (isLatest || muralState.issueDate === issueDate)) {
    const entry = muralState.panels[key];
    if (entry && isUsableAssetSrc(entry.src, publicDir)) {
      return {
        src: toDailyArt(entry.src, { publicDir }),
        alt: entry.alt || entry.caption || panel?.alt,
        isDailyMoebius: true,
        source: 'mural-state',
      };
    }
  }

  // Level 3c: any remaining panel from issueManifest (e.g. merged fallback) or latest/newest local manifest
  if (fromIssueManifest && isUsableAssetSrc(fromIssueManifest.src, publicDir)) {
    return {
      src: toDailyArt(fromIssueManifest.src, { publicDir }),
      alt: fromIssueManifest.alt || fromIssueManifest.caption || panel?.alt,
      isDailyMoebius: true,
      source: 'issue-manifest',
    };
  }

  if (isLatest) {
    const latestManifest = await loadDailyManifest(undefined, {
      ...options,
      allowLatestFallback: true,
    });
    const fromLatest = latestManifest?.mural?.panels?.[key];
    if (fromLatest && isUsableAssetSrc(fromLatest.src, publicDir)) {
      return {
        src: toDailyArt(fromLatest.src, { publicDir }),
        ...(fromLatest.originSrc ? { originSrc: fromLatest.originSrc } : {}),
        alt: fromLatest.alt || fromLatest.caption || panel?.alt,
        isDailyMoebius: true,
        ...(fromLatest.trimBorder ? { trimBorder: true } : {}),
        source: latestManifest?.source === 'r2' ? 'r2-manifest' : 'latest-manifest',
      };
    }

    const scannedLocal = findNewestUsableLocalDailyManifest({
      publicDir,
      picksDir: options.picksDir,
    });
    const fromScanned = scannedLocal?.mural?.panels?.[key];
    if (fromScanned && isUsableAssetSrc(fromScanned.src, publicDir)) {
      return {
        src: toDailyArt(fromScanned.src, { publicDir }),
        alt: fromScanned.alt || fromScanned.caption || panel?.alt,
        isDailyMoebius: true,
        source: 'latest-manifest',
      };
    }
  }

  return null;
}
