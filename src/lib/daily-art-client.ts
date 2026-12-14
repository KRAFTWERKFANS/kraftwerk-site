/**
 * Browser-side automatic daily artwork updater for kraftwerk.site.
 *
 * Flow:
 *  1. Computes candidate edition dates (pinned archived pages only check their own date;
 *     homepage checks Beijing 20:00 rollover editorial date when >= SSR edition date, then SSR date).
 *  2. CORS-defensive fetch chain:
 *     (a) Same-origin `/api/daily-manifest?date=<YYYY-MM-DD>` (Cloudflare Pages Function proxy)
 *     (b) Direct R2 `<r2Base>/daily/<YYYY-MM-DD>/manifest.json` (works once R2 enables CORS)
 *     (c) Silent no-op preserving SSR fallback DOM (never clears or breaks existing images).
 *  3. Adapts raw manifest via the shared pure `adaptR2Manifest()` function.
 *  4. Preloads every target image with `new Image()` (`onload` + `naturalWidth > 0`) before
 *     swapping `[data-daily-hero-img]`, `[data-daily-pick-img]`/`[data-pick-index]`, and
 *     `[data-mural-panel="1"]`..`[data-mural-panel="12"]` with zero flicker.
 */

import {
  adaptR2Manifest,
  normalizeR2PublicBase,
  type DailyManifest,
  type DailyMuralPanelArt,
  type DailyPickArt,
  type R2OverridesConfig,
} from './daily-manifest-adapter.ts';
import {
  getHeroPoemPool,
  normalizeHeroDate,
  normalizeHeroIssueNumber,
  resolveHeroCaption,
} from './hero-poems.ts';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_FETCH_TIMEOUT_MS = 5000;
const DEFAULT_PRELOAD_TIMEOUT_MS = 10000;

export function getBeijingEditorialDate(nowMs = Date.now()): string {
  return new Date(nowMs - 12 * 3_600_000).toISOString().slice(0, 10);
}

export function computeCandidateDates(options: {
  pageDate?: string | null;
  isPinned?: boolean;
  nowMs?: number;
}): string[] {
  const cleanPageDate =
    typeof options.pageDate === 'string' && DATE_RE.test(options.pageDate.slice(0, 10))
      ? options.pageDate.slice(0, 10)
      : '';

  if (options.isPinned) {
    return cleanPageDate ? [cleanPageDate] : [];
  }

  const editorialDate = getBeijingEditorialDate(options.nowMs);
  const out: string[] = [];
  if (cleanPageDate) {
    if (editorialDate > cleanPageDate) {
      out.push(editorialDate);
    }
    out.push(cleanPageDate);
  } else {
    out.push(editorialDate);
  }
  return Array.from(new Set(out));
}

export function shouldReplaceAssetSrc(
  curSrc: string | null | undefined,
  nextSrc: string | null | undefined,
  curOriginSrc?: string | null | undefined
): boolean {
  if (!nextSrc) return false;
  if (curOriginSrc) {
    if (curOriginSrc === nextSrc) return false;
    const origBase = curOriginSrc.split('?')[0].split('#')[0];
    const nextBase = nextSrc.split('?')[0].split('#')[0];
    if (origBase === nextBase && curOriginSrc.includes('?v=') && !nextSrc.includes('?v=')) {
      return false;
    }
  }
  if (!curSrc) return true;
  if (curSrc === nextSrc) return false;
  const curBase = curSrc.split('?')[0].split('#')[0];
  const nextBase = nextSrc.split('?')[0].split('#')[0];
  if (curBase === nextBase && curSrc.includes('?v=') && !nextSrc.includes('?v=')) {
    return false;
  }
  return true;
}

async function fetchJsonWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS
): Promise<unknown | null> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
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
}

