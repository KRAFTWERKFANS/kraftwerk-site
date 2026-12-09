/**
 * artwork.ts — Daily Moebius-Style Artwork Generator & History Mural Rotation Engine
 *
 * Uses Cloudflare Workers AI (default `@cf/black-forest-labs/flux-2-dev`) during the
 * daily 20:00 Asia/Shanghai publish cycle to generate:
 *  1. 1 Hero editorial illustration themed after today's highest-scoring article
 *     -> `public/daily/<issueDate>/hero.png`
 *  2. Whimsical/absurdist single-subject Moebius linework illustrations
 *     covering ALL of today's featured picks (no hard truncation below today's pick count,
 *     naturally bounded only by subrequest / time / quota budget)
 *     -> `public/daily/<issueDate>/pick-<slug>.png`
 *  3. History Mural panels:
 *     - Panel 12 (`NOW`) rotated every day (`seed = YYYYMMDD`)
 *     - 1 historical panel (`1..11`) rotated sequentially (`seed = 20260000 + panelNum`)
 *     - Plus automatic backfill of any remaining unillustrated historical panels (`1..11`)
 *       whenever subrequest / quota / time budget allows
 *     -> `public/daily/<issueDate>/mural-panel-01..12.png`
 *
 * Static Data Contracts:
 *  - `public/daily/mural-state.json`
 *  - `public/daily/latest.json`
 *  - `src/data/picks/<issueDate>.json` (`heroImage`, `picks[].illustrationUrl`,
 *    `picks[].illustrationAlt`, `historyRail.panels[i].imageUrl`)
 *
 * Fault Tolerance:
 *  - Unbound `env.AI`, timeouts, HTTP 429 / neuron quota exhaustion, or malformed
 *    outputs are logged and gracefully degraded (skipping failed/remaining images)
 *    without ever blocking daily publishing or GitHub commits.
 */

import type { HistoryRailEdition, HistoryRailEra, HistoryRailPanel } from './edition.ts';
import type { ExtraCommitFile } from './github.ts';
import type { StoredPick } from './pipeline.ts';

export const DEFAULT_WORKERS_AI_IMAGE_MODEL = '@cf/black-forest-labs/flux-1-schnell';
export const MURAL_PANEL_COUNT = 12;
export const NOW_PANEL_NUMBER = 12;
export const ROTATABLE_PANEL_COUNT = 11;
export const DEFAULT_FEATURED_PICKS_COUNT = 5;
export const DEFAULT_IMAGE_TIMEOUT_MS = 20_000;
export const DEFAULT_TOTAL_ARTWORK_BUDGET_MS = 120_000;
export const DEFAULT_ARTWORK_CONCURRENCY = 3;

export const HERO_DIMENSIONS = { width: 1024, height: 576, steps: 20 } as const;
export const PICK_DIMENSIONS = { width: 768, height: 576, steps: 18 } as const;
export const MURAL_DIMENSIONS = { width: 768, height: 576, steps: 20 } as const;

export interface WorkersAiRunLike {
  run(
    model: string,
    inputs: Record<string, unknown>,
    options?: Record<string, unknown>
  ): Promise<unknown>;
}

/**
 * Accepts either Cloudflare's official `Ai` binding from `@cloudflare/workers-types`
 * or a lightweight test double implementing `{ run(model, inputs, options?) }`.
 */
export type WorkersAiLike = Ai | WorkersAiRunLike;

export interface MuralPanelStateEntry {
  src: string;
  updatedAt: string;
  seed: number;
  caption: string;
}

export interface MuralStateFile {
  updatedAt: string;
  issueDate: string;
  lastRotatedPanel: number;
  lastRotatedDate?: string;
  nextRotatePanel: number;
  nowPanel: 12;
  panels: Record<string, MuralPanelStateEntry>;
}

export interface DailyLatestHero {
  src: string;
  alt: string;
  pickId?: string;
  caption?: string;
}

export interface DailyLatestPickArt {
  src: string;
  alt: string;
}

export interface DailyLatestFile {
  issueDate: string;
  updatedAt: string;
  hero: DailyLatestHero;
  picks: Record<string, DailyLatestPickArt>;
  mural: {
    rotatedPanel: number;
    nowPanel: 12;
    panels: Record<string, MuralPanelStateEntry>;
  };
}

export interface MuralRotationPlan {
  issueDate: string;
  targetRotatePanel: number;
  nowPanel: 12;
  rotatedSeed: number;
  nowSeed: number;
  nextAfterSuccess: number;
  previousLastRotated: number;
  sameDayRetry: boolean;
}

export interface HeroPromptSpec {
  prompt: string;
  alt: string;
  caption: string;
  seed: number;
  pickId?: string;
}

export interface PickPromptSpec {
  pickId: string;
  slug: string;
  prompt: string;
  alt: string;
  seed: number;
}

export interface MuralPanelPromptSpec {
  panelNum: number;
  prompt: string;
  alt: string;
  caption: string;
  seed: number;
}

export interface ArtworkGenerationReport {
  enabled: boolean;
  model: string;
  reason: string;
  heroGenerated: boolean;
  picksRequested: number;
  picksGenerated: number;
  muralTargetPanel: number;
  muralRotatedUpdated: boolean;
  muralNowUpdated: boolean;
  muralBackfillRequested: number;
  muralBackfillGenerated: number;
  muralBackfilledPanels: number[];
  generatedCount: number;
  skippedCount: number;
  failedCount: number;
  quotaExhausted: boolean;
  durationMs: number;
  errors: string[];
}

export interface GeneratedPickIllustration {
  url: string;
  alt: string;
  slug: string;
}

export interface DailyArtworkResult {
  assets: ExtraCommitFile[];
  muralState: MuralStateFile;
  latestJson: DailyLatestFile;
  heroImageUrl?: string;
  heroImageAlt?: string;
  pickIllustrations: Record<string, GeneratedPickIllustration>;
  historyRailPanels: HistoryRailPanel[];
  report: ArtworkGenerationReport;
}

export interface GenerateDailyArtworkOptions {
  ai?: WorkersAiLike;
  enabled?: boolean;
  model?: string;
  issueDate: string;
  nowIso?: string;
  topPick?: StoredPick;
  featuredPicks: readonly StoredPick[];
  historyRail: HistoryRailEdition;
  existingMuralState?: MuralStateFile | null;
  maxImages?: number;
  maxFeaturedPicks?: number;
  backfillUnillustratedMural?: boolean;
  timeoutMs?: number;
  maxTotalDurationMs?: number;
  concurrency?: number;
  logger?: Pick<Console, 'info' | 'warn'>;
}

