/**
 * Pure, runtime-agnostic R2 & local daily artwork manifest adapter.
 *
 * Shared by both Astro SSR/Node (`src/lib/daily-art.ts`) and browser auto-swap
 * (`src/lib/daily-art-client.ts`) so R2 `images: [{ file, kind, url }]` and legacy
 * `{ hero, picks, mural }` manifests always normalize identically with zero drift.
 */

import { resolveHeroCaption } from './hero-poems.ts';

export const R2_DEFAULT_PUBLIC_BASE = 'https://images.kraftwerk.site';

export interface DailyHeroArt {
  src: string;
  originSrc?: string;
  alt: string;
  pickId?: string;
  caption?: string;
  width?: number;
  height?: number;
}

export interface DailyEntryCoverArt {
  src: string;
  originSrc?: string;
  file?: string;
  date?: string;
  issue?: string;
  alt?: string;
  width?: number;
  height?: number;
}

export interface DailyPickArt {
  src: string;
  originSrc?: string;
  alt?: string;
}

export interface DailyMuralPanelArt {
  src: string;
  originSrc?: string;
  updatedAt?: string;
  seed?: number;
  caption?: string;
  alt?: string;
  trimBorder?: boolean;
}

export interface DailyManifest {
  issueDate: string;
  issue?: string;
  updatedAt?: string;
  source?: 'r2' | 'local';
  hero?: DailyHeroArt;
  entryCover?: DailyEntryCoverArt;
  picks?: Record<string, DailyPickArt>;
  articleImages?: Array<DailyPickArt | undefined>;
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

export interface AdaptPickRef {
  id: string;
  slug?: string;
  title?: string;
  illustrationAlt?: string;
}

export interface R2OverridesConfig {
  skipByDate?: Record<string, string[]>;
  trimBorderByDate?: Record<string, string[]>;
  cacheBustByDate?: Record<string, Record<string, string>>;
}

export interface AdaptManifestContext {
  date?: string;
  issue?: string;
  r2Base?: string;
  picks?: AdaptPickRef[];
  fallbackMuralPanels?: Record<string, DailyMuralPanelArt>;
  source?: 'r2' | 'local';
  overrides?: R2OverridesConfig | null;
  ignoreOverrides?: boolean;
}

export function normalizeR2PublicBase(rawBase?: string | null): string {
  const trimmed = typeof rawBase === 'string' ? rawBase.trim().replace(/\/+$/, '') : '';
  return trimmed || R2_DEFAULT_PUBLIC_BASE;
}

export function isAbsoluteHttpUrl(src: unknown): boolean {
  return typeof src === 'string' && /^https?:\/\//i.test(src.trim());
}

export function resolveManifestAssetUrl(
  rawUrl: unknown,
  file: unknown,
  date?: string,
  r2Base?: string,
  isRemote = false
): string {
  const urlStr = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  const fileStr = typeof file === 'string' ? file.trim() : '';
  const base = normalizeR2PublicBase(r2Base);
  const cleanDate = typeof date === 'string' ? date.trim() : '';

  if (urlStr) {
    if (/^https?:\/\//i.test(urlStr)) return urlStr;
    if (urlStr.startsWith('//')) return `https:${urlStr}`;
    if (urlStr.startsWith('/')) {
      return isRemote ? `${base}${urlStr}` : urlStr;
    }
    if (urlStr.startsWith('daily/')) {
      return isRemote ? `${base}/${urlStr}` : `/${urlStr}`;
    }
    if (cleanDate) {
      return isRemote ? `${base}/daily/${cleanDate}/${urlStr}` : `/daily/${cleanDate}/${urlStr}`;
    }
    return isRemote ? `${base}/${urlStr}` : `/${urlStr}`;
  }

  if (fileStr) {
    const cleanFile = fileStr.replace(/^\/+/, '');
    if (/^https?:\/\//i.test(cleanFile)) return cleanFile;
    if (cleanFile.startsWith('daily/')) {
      return isRemote ? `${base}/${cleanFile}` : `/${cleanFile}`;
    }
    if (cleanDate) {
      return isRemote ? `${base}/daily/${cleanDate}/${cleanFile}` : `/daily/${cleanDate}/${cleanFile}`;
    }
    return isRemote ? `${base}/${cleanFile}` : `/${cleanFile}`;
  }

  return '';
}

const ENTRY_COVER_FILE_RE = /^entry-cover\.[a-z0-9]+$/i;
const ENTRY_COVER_ALT_RE = /^entry-cover[-_]/i;

function getBasename(filePath: string): string {
  const clean = filePath.split('?')[0].split('#')[0].trim();
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return idx === -1 ? clean : clean.slice(idx + 1);
}

/**
 * Safely append or overwrite a `?v=<version>` query parameter on an asset URL
 * without duplicating `v=` or losing existing query parameters / hash fragments.
 */
export function applyCacheBustVersion(url: string, version?: string): string {
  const trimmedUrl = typeof url === 'string' ? url.trim() : '';
  const trimmedVer = typeof version === 'string' ? version.trim() : '';
  if (!trimmedUrl || !trimmedVer) return trimmedUrl;

  const hashIdx = trimmedUrl.indexOf('#');
  const beforeHash = hashIdx === -1 ? trimmedUrl : trimmedUrl.slice(0, hashIdx);
  const hashPart = hashIdx === -1 ? '' : trimmedUrl.slice(hashIdx);

  const queryIdx = beforeHash.indexOf('?');
  const pathPart = queryIdx === -1 ? beforeHash : beforeHash.slice(0, queryIdx);
  const queryPart = queryIdx === -1 ? '' : beforeHash.slice(queryIdx + 1);

  const encodedVer = encodeURIComponent(trimmedVer);
  if (!queryPart) {
    return `${pathPart}?v=${encodedVer}${hashPart}`;
  }

  const pairs = queryPart.split('&').filter(Boolean);
  const nextPairs: string[] = [];
  let replaced = false;
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    const key = eqIdx === -1 ? pair : pair.slice(0, eqIdx);
    if (key === 'v') {
      if (!replaced) {
        nextPairs.push(`v=${encodedVer}`);
        replaced = true;
      }
      continue;
    }
    nextPairs.push(pair);
  }
  if (!replaced) {
    nextPairs.push(`v=${encodedVer}`);
  }
  return `${pathPart}?${nextPairs.join('&')}${hashPart}`;
}

/**
 * Extract 1-based article slot number from R2 filenames such as `01.webp`..`05.webp` or `pick-02-foo.png`.
 */
export function resolveArticleIndexFromFile(file: string, explicitIndex?: unknown): number | null {
  if (typeof explicitIndex === 'number' && Number.isInteger(explicitIndex) && explicitIndex >= 1) {
    return explicitIndex;
  }
  if (typeof explicitIndex === 'string' && /^\d+$/.test(explicitIndex.trim())) {
    const parsed = Number.parseInt(explicitIndex.trim(), 10);
    if (parsed >= 1) return parsed;
  }
  const base = getBasename(file);
  if (!base) return null;
  if (/^(?:hero|(?:mural[-_]?)?panel)/i.test(base)) return null;
  const match = base.match(/^(?:(?:pick|article)[-_]?)?0*(\d+)(?:[._-]|$)/i);
  if (!match) return null;
  const num = Number.parseInt(match[1], 10);
  return Number.isInteger(num) && num >= 1 ? num : null;
}

/**
 * Extract 1-based mural panel number (1..12) from filenames or keys.
 * `panel-NOW.webp` / `mural-panel-12-now.png` / `now` always map to panel 12.
 */
export function resolvePanelNumberFromFile(
  file: string,
  explicitPanel?: unknown,
  panelRole?: unknown
): number | null {
  if (typeof panelRole === 'string' && panelRole.trim().toLowerCase() === 'now') {
    return 12;
  }
  if (typeof explicitPanel === 'number' && Number.isInteger(explicitPanel)) {
    return explicitPanel >= 1 && explicitPanel <= 12 ? explicitPanel : null;
  }
  if (typeof explicitPanel === 'string') {
    const trimmed = explicitPanel.trim();
    if (/^(?:(?:mural[-_]?)?panel[-_]?)?now$/i.test(trimmed)) return 12;
    const keyMatch = trimmed.match(/^(?:(?:mural[-_]?)?panel[-_]?)?0*(\d+)(?:[-_].*)?$/i);
    if (keyMatch) {
      const n = Number.parseInt(keyMatch[1], 10);
      if (n >= 1 && n <= 12) return n;
    }
  }
  const base = getBasename(file);
  if (!base) return null;
  if (/(?:^|[-_])now(?:\.|[-_]|$)/i.test(base)) return 12;
  const match = base.match(/(?:mural[-_]?)?panel[-_]?0*(\d+)(?:[._-]|$)/i);
  if (!match) return null;
  const num = Number.parseInt(match[1], 10);
  return Number.isInteger(num) && num >= 1 && num <= 12 ? num : null;
}

function mergeFallbackMuralPanels(
  panels: Record<string, DailyMuralPanelArt>,
  fallbackMuralPanels?: Record<string, DailyMuralPanelArt>
): void {
  if (!fallbackMuralPanels || typeof fallbackMuralPanels !== 'object') return;
  for (const [rawKey, entry] of Object.entries(fallbackMuralPanels)) {
    if (!entry || typeof entry.src !== 'string' || !entry.src.trim()) continue;
    const num = resolvePanelNumberFromFile('', rawKey);
    const key = num ? String(num) : rawKey;
    if (!panels[key]) {
      panels[key] = { ...entry };
    }
  }
}

/**
 * Pure adapter converting either:
 *  1) Live R2 manifest `{ date, issue, images: [{ file, kind, url }] }`, OR
 *  2) Legacy local manifest `{ issueDate, updatedAt, hero, picks, mural }`
 * into the site's canonical `DailyManifest` structure.
 */
export function adaptR2Manifest(
  raw: unknown,
  context: AdaptManifestContext = {}
): DailyManifest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const issueDate = String(obj.date || obj.issueDate || context.date || '').trim();
  const issue = String(obj.issue || obj.issueNumber || context.issue || '').trim() || undefined;
  const updatedAt = typeof obj.updatedAt === 'string' && obj.updatedAt.trim() ? obj.updatedAt.trim() : undefined;
  const isImagesArray = Array.isArray(obj.images);
  const source: 'r2' | 'local' = context.source ?? (isImagesArray ? 'r2' : 'local');
  const isRemote = source === 'r2';
  const r2Base = normalizeR2PublicBase(context.r2Base);

  const skipSet = new Set<string>();
  const trimSet = new Set<string>();
  const cacheBustMap = new Map<string, string>();
  if (!context.ignoreOverrides && context.overrides && issueDate) {
    const skips = context.overrides.skipByDate?.[issueDate];
    if (Array.isArray(skips)) {
      for (const name of skips) {
        if (typeof name === 'string' && name.trim()) {
          skipSet.add(getBasename(name).toLowerCase());
        }
      }
    }
    const trims = context.overrides.trimBorderByDate?.[issueDate];
    if (Array.isArray(trims)) {
      for (const name of trims) {
        if (typeof name === 'string' && name.trim()) {
          trimSet.add(getBasename(name).toLowerCase());
        }
      }
    }
    const busts = context.overrides.cacheBustByDate?.[issueDate];
    if (busts && typeof busts === 'object' && !Array.isArray(busts)) {
      for (const [name, ver] of Object.entries(busts)) {
        if (typeof name === 'string' && name.trim() && typeof ver === 'string' && ver.trim()) {
          cacheBustMap.set(getBasename(name).toLowerCase(), ver.trim());
        }
      }
    }
  }

  if (isImagesArray) {
    let hero: DailyHeroArt | undefined;
    let entryCover: DailyEntryCoverArt | undefined;
    const picks: Record<string, DailyPickArt> = {};
    const articleImages: Array<DailyPickArt | undefined> = [];
    const panels: Record<string, DailyMuralPanelArt> = {};
    let rotatedPanel: number | undefined;
    let nowPanel: number | undefined;
    let nextArticleSeq = 1;

    for (const item of obj.images as unknown[]) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const file = String(entry.file || entry.filename || '').trim();
      const rawUrl = entry.url ?? entry.src ?? entry.r2Url ?? entry.publicUrl;
      const rawSrc = resolveManifestAssetUrl(rawUrl, file, issueDate, r2Base, isRemote);
      if (!rawSrc) continue;

      const kind = String(entry.kind || '').trim().toLowerCase();
      const baseName = getBasename(file || rawSrc);
      const baseNameLower = baseName.toLowerCase();
      if (skipSet.has(baseNameLower)) {
        continue;
      }
      const cacheBustVer = cacheBustMap.get(baseNameLower);
      const src = cacheBustVer ? applyCacheBustVersion(rawSrc, cacheBustVer) : rawSrc;
      const shouldTrimBorder = trimSet.has(baseNameLower);
      const explicitAlt = typeof entry.alt === 'string' && entry.alt.trim() ? entry.alt.trim() : undefined;
      const explicitCaption =
        typeof entry.caption === 'string' && entry.caption.trim() ? entry.caption.trim() : undefined;

      if (ENTRY_COVER_ALT_RE.test(baseName)) {
        continue;
      }

      if (kind === 'entry-cover' || ENTRY_COVER_FILE_RE.test(baseName)) {
        const width = typeof entry.width === 'number' && entry.width > 0 ? entry.width : undefined;
        const height = typeof entry.height === 'number' && entry.height > 0 ? entry.height : undefined;
        entryCover = {
          src,
          ...(isAbsoluteHttpUrl(src) ? { originSrc: src } : {}),
          ...(baseName || file ? { file: baseName || file } : {}),
          ...(issueDate ? { date: issueDate } : {}),
          ...(issue ? { issue } : {}),
          alt: explicitAlt || '智站 · 入站封面',
          ...(width ? { width } : {}),
          ...(height ? { height } : {}),
        };
        continue;
      }

      if (kind === 'hero' || (!kind && /^hero(?:[._-]|$)/i.test(baseName))) {
        const width = typeof entry.width === 'number' && entry.width > 0 ? entry.width : undefined;
        const height = typeof entry.height === 'number' && entry.height > 0 ? entry.height : undefined;
        hero = {
          src,
          alt:
            explicitAlt ||
            `${issue ? `${issue} · ` : ''}${issueDate || '今日精选'} — 墨比斯清线全景横幅`,
          pickId:
            (typeof entry.pickId === 'string' && entry.pickId.trim()) ||
            context.picks?.[0]?.id ||
            undefined,
          caption: resolveHeroCaption({
            issueNumber: issue || context.issue,
            date: issueDate,
            explicitCaption,
          }),
          ...(width ? { width } : {}),
          ...(height ? { height } : {}),
        };
        continue;
      }

      if (
        kind === 'panel' ||
        kind === 'mural' ||
        (!kind && /^(?:mural[-_]?)?panel[-_]/i.test(baseName))
      ) {
        const panelNum = resolvePanelNumberFromFile(
          baseName,
          entry.panel ?? entry.panelNumber ?? entry.index,
          entry.panelRole
        );
        if (panelNum !== null) {
          panels[String(panelNum)] = {
            src,
            ...(explicitAlt ? { alt: explicitAlt } : {}),
            ...(explicitCaption ? { caption: explicitCaption } : {}),
            ...(shouldTrimBorder ? { trimBorder: true } : {}),
            updatedAt:
              (typeof entry.updatedAt === 'string' && entry.updatedAt.trim()) ||
              updatedAt ||
              issueDate ||
              undefined,
          };
          if (panelNum === 12) {
            nowPanel = 12;
          } else if (rotatedPanel === undefined) {
            rotatedPanel = panelNum;
          }
        }
        continue;
      }

      const explicitIdx = entry.index ?? entry.pickIndex;
      const inferredIdx = resolveArticleIndexFromFile(baseName, explicitIdx);
      if (kind === 'article' || kind === 'pick' || inferredIdx !== null) {
        const slot = inferredIdx ?? nextArticleSeq;
        nextArticleSeq = Math.max(nextArticleSeq, slot) + 1;
        const slotIdx = slot - 1;
        let art: DailyPickArt = {
          src,
          ...(explicitAlt ? { alt: explicitAlt } : {}),
        };

        if (Array.isArray(context.picks) && slotIdx >= 0 && slotIdx < context.picks.length) {
          const matchedPick = context.picks[slotIdx];
          if (matchedPick) {
            art = {
              src,
              alt: explicitAlt || matchedPick.illustrationAlt || matchedPick.title || undefined,
            };
            if (matchedPick.id) picks[matchedPick.id] = art;
            if (matchedPick.slug) picks[matchedPick.slug] = art;
          }
        }

        const explicitPickKey =
          (typeof entry.pickId === 'string' && entry.pickId.trim()) ||
          (typeof entry.articleId === 'string' && entry.articleId.trim()) ||
          (typeof entry.id === 'string' && entry.id.trim()) ||
          '';
        if (explicitPickKey) {
          picks[explicitPickKey] = art;
        }

        if (slotIdx >= 0) {
          articleImages[slotIdx] = art;
        }
      }
    }

    const hasOwnContent =
      Boolean(hero) ||
      Boolean(entryCover) ||
      Object.keys(picks).length > 0 ||
      articleImages.some(Boolean) ||
      Object.keys(panels).length > 0;
    if (!hasOwnContent) return null;

    mergeFallbackMuralPanels(panels, context.fallbackMuralPanels);

    return {
      issueDate,
      ...(issue ? { issue } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      source,
      ...(hero ? { hero } : {}),
      ...(entryCover ? { entryCover } : {}),
      ...(Object.keys(picks).length > 0 ? { picks } : {}),
      ...(articleImages.some(Boolean) ? { articleImages } : {}),
      ...(Object.keys(panels).length > 0
        ? {
            mural: {
              ...(rotatedPanel != null ? { rotatedPanel } : {}),
              ...(nowPanel != null ? { nowPanel } : {}),
              panels,
            },
          }
        : {}),
    };
  }

  // Legacy local manifest format: { issueDate, updatedAt, hero, picks, mural }
  let hero: DailyHeroArt | undefined;
  if (obj.hero && typeof obj.hero === 'object' && !Array.isArray(obj.hero)) {
    const rawHero = obj.hero as Record<string, unknown>;
    const heroSrc = resolveManifestAssetUrl(rawHero.src ?? rawHero.url, rawHero.file, issueDate, r2Base, isRemote);
    if (heroSrc) {
      hero = {
        src: heroSrc,
        alt:
          typeof rawHero.alt === 'string' && rawHero.alt.trim()
            ? rawHero.alt.trim()
            : `${issueDate || '今日精选'} — 墨比斯全景横幅`,
        ...(typeof rawHero.pickId === 'string' && rawHero.pickId.trim()
          ? { pickId: rawHero.pickId.trim() }
          : {}),
        caption: resolveHeroCaption({
          issueNumber: issue || context.issue,
          date: issueDate,
          explicitCaption:
            typeof rawHero.caption === 'string' && rawHero.caption.trim()
              ? rawHero.caption.trim()
              : undefined,
        }),
        ...(typeof rawHero.width === 'number' && rawHero.width > 0 ? { width: rawHero.width } : {}),
        ...(typeof rawHero.height === 'number' && rawHero.height > 0 ? { height: rawHero.height } : {}),
      };
    }
  }

  const picks: Record<string, DailyPickArt> = {};
  const articleImages: Array<DailyPickArt | undefined> = [];
  if (obj.picks && typeof obj.picks === 'object' && !Array.isArray(obj.picks)) {
    for (const [key, val] of Object.entries(obj.picks as Record<string, unknown>)) {
      if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
      const entry = val as Record<string, unknown>;
      const src = resolveManifestAssetUrl(entry.src ?? entry.url, entry.file, issueDate, r2Base, isRemote);
      if (!src) continue;
      picks[key] = {
        src,
        ...(typeof entry.alt === 'string' && entry.alt.trim() ? { alt: entry.alt.trim() } : {}),
      };
    }
    if (Array.isArray(context.picks) && context.picks.length > 0) {
      context.picks.forEach((p, idx) => {
        const matched = picks[p.id] || (p.slug ? picks[p.slug] : undefined);
        if (matched) articleImages[idx] = matched;
      });
    }
  }

  const panels: Record<string, DailyMuralPanelArt> = {};
  let rotatedPanel: number | undefined;
  let nowPanel: number | undefined;
  if (obj.mural && typeof obj.mural === 'object' && !Array.isArray(obj.mural)) {
    const rawMural = obj.mural as Record<string, unknown>;
    if (typeof rawMural.rotatedPanel === 'number') rotatedPanel = rawMural.rotatedPanel;
    if (typeof rawMural.nowPanel === 'number') nowPanel = rawMural.nowPanel;
    if (rawMural.panels && typeof rawMural.panels === 'object' && !Array.isArray(rawMural.panels)) {
      for (const [rawKey, val] of Object.entries(rawMural.panels as Record<string, unknown>)) {
        if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
        const entry = val as Record<string, unknown>;
        const src = resolveManifestAssetUrl(entry.src ?? entry.url, entry.file, issueDate, r2Base, isRemote);
        if (!src) continue;
        const panelNum = resolvePanelNumberFromFile(
          typeof entry.file === 'string' ? entry.file : src,
          rawKey,
          entry.panelRole
        );
        const key = panelNum !== null ? String(panelNum) : rawKey;
        panels[key] = {
          src,
          ...(typeof entry.updatedAt === 'string' && entry.updatedAt.trim()
            ? { updatedAt: entry.updatedAt.trim() }
            : {}),
          ...(typeof entry.seed === 'number' ? { seed: entry.seed } : {}),
          ...(typeof entry.caption === 'string' && entry.caption.trim()
            ? { caption: entry.caption.trim() }
            : {}),
          ...(typeof entry.alt === 'string' && entry.alt.trim() ? { alt: entry.alt.trim() } : {}),
        };
      }
    }
  }

  let entryCover: DailyEntryCoverArt | undefined;
  if (obj.entryCover && typeof obj.entryCover === 'object' && !Array.isArray(obj.entryCover)) {
    const rawCover = obj.entryCover as Record<string, unknown>;
    const rawCoverFile = typeof rawCover.file === 'string' ? rawCover.file.trim() : '';
    const rawCoverSrc = resolveManifestAssetUrl(
      rawCover.src ?? rawCover.url,
      rawCoverFile,
      issueDate,
      r2Base,
      isRemote
    );
    const coverBase = getBasename(rawCoverFile || rawCoverSrc);
    const coverBaseLower = coverBase.toLowerCase();
    if (rawCoverSrc && !ENTRY_COVER_ALT_RE.test(coverBase) && !skipSet.has(coverBaseLower)) {
      const bustVer = cacheBustMap.get(coverBaseLower);
      const coverSrc = bustVer ? applyCacheBustVersion(rawCoverSrc, bustVer) : rawCoverSrc;
      entryCover = {
        src: coverSrc,
        ...(isAbsoluteHttpUrl(coverSrc) ? { originSrc: coverSrc } : {}),
        ...(coverBase ? { file: coverBase } : {}),
        ...(typeof rawCover.date === 'string' && rawCover.date.trim()
          ? { date: rawCover.date.trim() }
          : issueDate
            ? { date: issueDate }
            : {}),
        ...(typeof rawCover.issue === 'string' && rawCover.issue.trim()
          ? { issue: rawCover.issue.trim() }
          : issue
            ? { issue }
            : {}),
        alt:
          typeof rawCover.alt === 'string' && rawCover.alt.trim()
            ? rawCover.alt.trim()
            : '智站 · 入站封面',
        ...(typeof rawCover.width === 'number' && rawCover.width > 0 ? { width: rawCover.width } : {}),
        ...(typeof rawCover.height === 'number' && rawCover.height > 0 ? { height: rawCover.height } : {}),
      };
    }
  }

  const hasOwnContent =
    Boolean(hero) ||
    Boolean(entryCover) ||
    Object.keys(picks).length > 0 ||
    Object.keys(panels).length > 0;
  if (!hasOwnContent) return null;

  mergeFallbackMuralPanels(panels, context.fallbackMuralPanels);

  return {
    issueDate,
    ...(issue ? { issue } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    source,
    ...(hero ? { hero } : {}),
    ...(entryCover ? { entryCover } : {}),
    ...(Object.keys(picks).length > 0 ? { picks } : {}),
    ...(articleImages.some(Boolean) ? { articleImages } : {}),
    ...(Object.keys(panels).length > 0
      ? {
          mural: {
            ...(rotatedPanel != null ? { rotatedPanel } : {}),
            ...(nowPanel != null ? { nowPanel } : {}),
            panels,
          },
        }
      : {}),
  };
}