export interface FetchManifestClientOptions {
  apiEndpoint?: string;
  r2Base?: string;
  overrides?: R2OverridesConfig | null;
  ignoreOverrides?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * CORS-defensive client manifest loader:
 *  1. Same-origin `/api/daily-manifest?date=<date>`
 *  2. Direct R2 `<r2Base>/daily/<date>/manifest.json`
 *  3. Returns null on failure (never throws).
 */
export async function fetchManifestWithCorsDefense(
  date: string,
  options: FetchManifestClientOptions = {}
): Promise<DailyManifest | null> {
  if (!DATE_RE.test(date)) return null;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') return null;

  const apiEndpoint = (options.apiEndpoint || '/api/daily-manifest').trim();
  const r2Base = normalizeR2PublicBase(options.r2Base);
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const adaptCtx = {
    date,
    r2Base,
    overrides: options.overrides,
    ignoreOverrides: options.ignoreOverrides,
    source: 'r2' as const,
  };

  // 1. Same-origin Cloudflare Pages Function proxy (immune to R2 CORS restriction)
  if (apiEndpoint) {
    const sep = apiEndpoint.includes('?') ? '&' : '?';
    const proxyUrl = `${apiEndpoint}${sep}date=${encodeURIComponent(date)}`;
    const rawProxy = await fetchJsonWithTimeout(proxyUrl, fetchImpl, timeoutMs);
    if (rawProxy) {
      const adapted = adaptR2Manifest(rawProxy, adaptCtx);
      if (adapted) return adapted;
    }
  }

  // 2. Direct R2 JSON fetch (succeeds automatically if R2 CORS header is enabled)
  const directUrl = `${r2Base}/daily/${encodeURIComponent(date)}/manifest.json`;
  const rawDirect = await fetchJsonWithTimeout(directUrl, fetchImpl, timeoutMs);
  if (rawDirect) {
    const adapted = adaptR2Manifest(rawDirect, adaptCtx);
    if (adapted) return adapted;
  }

  return null;
}

function preloadImage(
  url: string,
  timeoutMs = DEFAULT_PRELOAD_TIMEOUT_MS
): Promise<{ ok: boolean; width: number; height: number }> {
  return new Promise((resolve) => {
    if (!url || typeof Image === 'undefined') {
      resolve({ ok: false, width: 0, height: 0 });
      return;
    }
    const probe = new Image();
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: ok && probe.naturalWidth > 0 && probe.naturalHeight > 0,
        width: probe.naturalWidth || 0,
        height: probe.naturalHeight || 0,
      });
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    probe.decoding = 'async';
    probe.onload = () => done(true);
    probe.onerror = () => done(false);
    probe.src = url;
    if (probe.complete && probe.naturalWidth > 0) {
      done(true);
    }
  });
}

function updateCardHoverPreview(card: Element, nextSrc: string): void {
  const raw = card.getAttribute('data-hover-preview');
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    parsed.c = nextSrc;
    delete parsed.v;
    card.setAttribute('data-hover-preview', JSON.stringify(parsed));
  } catch {
    // ignore malformed preview JSON
  }
}

