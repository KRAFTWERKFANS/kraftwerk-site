import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CuratedPick, DailyPickIssue, HistoryRailEra } from './picks';

export interface DailyHeroArt {
  src: string;
  alt: string;
  pickId?: string;
  caption?: string;
  width?: number;
  height?: number;
}

export interface DailyPickArt {
  src: string;
  alt?: string;
}

export interface DailyMuralPanelArt {
  src: string;
  updatedAt?: string;
  seed?: number;
  caption?: string;
  alt?: string;
}

export interface DailyManifest {
  issueDate: string;
  updatedAt?: string;
  hero?: DailyHeroArt;
  picks?: Record<string, DailyPickArt>;
  mural?: {
    rotatedPanel?: number;
    nowPanel?: number;
    panels?: Record<string, DailyMuralPanelArt>;
  };
}

export interface MuralState {
  updatedAt?: string;
  issueDate?: string;
  lastRotatedPanel?: number;
  nextRotatePanel?: number;
  nowPanel?: number;
  panels?: Record<string, DailyMuralPanelArt>;
}

export interface ResolvedPickIllustration {
  src: string;
  alt: string;
  source: 'pick-field' | 'issue-manifest' | 'latest-manifest';
}

export interface ResolvedMuralPanelArt {
  src: string;
  alt?: string;
  isDailyMoebius: boolean;
}

const PUBLIC_DIR = path.resolve(process.cwd(), 'public');
const DAILY_DIR = path.join(PUBLIC_DIR, 'daily');
const dailyFileHashCache = new Map<string, string>();

/**
 * Append a build-time 8-char SHA-256 content hash (`?v=<sha256_8>`) to local `/daily/...`
 * asset URLs based on the actual file bytes under `public/`.
 * Safe no-op for external URLs, non-`/daily/` paths, URLs that already have `?v=`, or missing files.
 */
