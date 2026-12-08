/**
 * edition.ts (V4) — Daily Cover Selector + Content-Synced Mural Edition Generator
 *
 * 1. selectDailyCover(): rotates across film / music / history archival categories,
 *    strictly avoiding covers used in the last 7 days (`recentCoverIds`), with optional
 *    Wikimedia Commons API discovery & HTTP 200 verification.
 * 2. generateDailyMuralEdition(): feeds today's 8-domain curated picks into the configured
 *    LLM (default remote: gemini-2.5-flash) to craft a daily edition `themeTitle` and
 *    12 What-If? x Monty-Python marginalia annotations tied directly to today's real essays,
 *    with automatic deterministic fallback and optional Gemini mural image generation.
 */

import type { LlmConfig } from './scorer.ts';

export type CoverKind = 'film' | 'music' | 'history';

export interface ArchivalCover {
  id: string;
  index: string;
  kind: CoverKind;
  kindLabel?: string;
  title: string;
  titleZh: string;
  creator: string;
  year: string;
  categoryTag: string;
  ratings: string;
  sourceName: string;
  sourceUrl: string;
  credit: string;
  originalDimensions: string;
  image4k: string;
  image1080: string;
  alt: string;
  selectionReason?: string;
}

export interface PickSummaryForMural {
  id: string;
  title: string;
  author: string;
  sourceName: string;
  domain: string;
  score: number;
  curatorNote: string;
}

export interface DailyMuralPanel {
  id: string;
  panelNum: string;
  image: string;
  alt: string;
  spanLabel?: string;
  connectorCaption?: string;
}

export interface DailyMuralAnnotation {
  id: string;
  num: string;
  panelIndex: number;
  slot: 'top' | 'mid' | 'bot';
  era: string;
  headline: string;
  quip: string;
  relatedDomain: string;
  relatedDomainZh: string;
  relatedArticleId: string;
  relatedArticleTitle: string;
  relatedArticleAuthor: string;
}

export interface DailyMuralEdition {
  themeTitle?: string;
  subtitle?: string;
  generatedBy?: string;
  panels: DailyMuralPanel[];
  annotations?: DailyMuralAnnotation[];
}

export interface HistoryRailEra {
  id: string;
  year: string;
  title: string;
  description: string;
  scene: string;
  image?: string;
  imageUrl?: string;
  alt: string;
  relatedDomain?: string;
}

export interface HistoryRailPanel {
  panel: number;
  id: string;
  year: string;
  title: string;
  caption: string;
  description: string;
  imageUrl: string;
  alt: string;
  seed: number;
  updatedAt: string;
}

export interface HistoryRailEdition {
  issueNumber: string;
  date: string;
  themeTitle: string;
  subtitle: string;
  generatedBy?: string;
  eras: HistoryRailEra[];
  panels?: HistoryRailPanel[];
}

export interface DailyEditionData {
  schemaVersion: string;
  date: string;
  editionNumber: string;
  generatedAt: string;
  cover: ArchivalCover;
  recentCoverIds: string[];
  mural: DailyMuralEdition;
}

export interface GeneratedBinaryAsset {
  path: string;
  contentBase64: string;
}

export const COVER_KIND_CYCLE: readonly CoverKind[] = ['film', 'music', 'history'] as const;

export const DOMAIN_ZH_MAP: Readonly<Record<string, string>> = {
  'art-music': '艺术音乐',
  film: '电影',
  finance: '金融',
  tech: '科技',
  science: '科学',
  psychology: '心理学',
  consciousness: '意识',
  politics: '政治',
  history: '历史',
};

export const DEFAULT_MURAL_PANELS: readonly DailyMuralPanel[] = [
  {
    id: 'mural-chapter-01',
    panelNum: 'I',
    image: '/mural/edifice-01.webp',
    alt: '水彩钢笔长卷第一幕：原始人敲石取火烤长毛象尾巴、苏美尔泥板神塔与雅典哲学家及礼帽猫',
    spanLabel: '40,000 BC — 400 BC',
    connectorCaption: '石器 → 泥板 → 辩论',
  },
  {
    id: 'mural-chapter-02',
    panelNum: 'II',
    image: '/mural/edifice-02.webp',
    alt: '水彩钢笔长卷第二幕：倒茶的罗马引水渠、中世纪学者高塔与云端压下的巨脚、喷涌书页的古腾堡印刷机与鹅毛笔鸽子',
    spanLabel: '100 AD — 1450 AD',
    connectorCaption: '水渠 → 巨脚 → 活字',
  },
  {
    id: 'mural-chapter-03',
    panelNum: 'III',
    image: '/mural/edifice-03.webp',
    alt: '水彩钢笔长卷第三幕：瞄准月球自行车的望远镜、脚踩黑胶唱片的牛顿与郁金香曲线、维多利亚齿轮飞艇与化为 35mm 胶片的包豪斯三角',
    spanLabel: '1609 AD — 1927 AD',
    connectorCaption: '光学 → 黑胶 → 24fps',
  },
  {
    id: 'mural-chapter-04',
    panelNum: 'IV',
    image: '/mural/edifice-04.webp',
    alt: '水彩钢笔长卷第四幕：飞出纸蝴蝶的模拟合成器示波器、戴耳机与飞鱼共处的思想者、由书本黑胶与胶片叠成的独立纸页巴别塔',
    spanLabel: '1974 AD — 2026 AD',
    connectorCaption: '正弦波 → 飞鱼 → 纸页塔',
  },
] as const;

export interface EraScaffold {
  id: string;
  num: string;
  panelIndex: number;
  slot: 'top' | 'mid' | 'bot';
  era: string;
  sceneAnchor: string;
  preferredDomain: string;
}