export async function swapEntryCover(
  coverEl: HTMLElement,
  manifest: DailyManifest
): Promise<boolean> {
  if (!coverEl || !manifest?.entryCover?.src) return false;
  const isDismissed = () =>
    Boolean(
      coverEl.hidden ||
        (typeof document !== 'undefined' &&
          document.documentElement?.classList?.contains('kw-entry-cover-dismissed'))
    );
  if (isDismissed()) return false;

  const coverImg =
    (coverEl.querySelector('img[data-entry-cover-img]') as HTMLImageElement | null) ||
    (typeof document !== 'undefined'
      ? (document.getElementById('kw-entry-cover-img') as HTMLImageElement | null)
      : null);
  if (!coverImg) return false;

  const nextSrc = manifest.entryCover.src;
  const nextOrigin = manifest.entryCover.originSrc || nextSrc;
  if (
    !shouldReplaceAssetSrc(
      coverImg.getAttribute('src'),
      nextSrc,
      coverImg.getAttribute('data-r2-origin-src')
    )
  ) {
    return false;
  }

  const loaded = await preloadImage(nextSrc);
  if (!loaded.ok) return false;
  if (isDismissed()) return false;

  const prevSrc = coverImg.getAttribute('src') || '';
  if (prevSrc && prevSrc !== nextSrc) {
    coverImg.setAttribute('data-fallback-src', prevSrc);
  }
  coverImg.removeAttribute('data-fallback-applied');
  coverImg.setAttribute('src', nextSrc);
  if (/^https?:\/\//i.test(nextOrigin)) {
    coverImg.setAttribute('data-r2-origin-src', nextOrigin);
  }
  const nextDate = manifest.entryCover.date || manifest.issueDate || '';
  if (nextDate) {
    coverImg.setAttribute('data-entry-cover-date', nextDate);
    coverEl.setAttribute('data-entry-cover-date', nextDate);
  }
  if (manifest.source) {
    coverEl.setAttribute('data-entry-cover-source', manifest.source);
  }
  if (manifest.entryCover.alt) {
    coverImg.setAttribute('alt', manifest.entryCover.alt);
  }
  const nextW = manifest.entryCover.width || loaded.width;
  const nextH = manifest.entryCover.height || loaded.height;
  if (nextW > 0 && nextH > 0) {
    coverImg.setAttribute('width', String(nextW));
    coverImg.setAttribute('height', String(nextH));
  }

  const ambientEl =
    (coverEl.querySelector('[data-entry-cover-ambient]') as HTMLElement | null) ||
    (typeof document !== 'undefined'
      ? (document.getElementById('kw-entry-cover-ambient') as HTMLElement | null)
      : null);
  if (ambientEl && ambientEl.style) {
    ambientEl.style.backgroundImage = `url('${nextSrc.replace(/'/g, '%27')}')`;
  }

  const ambientWrap =
    (coverEl.querySelector('#kw-entry-cover-ambient-wrap') as HTMLElement | null) ||
    (typeof document !== 'undefined'
      ? (document.getElementById('kw-entry-cover-ambient-wrap') as HTMLElement | null)
      : null);
  const frameEl =
    (coverEl.querySelector('#kw-entry-cover-frame') as HTMLElement | null) ||
    (typeof document !== 'undefined'
      ? (document.getElementById('kw-entry-cover-frame') as HTMLElement | null)
      : null);
  const fallbackEl =
    (coverEl.querySelector('#kw-entry-cover-fallback') as HTMLElement | null) ||
    (typeof document !== 'undefined'
      ? (document.getElementById('kw-entry-cover-fallback') as HTMLElement | null)
      : null);

  coverImg.hidden = false;
  coverEl.classList?.remove('is-loading', 'is-fallback');
  coverEl.classList?.add('is-loaded');
  if (ambientWrap) ambientWrap.hidden = false;
  if (frameEl) {
    frameEl.classList?.remove('is-loading', 'is-fallback');
    frameEl.classList?.add('is-loaded');
  }
  if (fallbackEl) fallbackEl.hidden = true;

  return true;
}

