/**
 * Gemini Research Curator & Structured Draft Composer (`src/lib/research-curator.ts`).
 *
 * Strict separation of responsibilities:
 * - Receives raw materials gathered by `tavily-research.ts` (5 articles + 3 videos).
 * - Uses the exact 5-dimension weighted rubric from `src/lib/rubric-core.ts`
 *   (originality 25%, evidence 25%, precision 20%, interdisciplinary 15%, longevity 15%;
 *   strict threshold > 9.0) — the single source of truth shared with `workers/daily-curator/src/scorer.ts`.
 * - Filters out low-signal fluff / SEO / clickbait, writes Chinese summaries, and composes a
 *   structured editorial Markdown draft with `<u class="kw-key">...</u>` keyword underlines
 *   and standalone `**bold key insight paragraphs**`.
 * - Dual-engine: Gemini 2.5 Flash primary when `LLM_API_KEY` is configured, deterministic
 *   rubric + structured draft fallback when offline or unconfigured.
 */

import { DOMAINS, getDomainMeta, type DomainId } from './categories.ts';
import {
  clampScore,
  computeWeightedScore,
  RUBRIC_DIMENSIONS_PROMPT,
  STRICT_SCORE_THRESHOLD,
  type ScoreBreakdown,
} from './rubric-core.ts';
import {
  buildArticleSlug,
  classifyThoughtDomain,
  ensureEditorialHighlights,
  formatBilingualTypography,
  getBeijingDateString,
  parseJsonObjectFromLlm,
  sanitizeEditorialInput,
  sanitizeEditorialMarkdown,
  stripInlineMarkup,
} from './telegram-editorial.ts';
import {
  searchResearchMaterials,
  type ResearchMaterial,
  type TavilyResearchResult,
} from './tavily-research.ts';

export interface ScoredResearchMaterial {
  material: ResearchMaterial;
  breakdown: ScoreBreakdown;
  score: number;
  passed: boolean;
  domainId: DomainId;
  verdict: string;
  zhSummary: string;
}

export interface ResearchCuratorInput {
  query: string;
  materials: readonly ResearchMaterial[];
  threshold?: number;
  draft?: boolean;
  nowMs?: number;
  llmApiKey?: string;
  llmModel?: string;
  fetchImpl?: typeof fetch;
}

export interface ResearchDraftResult {
  query: string;
  title: string;
  slug: string;
  date: string;
  domainId: DomainId;
  category: string;
  tags: string[];
  summary: string;
  body: string;
  draft: boolean;
  threshold: number;
  scoredMaterials: ScoredResearchMaterial[];
  selectedMaterials: ScoredResearchMaterial[];
  filteredOutMaterials: ScoredResearchMaterial[];
  keywordCount: number;
  boldParagraphCount: number;
  engine: 'gemini' | 'deterministic';
}

export interface RunResearchToDraftOptions {
  query: string;
  tavilyApiKey?: string;
  llmApiKey?: string;
  llmModel?: string;
  articleLimit?: number;
  videoLimit?: number;
  threshold?: number;
  draft?: boolean;
  nowMs?: number;
  fetchImpl?: typeof fetch;
}

export interface RunResearchToDraftResult {
  search: TavilyResearchResult;
  curated: ResearchDraftResult;
}

const VALID_DOMAIN_IDS = new Set<DomainId>(DOMAINS.map((d) => d.id));