export const MURAL_ERA_SCAFFOLD: readonly EraScaffold[] = [
  { id: 'era-01', num: '01', panelIndex: 0, slot: 'top', era: '40,000 BC', sceneAnchor: '敲石取火烤长毛象尾巴', preferredDomain: 'psychology' },
  { id: 'era-02', num: '02', panelIndex: 0, slot: 'mid', era: '3000 BC', sceneAnchor: '两公斤重的楔形文字泥板硬盘', preferredDomain: 'history' },
  { id: 'era-03', num: '03', panelIndex: 0, slot: 'bot', era: '400 BC', sceneAnchor: '雅典广场戴礼帽的三段论猫', preferredDomain: 'art-music' },
  { id: 'era-04', num: '04', panelIndex: 1, slot: 'top', era: '100 AD', sceneAnchor: '只为续满下午茶的八十公里罗马引水渠', preferredDomain: 'politics' },
  { id: 'era-05', num: '05', panelIndex: 1, slot: 'mid', era: '1250 AD', sceneAnchor: '从云端降下踩平经院大部头的荒诞巨脚', preferredDomain: 'history' },
  { id: 'era-06', num: '06', panelIndex: 1, slot: 'bot', era: '1450 AD', sceneAnchor: '古腾堡印刷机旁叼鹅毛笔校稿的冷漠鸽子', preferredDomain: 'art-music' },
  { id: 'era-07', num: '07', panelIndex: 2, slot: 'top', era: '1609 AD', sceneAnchor: '望远镜里月球环形山边无人认领的自行车', preferredDomain: 'science' },
  { id: 'era-08', num: '08', panelIndex: 2, slot: 'mid', era: '1687 AD', sceneAnchor: '脚踩 33 转黑胶唱片冷静推导引力的牛顿', preferredDomain: 'finance' },
  { id: 'era-09', num: '09', panelIndex: 2, slot: 'bot', era: '1927 AD', sceneAnchor: '融进每秒 24 格 35mm 胶片的包豪斯三角', preferredDomain: 'film' },
  { id: 'era-10', num: '10', panelIndex: 3, slot: 'top', era: '1974 AD', sceneAnchor: '从绿色示波器正弦波里飞出的折纸蝴蝶', preferredDomain: 'film' },
  { id: 'era-11', num: '11', panelIndex: 3, slot: 'mid', era: '1999 AD', sceneAnchor: '戴监听耳机思考感质时游过的淡定飞鱼', preferredDomain: 'consciousness' },
  { id: 'era-12', num: '12', panelIndex: 3, slot: 'bot', era: '2026 AD', sceneAnchor: '由旧书、黑胶与胶片叠成的独立纸页巴别塔', preferredDomain: 'tech' },
] as const;

export interface SelectDailyCoverOptions {
  covers: readonly ArchivalCover[];
  date: string;
  recentCoverIds?: readonly string[];
  lastCoverKind?: CoverKind;
  randomFn?: () => number;
  historyWindow?: number;
}

export interface SelectDailyCoverResult {
  cover: ArchivalCover;
  recentCoverIds: string[];
  selectionReason: string;
}

/**
 * Selects exactly ONE daily cover from the archival pool:
 * - Excludes any cover used within the last `historyWindow` (default 7) days.
 * - Rotates across `film` -> `music` -> `history` categories so consecutive days
 *   showcase varied media rather than repeating the same kind.
 * - Picks randomly among eligible candidates in the target category.
 */
export function selectDailyCover(opts: SelectDailyCoverOptions): SelectDailyCoverResult {
  const pool = opts.covers || [];
  if (pool.length === 0) {
    throw new Error('selectDailyCover requires a non-empty archival cover pool.');
  }

  const windowSize = Math.max(1, opts.historyWindow ?? 7);
  const rand = opts.randomFn ?? Math.random;
  const recentClean = Array.from(new Set((opts.recentCoverIds || []).filter(Boolean))).slice(
    0,
    windowSize
  );

  // Exclude covers used in the recent 7-day window; gracefully relax oldest if pool <= window
  let excludeSet = new Set(recentClean);
  let eligible = pool.filter((c) => !excludeSet.has(c.id));
  let relaxTrim = recentClean.length;
  while (eligible.length === 0 && relaxTrim > 0) {
    relaxTrim -= 1;
    excludeSet = new Set(recentClean.slice(0, relaxTrim));
    eligible = pool.filter((c) => !excludeSet.has(c.id));
  }
  if (eligible.length === 0) {
    eligible = [...pool];
  }

  // Category rotation: move to the next kind after lastCoverKind, else least-recently-used kind
  const inferredLastKind: CoverKind | undefined =
    opts.lastCoverKind ||
    (recentClean[0] ? pool.find((c) => c.id === recentClean[0])?.kind : undefined);

  let orderedKinds: CoverKind[];
  if (inferredLastKind) {
    const startIdx = (COVER_KIND_CYCLE.indexOf(inferredLastKind) + 1) % COVER_KIND_CYCLE.length;
    orderedKinds = [
      COVER_KIND_CYCLE[startIdx],
      COVER_KIND_CYCLE[(startIdx + 1) % COVER_KIND_CYCLE.length],
      COVER_KIND_CYCLE[(startIdx + 2) % COVER_KIND_CYCLE.length],
    ];
  } else {
    orderedKinds = [...COVER_KIND_CYCLE];
  }

  let bucket: ArchivalCover[] = eligible;
  let chosenKind: CoverKind | 'any' = 'any';
  for (const kind of orderedKinds) {
    const byKind = eligible.filter((c) => c.kind === kind);
    if (byKind.length > 0) {
      bucket = byKind;
      chosenKind = kind;
      break;
    }
  }

  const rawRand = Number(rand());
  const normalized = Number.isFinite(rawRand) ? Math.abs(rawRand) % 1 : 0;
  const chosenIdx = Math.min(bucket.length - 1, Math.floor(normalized * bucket.length));
  const chosen = bucket[chosenIdx];

  const nextRecent = [chosen.id, ...recentClean.filter((id) => id !== chosen.id)].slice(
    0,
    windowSize
  );
  const selectionReason = `按 ${chosenKind} 类别轮换并避开近 ${Math.min(windowSize, recentClean.length)} 天已用封面后随机抽取 (${opts.date})`;

  return {
    cover: {
      ...chosen,
      selectionReason,
    },
    recentCoverIds: nextRecent,
    selectionReason,
  };
}

/**
 * Optional Wikimedia Commons API discovery helper for expanding history/music
 * real archival photography candidates. Validates HTTP 200 and >= 1600x900
 * resolution before returning a candidate; returns null on any error so it
 * never blocks daily curation.
 */