async function swapHeroImage(
  heroFigureEl: HTMLElement,
  manifest: DailyManifest
): Promise<void> {
  if (!manifest.hero?.src) return;
  const heroImg =
    (heroFigureEl.querySelector('img[data-daily-hero-img]') as HTMLImageElement | null) ||
    (document.getElementById('kw-cinema-img') as HTMLImageElement | null);
  if (!heroImg) return;

  const nextSrc = manifest.hero.src;
  if (!shouldReplaceAssetSrc(heroImg.getAttribute('src'), nextSrc, heroImg.getAttribute('data-r2-origin-src'))) {
    return;
  }

  const loaded = await preloadImage(nextSrc);
  if (!loaded.ok) return;

  if (!heroImg.getAttribute('data-fallback-src') && heroImg.getAttribute('src')) {
    heroImg.setAttribute('data-fallback-src', heroImg.getAttribute('src') || '');
  }
  heroImg.removeAttribute('srcset');
  heroImg.removeAttribute('sizes');
  heroImg.setAttribute('src', nextSrc);
  if (/^https?:\/\//i.test(nextSrc)) {
    heroImg.setAttribute('data-r2-origin-src', nextSrc);
  }
  if (manifest.hero.alt) heroImg.setAttribute('alt', manifest.hero.alt);
  const nextW = manifest.hero.width || loaded.width;
  const nextH = manifest.hero.height || loaded.height;
  if (nextW > 0 && nextH > 0) {
    heroImg.setAttribute('width', String(nextW));
    heroImg.setAttribute('height', String(nextH));
  }
  heroImg.style.removeProperty('aspect-ratio');
  heroImg.classList.add('is-moebius-hero');
  heroFigureEl.setAttribute('data-daily-hero', '1');
  if (manifest.source) heroFigureEl.setAttribute('data-daily-source', manifest.source);
  if (manifest.issueDate) heroFigureEl.setAttribute('data-hero-date', manifest.issueDate);

  const titleEl = document.getElementById('kw-cinema-title');
  if (titleEl) {
    const nextDate = normalizeHeroDate(manifest.issueDate) || normalizeHeroDate(heroFigureEl.getAttribute('data-hero-date'));
    const nextIssue = normalizeHeroIssueNumber(
      manifest.issue || titleEl.getAttribute('data-hero-issue'),
      nextDate
    );
    const nextPool = getHeroPoemPool(nextDate);
    titleEl.setAttribute('data-hero-issue', nextIssue);
    if (nextDate) titleEl.setAttribute('data-hero-date', nextDate);
    titleEl.setAttribute('data-hero-poems', JSON.stringify(nextPool));
    titleEl.textContent = resolveHeroCaption({
      issueNumber: nextIssue,
      date: nextDate,
      explicitCaption: manifest.hero.caption,
      randomFn: Math.random,
    });
  }
  const dateEl = document.getElementById('kw-cinema-date');
  if (dateEl && manifest.issueDate) {
    dateEl.textContent = manifest.issueDate;
    dateEl.setAttribute('datetime', manifest.issueDate);
  }
}

async function swapPickCardImage(card: Element, art: DailyPickArt): Promise<void> {
  if (!art?.src) return;
  const curImg = card.querySelector('.kw-card-media img[data-daily-pick-img]') as HTMLImageElement | null;
  if (curImg && !shouldReplaceAssetSrc(curImg.getAttribute('src'), art.src, curImg.getAttribute('data-r2-origin-src'))) {
    return;
  }

  const loaded = await preloadImage(art.src);
  if (!loaded.ok) return;

  let media = card.querySelector('.kw-card-media');
  if (!media) {
    media = document.createElement('div');
    media.className = card.classList.contains('lw-pick-item')
      ? 'kw-card-media lw-pick-media'
      : 'kw-card-media';
    media.setAttribute('aria-hidden', 'true');
    card.insertBefore(media, card.firstChild);
  }

  const existingImg = media.querySelector('img[data-daily-pick-img]') as HTMLImageElement | null;
  if (existingImg) {
    existingImg.setAttribute('src', art.src);
    if (/^https?:\/\//i.test(art.src)) {
      existingImg.setAttribute('data-r2-origin-src', art.src);
    }
    if (art.alt) existingImg.setAttribute('alt', art.alt);
  } else {
    const existingSvg = media.querySelector('svg[data-moebius-vignette]');
    const fallbackVignette = existingSvg?.getAttribute('data-moebius-vignette') || '';
    const img = document.createElement('img');
    img.className = 'kw-card-moebius-img';
    img.src = art.src;
    img.alt =
      art.alt ||
      (card.querySelector('.kw-card-title, .lw-row-title')?.textContent || '').trim();
    img.width = 1200;
    img.height = 896;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.setAttribute('data-daily-pick-img', '1');
    if (/^https?:\/\//i.test(art.src)) {
      img.setAttribute('data-r2-origin-src', art.src);
    }
    if (fallbackVignette) {
      img.setAttribute('data-fallback-vignette', fallbackVignette);
    }
    media.innerHTML = '';
    media.appendChild(img);
  }

  card.classList.remove('is-text-only');
  if (card.classList.contains('lw-pick-item')) {
    card.classList.add('is-illustrated');
  }
  updateCardHoverPreview(card, art.src);
}