export function withDailyContentHash(src: string): string {
  const trimmed = src.trim();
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

  const cleanRel = pathPart.replace(/^\/+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, cleanRel);
  const relToPublic = path.relative(PUBLIC_DIR, fullPath);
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

function isUsableAssetSrc(src: unknown): src is string {
  if (typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (!trimmed.startsWith('/')) return false;
  // Verify local /daily/* and /mural/* static files actually exist in public/ so broken paths fall back cleanly
  if (trimmed.startsWith('/daily/') || trimmed.startsWith('/mural/')) {
    const cleanRel = trimmed.split('?')[0].split('#')[0].replace(/^\/+/, '');
    const fullPath = path.join(PUBLIC_DIR, cleanRel);
    return fs.existsSync(fullPath);
  }
  return true;
}

export function getDailyManifestForIssue(issueDate?: string): DailyManifest | null {
  if (!issueDate || !/^\d{4}-\d{2}-\d{2}$/.test(issueDate)) return null;
  return readJsonSafe<DailyManifest>(path.join(DAILY_DIR, issueDate, 'manifest.json'));
}

export function getLatestDailyManifest(): DailyManifest | null {
  return readJsonSafe<DailyManifest>(path.join(DAILY_DIR, 'latest.json'));
}

export function getDailyMuralState(): MuralState | null {
  return readJsonSafe<MuralState>(path.join(DAILY_DIR, 'mural-state.json'));
}

/**
 * Hero resolution precedence:
 * 1. issue.heroImage?.src
 * 2. public/daily/<issueDate>/manifest.json -> hero.src
 * 3. (when isLatest) public/daily/latest.json -> hero.src
 * 4. null (caller falls back to hero-stills.json)
 */
export function resolveDailyHero(
  issue: DailyPickIssue | undefined,
  isLatest = true
): DailyHeroArt | null {
  if (issue?.heroImage && isUsableAssetSrc(issue.heroImage.src)) {
    return {
      src: withDailyContentHash(issue.heroImage.src),
      alt: issue.heroImage.alt || `${issue.editionTitle} — 墨比斯全景横幅`,
      pickId: issue.heroImage.pickId,
      caption: issue.heroImage.caption,
    };
  }

  const issueManifest = getDailyManifestForIssue(issue?.date);
  if (issueManifest?.hero && isUsableAssetSrc(issueManifest.hero.src)) {
    return {
      src: withDailyContentHash(issueManifest.hero.src),
      alt: issueManifest.hero.alt || `${issue?.editionTitle || '今日精选'} — 墨比斯全景横幅`,
      pickId: issueManifest.hero.pickId,
      caption: issueManifest.hero.caption,
      width: issueManifest.hero.width,
      height: issueManifest.hero.height,
    };
  }

  if (isLatest) {
    const latest = getLatestDailyManifest();
    if (latest?.hero && isUsableAssetSrc(latest.hero.src)) {
      return {
        src: withDailyContentHash(latest.hero.src),
        alt: latest.hero.alt || `${issue?.editionTitle || '今日精选'} — 墨比斯全景横幅`,
        pickId: latest.hero.pickId,
        caption: latest.hero.caption,
        width: latest.hero.width,
        height: latest.hero.height,
      };
    }
  }

  return null;
}

function lookupPickInManifest(
  manifest: DailyManifest | null,
  pick: Pick<CuratedPick, 'id' | 'slug'>
): DailyPickArt | null {
  if (!manifest?.picks || typeof manifest.picks !== 'object') return null;
  const keys = [pick.id, pick.slug].filter((k): k is string => Boolean(k && k.trim()));
  for (const key of keys) {
    const entry = manifest.picks[key];
    if (entry && isUsableAssetSrc(entry.src)) {
      return entry;
    }
  }
  return null;
}

/**
 * Pick illustration resolution precedence:
 * 1. pick.illustrationUrl (or legacy pick.coverImage)
 * 2. public/daily/<issueDate>/manifest.json -> picks[pick.id || pick.slug]
 * 3. (when isLatest) public/daily/latest.json -> picks[pick.id || pick.slug]
 * 4. null (caller falls back to V8.2 bespoke pen-and-watercolor SVG)
 */
export function resolvePickIllustration(
  pick: Pick<CuratedPick, 'id' | 'slug' | 'title' | 'illustrationUrl' | 'illustrationAlt' | 'coverImage'>,
  issueDate?: string,
  isLatest = false
): ResolvedPickIllustration | null {
  if (isUsableAssetSrc(pick.illustrationUrl)) {
    return {
      src: withDailyContentHash(pick.illustrationUrl),
      alt: pick.illustrationAlt || pick.title,
      source: 'pick-field',
    };
  }

  if (isUsableAssetSrc(pick.coverImage)) {
    return {
      src: withDailyContentHash(pick.coverImage),
      alt: pick.illustrationAlt || pick.title,
      source: 'pick-field',
    };
  }

  const issueManifest = getDailyManifestForIssue(issueDate);
  const fromIssue = lookupPickInManifest(issueManifest, pick);
  if (fromIssue) {
    return {
      src: withDailyContentHash(fromIssue.src),
      alt: fromIssue.alt || pick.illustrationAlt || pick.title,
      source: 'issue-manifest',
    };
  }

  if (isLatest) {
    const latest = getLatestDailyManifest();
    const fromLatest = lookupPickInManifest(latest, pick);
    if (fromLatest) {
      return {
        src: withDailyContentHash(fromLatest.src),
        alt: fromLatest.alt || pick.illustrationAlt || pick.title,
        source: 'latest-manifest',
      };
    }
  }

  return null;
}

/**
 * Mural panel resolution precedence:
 * 1. panel.imageUrl (explicit per-panel override in issue JSON)
 * 2. public/daily/mural-state.json -> panels[String(panelIndex + 1)].src (when latest or matching issueDate)
 * 3. public/daily/<issueDate>/manifest.json -> mural.panels[String(panelIndex + 1)].src
 * 4. null (caller falls back to existing /mural/editions/<issueDate>-XX.svg)
 */
export function resolveDailyMuralPanel(
  panel: Pick<HistoryRailEra, 'imageUrl' | 'alt'> | undefined,
  panelIndex: number,
  issueDate: string,
  isLatest = false
): ResolvedMuralPanelArt | null {
  const key = String(panelIndex + 1);

  if (
    panel &&
    isUsableAssetSrc(panel.imageUrl) &&
    !panel.imageUrl.startsWith('/mural/era-') &&
    !panel.imageUrl.startsWith('/mural/editions/')
  ) {
    return {
      src: withDailyContentHash(panel.imageUrl),
      alt: panel.alt,
      isDailyMoebius: true,
    };
  }

  const muralState = getDailyMuralState();
  if (muralState?.panels && (isLatest || muralState.issueDate === issueDate)) {
    const entry = muralState.panels[key];
    if (entry && isUsableAssetSrc(entry.src)) {
      return {
        src: withDailyContentHash(entry.src),
        alt: entry.alt || entry.caption || panel?.alt,
        isDailyMoebius: true,
      };
    }
  }

  const issueManifest = getDailyManifestForIssue(issueDate);
  const fromManifest = issueManifest?.mural?.panels?.[key];
  if (fromManifest && isUsableAssetSrc(fromManifest.src)) {
    return {
      src: withDailyContentHash(fromManifest.src),
      alt: fromManifest.alt || fromManifest.caption || panel?.alt,
      isDailyMoebius: true,
    };
  }

  return null;
}