const DOMAIN_HERO_MOTIFS: Readonly<Record<string, string>> = {
  consciousness:
    'a solitary robed observer standing before a floating alabaster observatory and suspended translucent polyhedra over tranquil sunlit dunes',
  psychology:
    'impossible sunlit sandstone stairways, floating brass pendulums, and quiet mirrored archways suspended above an airy canyon',
  tech:
    'intricate ceramic-and-brass clockwork monoliths and delicate orbital antennae hovering serenely above geometric desert mesas',
  science:
    'a monumental bronze astrolabe, crystalline prism arches, and drifting planetary rings sketched across an open pale sky',
  finance:
    'a surreal cantilevered marble viaduct holding colossal delicate balance scales and floating paper ledgers over calm coastal cliffs',
  politics:
    'a sweeping neoclassical colonnade open to the sky with flocks of origami birds circling a slender stone obelisk',
  history:
    'tiered sedimentary cliff-libraries carved with arches, slender bridges, and tiny travelers ascending toward ancient sundials',
  'art-music':
    'giant sculpted brass acoustic horns, suspended geometric monoliths, and drifting ink ribbons above a quiet plateau',
  film:
    'an open-air desert amphitheater projecting a luminous beam of pale light onto a solitary floating monolithic screen',
};

const DOMAIN_ABSURD_MOTIFS: Readonly<Record<string, string>> = {
  consciousness: 'an eccentric brass diving-helmet teapot levitating two tiny clouds and an eye-shaped hourglass',
  psychology: 'a polite top-hatted owl balancing an upside-down spiral staircase on a pocket watch',
  tech: 'a miniature wind-up mechanical beetle carrying a delicate glowing vacuum tube on a velvet cushion',
  science: 'a tiny brass telescope mounted on a walking tortoise observing a hovering crystalline apple',
  finance: 'a dapper monocled goose weighing a single feather against an ornate miniature bank vault',
  politics: 'a ceremonious bowler-hatted pelican stamping floating paper airplanes at a tiny wooden podium',
  history: 'a curious scholar crab carrying an antique marble column and three tiny scrolls as its shell',
  'art-music': 'a surreal miniature gramophone sprouting geometric musical horns and a tiny perched songbird',
  film: 'a whimsical vintage 35mm movie camera standing on bird legs projecting a tiny glowing moon',
};

const ACTOR_VISUAL_MAP: Readonly<Record<string, string>> = {
  alchemist: 'a quirky slender alchemist with round spectacles',
  philosopher: 'an absent-minded robed philosopher peering thoughtfully',
  captain: 'a tiny nautical captain wearing an oversized bicorne hat',
  banker: 'a formal miniature banker in a tall top hat',
  'judge-cat': 'a solemn feline judge in tiny robes holding a gavel',
  scholar: 'a whimsical scholar carrying an absurdly tall stack of books',
  director: 'a beret-wearing miniature film director holding tweezers',
  robot: 'a charming retro cylindrical brass automaton',
  rover: 'a delicate six-wheeled vintage planetary rover',
  detective: 'a curious coat-wearing detective with a giant magnifying glass',
  physicist: 'an eccentric physicist tuning fine geometric strings',
  reader: 'a serene tiny reader perched atop a floating stack of folios',
  bureaucrat: 'a deadpan clerk in a crisp coat holding an oversized rubber stamp',
  goose: 'a dignified goose wearing a tiny top hat',
  musician: 'a whimsical miniature musician playing an impossible brass horn',
  historian: 'an eccentric archivist examining ancient artifacts with calipers',
};

const PROP_VISUAL_MAP: Readonly<Record<string, string>> = {
  prism: 'a giant crystalline optical prism refracting soft beams',
  pedestal: 'an upside-down fluted marble column',
  clipper: 'a razor-slender wind-powered miniature sailing vessel',
  trolley: 'a surreal brass trolley carrying a single giant gear and an apple',
  scales: 'a whimsical ornate balance scale tipping impossibly',
  mirror: 'a freestanding tall mirror revealing floating Escher stairs',
  miniature: 'a tiny hand-crafted architectural tower model',
  gramophone: 'an oversized antique brass gramophone horn',
  teapot: 'an elegant porcelain teapot sprouting tiny clouds',
  labyrinth: 'an open pocket-watch housing a miniature spiral labyrinth',
  satellite: 'a baroque copper satellite holding a delicate butterfly net',
  'arch-library': 'a floating miniature arched stone library pavilion',
  typewriter: 'an antique brass typewriter typing floating clouds',
  telescope: 'a slender brass astronomical telescope tilted skyward',
  hourglass: 'a levitating crystal hourglass trickling glowing stars',
  globe: 'an intricate armillary globe floating off its axis',
};

const TWIST_VISUAL_MAP: Readonly<Record<string, string>> = {
  stars: 'surrounded by tiny drifting geometric stars',
  'paper-planes': 'with crisp folded paper airplanes orbiting gently',
  'tea-tub': 'trailing a whimsical floating teacup',
  'abacus-pigeon': 'watched by a tiny pigeon counting on a miniature abacus',
  curtain: 'framed by a small floating velvet drapery edge',
  stairs: 'connected to a tiny floating impossible staircase',
  spotlight: 'illuminated by a gentle diagonal cone of pale light',
  bubbles: 'emitting delicate iridescent ink bubbles',
  'rain-umbrella': 'beneath a single polite tiny raincloud holding a miniature umbrella',
  clockwork: 'linked to delicate floating brass clockwork gears',
  orbit: 'circled by slender ink orbital rings',
  clouds: 'floating beside two serene scalloped Moebius clouds',
  birds: 'accompanied by three tiny crisp silhouettes of soaring birds',
  'floating-hand': 'with a delicate surreal gloved hand gently adjusting a detail',
};

const FOUNDING_ERA_CAPTIONS: ReadonlyArray<{ year: string; title: string }> = [
  { year: '40,000 BC', title: '火与工具' },
  { year: '3200 BC', title: '泥板与书写' },
  { year: '400 BC', title: '广场与辩证法' },
  { year: '100 AD', title: '工程与法权' },
  { year: '1250', title: '经院与手抄本' },
  { year: '1450', title: '活字印刷' },
  { year: '1609', title: '望远镜与观测' },
  { year: '1687', title: '定律与现代金融' },
  { year: '1927', title: '电影与现代主义' },
  { year: '1974', title: '电子合成与信息论' },
  { year: '1990s', title: '意识与认知前沿' },
  { year: 'NOW', title: '独立纸页与长久思考' },
];

export function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

function fnv1a32(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 2_147_483_000 + 1;
}