async function swapPickCards(manifest: DailyManifest, isPinned: boolean): Promise<void> {
  const tasks: Array<Promise<void>> = [];
  const handledCards = new Set<Element>();

  // 1. Direct ID / slug matches from manifest.picks
  if (manifest.picks) {
    document.querySelectorAll('article[data-pick-id]').forEach((card) => {
      const pid = card.getAttribute('data-pick-id') || '';
      const pslug = card.getAttribute('data-pick-slug') || '';
      const art =
        (pid ? manifest.picks?.[pid] : undefined) ||
        (pslug ? manifest.picks?.[pslug] : undefined);
      if (art?.src) {
        handledCards.add(card);
        tasks.push(swapPickCardImage(card, art));
      }
    });
  }

  // 2. Positional 1-based article images (`01.webp`..`05.webp`) for the matching edition container
  if (Array.isArray(manifest.articleImages) && manifest.articleImages.some(Boolean)) {
    const containers: Element[] = [];
    const todaySection = document.getElementById('today-edition');
    if (!isPinned && todaySection) {
      const todayDate = (todaySection.getAttribute('data-edition-date') || '').slice(0, 10);
      if (!todayDate || !manifest.issueDate || manifest.issueDate >= todayDate) {
        containers.push(todaySection);
      }
    }
    if (manifest.issueDate) {
      document
        .querySelectorAll(`[data-edition-date="${manifest.issueDate}"]`)
        .forEach((el) => {
          if (!containers.includes(el)) containers.push(el);
        });
    }

    for (const container of containers) {
      container.querySelectorAll('article[data-pick-index]').forEach((card) => {
        if (handledCards.has(card)) return;
        const idxAttr = card.getAttribute('data-pick-index');
        const idx = idxAttr ? Number.parseInt(idxAttr, 10) : NaN;
        if (!Number.isInteger(idx) || idx < 1) return;
        const art = manifest.articleImages?.[idx - 1];
        if (art?.src) {
          handledCards.add(card);
          tasks.push(swapPickCardImage(card, art));
        }
      });
    }
  }

  await Promise.all(tasks);
}

export async function swapMuralPanels(
  railEl: HTMLElement,
  panels: Record<string, DailyMuralPanelArt>
): Promise<void> {
  const entries = Object.entries(panels);
  await Promise.all(
    entries.map(async ([panelKey, entry]) => {
      if (!entry?.src) return;
      const fig = railEl.querySelector(`#kw-edifice-stream figure[data-mural-panel="${panelKey}"]`);
      if (!fig) return;

      const curImg = fig.querySelector('img.kw-edifice-img') as HTMLImageElement | null;
      if (curImg && !shouldReplaceAssetSrc(curImg.getAttribute('src'), entry.src, curImg.getAttribute('data-r2-origin-src'))) {
        if (entry.trimBorder) curImg.setAttribute('data-trim-border', '1');
        return;
      }

      const loaded = await preloadImage(entry.src);
      if (!loaded.ok) return;

      let plate = fig.querySelector('.kw-edifice-plate');
      if (!plate) {
        plate = document.createElement('div');
        plate.className = 'kw-edifice-plate';
        fig.insertBefore(plate, fig.firstChild);
      }

      let im = plate.querySelector('img.kw-edifice-img') as HTMLImageElement | null;
      if (!im) {
        const oldSvg = plate.querySelector('svg.kw-edifice-svg');
        if (oldSvg) oldSvg.remove();
        im = document.createElement('img');
        im.className = 'kw-edifice-img is-moebius';
        im.width = 1200;
        im.height = 896;
        im.loading = 'lazy';
        im.decoding = 'async';
        plate.appendChild(im);
      }

      if (!im.getAttribute('data-fallback-src') && im.getAttribute('src')) {
        im.setAttribute('data-fallback-src', im.getAttribute('src') || '');
      }
      im.setAttribute('src', entry.src);
      if (/^https?:\/\//i.test(entry.src)) {
        im.setAttribute('data-r2-origin-src', entry.src);
      }
      im.width = 1200;
      im.height = 896;
      if (entry.alt || entry.caption) {
        im.setAttribute('alt', entry.alt || entry.caption || '');
      }
      im.setAttribute(
        'data-mural-source',
        /^https?:\/\//i.test(entry.src) ? 'daily-r2' : 'daily-png'
      );
      if (entry.trimBorder) {
        im.setAttribute('data-trim-border', '1');
      } else {
        im.removeAttribute('data-trim-border');
      }
      im.classList.add('is-moebius');
      fig.classList.remove('is-timeline-node');
      fig.classList.add('has-moebius-plate');
    })
  );
}