export async function discoverWikimediaCoverCandidate(
  query = 'historical event photograph OR concert live stage',
  fetchImpl: typeof fetch = fetch
): Promise<ArchivalCover | null> {
  try {
    const apiUrl =
      'https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6' +
      `&gsrsearch=${encodeURIComponent(query)}&gsrlimit=6&prop=imageinfo` +
      '&iiprop=url|size|extmetadata&format=json&origin=*';
    const res = await fetchImpl(apiUrl, {
      headers: {
        'User-Agent': 'kraftwerk.site-daily-curator/4.0 (https://kraftwerk.site/about)',
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    const payload = (await res.json()) as {
      query?: {
        pages?: Record<
          string,
          {
            title?: string;
            imageinfo?: Array<{
              url?: string;
              width?: number;
              height?: number;
              extmetadata?: {
                Artist?: { value?: string };
                DateTimeOriginal?: { value?: string };
                LicenseShortName?: { value?: string };
              };
            }>;
          }
        >;
      };
    };

    const pages = Object.values(payload.query?.pages || {});
    for (const p of pages) {
      const info = p.imageinfo?.[0];
      if (!info?.url || !info.width || !info.height) continue;
      if (info.width < 1600 || info.height < 900) continue;
      if (!/\.(jpe?g|png|webp)$/i.test(info.url)) continue;

      const probe = await fetchImpl(info.url, {
        method: 'HEAD',
        headers: {
          'User-Agent': 'kraftwerk.site-daily-curator/4.0 (https://kraftwerk.site/about)',
        },
      });
      if (probe.status !== 200) continue;

      const cleanTitle = (p.title || 'Wikimedia Archival Photograph')
        .replace(/^File:/i, '')
        .replace(/\.[a-z0-9]+$/i, '')
        .replace(/_/g, ' ')
        .trim();
      const slug = cleanTitle
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40);
      const yearMatch = (info.extmetadata?.DateTimeOriginal?.value || '').match(/\b(18|19|20)\d{2}\b/);
      const license = (info.extmetadata?.LicenseShortName?.value || 'Wikimedia Commons').replace(
        /<[^>]+>/g,
        ''
      );
      const artist = (info.extmetadata?.Artist?.value || 'Wikimedia Commons Contributor')
        .replace(/<[^>]+>/g, '')
        .trim()
        .slice(0, 64);

      return {
        id: `wiki-${slug || 'archive'}`,
        index: '99',
        kind: 'history',
        kindLabel: '历史事件',
        title: cleanTitle,
        titleZh: cleanTitle,
        creator: artist,
        year: yearMatch ? yearMatch[0] : 'Archive',
        categoryTag: '历史事件 · HISTORY',
        ratings: `Wikimedia Commons 高清实拍档案 (${license})`,
        sourceName: 'Wikimedia Commons',
        sourceUrl: info.url,
        credit: `${artist} · Wikimedia Commons (${license})`,
        originalDimensions: `${info.width}x${info.height}`,
        image4k: info.url,
        image1080: info.url,
        alt: `${cleanTitle} 历史档案实拍摄影`,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function sanitizePublicCopy(text: string): string {
  return String(text || '')
    .replace(/\/studio\b/gi, '')
    .replace(/\/rss\.xml|\/picks\/rss\.xml|\/feed\.json/gi, '')
    .replace(/\bRSS\b|\bPicks\b|\bRadar\b|雷达/gi, '精选')
    .replace(/\s+/g, ' ')
    .trim();
}

function selectRepresentativePicks(picks: readonly PickSummaryForMural[]): PickSummaryForMural[] {
  const byDomain = new Map<string, PickSummaryForMural[]>();
  for (const p of picks) {
    const arr = byDomain.get(p.domain) || [];
    arr.push(p);
    byDomain.set(p.domain, arr);
  }
  const rep: PickSummaryForMural[] = [];
  for (const [, list] of byDomain) {
    const sorted = [...list].sort((a, b) => b.score - a.score);
    rep.push(...sorted.slice(0, 2));
  }
  return rep;
}

function matchPickForScaffold(
  scaffold: EraScaffold,
  picks: readonly PickSummaryForMural[],
  usedIds: Set<string>
): PickSummaryForMural | undefined {
  const sameDomainUnused = picks.find(
    (p) => p.domain === scaffold.preferredDomain && !usedIds.has(p.id)
  );
  if (sameDomainUnused) return sameDomainUnused;
  const anyUnused = picks.find((p) => !usedIds.has(p.id));
  if (anyUnused) return anyUnused;
  return picks.find((p) => p.domain === scaffold.preferredDomain) || picks[0];
}

/**
 * Deterministic zero-dependency fallback so daily publishing NEVER fails
 * when LLM API is disabled, offline, rate-limited, or returns malformed JSON.
 */
export function buildFallbackMuralEdition(
  date: string,
  picks: readonly PickSummaryForMural[],
  reason = 'fallback-deterministic'
): DailyMuralEdition {
  const sortedPicks = [...picks].sort((a, b) => b.score - a.score);
  const usedIds = new Set<string>();

  const annotations: DailyMuralAnnotation[] = MURAL_ERA_SCAFFOLD.map((sc) => {
    const pick = matchPickForScaffold(sc, sortedPicks, usedIds);
    if (pick) usedIds.add(pick.id);

    const domain = pick?.domain || sc.preferredDomain;
    const domainZh = DOMAIN_ZH_MAP[domain] || domain;
    const author = pick?.author || '独立作者';
    const title = pick?.title || `${date} 精选文章`;
    const shortTitle = title.length > 42 ? `${title.slice(0, 40)}…` : title;

    return {
      id: sc.id,
      num: sc.num,
      panelIndex: sc.panelIndex,
      slot: sc.slot,
      era: sc.era,
      headline: sanitizePublicCopy(`${sc.sceneAnchor.slice(0, 8)} · ${domainZh}`),
      quip: sanitizePublicCopy(
        `当${sc.era}的「${sc.sceneAnchor}」意外撞上 ${author} 今日入选《${shortTitle}》，历史长卷证明：人类每隔几百年换一次工具，但拆解难题时的执拗与冷幽默从未断代。`
      ),
      relatedDomain: domain,
      relatedDomainZh: domainZh,
      relatedArticleId: pick?.id || `${date}-${sc.num}`,
      relatedArticleTitle: title,
      relatedArticleAuthor: author,
    };
  });

  const topLead = sortedPicks[0];
  const themeTitle = topLead
    ? sanitizePublicCopy(`今日纸面长卷：从${DOMAIN_ZH_MAP[topLead.domain] || '思辨'}到九大板块的思想坐标`)
    : `今日纸面长卷 · ${date}`;

  return {
    themeTitle,
    subtitle: `随 ${date} 九大板块精选内容同步更新 · 12 处文明坐标批注`,
    generatedBy: reason,
    panels: DEFAULT_MURAL_PANELS.map((p) => ({ ...p })),
    annotations,
  };
}

function buildMuralLlmPrompt(date: string, repPicks: readonly PickSummaryForMural[]): string {
  const articleList = repPicks
    .map(
      (p, i) =>
        `${i + 1}. id="${p.id}" | domain=${p.domain} (${DOMAIN_ZH_MAP[p.domain] || p.domain}) | score=${p.score} | title="${p.title}" | author="${p.author}" | note="${p.curatorNote.slice(0, 140)}"`
    )
    .join('\n');

  const erasList = MURAL_ERA_SCAFFOLD.map(
    (s) =>
      `- ${s.id} (${s.era}, preferredDomain=${s.preferredDomain}, muralScene="${s.sceneAnchor}")`
  ).join('\n');

  return [
    `You are the editorial marginalia writer for kraftwerk.site on ${date}.`,
    'Craft a cohesive daily edition for the LessWrong-style paper-embedded vertical mural on the right margin.',
    'Style: Randall Munroe (What If?) deadpan intellectual curiosity x Monty Python dry absurdity, in lucid literary Simplified Chinese.',
    'Hard rules:',
    '- Return ONLY strict JSON (no markdown fences).',
    '- Produce exact 12 annotations matching the 12 era IDs (era-01 .. era-12) in order.',
    '- Every annotation MUST weave today\'s real curated essay (its author/core argument) into the visual scene of that historical era.',
    '- Cover all 9 domains across the 12 annotations. Every relatedArticleId MUST be copied verbatim from the provided article list.',
    '- Each headline: 5-12 Chinese chars. Each quip: 45-85 Chinese chars.',
    '- NEVER use the words "RSS", "雷达", "Picks", "Radar", or "/studio".',
    '',
    'JSON schema:',
    '{',
    '  "themeTitle": "12-24 Chinese chars synthesizing today\'s 9-domain intellectual thread",',
    '  "subtitle": "short subtitle <= 32 Chinese chars",',
    '  "connectorCaptions": ["3 short 3-word Chinese bridge captions between panels I->II, II->III, III->IV"],',
    '  "annotations": [',
    '    { "id": "era-01", "headline": "...", "quip": "...", "relatedArticleId": "exact id from list" }',
    '  ]',
    '}',
    '',
    '12 Mural Era Scaffolds:',
    erasList,
    '',
    `Today's (${date}) Top Curated Articles across 9 Domains:`,
    articleList,
  ].join('\n');
}

async function callTextLlm(
  prompt: string,
  llm: LlmConfig,
  fetchImpl: typeof fetch
): Promise<string> {
  if (llm.provider === 'gemini' && llm.apiKey) {
    const model = llm.model || 'gemini-2.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(llm.apiKey)}`;
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.65,
          responseMimeType: 'application/json',
        },
      }),
    });
    if (!res.ok) throw new Error(`Gemini mural LLM error ${res.status}`);
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }

  if (llm.provider === 'openai' && llm.apiKey) {
    const base = (llm.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    const res = await fetchImpl(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${llm.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: llm.model || 'gpt-4.1-mini',
        temperature: 0.65,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'Return strict JSON only.' },
          { role: 'user', content: prompt },
        ],
      }),
    });
    if (!res.ok) throw new Error(`OpenAI mural LLM error ${res.status}`);
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return data.choices?.[0]?.message?.content || '';
  }

  if (llm.provider === 'anthropic' && llm.apiKey) {
    const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': llm.apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: llm.model || 'claude-3-7-sonnet-latest',
        max_tokens: 2200,
        temperature: 0.65,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) throw new Error(`Anthropic mural LLM error ${res.status}`);
    const data = (await res.json()) as { content?: Array<{ text?: string }> };
    return data.content?.[0]?.text || '';
  }

  throw new Error('No live LLM configured');
}