function sanitizePromptSnippet(text: string | undefined, maxLen: number): string {
  if (!text) return '';
  return text
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/["'`<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Deterministic `YYYYMMDD` seed for Panel 12 (`NOW`) and Hero art.
 */
export function computeNowPanelSeed(issueDate: string): number {
  const digits = String(issueDate || '').replace(/[^0-9]/g, '');
  if (digits.length === 8) {
    const parsed = Number(digits);
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }
  return 20260101;
}

/**
 * Deterministic `20260000 + panelNum` seed for rotating historical panels `1..11`.
 */
export function computeRotatedPanelSeed(panelNum: number): number {
  const clamped = Math.max(1, Math.min(ROTATABLE_PANEL_COUNT, Math.floor(panelNum)));
  return 20260000 + clamped;
}

export function computePickArtworkSeed(issueDate: string, pickId: string): number {
  return fnv1a32(`pick:${issueDate}:${pickId}`);
}

/**
 * Produces a URL- and filesystem-safe slug for `public/daily/<issueDate>/pick-<slug>.png`.
 */
export function slugifyPickId(
  pick: Pick<StoredPick, 'id' | 'title'>,
  usedSlugs?: Set<string>
): string {
  const rawBase = (pick.id || pick.title || 'pick')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  const base = rawBase || 'pick';
  if (!usedSlugs) return base;
  if (!usedSlugs.has(base)) {
    usedSlugs.add(base);
    return base;
  }
  let suffix = 2;
  while (usedSlugs.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  const unique = `${base}-${suffix}`;
  usedSlugs.add(unique);
  return unique;
}

function parseSatireSceneCues(satireScene?: string): string {
  if (!satireScene) return '';
  const parts = satireScene.split(':').map((s) => s.trim().toLowerCase());
  if (parts.length !== 3) return '';
  const actor = ACTOR_VISUAL_MAP[parts[0]];
  const prop = PROP_VISUAL_MAP[parts[1]];
  const twist = TWIST_VISUAL_MAP[parts[2]];
  return [actor, prop ? `interacting with ${prop}` : '', twist].filter(Boolean).join(', ');
}

/**
 * Builds the Moebius-style editorial Hero prompt themed around today's top-scoring pick.
 */
export function buildHeroArtworkPrompt(
  topPick: Pick<
    StoredPick,
    'id' | 'title' | 'domain' | 'excerpt' | 'curatorNote' | 'satireScene' | 'sourceName'
  > | undefined,
  issueDate: string
): HeroPromptSpec {
  const domain = topPick?.domain || 'consciousness';
  const domainMotif = DOMAIN_HERO_MOTIFS[domain] || DOMAIN_HERO_MOTIFS.consciousness;
  const titleHint = sanitizePromptSnippet(topPick?.title, 110);
  const excerptHint = sanitizePromptSnippet(topPick?.excerpt, 120);
  const sceneHint = parseSatireSceneCues(topPick?.satireScene);

  const subjectLine = titleHint
    ? `Conceptual editorial theme inspired by "${titleHint}"${excerptHint ? ` (${excerptHint})` : ''}.`
    : 'Conceptual editorial theme of quiet contemplation, independent archives, and luminous cosmic architecture.';

  const prompt = [
    'Moebius (Jean Giraud) ligne claire European bande dessinee panoramic editorial illustration,',
    'crisp ultra-fine black dip-pen ink linework, delicate stippled hatching, luminous pastel watercolor washes in sage green, cerulean blue, warm ochre, and soft terracotta on warm ivory archival paper,',
    `Primary visual scene: ${domainMotif}.`,
    sceneHint ? `Subtle surreal narrative detail: ${sceneHint}.` : '',
    subjectLine,
    'Wide 16:9 composition with generous atmospheric open sky and architectural poise, museum-grade print clarity,',
    'strictly zero text, no letters, no typography, no signatures, no speech bubbles, no borders, no frames.',
  ]
    .filter(Boolean)
    .join(' ');

  const shortTitle = sanitizePromptSnippet(topPick?.title, 48);
  const alt = shortTitle
    ? `墨比斯线描风格每日主视觉：以当日最高分文章《${shortTitle}》为灵感创作的编辑部插画`
    : `墨比斯线描风格每日主视觉：${issueDate} 精选刊主题插画`;
  const caption = shortTitle
    ? `${issueDate} 主视觉 · 主题源自当日最高分长文《${shortTitle}》`
    : `${issueDate} 每日精选主视觉`;

  return {
    prompt,
    alt,
    caption,
    seed: computeNowPanelSeed(issueDate),
    ...(topPick?.id ? { pickId: topPick.id } : {}),
  };
}

/**
 * Builds a whimsical/absurdist single-subject Moebius linework vignette prompt for a featured pick.
 */
export function buildPickArtworkPrompt(
  pick: Pick<
    StoredPick,
    'id' | 'title' | 'domain' | 'excerpt' | 'curatorNote' | 'satireScene'
  >,
  issueDate: string,
  usedSlugs?: Set<string>
): PickPromptSpec {
  const slug = slugifyPickId(pick, usedSlugs);
  const sceneCues = parseSatireSceneCues(pick.satireScene);
  const domainFallback = DOMAIN_ABSURD_MOTIFS[pick.domain] || DOMAIN_ABSURD_MOTIFS.consciousness;
  const titleHint = sanitizePromptSnippet(pick.title, 90);
  const excerptHint = sanitizePromptSnippet(pick.excerpt, 90);

  const focalSubject = sceneCues || domainFallback;
  const prompt = [
    'Whimsical absurdist single-subject Moebius (Jean Giraud) ligne claire ink linework vignette illustration,',
    'inspired by New Yorker spot illustrations and surreal European comic art,',
    'fine black dip-pen ink outlines with light muted sage-green and warm ochre watercolor accents,',
    `Centered isolated quirky single subject: ${focalSubject}.`,
    titleHint ? `Playful visual metaphor hinting at "${titleHint}"${excerptHint ? ` — ${excerptHint}` : ''}.` : '',
    'Pure clean warm-white #FFFFFF paper background with generous empty margin space around the floating subject,',
    'no busy background, no landscape horizon, no frame, no border, strictly zero text, no letters, no numbers, no watermark.',
  ]
    .filter(Boolean)
    .join(' ');

  const shortTitle = sanitizePromptSnippet(pick.title, 44);
  const alt = `墨比斯怪诞单主体线描配图：《${shortTitle || pick.id}》主题插画`;

  return {
    pickId: pick.id,
    slug,
    prompt,
    alt,
    seed: computePickArtworkSeed(issueDate, pick.id),
  };
}

/**
 * Builds a cohesive Moebius panoramic history scroll panel prompt (Panels 1..11 or Panel 12 NOW).
 */
export function buildMuralPanelPrompt(
  panelNum: number,
  era: Pick<HistoryRailEra, 'year' | 'title' | 'description' | 'scene' | 'alt' | 'relatedDomain'> | undefined,
  issueDate: string,
  topPick?: Pick<StoredPick, 'title' | 'domain' | 'excerpt'>
): MuralPanelPromptSpec {
  const clampedPanel = Math.max(1, Math.min(MURAL_PANEL_COUNT, Math.floor(panelNum)));
  const isNow = clampedPanel === NOW_PANEL_NUMBER;
  const seed = isNow ? computeNowPanelSeed(issueDate) : computeRotatedPanelSeed(clampedPanel);
  const founding = FOUNDING_ERA_CAPTIONS[clampedPanel - 1];
  const year = isNow ? 'NOW' : era?.year || founding.year;
  const title = era?.title || founding.title;
  const sceneCues = parseSatireSceneCues(era?.scene);
  const domainMotif =
    DOMAIN_HERO_MOTIFS[era?.relatedDomain || topPick?.domain || 'history'] ||
    DOMAIN_HERO_MOTIFS.history;
  const topTitleHint = isNow ? sanitizePromptSnippet(topPick?.title, 90) : '';

  const narrativeFocus = isNow
    ? `Contemporary NOW milestone for ${issueDate}: ${sceneCues || domainMotif}${topTitleHint ? `, echoing today's lead essay "${topTitleHint}"` : ''}.`
    : `Historical civilization milestone (${year}): ${sceneCues || domainMotif}.`;

  const prompt = [
    'Moebius (Jean Giraud) ligne claire horizontal museum scroll panel illustration,',
    'consistent delicate black dip-pen ink contours, airy warm-ivory #FAF8F3 paper sky, restrained pastel watercolor washes in sage green, slate blue, and warm ochre,',
    'continuous mid-low horizon line designed to align seamlessly in a 12-panel civilization mural,',
    narrativeFocus,
    'Playful subtle surreal visual wit, calm architectural rhythm, clean edge-to-edge composition,',
    'strictly zero text, no dates, no labels, no numbers, no borders, no frames, no watermark.',
  ].join(' ');

  const caption = `${year} · ${title}`;
  const alt =
    era?.alt && era.alt.trim().length > 0
      ? era.alt
      : `墨比斯风格历史长卷第 ${pad2(clampedPanel)} 格（${caption}）`;

  return {
    panelNum: clampedPanel,
    prompt,
    alt,
    caption,
    seed,
  };
}

function normalizeRotatablePanel(val: unknown): number | null {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  const n = Math.floor(val);
  if (n >= 1 && n <= ROTATABLE_PANEL_COUNT) return n;
  return null;
}

/**
 * Pure state machine planner for daily 2-panel history mural rotation:
 *  - Panel 12 (`NOW`) ALWAYS targets regeneration with `seed = YYYYMMDD`
 *  - One historical panel (`1..11`) rotates sequentially with `seed = 20260000 + panelNum`
 *    advancing `1 -> 2 -> ... -> 11 -> 1`.
 *  - Re-running on the exact same `issueDate` is idempotent (reuses `lastRotatedPanel`).
 */
export function planMuralRotation(
  existingState: MuralStateFile | null | undefined,
  issueDate: string
): MuralRotationPlan {
  const prevLast = normalizeRotatablePanel(existingState?.lastRotatedPanel) ?? 0;
  const prevNext = normalizeRotatablePanel(existingState?.nextRotatePanel);
  const prevPanelEntry = prevLast >= 1 ? existingState?.panels?.[String(prevLast)] : undefined;
  const rotatedOnIssueDate =
    prevLast >= 1 &&
    (existingState?.lastRotatedDate === issueDate ||
      Boolean(prevPanelEntry?.src?.includes(`/daily/${issueDate}/`)) ||
      (!existingState?.lastRotatedDate &&
        existingState?.issueDate === issueDate &&
        Boolean(prevPanelEntry?.updatedAt?.startsWith(issueDate))));
  const sameDayRetry = Boolean(
    existingState && existingState.issueDate === issueDate && rotatedOnIssueDate
  );

  let targetRotatePanel: number;
  if (sameDayRetry) {
    targetRotatePanel = prevLast;
  } else if (
    prevNext !== null &&
    !(
      prevLast >= 1 &&
      prevNext === prevLast &&
      existingState?.issueDate !== issueDate &&
      hasDailyMuralArtwork(prevPanelEntry)
    )
  ) {
    targetRotatePanel = prevNext;
  } else if (prevLast >= 1) {
    targetRotatePanel = (prevLast % ROTATABLE_PANEL_COUNT) + 1;
  } else {
    targetRotatePanel = 1;
  }

  return {
    issueDate,
    targetRotatePanel,
    nowPanel: NOW_PANEL_NUMBER,
    rotatedSeed: computeRotatedPanelSeed(targetRotatePanel),
    nowSeed: computeNowPanelSeed(issueDate),
    nextAfterSuccess: (targetRotatePanel % ROTATABLE_PANEL_COUNT) + 1,
    previousLastRotated: prevLast,
    sameDayRetry,
  };
}

/**
 * Returns true if a mural panel already carries a generated daily Moebius artwork
 * under `/daily/` (rather than missing or pointing to a static `/mural/era-XX.webp`
 * or `/data/mural-panel-XX.svg` fallback).
 */
export function hasDailyMuralArtwork(entry: MuralPanelStateEntry | undefined): boolean {
  return Boolean(entry && typeof entry.src === 'string' && entry.src.trim().startsWith('/daily/'));
}

/**
 * Returns true if a panel image URL is missing or points to a legacy/placeholder fallback
 * (`/mural/era-XX.webp`, `/mural/editions/...`, `/data/mural-panel-XX.svg`) rather than
 * a real Moebius artwork path (e.g. `/daily/...`).
 */
export function isLegacyMuralFallbackSrc(src: string | undefined): boolean {
  if (typeof src !== 'string') return true;
  const trimmed = src.trim();
  return (
    !trimmed ||
    trimmed.startsWith('/mural/era-') ||
    trimmed.startsWith('/mural/editions/') ||
    trimmed.startsWith('/data/mural-panel-')
  );
}

/**
 * Lists all historical mural panels (`1..11`, excluding `excludePanel`) that do not yet
 * have generated `/daily/` Moebius artwork, ordered sequentially starting after `excludePanel`.
 */
export function findUnillustratedMuralPanels(
  existingState: MuralStateFile | null | undefined,
  excludePanel: number
): number[] {
  const result: number[] = [];
  const start =
    excludePanel >= 1 && excludePanel <= ROTATABLE_PANEL_COUNT
      ? (excludePanel % ROTATABLE_PANEL_COUNT) + 1
      : 1;
  for (let offset = 0; offset < ROTATABLE_PANEL_COUNT; offset += 1) {
    const panelNum = ((start - 1 + offset) % ROTATABLE_PANEL_COUNT) + 1;
    if (panelNum === excludePanel) continue;
    const entry = existingState?.panels?.[String(panelNum)];
    if (!hasDailyMuralArtwork(entry)) {
      result.push(panelNum);
    }
  }
  return result;
}

/**
 * Builds the next `public/daily/mural-state.json` snapshot while guaranteeing:
 *  - All 12 panels (`"1"`..`"12"`) always carry a valid `src` (never a dangling 404).
 *  - Rotation pointer (`lastRotatedPanel` / `nextRotatePanel`) ONLY advances when
 *    `rotatedPanelUpdated` succeeded; if generation failed/skipped, tomorrow retries it.
 */
export function finalizeMuralState(opts: {
  existingState?: MuralStateFile | null;
  plan: MuralRotationPlan;
  eras: readonly HistoryRailEra[];
  updatedAt: string;
  rotatedUpdate?: { src: string; caption: string; seed: number } | null;
  nowUpdate?: { src: string; caption: string; seed: number } | null;
  extraPanelUpdates?: Record<number, { src: string; caption: string; seed: number }>;
}): MuralStateFile {
  const panels: Record<string, MuralPanelStateEntry> = {};

  for (let panelNum = 1; panelNum <= MURAL_PANEL_COUNT; panelNum += 1) {
    const key = String(panelNum);
    const prev = opts.existingState?.panels?.[key];
    const era = opts.eras[panelNum - 1];
    const founding = FOUNDING_ERA_CAPTIONS[panelNum - 1];
    const defaultCaption = era
      ? `${panelNum === NOW_PANEL_NUMBER ? 'NOW' : era.year} · ${era.title}`
      : `${founding.year} · ${founding.title}`;
    const defaultSrc = `/data/mural-panel-${pad2(panelNum)}.svg`;
    const defaultSeed =
      panelNum === NOW_PANEL_NUMBER
        ? opts.plan.nowSeed
        : computeRotatedPanelSeed(panelNum);
    const extraUpdate = opts.extraPanelUpdates?.[panelNum];

    if (panelNum === opts.plan.targetRotatePanel && opts.rotatedUpdate) {
      panels[key] = {
        src: opts.rotatedUpdate.src,
        updatedAt: opts.updatedAt,
        seed: opts.rotatedUpdate.seed,
        caption: opts.rotatedUpdate.caption,
      };
    } else if (panelNum === NOW_PANEL_NUMBER && opts.nowUpdate) {
      panels[key] = {
        src: opts.nowUpdate.src,
        updatedAt: opts.updatedAt,
        seed: opts.nowUpdate.seed,
        caption: opts.nowUpdate.caption,
      };
    } else if (extraUpdate) {
      panels[key] = {
        src: extraUpdate.src,
        updatedAt: opts.updatedAt,
        seed: extraUpdate.seed,
        caption: extraUpdate.caption,
      };
    } else if (prev && typeof prev.src === 'string' && !isLegacyMuralFallbackSrc(prev.src)) {
      panels[key] = {
        src: prev.src.trim(),
        updatedAt: prev.updatedAt || opts.updatedAt,
        seed: typeof prev.seed === 'number' && Number.isFinite(prev.seed) ? prev.seed : defaultSeed,
        caption: prev.caption || defaultCaption,
      };
    } else {
      panels[key] = {
        src: defaultSrc,
        updatedAt: opts.updatedAt,
        seed: defaultSeed,
        caption: defaultCaption,
      };
    }
  }

  const rotatedSucceeded = Boolean(opts.rotatedUpdate);
  const anyPanelUpdated =
    rotatedSucceeded ||
    Boolean(opts.nowUpdate) ||
    Boolean(opts.extraPanelUpdates && Object.keys(opts.extraPanelUpdates).length > 0);
  const lastRotatedPanel = rotatedSucceeded
    ? opts.plan.targetRotatePanel
    : opts.plan.previousLastRotated;
  const lastRotatedDate = rotatedSucceeded
    ? opts.plan.issueDate
    : opts.existingState?.lastRotatedDate;
  const nextRotatePanel = rotatedSucceeded
    ? opts.plan.nextAfterSuccess
    : opts.plan.targetRotatePanel;
  const resolvedIssueDate =
    anyPanelUpdated || !opts.existingState?.issueDate
      ? opts.plan.issueDate
      : opts.existingState.issueDate;

  return {
    updatedAt: opts.updatedAt,
    issueDate: resolvedIssueDate,
    lastRotatedPanel,
    ...(lastRotatedDate ? { lastRotatedDate } : {}),
    nextRotatePanel,
    nowPanel: NOW_PANEL_NUMBER,
    panels,
  };
}

/**
 * Builds the 12-item `historyRail.panels` array required by the frontend static contract,
 * synchronizing each panel's `imageUrl` with `mural-state.json`.
 */
export function buildHistoryRailPanels(
  eras: readonly HistoryRailEra[],
  muralState: MuralStateFile
): HistoryRailPanel[] {
  const panels: HistoryRailPanel[] = [];
  for (let idx = 0; idx < MURAL_PANEL_COUNT; idx += 1) {
    const panelNum = idx + 1;
    const era = eras[idx];
    const stateEntry = muralState.panels[String(panelNum)];
    const founding = FOUNDING_ERA_CAPTIONS[idx];
    const year = panelNum === NOW_PANEL_NUMBER ? 'NOW' : era?.year || founding.year;
    const title = era?.title || founding.title;
    const fallbackSrc = `/data/mural-panel-${pad2(panelNum)}.svg`;
    const imageUrl =
      stateEntry && !isLegacyMuralFallbackSrc(stateEntry.src)
        ? stateEntry.src.trim()
        : fallbackSrc;

    panels.push({
      panel: panelNum,
      id: era?.id || `panel-${pad2(panelNum)}`,
      year,
      title,
      caption: stateEntry?.caption || `${year} · ${title}`,
      description: era?.description || '',
      imageUrl,
      alt: era?.alt || `墨比斯风格历史长卷第 ${pad2(panelNum)} 格（${year} · ${title}）`,
      seed:
        stateEntry?.seed ??
        (panelNum === NOW_PANEL_NUMBER
          ? computeNowPanelSeed(muralState.issueDate)
          : computeRotatedPanelSeed(panelNum)),
      updatedAt: stateEntry?.updatedAt || muralState.updatedAt,
    });
  }
  return panels;
}

function enrichHistoryRailErasFromPanels(
  eras: readonly HistoryRailEra[],
  panels: readonly HistoryRailPanel[]
): HistoryRailEra[] {
  return eras.map((era, idx) => {
    const panel = panels[idx];
    const resolvedUrl =
      panel && !isLegacyMuralFallbackSrc(panel.imageUrl)
        ? panel.imageUrl.trim()
        : !isLegacyMuralFallbackSrc(era.imageUrl)
          ? era.imageUrl!.trim()
          : !isLegacyMuralFallbackSrc(era.image)
            ? era.image!.trim()
            : undefined;
    if (!resolvedUrl) {
      const { image: _img, imageUrl: _imgUrl, ...rest } = era;
      return rest;
    }
    return {
      ...era,
      image: resolvedUrl,
      imageUrl: resolvedUrl,
    };
  });
}

/**
 * Synchronizes a newly generated 12-era `historyRail` against an existing read-only
 * `public/daily/mural-state.json` snapshot without running Workers AI or mutating state:
 *  - Preserves existing `/daily/...` Moebius panel paths on both `eras[i]` and `panels[i]`.
 *  - Leaves unillustrated `eras[i]` without hardcoded image fields so future `mural-state.json`
 *    updates (e.g. from muse+kiki) take effect automatically without being shadowed by stale paths.
 */
export function syncHistoryRailWithMuralState(opts: {
  historyRail: HistoryRailEdition;
  existingMuralState?: MuralStateFile | null;
  issueDate: string;
  nowIso?: string;
}): HistoryRailEdition {
  const updatedAt = opts.nowIso || new Date().toISOString();
  const eras = opts.historyRail.eras || [];
  const plan = planMuralRotation(opts.existingMuralState, opts.issueDate);
  const snapshot = finalizeMuralState({
    existingState: opts.existingMuralState,
    plan,
    eras,
    updatedAt,
    rotatedUpdate: null,
    nowUpdate: null,
  });
  const panels = buildHistoryRailPanels(eras, snapshot);
  return {
    ...opts.historyRail,
    eras: enrichHistoryRailErasFromPanels(eras, panels),
    panels,
  };
}

/**
 * Decorates a daily issue payload's `historyRail` and `picks` with generated artwork URLs
 * without mutating the input objects.
 */
export function applyArtworkToEditionData(opts: {
  historyRail: HistoryRailEdition;
  picks: readonly StoredPick[];
  artwork: DailyArtworkResult;
}): {
  heroImage?: string;
  historyRail: HistoryRailEdition;
  picks: StoredPick[];
} {
  const enrichedEras = enrichHistoryRailErasFromPanels(
    opts.historyRail.eras,
    opts.artwork.historyRailPanels
  );

  const enrichedHistoryRail: HistoryRailEdition = {
    ...opts.historyRail,
    eras: enrichedEras,
    panels: opts.artwork.historyRailPanels,
  };

  const enrichedPicks: StoredPick[] = opts.picks.map((pick) => {
    const art = opts.artwork.pickIllustrations[pick.id];
    if (!art) return { ...pick };
    return {
      ...pick,
      illustrationUrl: art.url,
      illustrationAlt: art.alt,
    };
  });

  return {
    ...(opts.artwork.heroImageUrl ? { heroImage: opts.artwork.heroImageUrl } : {}),
    historyRail: enrichedHistoryRail,
    picks: enrichedPicks,
  };
}

/**
 * Detects Cloudflare Workers AI HTTP 429, rate-limit, or daily neuron quota errors.
 */
export function isQuotaOrRateLimitError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object' && err !== null) {
    const rec = err as Record<string, unknown>;
    if (
      rec.status === 429 ||
      rec.statusCode === 429 ||
      rec.code === 429 ||
      rec.code === 4006
    ) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(?:429|4006)\b|too many requests|rate[- ]?limit|quota|daily free allocation|neurons?\b.*exhaust|capacity exceeded/i.test(
    msg
  );
}

/**
 * Fast chunked Uint8Array -> Base64 encoder (CPU-safe in Cloudflare Workers).
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const chunk = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function isLikelyBase64(value: string): boolean {
  const clean = value.replace(/\s+/g, '');
  return clean.length >= 16 && /^[A-Za-z0-9+/]+=*$/.test(clean);
}

/**
 * Normalizes any Workers AI image output shape (`{ image }`, `Uint8Array`, `ArrayBuffer`,
 * `ReadableStream`, `Response`, or base64/data-URL string) to a clean base64 string.
 */
export async function extractImageBase64(result: unknown): Promise<string | null> {
  if (!result) return null;

  if (typeof result === 'string') {
    const stripped = result.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '').replace(/\s+/g, '');
    return isLikelyBase64(stripped) ? stripped : null;
  }

  if (result instanceof Uint8Array) {
    return result.byteLength > 0 ? uint8ArrayToBase64(result) : null;
  }

  if (result instanceof ArrayBuffer) {
    return result.byteLength > 0 ? uint8ArrayToBase64(new Uint8Array(result)) : null;
  }

  if (typeof Response !== 'undefined' && result instanceof Response) {
    if (!result.ok) {
      throw new Error(`Workers AI returned HTTP ${result.status}`);
    }
    const ct = (result.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('application/json')) {
      return extractImageBase64(await result.json());
    }
    const buf = await result.arrayBuffer();
    return buf.byteLength > 0 ? uint8ArrayToBase64(new Uint8Array(buf)) : null;
  }

  if (typeof ReadableStream !== 'undefined' && result instanceof ReadableStream) {
    const buf = await new Response(result).arrayBuffer();
    return buf.byteLength > 0 ? uint8ArrayToBase64(new Uint8Array(buf)) : null;
  }

  if (typeof result === 'object' && result !== null) {
    const obj = result as Record<string, unknown>;
    if (typeof obj.image === 'string') {
      return extractImageBase64(obj.image);
    }
    if (obj.result && typeof obj.result === 'object') {
      return extractImageBase64(obj.result);
    }
  }

  return null;
}

/**
 * Constructs the Workers AI input payload for either FLUX.2 multipart models
 * (`@cf/black-forest-labs/flux-2-*`) or classic JSON text-to-image models.
 */
export function buildWorkersAiImageInputs(
  model: string,
  params: {
    prompt: string;
    width: number;
    height: number;
    steps: number;
    seed: number;
  }
): Record<string, unknown> {
  const isFlux2Multipart = /\/flux-2-/i.test(model);
  if (isFlux2Multipart) {
    const form = new FormData();
    form.append('prompt', params.prompt);
    form.append('width', String(params.width));
    form.append('height', String(params.height));
    form.append('steps', String(params.steps));
    form.append('seed', String(params.seed));
    const formResponse = new Response(form);
    return {
      multipart: {
        body: formResponse.body,
        contentType: formResponse.headers.get('content-type') || 'multipart/form-data',
      },
    };
  }

  const isFlux1Schnell = /\/flux-1-schnell/i.test(model);
  if (isFlux1Schnell) {
    // Cloudflare Workers AI strict JSON schema for flux-1-schnell allows only { prompt, steps }
    // (passing seed/width/height fails with error 5006: Additional properties not allowed).
    return {
      prompt: params.prompt.slice(0, 2048),
      steps: Math.min(8, Math.max(1, params.steps > 8 ? 4 : params.steps)),
    };
  }

  return {
    prompt: params.prompt,
    width: params.width,
    height: params.height,
    steps: params.steps,
    seed: params.seed,
  };
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Workers AI image generation timed out after ${timeoutMs}ms (${label})`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface ImageTaskSpec {
  kind: 'hero' | 'mural-now' | 'mural-rotate' | 'mural-backfill' | 'pick';
  label: string;
  repoPath: string;
  publicSrc: string;
  prompt: string;
  alt: string;
  caption?: string;
  pickId?: string;
  slug?: string;
  panelNum?: number;
  width: number;
  height: number;
  steps: number;
  seed: number;
}

/**
 * Generates daily Moebius-style artwork (Hero + History Mural panels + ALL featured picks
 * + backfill for any unillustrated historical mural panels) using Cloudflare Workers AI,
 * with strict priority budgeting, bounded concurrency, per-image timeouts, and automatic
 * graceful degradation on unbound AI / 429 / errors.
 */
export async function generateDailyMoebiusArtwork(
  opts: GenerateDailyArtworkOptions
): Promise<DailyArtworkResult> {
  const startedAt = Date.now();
  const logger = opts.logger ?? console;
  const model = (opts.model || DEFAULT_WORKERS_AI_IMAGE_MODEL).trim() || DEFAULT_WORKERS_AI_IMAGE_MODEL;
  const updatedAt = opts.nowIso || new Date().toISOString();
  // Enforce daily featured pick illustration cap (default 5/day) unless explicitly overridden
  const maxFeaturedPicks =
    typeof opts.maxFeaturedPicks === 'number' && Number.isFinite(opts.maxFeaturedPicks)
      ? Math.max(0, Math.floor(opts.maxFeaturedPicks))
      : DEFAULT_FEATURED_PICKS_COUNT;
  const shouldBackfillMural = opts.backfillUnillustratedMural !== false;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS;
  const maxTotalDurationMs = opts.maxTotalDurationMs ?? DEFAULT_TOTAL_ARTWORK_BUDGET_MS;
  const concurrency = Math.max(1, Math.min(4, opts.concurrency ?? DEFAULT_ARTWORK_CONCURRENCY));

  const eras = opts.historyRail.eras || [];
  const featured = opts.featuredPicks.slice(0, maxFeaturedPicks);
  const topPick = opts.topPick ?? featured[0];

  const plan = planMuralRotation(opts.existingMuralState, opts.issueDate);
  const heroSpec = buildHeroArtworkPrompt(topPick, opts.issueDate);
  const nowPanelSpec = buildMuralPanelPrompt(
    NOW_PANEL_NUMBER,
    eras[NOW_PANEL_NUMBER - 1],
    opts.issueDate,
    topPick
  );
  const rotatedPanelSpec = buildMuralPanelPrompt(
    plan.targetRotatePanel,
    eras[plan.targetRotatePanel - 1],
    opts.issueDate,
    topPick
  );

  const usedSlugs = new Set<string>();
  const pickSpecs = featured.map((p) => buildPickArtworkPrompt(p, opts.issueDate, usedSlugs));

  const unillustratedPanels = shouldBackfillMural
    ? findUnillustratedMuralPanels(opts.existingMuralState, plan.targetRotatePanel)
    : [];
  const backfillPanelSpecs = unillustratedPanels.map((panelNum) =>
    buildMuralPanelPrompt(panelNum, eras[panelNum - 1], opts.issueDate, topPick)
  );

  // Build priority-ordered task queue:
  // 1) Hero
  // 2) Mural Panel 12 (NOW)
  // 3) Mural Primary Rotated Panel (1..11)
  // 4) Today's featured picks (capped to maxFeaturedPicks, default 5/day)
  // 5) Remaining unillustrated historical mural panels (1..11) when budget/quota permits
  const allTasks: ImageTaskSpec[] = [
    {
      kind: 'hero',
      label: 'hero',
      repoPath: `public/daily/${opts.issueDate}/hero.png`,
      publicSrc: `/daily/${opts.issueDate}/hero.png`,
      prompt: heroSpec.prompt,
      alt: heroSpec.alt,
      caption: heroSpec.caption,
      pickId: heroSpec.pickId,
      width: HERO_DIMENSIONS.width,
      height: HERO_DIMENSIONS.height,
      steps: HERO_DIMENSIONS.steps,
      seed: heroSpec.seed,
    },
    {
      kind: 'mural-now',
      label: `mural-panel-${pad2(NOW_PANEL_NUMBER)}`,
      repoPath: `public/daily/${opts.issueDate}/mural-panel-${pad2(NOW_PANEL_NUMBER)}.png`,
      publicSrc: `/daily/${opts.issueDate}/mural-panel-${pad2(NOW_PANEL_NUMBER)}.png`,
      prompt: nowPanelSpec.prompt,
      alt: nowPanelSpec.alt,
      caption: nowPanelSpec.caption,
      panelNum: NOW_PANEL_NUMBER,
      width: MURAL_DIMENSIONS.width,
      height: MURAL_DIMENSIONS.height,
      steps: MURAL_DIMENSIONS.steps,
      seed: nowPanelSpec.seed,
    },
    {
      kind: 'mural-rotate',
      label: `mural-panel-${pad2(plan.targetRotatePanel)}`,
      repoPath: `public/daily/${opts.issueDate}/mural-panel-${pad2(plan.targetRotatePanel)}.png`,
      publicSrc: `/daily/${opts.issueDate}/mural-panel-${pad2(plan.targetRotatePanel)}.png`,
      prompt: rotatedPanelSpec.prompt,
      alt: rotatedPanelSpec.alt,
      caption: rotatedPanelSpec.caption,
      panelNum: plan.targetRotatePanel,
      width: MURAL_DIMENSIONS.width,
      height: MURAL_DIMENSIONS.height,
      steps: MURAL_DIMENSIONS.steps,
      seed: rotatedPanelSpec.seed,
    },
    ...pickSpecs.map(
      (ps): ImageTaskSpec => ({
        kind: 'pick',
        label: `pick-${ps.slug}`,
        repoPath: `public/daily/${opts.issueDate}/pick-${ps.slug}.png`,
        publicSrc: `/daily/${opts.issueDate}/pick-${ps.slug}.png`,
        prompt: ps.prompt,
        alt: ps.alt,
        pickId: ps.pickId,
        slug: ps.slug,
        width: PICK_DIMENSIONS.width,
        height: PICK_DIMENSIONS.height,
        steps: PICK_DIMENSIONS.steps,
        seed: ps.seed,
      })
    ),
    ...backfillPanelSpecs.map(
      (bs): ImageTaskSpec => ({
        kind: 'mural-backfill',
        label: `mural-panel-${pad2(bs.panelNum)}`,
        repoPath: `public/daily/${opts.issueDate}/mural-panel-${pad2(bs.panelNum)}.png`,
        publicSrc: `/daily/${opts.issueDate}/mural-panel-${pad2(bs.panelNum)}.png`,
        prompt: bs.prompt,
        alt: bs.alt,
        caption: bs.caption,
        panelNum: bs.panelNum,
        width: MURAL_DIMENSIONS.width,
        height: MURAL_DIMENSIONS.height,
        steps: MURAL_DIMENSIONS.steps,
        seed: bs.seed,
      })
    ),
  ];

  const requestedBudget =
    typeof opts.maxImages === 'number' && Number.isFinite(opts.maxImages)
      ? Math.max(0, Math.floor(opts.maxImages))
      : allTasks.length;

  const disabled = opts.enabled === false;
  const aiUnbound = !opts.ai || typeof opts.ai.run !== 'function';
  const budgetZero = requestedBudget === 0;

  if (disabled || aiUnbound || budgetZero) {
    const reason = disabled
      ? 'disabled-by-config'
      : aiUnbound
        ? 'ai-unbound'
        : 'subrequest-budget-exhausted';
    logger.warn(
      `[daily-curator][artwork] Skipping Workers AI image generation (${reason}) for ${opts.issueDate}; daily publish will continue normally.`
    );
    const muralState = finalizeMuralState({
      existingState: opts.existingMuralState,
      plan,
      eras,
      updatedAt,
      rotatedUpdate: null,
      nowUpdate: null,
    });
    const historyRailPanels = buildHistoryRailPanels(eras, muralState);
    const latestJson: DailyLatestFile = {
      issueDate: opts.issueDate,
      updatedAt,
      hero: {
        src: '',
        alt: heroSpec.alt,
        ...(heroSpec.pickId ? { pickId: heroSpec.pickId } : {}),
        caption: heroSpec.caption,
      },
      picks: {},
      mural: {
        rotatedPanel: muralState.lastRotatedPanel,
        nowPanel: NOW_PANEL_NUMBER,
        panels: muralState.panels,
      },
    };
    return {
      assets: [],
      muralState,
      latestJson,
      pickIllustrations: {},
      historyRailPanels,
      report: {
        enabled: !disabled && !aiUnbound,
        model,
        reason,
        heroGenerated: false,
        picksRequested: pickSpecs.length,
        picksGenerated: 0,
        muralTargetPanel: plan.targetRotatePanel,
        muralRotatedUpdated: false,
        muralNowUpdated: false,
        muralBackfillRequested: backfillPanelSpecs.length,
        muralBackfillGenerated: 0,
        muralBackfilledPanels: [],
        generatedCount: 0,
        skippedCount: allTasks.length,
        failedCount: 0,
        quotaExhausted: false,
        durationMs: Date.now() - startedAt,
        errors: [],
      },
    };
  }

  const tasksToRun = allTasks.slice(0, requestedBudget);
  const preSkippedByBudget = allTasks.length - tasksToRun.length;
  if (preSkippedByBudget > 0) {
    logger.warn(
      `[daily-curator][artwork] Capping image generation to ${tasksToRun.length}/${allTasks.length} images to honor Worker subrequest budget.`
    );
  }

  const assets: ExtraCommitFile[] = [];
  const pickIllustrations: Record<string, GeneratedPickIllustration> = {};
  const latestPicks: Record<string, DailyLatestPickArt> = {};
  const extraPanelUpdates: Record<number, { src: string; caption: string; seed: number }> = {};
  const muralBackfilledPanels: number[] = [];
  const errors: string[] = [];

  let heroImageUrl: string | undefined;
  let heroImageAlt: string | undefined;
  let rotatedUpdate: { src: string; caption: string; seed: number } | null = null;
  let nowUpdate: { src: string; caption: string; seed: number } | null = null;
  let failedCount = 0;
  let skippedRuntimeCount = 0;
  let quotaExhausted = false;
  let timeBudgetExceeded = false;

  const aiRunner = opts.ai as WorkersAiRunLike;
  let cursor = 0;

  async function workerLoop(): Promise<void> {
    while (true) {
      if (quotaExhausted) return;
      if (Date.now() - startedAt >= maxTotalDurationMs) {
        timeBudgetExceeded = true;
        return;
      }
      const idx = cursor;
      if (idx >= tasksToRun.length) return;
      cursor += 1;

      const task = tasksToRun[idx];
      try {
        const inputs = buildWorkersAiImageInputs(model, {
          prompt: task.prompt,
          width: task.width,
          height: task.height,
          steps: task.steps,
          seed: task.seed,
        });
        const raw = await runWithTimeout(
          aiRunner.run(model, inputs),
          timeoutMs,
          task.label
        );
        const base64 = await extractImageBase64(raw);
        if (!base64) {
          throw new Error(`Workers AI returned empty or invalid image payload (${task.label})`);
        }

        assets.push({
          path: task.repoPath,
          content: base64,
          encoding: 'base64',
        });

        if (task.kind === 'hero') {
          heroImageUrl = task.publicSrc;
          heroImageAlt = task.alt;
        } else if (task.kind === 'mural-now') {
          nowUpdate = {
            src: task.publicSrc,
            caption: task.caption || nowPanelSpec.caption,
            seed: task.seed,
          };
        } else if (task.kind === 'mural-rotate') {
          rotatedUpdate = {
            src: task.publicSrc,
            caption: task.caption || rotatedPanelSpec.caption,
            seed: task.seed,
          };
        } else if (task.kind === 'mural-backfill' && typeof task.panelNum === 'number') {
          extraPanelUpdates[task.panelNum] = {
            src: task.publicSrc,
            caption: task.caption || `Panel ${pad2(task.panelNum)}`,
            seed: task.seed,
          };
          muralBackfilledPanels.push(task.panelNum);
        } else if (task.kind === 'pick' && task.pickId && task.slug) {
          pickIllustrations[task.pickId] = {
            url: task.publicSrc,
            alt: task.alt,
            slug: task.slug,
          };
          latestPicks[task.pickId] = {
            src: task.publicSrc,
            alt: task.alt,
          };
        }
      } catch (err) {
        failedCount += 1;
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${task.label}: ${msg.slice(0, 160)}`);
        if (isQuotaOrRateLimitError(err)) {
          quotaExhausted = true;
          logger.warn(
            `[daily-curator][artwork] Workers AI quota/rate-limit (429) hit on ${task.label}; stopping remaining image generations gracefully.`
          );
          return;
        }
        logger.warn(`[daily-curator][artwork] Skipped ${task.label} after error: ${msg}`);
      }
    }
  }

  const workerCount = Math.min(concurrency, tasksToRun.length);
  await Promise.all(Array.from({ length: workerCount }, () => workerLoop()));

  if (cursor < tasksToRun.length) {
    skippedRuntimeCount = tasksToRun.length - cursor;
  }

  muralBackfilledPanels.sort((a, b) => a - b);

  const muralState = finalizeMuralState({
    existingState: opts.existingMuralState,
    plan,
    eras,
    updatedAt,
    rotatedUpdate,
    nowUpdate,
    extraPanelUpdates,
  });

  const historyRailPanels = buildHistoryRailPanels(eras, muralState);
  const latestJson: DailyLatestFile = {
    issueDate: opts.issueDate,
    updatedAt,
    hero: {
      src: heroImageUrl || '',
      alt: heroImageAlt || heroSpec.alt,
      ...(heroSpec.pickId ? { pickId: heroSpec.pickId } : {}),
      caption: heroSpec.caption,
    },
    picks: latestPicks,
    mural: {
      rotatedPanel: rotatedUpdate ? plan.targetRotatePanel : muralState.lastRotatedPanel,
      nowPanel: NOW_PANEL_NUMBER,
      panels: muralState.panels,
    },
  };

  const generatedCount = assets.length;
  const skippedCount = preSkippedByBudget + skippedRuntimeCount;
  const reason = quotaExhausted
    ? generatedCount > 0
      ? 'partial-quota-429'
      : 'skipped-quota-429'
    : timeBudgetExceeded
      ? 'partial-time-budget'
      : failedCount > 0
        ? generatedCount > 0
          ? 'partial-with-errors'
          : 'failed-all-degraded'
        : preSkippedByBudget > 0
          ? 'partial-subrequest-budget'
          : 'ok';

  logger.info(
    `[daily-curator][artwork] Completed ${opts.issueDate}: generated=${generatedCount}, picks=${Object.keys(pickIllustrations).length}/${pickSpecs.length}, muralBackfill=${muralBackfilledPanels.length}/${backfillPanelSpecs.length}, failed=${failedCount}, skipped=${skippedCount}, reason=${reason}`
  );

  return {
    assets,
    muralState,
    latestJson,
    ...(heroImageUrl ? { heroImageUrl, heroImageAlt } : {}),
    pickIllustrations,
    historyRailPanels,
    report: {
      enabled: true,
      model,
      reason,
      heroGenerated: Boolean(heroImageUrl),
      picksRequested: pickSpecs.length,
      picksGenerated: Object.keys(pickIllustrations).length,
      muralTargetPanel: plan.targetRotatePanel,
      muralRotatedUpdated: Boolean(rotatedUpdate),
      muralNowUpdated: Boolean(nowUpdate),
      muralBackfillRequested: backfillPanelSpecs.length,
      muralBackfillGenerated: muralBackfilledPanels.length,
      muralBackfilledPanels,
      generatedCount,
      skippedCount,
      failedCount,
      quotaExhausted,
      durationMs: Date.now() - startedAt,
      errors: errors.slice(0, 12),
    },
  };
}