const FLUFF_PATTERNS = [
  /\b(top\s*\d+|best\s*\d+|ultimate guide|you won['’]?t believe|shocking|click here|subscribe now|buy now|sponsored|promo code|10x your|secrets? revealed)\b/i,
  /震惊|必看|绝了|太狠了|一文看懂|建议收藏|干货满满|全网最全|保姆级|速看|家人们|点赞收藏|免费领取|手把手教你暴富|月入过万|涨停|牛股/,
];

const DEPTH_EVIDENCE_PATTERNS = [
  /\b(paper|arxiv|archive|manuscript|empirical|experiment|benchmark|dataset|longitudinal|cohort|primary source|mechanism|architecture|theorem|proof|monograph|lecture|symposium|colloquium|stanford|mit|oxford|cambridge|nature|science|historiograph|methodology|latency|protocol|ledger|clearing|phenomenology|qualia)\b/i,
  /论文|实证|实验|一手档案|机制|架构|定理|证明|基准测试|方法论|田野调查|原著|长文|公开课|讲座|纪录片|史料|认知偏差|感质|现象学|制度能力|清算/,
];

const ORIGINALITY_PATTERNS = [
  /\b(paradox|counterintuitive|hypothesis|structural|taxonomy|ontology|epistem|model|counterfactual|asymmetry|bottleneck|equilibrium|critique|thesis|framework|trade-?off)\b/i,
  /悖论|反直觉|假说|结构性|本体论|认识论|底层逻辑|分水岭|护城河|瓶颈|非对称|批判|框架|张力|演化/,
];

function sanitizeDomainId(raw: unknown, fallback: DomainId): DomainId {
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase() as DomainId;
    if (VALID_DOMAIN_IDS.has(clean)) return clean;
  }
  return fallback;
}

/**
 * Deterministic 5-dimension heuristic scorer for raw Tavily materials.
 * Used as offline / fallback evaluator when LLM_API_KEY is absent or Gemini fails.
 */
export function heuristicScoreMaterial(
  material: ResearchMaterial,
  query: string,
  threshold: number = STRICT_SCORE_THRESHOLD
): ScoredResearchMaterial {
  const combined = `${material.title} ${material.snippet}`;
  const lower = combined.toLowerCase();
  const domainInfo = classifyThoughtDomain(`${query} ${combined}`);

  const fluffHits = FLUFF_PATTERNS.reduce(
    (acc, re) => acc + (combined.match(new RegExp(re.source, `${re.flags.replace(/g/g, '')}g`))?.length || 0),
    0
  );
  const evidenceHits = DEPTH_EVIDENCE_PATTERNS.reduce(
    (acc, re) => acc + (combined.match(new RegExp(re.source, `${re.flags.replace(/g/g, '')}g`))?.length || 0),
    0
  );
  const originalityHits = ORIGINALITY_PATTERNS.reduce(
    (acc, re) => acc + (combined.match(new RegExp(re.source, `${re.flags.replace(/g/g, '')}g`))?.length || 0),
    0
  );

  const snippetLen = material.snippet.trim().length;
  const tavilyBoost = typeof material.tavilyScore === 'number' ? Math.min(0.6, material.tavilyScore * 0.6) : 0.25;

  let breakdown: ScoreBreakdown;
  let verdict: string;

  if (fluffHits > 0 || snippetLen < 45) {
    breakdown = {
      originality: clampScore(5.8 - fluffHits * 0.6),
      evidence: clampScore(5.2 - fluffHits * 0.7),
      precision: clampScore(6.0 - fluffHits * 0.5),
      interdisciplinary: clampScore(6.4 - fluffHits * 0.3),
      longevity: clampScore(5.5 - fluffHits * 0.5),
    };
    verdict =
      fluffHits > 0
        ? '命中营销/水文特征（标题党或浅层清单体），缺乏一手证据与原创判断，予以筛除。'
        : '摘要信息量过薄，难以支撑深度论证，暂不纳入精选。';
  } else {
    const lengthBonus = snippetLen >= 220 ? 0.9 : snippetLen >= 120 ? 0.5 : 0;
    const isQualityVideo =
      material.kind === 'video' &&
      /(lecture|talk|course|symposium|documentary|公开课|讲座|访谈|深度|解析|ted)/i.test(lower);

    breakdown = {
      originality: clampScore(7.5 + Math.min(2.2, originalityHits * 0.65) + (isQualityVideo ? 0.4 : 0) + tavilyBoost),
      evidence: clampScore(7.3 + Math.min(2.4, evidenceHits * 0.6) + lengthBonus + (isQualityVideo ? 0.4 : 0)),
      precision: clampScore(7.7 + Math.min(1.6, (evidenceHits + originalityHits) * 0.28) + lengthBonus * 0.5),
      interdisciplinary: clampScore(7.4 + Math.min(1.7, (originalityHits + (material.kind === 'video' ? 1 : 0)) * 0.45)),
      longevity: clampScore(7.6 + Math.min(1.8, (evidenceHits * 0.4 + originalityHits * 0.35)) + (material.publishedAt ? 0.3 : 0)),
    };

    const previewScore = computeWeightedScore(breakdown);
    verdict =
      previewScore > threshold
        ? `信息密度高，具备明确的问题机制与一手论据支撑，通过 >${threshold.toFixed(1)} 精选门槛。`
        : `有一定参考价值，但在原创模型或一手证据深度上未达 >${threshold.toFixed(1)} 精选线。`;
  }

  const score = computeWeightedScore(breakdown);
  const passed = score > threshold;
  const cleanSnippet = stripInlineMarkup(sanitizeEditorialInput(material.snippet));
  const zhSummary = formatBilingualTypography(
    cleanSnippet.length > 140 ? `${cleanSnippet.slice(0, 138)}…` : cleanSnippet
  );

  return {
    material,
    breakdown,
    score,
    passed,
    domainId: domainInfo.domainId,
    verdict,
    zhSummary,
  };
}

function escapeMdLinkText(text: string): string {
  return text.replace(/[\[\]]/g, '').trim();
}

function buildDeterministicDraftMarkdown(opts: {
  query: string;
  selected: readonly ScoredResearchMaterial[];
  filteredOut: readonly ScoredResearchMaterial[];
  threshold: number;
  category: string;
}): string {
  const { query, selected, filteredOut, threshold, category } = opts;
  const selectedArticles = selected.filter((s) => s.material.kind === 'article');
  const selectedVideos = selected.filter((s) => s.material.kind === 'video');

  const blocks: string[] = [];

  if (selected.length > 0) {
    blocks.push(
      `围绕「${query}」这一议题，本草稿先通过全网检索汇集原始文章与视频线索，再依据智站 5 维加权标尺（原创 25% · 深度 25% · 写作 20% · 跨学科可读性 15% · 耐读时效 15%，严控门槛 > ${threshold.toFixed(1)}）筛除营销水文，共留下 ${selected.length} 条高信噪比原材料（文章 ${selectedArticles.length} 篇 · 视频 ${selectedVideos.length} 个），归入「${category}」专栏待进一步成稿。`
    );
    blocks.push(
      `本质上，研究「${query}」最容易陷入二手复述与情绪化结论；真正有价值的切入点，在于顺着下述通过 > ${threshold.toFixed(1)} 门槛的一手材料，拆解背后的核心机制、证据链与长期变量。`
    );
  } else {
    blocks.push(
      `围绕「${query}」执行全网原材料检索后，全部 ${filteredOut.length} 条候选线索在 5 维加权标尺下均未突破 > ${threshold.toFixed(1)} 门槛。为避免水文污染专栏，本草稿仅保留筛选记录与进一步缩小检索范围的建议。`
    );
    blocks.push(
      `关键在于，当一个主题在公开网络上充斥着浅层转述与情绪标题时，应当补充英文学术关键词、原始报告名或具体研究者姓名再次检索，才能触及真正耐读的一手证据。`
    );
  }

  if (selectedArticles.length > 0) {
    blocks.push(`## 高分精选文章（> ${threshold.toFixed(1)}）`);
    for (const item of selectedArticles) {
      const b = item.breakdown;
      blocks.push(
        `### [${escapeMdLinkText(item.material.title)}](${item.material.url})\n\n` +
          `> 来源：${item.material.source} · 综合评分：**${item.score.toFixed(2)}**（原创 ${b.originality} / 深度 ${b.evidence} / 写作 ${b.precision} / 可读性 ${b.interdisciplinary} / 时效 ${b.longevity}）\n\n` +
          `${item.zhSummary}\n\n` +
          `策展判断：${item.verdict}`
      );
    }
  }

  if (selectedVideos.length > 0) {
    blocks.push(`## 高分精选视频（> ${threshold.toFixed(1)}）`);
    for (const item of selectedVideos) {
      const b = item.breakdown;
      blocks.push(
        `### [${escapeMdLinkText(item.material.title)}](${item.material.url})\n\n` +
          `> 平台：${item.material.source} · 综合评分：**${item.score.toFixed(2)}**（原创 ${b.originality} / 深度 ${b.evidence} / 写作 ${b.precision} / 可读性 ${b.interdisciplinary} / 时效 ${b.longevity}）\n\n` +
          `${item.zhSummary}\n\n` +
          `策展判断：${item.verdict}`
      );
    }
  }

  if (filteredOut.length > 0) {
    blocks.push(`## 筛除水文与未达标线索（<= ${threshold.toFixed(1)}）`);
    const lines = filteredOut.map(
      (item) =>
        `- **${item.score.toFixed(2)}** · [${item.material.kind === 'video' ? '视频' : '文章'}] ${escapeMdLinkText(item.material.title)}（${item.material.source}）：${item.verdict}`
    );
    blocks.push(lines.join('\n'));
  }

  blocks.push('## 下一步写作追问');
  blocks.push(
    `如果将上述材料进一步写成完整专栏文章，建议围绕三个问题收束主线：第一，这些一手来源之间是否存在互相冲突的证据或前提假设；第二，哪些现象只是短期噪音，哪些才是可迁移的结构机制；第三，你本人的实践经验如何修正或反驳主流叙事。`
  );

  return blocks.join('\n\n');
}

export function buildGeminiResearchPrompt(
  query: string,
  materials: readonly ResearchMaterial[],
  threshold: number = STRICT_SCORE_THRESHOLD
): string {
  const serialized = materials
    .map((m, idx) =>
      [
        `=== MATERIAL [${idx}] (${m.kind.toUpperCase()}) ===`,
        `Title: ${m.title}`,
        `Source: ${m.source}`,
        `URL: ${m.url}`,
        m.publishedAt ? `Published: ${m.publishedAt}` : '',
        `Snippet: ${m.snippet.slice(0, 850)}`,
      ]
        .filter(Boolean)
        .join('\n')
    )
    .join('\n\n');

  return [
    '你是 kraftwerk.site（智站-Be wise up）的主编兼研究助理。',
    '主人发来了一句话研究命题，Tavily 已经全网搜回了原始文章与视频材料。请你一次性完成两项工作并输出严格 JSON：',
    '',
    '【任务 1：严格 5 维加权打分与筛除水文】',
    RUBRIC_DIMENSIONS_PROMPT,
    `- 对下方全部 ${materials.length} 条原材料逐一打出 1.0–10.0 分，计算逻辑由后台严格按 25%/25%/20%/15%/15% 加权并校验 > ${threshold.toFixed(1)}。`,
    '- 凡是营销号、标题党、二手搬运、空洞清单、浅层资讯复述，必须如实打低分（<= 7.8）并在 verdict 说明筛除原因。',
    '- 为每条材料撰写 60–140 字克制、信息密度高的中文摘要（zhSummary），杜绝“总而言之/引人深思/干货满满”等 AI 套话。',
    '',
    '【任务 2：基于高分材料排版成结构化 Markdown 专栏草稿】',
    `- 只围绕真正值得深读的高分材料（加权分 > ${threshold.toFixed(1)}）组织正文（若无材料超过 ${threshold.toFixed(1)}，则诚实说明并整理最有参考价值的线索与下一步检索方向）。`,
    '- 正文结构清晰，包含核心问题判断、分节 `##` 导读（区分文章与视频，保留原始 Markdown 链接 `[标题](URL)`）、关键洞见提炼，以及给主人的下一步成稿追问。',
    '- 格式排版铁律：',
    '  1) 提炼 4–10 个核心概念或关键术语，使用 `<u class="kw-key">关键字</u>` 标注（每词 2–12 字，绝不整句乱划）。',
    '  2) 挑出 1–3 个最核心的判断/洞察自然段，将该整段用 `**重要段落正文**` 包裹为独立加粗段落（段内不再嵌套 `**`）。',
    '  3) 中英文与数字之间留单个空格；严禁输出 `<script>`、`<iframe>` 或除 `<u class="kw-key">...</u>` 外的任何原始 HTML。',
    '',
    '返回严格 JSON 对象（不要包裹 markdown 代码块）：',
    '{',
    '  "title": "凝练克制的中文草稿标题（<= 28 字）",',
    '  "slugHint": "2-4 english lowercase words separated by hyphens",',
    '  "domain": "one of the 9 domain IDs",',
    '  "tags": ["标签1", "标签2", "标签3"],',
    '  "summary": "60-130字中文摘要，不含HTML或Markdown符号",',
    '  "evaluations": [',
    '    {',
    '      "index": 0,',
    '      "domain": "tech",',
    '      "breakdown": { "originality": 9.3, "evidence": 9.5, "precision": 9.1, "interdisciplinary": 8.4, "longevity": 9.2 },',
    '      "verdict": "简明中文评语或筛除理由（<= 80字）",',
    '      "zhSummary": "60-140字高密度中文摘要"',
    '    }',
    '  ],',
    '  "body": "完整的结构化 Markdown 草稿正文（不含一级标题和 frontmatter）"',
    '}',
    '',
    `【主人命题】${query}`,
    '',
    '【Tavily 原始材料】',
    serialized,
  ].join('\n');
}

/**
 * Deterministic research curation & Markdown draft builder (100% available offline).
 */
export function curateResearchDeterministic(input: ResearchCuratorInput): ResearchDraftResult {
  const nowMs = input.nowMs ?? Date.now();
  const date = getBeijingDateString(nowMs);
  const threshold = input.threshold ?? STRICT_SCORE_THRESHOLD;
  const cleanQuery = formatBilingualTypography(sanitizeEditorialInput(input.query));

  const scoredMaterials = input.materials
    .map((m) => heuristicScoreMaterial(m, cleanQuery, threshold))
    .sort((a, b) => b.score - a.score);

  const selectedMaterials = scoredMaterials.filter((s) => s.passed);
  const filteredOutMaterials = scoredMaterials.filter((s) => !s.passed);

  const domainContext = `${cleanQuery}\n${(selectedMaterials.length > 0 ? selectedMaterials : scoredMaterials)
    .map((s) => `${s.material.title} ${s.material.snippet}`)
    .join('\n')}`;
  const { domainId, category } = classifyThoughtDomain(domainContext);

  const rawTitle =
    cleanQuery.length <= 22 ? `深研草稿：${cleanQuery}` : `${cleanQuery.slice(0, 22)}：深研草稿`;
  const title = formatBilingualTypography(rawTitle);

  const rawBody = buildDeterministicDraftMarkdown({
    query: cleanQuery,
    selected: selectedMaterials,
    filteredOut: filteredOutMaterials,
    threshold,
    category,
  });

  const highlighted = ensureEditorialHighlights(rawBody, 6);
  const summary = formatBilingualTypography(
    selectedMaterials.length > 0
      ? `围绕「${cleanQuery}」全网检索 ${scoredMaterials.length} 条原材料，经 5 维标尺（>${threshold.toFixed(1)}）筛出 ${selectedMaterials.length} 条高信噪比文章与视频并整理为中文研究草稿。`
      : `围绕「${cleanQuery}」检索 ${scoredMaterials.length} 条原材料，按 >${threshold.toFixed(1)} 严选标准完成水文筛除与线索梳理。`
  ).slice(0, 150);

  const tags = Array.from(new Set([category, '研究草稿', '精选研读'])).slice(0, 5);
  const slug = buildArticleSlug(date, cleanQuery, 'research-draft', nowMs);

  return {
    query: cleanQuery,
    title,
    slug,
    date,
    domainId,
    category,
    tags,
    summary,
    body: highlighted.body,
    draft: input.draft ?? true,
    threshold,
    scoredMaterials,
    selectedMaterials,
    filteredOutMaterials,
    keywordCount: highlighted.keywordCount,
    boldParagraphCount: highlighted.boldParagraphCount,
    engine: 'deterministic',
  };
}

/**
 * Dual-engine research curator:
 * - Gemini 2.5 Flash evaluates all raw materials on the 5-dimension rubric (>9.0),
 *   writes Chinese summaries, and drafts a structured editorial Markdown post.
 * - Strictly recomputes weighted scores in code so >9.0 filtering cannot be hallucinated.
 * - Falls back seamlessly to `curateResearchDeterministic` if unconfigured or on error.
 */
export async function curateResearchMaterials(
  input: ResearchCuratorInput
): Promise<ResearchDraftResult> {
  const apiKey = input.llmApiKey?.trim();
  if (!apiKey || input.materials.length === 0) {
    return curateResearchDeterministic(input);
  }

  const nowMs = input.nowMs ?? Date.now();
  const date = getBeijingDateString(nowMs);
  const threshold = input.threshold ?? STRICT_SCORE_THRESHOLD;
  const cleanQuery = formatBilingualTypography(sanitizeEditorialInput(input.query));
  const model = input.llmModel?.trim() || 'gemini-2.5-flash';
  const fetchImpl = input.fetchImpl ?? fetch;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const generationConfig: Record<string, unknown> = {
    temperature: 0.2,
    responseMimeType: 'application/json',
    maxOutputTokens: 4096,
  };
  if (/2\.5-flash/i.test(model)) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 22_000);

  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [
          {
            parts: [{ text: buildGeminiResearchPrompt(cleanQuery, input.materials, threshold) }],
          },
        ],
        generationConfig,
      }),
    });

    if (!res.ok) {
      return curateResearchDeterministic(input);
    }

    const data = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      }>;
    };
    const parts = data.candidates?.[0]?.content?.parts || [];
    const nonThought = parts
      .filter((p) => !p.thought && typeof p.text === 'string')
      .map((p) => p.text || '')
      .join('');
    const rawOut = nonThought || parts[0]?.text || '';
    const parsed = parseJsonObjectFromLlm(rawOut);
    if (!parsed) {
      return curateResearchDeterministic(input);
    }

    const rawEvals = Array.isArray(parsed.evaluations) ? parsed.evaluations : [];
    const evalByIdx = new Map<number, Record<string, unknown>>();
    rawEvals.forEach((item, pos) => {
      if (!item || typeof item !== 'object') return;
      const obj = item as Record<string, unknown>;
      const idx =
        typeof obj.index === 'number' && obj.index >= 0 && obj.index < input.materials.length
          ? obj.index
          : pos;
      if (!evalByIdx.has(idx)) evalByIdx.set(idx, obj);
    });

    const fallbackDomain = classifyThoughtDomain(cleanQuery).domainId;
    const scoredMaterials: ScoredResearchMaterial[] = input.materials
      .map((material, idx) => {
        const ev = evalByIdx.get(idx);
        if (!ev) {
          return heuristicScoreMaterial(material, cleanQuery, threshold);
        }
        const rawB = (ev.breakdown as Record<string, unknown>) || {};
        const breakdown: ScoreBreakdown = {
          originality: clampScore(Number(rawB.originality ?? 5)),
          evidence: clampScore(Number(rawB.evidence ?? 5)),
          precision: clampScore(Number(rawB.precision ?? 5)),
          interdisciplinary: clampScore(Number(rawB.interdisciplinary ?? 5)),
          longevity: clampScore(Number(rawB.longevity ?? 5)),
        };
        const score = computeWeightedScore(breakdown);
        const passed = score > threshold;
        const domainId = sanitizeDomainId(ev.domain, fallbackDomain);
        const verdict =
          typeof ev.verdict === 'string' && ev.verdict.trim()
            ? formatBilingualTypography(stripInlineMarkup(sanitizeEditorialInput(ev.verdict))).slice(0, 140)
            : passed
              ? `综合评分 ${score.toFixed(2)}，通过 >${threshold.toFixed(1)} 精选门槛。`
              : `综合评分 ${score.toFixed(2)}，未达 >${threshold.toFixed(1)} 精选线。`;
        const zhSummary =
          typeof ev.zhSummary === 'string' && ev.zhSummary.trim()
            ? formatBilingualTypography(stripInlineMarkup(sanitizeEditorialInput(ev.zhSummary))).slice(0, 220)
            : formatBilingualTypography(stripInlineMarkup(sanitizeEditorialInput(material.snippet))).slice(0, 160);

        return {
          material,
          breakdown,
          score,
          passed,
          domainId,
          verdict,
          zhSummary,
        };
      })
      .sort((a, b) => b.score - a.score);

    const selectedMaterials = scoredMaterials.filter((s) => s.passed);
    const filteredOutMaterials = scoredMaterials.filter((s) => !s.passed);

    const domainId = sanitizeDomainId(parsed.domain, selectedMaterials[0]?.domainId || fallbackDomain);
    const category = getDomainMeta(domainId).zh;

    const rawTitle =
      typeof parsed.title === 'string' && parsed.title.trim().length >= 2
        ? parsed.title.trim().slice(0, 64)
        : cleanQuery.length <= 22
          ? `深研草稿：${cleanQuery}`
          : `${cleanQuery.slice(0, 22)}：深研草稿`;
    const title = formatBilingualTypography(sanitizeEditorialInput(rawTitle));

    // If Gemini omitted a valid body OR if zero items passed >9.0, guarantee a clean honest structured body
    const llmBody = typeof parsed.body === 'string' ? parsed.body.trim() : '';
    const baseBody =
      llmBody.length >= 40
        ? sanitizeEditorialMarkdown(llmBody)
        : buildDeterministicDraftMarkdown({
            query: cleanQuery,
            selected: selectedMaterials,
            filteredOut: filteredOutMaterials,
            threshold,
            category,
          });

    const highlighted = ensureEditorialHighlights(baseBody, 6);

    const rawSummary =
      typeof parsed.summary === 'string' && parsed.summary.trim().length >= 8
        ? stripInlineMarkup(sanitizeEditorialInput(parsed.summary.trim()))
        : `围绕「${cleanQuery}」全网检索 ${scoredMaterials.length} 条原材料，经 5 维标尺（>${threshold.toFixed(1)}）筛选出 ${selectedMaterials.length} 条精选内容并生成中文研究草稿。`;
    const summary = formatBilingualTypography(rawSummary).slice(0, 150);

    const rawTags = Array.isArray(parsed.tags)
      ? parsed.tags.map((t) => stripInlineMarkup(String(t || '')).trim()).filter(Boolean)
      : [];
    const tags = Array.from(new Set(rawTags.length > 0 ? rawTags : [category, '研究草稿'])).slice(0, 6);

    const slugHint = typeof parsed.slugHint === 'string' ? parsed.slugHint : 'research-draft';
    const slug = buildArticleSlug(date, title, slugHint, nowMs);

    return {
      query: cleanQuery,
      title,
      slug,
      date,
      domainId,
      category,
      tags,
      summary,
      body: highlighted.body,
      draft: input.draft ?? true,
      threshold,
      scoredMaterials,
      selectedMaterials,
      filteredOutMaterials,
      keywordCount: highlighted.keywordCount,
      boldParagraphCount: highlighted.boldParagraphCount,
      engine: 'gemini',
    };
  } catch {
    return curateResearchDeterministic(input);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * End-to-end research pipeline:
 *  1) Tavily gathers 5 articles + 3 videos as raw materials.
 *  2) Gemini evaluates with the 5D >9.0 rubric, filters fluff, and writes a structured Markdown draft.
 */
export async function runResearchToDraft(
  opts: RunResearchToDraftOptions
): Promise<RunResearchToDraftResult> {
  const search = await searchResearchMaterials({
    query: opts.query,
    apiKey: opts.tavilyApiKey,
    articleLimit: opts.articleLimit ?? 5,
    videoLimit: opts.videoLimit ?? 3,
    fetchImpl: opts.fetchImpl,
  });

  const curated = await curateResearchMaterials({
    query: search.query,
    materials: search.materials,
    threshold: opts.threshold ?? STRICT_SCORE_THRESHOLD,
    draft: opts.draft ?? true,
    nowMs: opts.nowMs,
    llmApiKey: opts.llmApiKey,
    llmModel: opts.llmModel,
    fetchImpl: opts.fetchImpl,
  });

  return { search, curated };
}