/**
 * Optional Gemini Image Generation hook for daily custom mural panels.
 * Controlled by `ENABLE_DAILY_MURAL_IMAGE_GEN=true`. On failure or quota exhaustion,
 * returns empty array so the caller seamlessly reuses white-calibrated edifice-01..04.webp.
 */
async function tryGenerateDailyMuralImages(opts: {
  date: string;
  themeTitle: string;
  annotations: readonly DailyMuralAnnotation[];
  apiKey?: string;
  imageModel?: string;
  fetchImpl: typeof fetch;
}): Promise<{ panels?: DailyMuralPanel[]; assets: GeneratedBinaryAsset[] }> {
  if (!opts.apiKey) return { assets: [] };
  const model = opts.imageModel || 'gemini-2.0-flash-preview-image-generation';
  const assets: GeneratedBinaryAsset[] = [];
  const generatedPanels: DailyMuralPanel[] = [];

  try {
    for (let i = 0; i < DEFAULT_MURAL_PANELS.length; i++) {
      const basePanel = DEFAULT_MURAL_PANELS[i];
      const panelNotes = opts.annotations.filter((a) => a.panelIndex === i);
      const motifs = panelNotes.map((n) => `${n.era} ${n.headline}`).join('; ');
      const prompt = [
        'Minimalist LessWrong book-margin vertical ink and muted sage watercolor illustration on pure #FFFFFF white background,',
        'Saul Bass The Edifice inspired delicate pen-and-ink linework, zero border, zero frame, zero text,',
        `Theme: ${opts.themeTitle}. Motifs (${basePanel.spanLabel}): ${motifs}.`,
      ].join(' ');

      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(opts.apiKey)}`;
      const res = await opts.fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            responseModalities: ['IMAGE'],
          },
        }),
      });
      if (!res.ok) {
        return { assets: [] };
      }
      const json = (await res.json()) as {
        candidates?: Array<{
          content?: {
            parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }>;
          };
        }>;
      };
      const inline = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
      if (!inline?.data) {
        return { assets: [] };
      }

      const ext = inline.mimeType?.includes('webp') ? 'webp' : 'png';
      const num = String(i + 1).padStart(2, '0');
      const relPublicPath = `public/mural/daily/${opts.date}-${num}.${ext}`;
      assets.push({ path: relPublicPath, contentBase64: inline.data });
      generatedPanels.push({
        ...basePanel,
        image: `/mural/daily/${opts.date}-${num}.${ext}`,
      });
    }

    return { panels: generatedPanels, assets };
  } catch {
    return { assets: [] };
  }
}

export interface GenerateDailyMuralOptions {
  date: string;
  picks: readonly PickSummaryForMural[];
  llm: LlmConfig;
  enableImageGen?: boolean;
  imageModel?: string;
  fetchImpl?: typeof fetch;
}

export interface GenerateDailyMuralResult {
  mural: DailyMuralEdition;
  generatedAssets: GeneratedBinaryAsset[];
}

export async function generateDailyMuralEdition(
  opts: GenerateDailyMuralOptions
): Promise<GenerateDailyMuralResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const picks = opts.picks || [];
  if (picks.length === 0) {
    return {
      mural: buildFallbackMuralEdition(opts.date, [], 'fallback-empty-picks'),
      generatedAssets: [],
    };
  }

  const pickById = new Map(picks.map((p) => [p.id, p]));
  const repPicks = selectRepresentativePicks(picks);
  let mural: DailyMuralEdition;

  if (opts.llm.provider === 'heuristic' || !opts.llm.apiKey) {
    mural = buildFallbackMuralEdition(opts.date, picks, 'fallback-heuristic');
  } else {
    try {
      const prompt = buildMuralLlmPrompt(opts.date, repPicks);
      const raw = await callTextLlm(prompt, opts.llm, fetchImpl);
      const match = raw.match(/\{[\s\S]*\}/);
      if (!match) throw new Error('Mural LLM returned no JSON');
      const parsed = JSON.parse(match[0]) as {
        themeTitle?: string;
        subtitle?: string;
        connectorCaptions?: string[];
        annotations?: Array<{
          id?: string;
          headline?: string;
          quip?: string;
          relatedArticleId?: string;
        }>;
      };

      const rawAnns = Array.isArray(parsed.annotations) ? parsed.annotations : [];
      if (rawAnns.length < 12) {
        throw new Error(`Expected 12 mural annotations, got ${rawAnns.length}`);
      }

      const fallback = buildFallbackMuralEdition(opts.date, picks, 'fallback-merge');
      const fallbackAnnotations = fallback.annotations || [];
      const usedIds = new Set<string>();

      const annotations: DailyMuralAnnotation[] = MURAL_ERA_SCAFFOLD.map((sc, idx) => {
        const rawItem = rawAnns.find((a) => a.id === sc.id) || rawAnns[idx];
        const fallbackItem = fallbackAnnotations[idx];
        const matchedPick =
          (rawItem?.relatedArticleId && pickById.get(rawItem.relatedArticleId)) ||
          matchPickForScaffold(sc, picks, usedIds);
        if (matchedPick) usedIds.add(matchedPick.id);

        const headline = sanitizePublicCopy(rawItem?.headline || fallbackItem.headline);
        const quip = sanitizePublicCopy(rawItem?.quip || fallbackItem.quip);
        const domain = matchedPick?.domain || fallbackItem.relatedDomain;

        return {
          id: sc.id,
          num: sc.num,
          panelIndex: sc.panelIndex,
          slot: sc.slot,
          era: sc.era,
          headline: headline || fallbackItem.headline,
          quip: quip || fallbackItem.quip,
          relatedDomain: domain,
          relatedDomainZh: DOMAIN_ZH_MAP[domain] || domain,
          relatedArticleId: matchedPick?.id || fallbackItem.relatedArticleId,
          relatedArticleTitle: matchedPick?.title || fallbackItem.relatedArticleTitle,
          relatedArticleAuthor: matchedPick?.author || fallbackItem.relatedArticleAuthor,
        };
      });

      const captions = Array.isArray(parsed.connectorCaptions) ? parsed.connectorCaptions : [];
      const panels = DEFAULT_MURAL_PANELS.map((p, i) => ({
        ...p,
        connectorCaption:
          sanitizePublicCopy(captions[i] || p.connectorCaption || '') || p.connectorCaption || '',
      }));

      mural = {
        themeTitle:
          sanitizePublicCopy(parsed.themeTitle || fallback.themeTitle || '') || fallback.themeTitle || '',
        subtitle:
          sanitizePublicCopy(parsed.subtitle || fallback.subtitle || '') || fallback.subtitle || '',
        generatedBy: `${opts.llm.provider}:${opts.llm.model || 'default'}`,
        panels,
        annotations,
      };
    } catch {
      mural = buildFallbackMuralEdition(opts.date, picks, 'fallback-llm-error');
    }
  }

  let generatedAssets: GeneratedBinaryAsset[] = [];
  if (opts.enableImageGen && opts.llm.provider === 'gemini' && opts.llm.apiKey) {
    const imgResult = await tryGenerateDailyMuralImages({
      date: opts.date,
      themeTitle: mural.themeTitle || '',
      annotations: mural.annotations || [],
      apiKey: opts.llm.apiKey,
      imageModel: opts.imageModel,
      fetchImpl,
    });
    if (imgResult.panels && imgResult.assets.length === DEFAULT_MURAL_PANELS.length) {
      mural = {
        ...mural,
        panels: imgResult.panels,
      };
      generatedAssets = imgResult.assets;
    }
  }

  return { mural, generatedAssets };
}

export function buildPureMuralPanels(): DailyMuralPanel[] {
  return DEFAULT_MURAL_PANELS.map(({ id, panelNum, image, alt }) => ({
    id,
    panelNum,
    image,
    alt,
  }));
}

export function buildDailyEditionJson(opts: {
  date: string;
  editionNumber?: string;
  cover: ArchivalCover;
  recentCoverIds: string[];
  mural?: DailyMuralEdition;
}): DailyEditionData {
  const panels = opts.mural?.panels?.length
    ? opts.mural.panels.map(({ id, panelNum, image, alt }) => ({ id, panelNum, image, alt }))
    : buildPureMuralPanels();
  return {
    schemaVersion: '5.0',
    date: opts.date,
    editionNumber: opts.editionNumber || `EDITION ${opts.date}`,
    generatedAt: new Date().toISOString(),
    cover: opts.cover,
    recentCoverIds: opts.recentCoverIds,
    mural: {
      panels,
    },
  };
}

export const HISTORY_RAIL_ACTORS = [
  'alchemist',
  'philosopher',
  'captain',
  'banker',
  'judge-cat',
  'scholar',
  'director',
  'robot',
  'rover',
  'detective',
  'physicist',
  'reader',
  'goose',
  'musician',
  'bureaucrat',
  'historian',
] as const;

export const HISTORY_RAIL_PROPS = [
  'prism',
  'pedestal',
  'clipper',
  'trolley',
  'scales',
  'mirror',
  'miniature',
  'gramophone',
  'teapot',
  'labyrinth',
  'satellite',
  'arch-library',
  'hourglass',
  'telescope',
  'typewriter',
  'globe',
] as const;

export const HISTORY_RAIL_TWISTS = [
  'clouds',
  'orbit',
  'curtain',
  'rain-umbrella',
  'stars',
  'paper-planes',
  'bubbles',
  'floating-hand',
  'stairs',
  'clockwork',
  'spotlight',
  'birds',
] as const;

const HR_ACTOR_SET = new Set<string>(HISTORY_RAIL_ACTORS);
const HR_PROP_SET = new Set<string>(HISTORY_RAIL_PROPS);
const HR_TWIST_SET = new Set<string>(HISTORY_RAIL_TWISTS);

function hashHistorySeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function sanitizeHistoryRailScene(
  raw: string | undefined,
  seed: string,
  usedPairs?: Set<string>
): string {
  const parts = String(raw || '')
    .trim()
    .toLowerCase()
    .split(/[:/|,\s]+/)
    .filter(Boolean);
  if (
    parts.length >= 3 &&
    HR_ACTOR_SET.has(parts[0]) &&
    HR_PROP_SET.has(parts[1]) &&
    HR_TWIST_SET.has(parts[2])
  ) {
    const pairKey = `${parts[0]}:${parts[1]}`;
    if (!usedPairs || !usedPairs.has(pairKey)) {
      usedPairs?.add(pairKey);
      return `${parts[0]}:${parts[1]}:${parts[2]}`;
    }
  }
  const base = hashHistorySeed(seed);
  for (let attempt = 0; attempt < 24; attempt += 1) {
    const actor = HISTORY_RAIL_ACTORS[(base + attempt * 5) % HISTORY_RAIL_ACTORS.length];
    const prop = HISTORY_RAIL_PROPS[((base >>> 4) + attempt * 7) % HISTORY_RAIL_PROPS.length];
    const twist = HISTORY_RAIL_TWISTS[((base >>> 8) + attempt * 3) % HISTORY_RAIL_TWISTS.length];
    const pairKey = `${actor}:${prop}`;
    if (!usedPairs || !usedPairs.has(pairKey)) {
      usedPairs?.add(pairKey);
      return `${actor}:${prop}:${twist}`;
    }
  }
  return `${HISTORY_RAIL_ACTORS[base % HISTORY_RAIL_ACTORS.length]}:${HISTORY_RAIL_PROPS[(base >>> 4) % HISTORY_RAIL_PROPS.length]}:${HISTORY_RAIL_TWISTS[(base >>> 8) % HISTORY_RAIL_TWISTS.length]}`;
}

interface FallbackHistoryTheme {
  id: string;
  themeTitle: string;
  subtitle: string;
  eras: Array<{
    year: string;
    title: string;
    description: string;
    scene: string;
    alt: string;
    relatedDomain: string;
  }>;
}

const FALLBACK_HISTORY_THEMES: readonly FallbackHistoryTheme[] = [
  {
    id: 'cartography-and-measure',
    themeTitle: '地图、度量衡与远行之眼',
    subtitle: '从日影几何、航海天文钟到神经连接组与慢读星图',
    eras: [
      { year: '240 BC', title: '亚历山大测地球', description: '埃拉托色尼仅凭两地夏至日影角度与步距，便以几何推理测出了地球周长。', scene: 'physicist:globe:stars', alt: '钢笔水彩插画：物理学家以星辰与地球仪测量世界的幽默素描', relatedDomain: 'science' },
      { year: '1300', title: '波特兰海图', description: '地中海航海家在羊皮纸上交织罗盘方位线，令海岸线首次摆脱神话走向实测。', scene: 'captain:clipper:birds', alt: '钢笔水彩插画：双角帽船长与飞鸟海帆的奇趣素描', relatedDomain: 'history' },
      { year: '1569', title: '墨卡托投影', description: '为使恒向线化作直线，地图学家以极地变形换取了跨洋航行的几何确定性。', scene: 'historian:globe:curtain', alt: '钢笔水彩插画：史学家在幕布前审视地球投影的素描', relatedDomain: 'history' },
      { year: '1761', title: '航海天文钟', description: '约翰·哈里森历经数十年打磨精密摆轮，终结了大洋上无法测定经度的漫长焦虑。', scene: 'banker:hourglass:clockwork', alt: '钢笔水彩插画：精密齿轮与沙漏计时的幽默素描', relatedDomain: 'tech' },
      { year: '1799', title: '铂铱米原器', description: '法国将长度锚定于子午线，近代科学实验与跨国贸易由此获得统一公共尺度。', scene: 'bureaucrat:scales:stairs', alt: '钢笔水彩插画：礼帽官员用天平校准阶梯尺度的素描', relatedDomain: 'politics' },
      { year: '1854', title: '宽街霍乱地图', description: '约翰·斯诺在伦敦街区标出病例黑点，以空间统计揪出了被忽视的水泵污染源。', scene: 'detective:labyrinth:rain-umbrella', alt: '钢笔水彩插画：侦探在雨伞云下破解街区迷宫的素描', relatedDomain: 'science' },
      { year: '1895', title: '铁道时间与银幕', description: '标准时区与活动胶片并肩到来，现代生活首次被切分为统一而精确的机械节拍。', scene: 'director:miniature:spotlight', alt: '钢笔水彩插画：聚光灯下导演布置微缩景片的幽默素描', relatedDomain: 'film' },
      { year: '1936', title: '地铁拓扑图', description: '放弃真实地理距离而改用电路拓扑逻辑，公共交通图重塑了现代信息设计语法。', scene: 'scholar:prism:paper-planes', alt: '钢笔水彩插画：学者研究光学棱镜与纸飞机的奇趣素描', relatedDomain: 'art-music' },
      { year: '1968', title: '地出影像', description: '绕月镜头中悬于漆黑宇宙的蓝白球体，使人类首次直观望见共同家园的脆弱边界。', scene: 'rover:telescope:orbit', alt: '钢笔水彩插画：探测车用望远镜凝视轨道星环的素描', relatedDomain: 'science' },
      { year: '1977', title: '旅行者金唱片', description: '复调乐曲、鲸歌与数学图示刻入镀金铜盘，成为人类寄往深空的文明漂流瓶。', scene: 'musician:gramophone:stars', alt: '钢笔水彩插画：乐师与星光下铜喇叭留声机的荒诞素描', relatedDomain: 'art-music' },
      { year: '2012', title: '神经连接组', description: '高分辨显微切片与算法追踪交汇，认知科学开始逐层绘制意识栖居的微观通路。', scene: 'philosopher:mirror:bubbles', alt: '钢笔水彩插画：哲人在镜前观测漂浮思绪气泡的素描', relatedDomain: 'consciousness' },
      { year: 'NOW', title: '慢读坐标与档案', description: '在即时热潮退去之后，按主题与时间标定扎实长文，为独立判断留出纵深坐标系。', scene: 'reader:arch-library:clouds', alt: '钢笔水彩插画：拱门图书馆中读者在平静云朵下翻页的素描', relatedDomain: 'psychology' },
    ],
  },
  {
    id: 'contracts-and-public-memory',
    themeTitle: '契约、声音与公共记忆',
    subtitle: '从玄武岩法典、复式记账到公钥协议与公共阅览室',
    eras: [
      { year: '1750 BC', title: '成文法典石碑', description: '刻于玄武岩柱的公开条款首次亮明裁决依据，权力自此开始面对文本的长期约束。', scene: 'bureaucrat:pedestal:curtain', alt: '钢笔水彩插画：石碑底座与幕布后严肃官员的荒诞素描', relatedDomain: 'politics' },
      { year: '1025', title: '四线记谱法', description: '游移的歌声被固定在平行线谱之间，音乐从此得以跨越地域与世代精确重演。', scene: 'musician:prism:birds', alt: '钢笔水彩插画：乐师与飞鸟在棱镜光中谱曲的素描', relatedDomain: 'art-music' },
      { year: '1494', title: '威尼斯复式记账', description: '借贷平衡法则将零散流水化作可核验的账目结构，现代商业信用与审计由此成形。', scene: 'banker:scales:paper-planes', alt: '钢笔水彩插画：银行家在账目纸飞机间称量借贷平衡的素描', relatedDomain: 'finance' },
      { year: '1665', title: '哲学汇刊', description: '学术期刊与同行评议把私人通信转化为可复现、可反驳的公共知识生产体制。', scene: 'scholar:typewriter:clouds', alt: '钢笔水彩插画：学者在悬垂云朵下校对打字手稿的素描', relatedDomain: 'science' },
      { year: '1776', title: '分工与市场秩序', description: '制针工坊揭示协作效率的源泉，也迫使现代社会持续追问市场边界与公共责任。', scene: 'goose:trolley:clockwork', alt: '钢笔水彩插画：礼帽鹅推着齿轮货车的讽刺素描', relatedDomain: 'finance' },
      { year: '1877', title: '留声机锡箔筒', description: '声波振动首次被机械针尖刻入金属表面，转瞬即逝的人声与乐音由此获得物质档案。', scene: 'robot:gramophone:bubbles', alt: '钢笔水彩插画：复古机械人与铜喇叭声波气泡的素描', relatedDomain: 'tech' },
      { year: '1922', title: '纪录片与现实之窗', description: '摄影机走出摄影棚凝视日常劳作与远方风土，影像开始承担公共历史见证的职责。', scene: 'director:telescope:spotlight', alt: '钢笔水彩插画：导演借望远镜与聚光灯观察世界的素描', relatedDomain: 'film' },
      { year: '1948', title: '香农信息熵', description: '通信理论将噪声、编码与信道容量数学化，奠定了整个数字时代的符号传输基石。', scene: 'physicist:labyrinth:orbit', alt: '钢笔水彩插画：物理学家破解信息迷宫与轨道信号的素描', relatedDomain: 'tech' },
      { year: '1961', title: '城市街道之眼', description: '日常步行观察反驳了冰冷宏大规划，指出真正有活力的街区源自市民的自然互动。', scene: 'detective:miniature:rain-umbrella', alt: '钢笔水彩插画：侦探在雨伞云下细察微缩街区的素描', relatedDomain: 'politics' },
      { year: '1976', title: '公钥密码学', description: '无需事先密会即可建立安全信道，数论难题化作保护数字时代私人通信的公共锁钥。', scene: 'alchemist:satellite:stars', alt: '钢笔水彩插画：炼金术士调试星际密匙卫星的荒诞素描', relatedDomain: 'tech' },
      { year: '2001', title: '开放协作百科', description: '千万编者遵循中立与引证准则，证明去中心志愿网络同样可以维系严谨公共文献。', scene: 'judge-cat:arch-library:stairs', alt: '钢笔水彩插画：法官猫在阶梯图书馆审定词条的素描', relatedDomain: 'history' },
      { year: 'NOW', title: '公共阅览与长久思辨', description: '在短促信息浪潮之外，唯有清晰出处、克制编选与公开原链能让思想保持可追溯。', scene: 'reader:teapot:floating-hand', alt: '钢笔水彩插画：安静读者与复古茶壶对坐翻页的素描', relatedDomain: 'consciousness' },
    ],
  },
  {
    id: 'instruments-and-mind',
    themeTitle: '仪器、语法与心智疆界',
    subtitle: '从星盘齿轮、解剖图谱到形式系统与静默觉察',
    eras: [
      { year: '150 BC', title: '安提基特拉机械', description: '青铜齿轮以精密齿比推演日月交食，证明古典工匠已将天体运行转译为机械算法。', scene: 'alchemist:hourglass:clockwork', alt: '钢笔水彩插画：炼金术士调试古代青铜齿轮与沙漏的素描', relatedDomain: 'tech' },
      { year: '1543', title: '人体构造图谱', description: '实证解剖取代千年教条，版画工匠与医学家合力重绘了人类对自身肉身的认知。', scene: 'scholar:mirror:spotlight', alt: '钢笔水彩插画：学者在聚光灯下端详镜中图谱的素描', relatedDomain: 'science' },
      { year: '1654', title: '概率通信', description: '围绕一局未竟赌局的书信往来催生了概率论，不确定性首次被纳入严格数学推理。', scene: 'banker:labyrinth:paper-planes', alt: '钢笔水彩插画：银行家在纸飞机间推演迷宫概率的素描', relatedDomain: 'finance' },
      { year: '1751', title: '百科全书与工艺', description: '启蒙编者走入铁匠铺与织坊绘制精密铜版，将沉默的手工技艺抬升为公共知识。', scene: 'historian:typewriter:birds', alt: '钢笔水彩插画：史学家与飞鸟校对百科手稿的素描', relatedDomain: 'history' },
      { year: '1843', title: '分析机札记', description: '在通用计算机诞生前一个世纪，数学家已预见符号引擎既可推演方程亦可编织乐章。', scene: 'musician:satellite:orbit', alt: '钢笔水彩插画：乐师与轨道机械符号装置共鸣的素描', relatedDomain: 'tech' },
      { year: '1890', title: '意识流与心理学原理', description: '威廉·詹姆斯把主观经验比作连绵川流，为现代心理学奠定了现象与机制并重的传统。', scene: 'philosopher:clipper:clouds', alt: '钢笔水彩插画：哲人乘轻帆驶过漂浮云朵的幽默素描', relatedDomain: 'psychology' },
      { year: '1931', title: '不完备定理', description: '形式公理体系被证明无法自证其全部真命题，人类理性由此看清机械推演的固有边界。', scene: 'physicist:pedestal:stairs', alt: '钢笔水彩插画：物理学家沿无限阶梯攀上底座的素描', relatedDomain: 'consciousness' },
      { year: '1950', title: '模仿游戏与智能', description: '图灵以对话测试绕开玄学争论，把“机器能否思考”转化为可检验的工程与哲学命题。', scene: 'robot:teapot:curtain', alt: '钢笔水彩插画：复古机器人在剧场幕布前优雅斟茶的素描', relatedDomain: 'tech' },
      { year: '1962', title: '科学革命的结构', description: '库恩揭示常规科学在范式与反常之间跃迁，科学史自此摆脱了单调线性累积的幻觉。', scene: 'detective:telescope:stars', alt: '钢笔水彩插画：侦探借望远镜在星海中搜寻反常线索的素描', relatedDomain: 'science' },
      { year: '1974', title: '成为蝙蝠是何体验', description: '心智哲学家以蝙蝠的回声定位发问，指出纯粹客观物理描述仍难以穷尽第一人称感受。', scene: 'goose:mirror:bubbles', alt: '钢笔水彩插画：礼帽鹅对镜审视漂浮感官气泡的荒诞素描', relatedDomain: 'consciousness' },
      { year: '1995', title: '超文本与开放小网', description: '个人主页、博客与友情链接编织出无需许可即可发声的早期互联网，滋养了独立写作。', scene: 'director:globe:rain-umbrella', alt: '钢笔水彩插画：导演撑伞连接地球仪节点的奇趣素描', relatedDomain: 'art-music' },
      { year: 'NOW', title: '工具理性之外的凝视', description: '当自动化生成日益廉价，真正稀缺的是经过时间检验的实证观察与诚实的第一人称思索。', scene: 'reader:arch-library:stars', alt: '钢笔水彩插画：星光拱门图书馆中静读沉思的素描', relatedDomain: 'consciousness' },
    ],
  },
];

export function buildFallbackHistoryRail(opts: {
  date: string;
  issueNumber: string;
  picks: readonly PickSummaryForMural[];
  reason?: string;
}): HistoryRailEdition {
  const hash = hashHistorySeed(`${opts.date}::${opts.issueNumber}`);
  const theme = FALLBACK_HISTORY_THEMES[hash % FALLBACK_HISTORY_THEMES.length];
  const topDomains = Array.from(
    new Set(
      [...opts.picks]
        .sort((a, b) => b.score - a.score)
        .map((p) => DOMAIN_ZH_MAP[p.domain] || p.domain)
        .filter(Boolean)
    )
  ).slice(0, 3);
  const subtitle = topDomains.length >= 2
    ? sanitizePublicCopy(`本期聚焦${topDomains.join('、')}等九大板块脉络 · ${theme.subtitle.slice(0, 22)}`)
    : theme.subtitle;

  const usedPairs = new Set<string>();
  const eras: HistoryRailEra[] = theme.eras.map((item, idx) => ({
    id: `era-${String(idx + 1).padStart(2, '0')}`,
    year: item.year,
    title: item.title,
    description: item.description,
    scene: sanitizeHistoryRailScene(item.scene, `${opts.date}-${idx + 1}`, usedPairs),
    alt: item.alt,
    relatedDomain: item.relatedDomain,
  }));

  return {
    issueNumber: opts.issueNumber,
    date: opts.date,
    themeTitle: theme.themeTitle,
    subtitle,
    generatedBy: opts.reason || `fallback-theme-pool:${theme.id}`,
    eras,
  };
}

function buildHistoryRailLlmPrompt(
  date: string,
  issueNumber: string,
  repPicks: readonly PickSummaryForMural[]
): string {
  const articleList = repPicks
    .slice(0, 14)
    .map(
      (p, i) =>
        `${i + 1}. domain=${p.domain} (${DOMAIN_ZH_MAP[p.domain] || p.domain}) | score=${p.score} | title="${p.title}" | note="${p.curatorNote.slice(0, 110)}"`
    )
    .join('\n');

  return [
    `You are the museum curator for kraftwerk.site crafting the right-rail 12-era vertical History Scroll for ${issueNumber} (${date}).`,
    'CRITICAL EDITORIAL TONE RULE (NON-NEGOTIABLE):',
    '- The 12 text captions MUST be austere, restrained, intellectual Simplified Chinese museum-plate / epic historical chronicle prose.',
    '- NEVER write jokes, puns, slang, clickbait, emojis, or Monty-Python banter in `title` or `description`! The humor comes ONLY from the absurdist pen-and-watercolor illustration (`scene` + `alt`) positioned directly below each solemn caption.',
    '- NEVER use the words "RSS", "雷达", "Picks", "Radar", or "/studio".',
    '',
    'CHRONOLOGICAL & THEMATIC RULES:',
    '- Return ONLY strict JSON (no markdown code fences).',
    '- Produce EXACTLY 12 eras (`era-01` .. `era-12`) in strict chronological order from antiquity/history up to `NOW` (era-12 MUST have year="NOW").',
    '- Synthesize the core intellectual ideas of THIS issue\'s curated essays across the 9 domains into 12 fresh historical milestones (do NOT copy generic "40,000 BC 火与工具 / 3200 BC 泥板与书写").',
    '- Each `title`: 4-10 Chinese characters. Each `description`: 28-56 Chinese characters, dignified museum-caption prose.',
    '- Each `scene`: MUST be `actor:prop:twist` chosen ONLY from:',
    `  actors: ${HISTORY_RAIL_ACTORS.join(', ')}`,
    `  props: ${HISTORY_RAIL_PROPS.join(', ')}`,
    `  twists: ${HISTORY_RAIL_TWISTS.join(', ')}`,
    '- Every era must use a distinct `actor:prop` combination (no repeats).',
    '- Each `alt`: concise Simplified Chinese description of the absurdist pen-and-watercolor vignette (starting with "钢笔水彩插画：").',
    '',
    'JSON Schema:',
    '{',
    '  "themeTitle": "10-18 Chinese chars austere scroll theme title",',
    '  "subtitle": "14-28 Chinese chars restrained chronological subtitle",',
    '  "eras": [',
    '    { "id": "era-01", "year": "500 BC", "title": "...", "description": "...", "scene": "actor:prop:twist", "alt": "钢笔水彩插画：...", "relatedDomain": "history" }',
    '  ]',
    '}',
    '',
    `Curated Essays for ${issueNumber} (${date}):`,
    articleList,
  ].join('\n');
}

export interface GenerateDailyHistoryRailOptions {
  date: string;
  issueNumber: string;
  picks: readonly PickSummaryForMural[];
  llm: LlmConfig;
  fetchImpl?: typeof fetch;
  allowLlm?: boolean;
}

/**
 * Generates a fresh 12-era HistoryRailEdition for a newly published issue using at most
 * 1 lightweight Gemini call, with a deterministic multi-theme fallback pool so Worker
 * publishing never exceeds subrequest limits or fails silently.
 */
export async function generateDailyHistoryRail(
  opts: GenerateDailyHistoryRailOptions
): Promise<HistoryRailEdition> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const fallback = buildFallbackHistoryRail({
    date: opts.date,
    issueNumber: opts.issueNumber,
    picks: opts.picks,
  });

  if (
    opts.allowLlm === false ||
    opts.llm.provider === 'heuristic' ||
    !opts.llm.apiKey ||
    opts.picks.length === 0
  ) {
    return fallback;
  }

  try {
    const repPicks = selectRepresentativePicks(opts.picks);
    const prompt = buildHistoryRailLlmPrompt(
      opts.date,
      opts.issueNumber,
      repPicks.length >= 6 ? repPicks : opts.picks
    );
    const raw = await callTextLlm(prompt, opts.llm, fetchImpl);
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return fallback;

    const parsed = JSON.parse(match[0]) as {
      themeTitle?: string;
      subtitle?: string;
      eras?: Array<{
        id?: string;
        year?: string;
        title?: string;
        description?: string;
        scene?: string;
        alt?: string;
        relatedDomain?: string;
      }>;
    };

    const rawEras = Array.isArray(parsed.eras) ? parsed.eras : [];
    if (rawEras.length < 12) return fallback;

    const usedPairs = new Set<string>();
    const eras: HistoryRailEra[] = fallback.eras.map((fbEra, idx) => {
      const id = `era-${String(idx + 1).padStart(2, '0')}`;
      const rawItem = rawEras.find((e) => e?.id === id) || rawEras[idx];
      const year = sanitizePublicCopy(rawItem?.year || fbEra.year) || fbEra.year;
      const title = sanitizePublicCopy(rawItem?.title || fbEra.title) || fbEra.title;
      const desc = sanitizePublicCopy(rawItem?.description || fbEra.description);
      const validDesc = desc.length >= 16 ? desc : fbEra.description;
      const alt = sanitizePublicCopy(rawItem?.alt || fbEra.alt) || fbEra.alt;
      const scene = sanitizeHistoryRailScene(rawItem?.scene, `${opts.date}-${id}`, usedPairs);
      const domain =
        rawItem?.relatedDomain && DOMAIN_ZH_MAP[rawItem.relatedDomain]
          ? rawItem.relatedDomain
          : fbEra.relatedDomain;

      return {
        id,
        year: idx === 11 ? 'NOW' : year.slice(0, 14),
        title: title.slice(0, 16),
        description: validDesc.slice(0, 90),
        scene,
        alt: alt.startsWith('钢笔水彩插画：') ? alt : `钢笔水彩插画：${alt}`,
        relatedDomain: domain,
      };
    });

    const themeTitle = sanitizePublicCopy(parsed.themeTitle || fallback.themeTitle) || fallback.themeTitle;
    const subtitle = sanitizePublicCopy(parsed.subtitle || fallback.subtitle) || fallback.subtitle;

    return {
      issueNumber: opts.issueNumber,
      date: opts.date,
      themeTitle: themeTitle.slice(0, 28),
      subtitle: subtitle.slice(0, 44),
      generatedBy: `${opts.llm.provider}:${opts.llm.model || 'default'}`,
      eras,
    };
  } catch {
    return buildFallbackHistoryRail({
      date: opts.date,
      issueNumber: opts.issueNumber,
      picks: opts.picks,
      reason: 'fallback-llm-error',
    });
  }
}
