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