export async function initDailyArtClient(): Promise<void> {
  if (typeof document === 'undefined') return;

  const entryCoverEl = document.getElementById('kw-entry-cover');
  const heroFigureEl = document.getElementById('kw-cinema-hero');
  const railEl = document.getElementById('kw-mural-rail');
  const pinnedBox = document.querySelector('[data-edition-pinned="1"]');
  const todaySection = document.getElementById('today-edition');
  const hasPickCards = Boolean(document.querySelector('article[data-pick-id]'));

  if (!entryCoverEl && !heroFigureEl && !railEl && !hasPickCards) return;

  const railSync = railEl?.getAttribute('data-rail-sync') || '';
  const isPinned = Boolean(pinnedBox) || railSync === 'pinned';
  const pageDate =
    pinnedBox?.getAttribute('data-edition-date') ||
    todaySection?.getAttribute('data-edition-date') ||
    heroFigureEl?.getAttribute('data-hero-date') ||
    railEl?.getAttribute('data-rail-date') ||
    '';

  const apiEndpoint =
    heroFigureEl?.getAttribute('data-daily-manifest-api') ||
    railEl?.getAttribute('data-daily-manifest-api') ||
    '/api/daily-manifest';
  const r2Base =
    heroFigureEl?.getAttribute('data-r2-base') ||
    railEl?.getAttribute('data-r2-base') ||
    undefined;
  const overridesUrl =
    heroFigureEl?.getAttribute('data-r2-overrides-url') ||
    railEl?.getAttribute('data-r2-overrides-url') ||
    '/daily/r2-overrides.json';
  const inlineOverridesRaw =
    heroFigureEl?.getAttribute('data-r2-overrides') ||
    railEl?.getAttribute('data-r2-overrides') ||
    '';

  let overrides: R2OverridesConfig | null = null;
  if (inlineOverridesRaw) {
    try {
      overrides = JSON.parse(inlineOverridesRaw) as R2OverridesConfig;
    } catch {
      overrides = null;
    }
  }
  if (overridesUrl && typeof globalThis.fetch === 'function') {
    const freshOverrides = await fetchJsonWithTimeout(overridesUrl, globalThis.fetch, 3000);
    if (freshOverrides && typeof freshOverrides === 'object' && !Array.isArray(freshOverrides)) {
      overrides = freshOverrides as R2OverridesConfig;
    }
  }

  const candidateDates = computeCandidateDates({ pageDate, isPinned });
  let liveManifest: DailyManifest | null = null;
  for (const date of candidateDates) {
    liveManifest = await fetchManifestWithCorsDefense(date, {
      apiEndpoint,
      r2Base,
      overrides,
    });
    if (liveManifest) break;
  }

  if (liveManifest) {
    const tasks: Array<Promise<void>> = [];
    if (entryCoverEl && liveManifest.entryCover && !isPinned) {
      tasks.push(swapEntryCover(entryCoverEl, liveManifest).then(() => undefined));
    }
    if (heroFigureEl && liveManifest.hero) {
      tasks.push(swapHeroImage(heroFigureEl, liveManifest));
    }
    if (hasPickCards) {
      tasks.push(swapPickCards(liveManifest, isPinned));
    }
    if (
      railEl &&
      liveManifest.mural?.panels &&
      (railSync === 'daily' || liveManifest.issueDate === (railEl.getAttribute('data-rail-date') || '').slice(0, 10))
    ) {
      tasks.push(swapMuralPanels(railEl, liveManifest.mural.panels));
    }
    await Promise.all(tasks);
  }
}
