/**
 * Gemini Research Curator & Structured Draft Composer (`src/lib/research-curator.ts`).
 *
 * Enforces all 5 Gemini Scoring Iron Laws from `src/lib/rubric-core.ts`:
 *  1. `generationConfig.temperature` strictly set to `0.1`.
 *  2. All 5 dimensions carry explicit 9-point (>=9.0) and 7-point (~7.0) anchor criteria.
 *  3. Each dimension MUST return a verbatim source-text `quote`; any dimension without
 *     a verified quote in the evaluated body text is deterministically capped to <= 8.9.
 *  4. Feeds full body text (`rawContent`, >= 2000 chars when available) instead of title+snippet.
 *     Materials with insufficient body text (< 2000 chars) are explicitly flagged and cannot be
 *     inflated into automatic > 9.2 admission.
 *  5. 3-tier scoring boundaries:
 *     - `> 9.2` (auto_admit): high-confidence selected picks included directly in draft
 *     - `8.5–9.2` (manual_review): held for `/studio` human confirmation (never auto-admitted)
 *     - `< 8.5` (reject): filtered out as fluff/sub-threshold
 */

import { DOMAINS, getDomainMeta, type DomainId } from './categories.ts';
import {
  clampScore,
  classifyScoreTier,
  computeWeightedScore,
  DIMENSION_KEYS,
  enforceDimensionEvidence,
  extractDeterministicEvidenceQuotes,
  MAX_RESEARCH_MATERIAL_CHARS,
  MAX_UNVERIFIED_DIMENSION_SCORE,
  MIN_FULLTEXT_CHARS,
  parseDimensionBreakdownInput,
  REVIEW_BAND_MIN_SCORE,
  RUBRIC_DIMENSIONS_PROMPT,
  SCORING_TEMPERATURE,
  STRICT_SCORE_THRESHOLD,
  type DimensionKey,
  type ScoreBreakdown,
  type ScoreDecisionTier,
  type ScoreEvidenceMap,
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
import {
  CurationDedupIndex,
  DEFAULT_MAX_PER_SOURCE_PER_EDITION,
  type DedupReferenceItem,
} from './curation-dedup.ts';

export const DEFAULT_ARCHIVE_INDEX_URL = 'https://kraftwerk.site/data/archive.json';

async function fetchPublishedHistoricalItems(
  fetchImpl: typeof fetch,
  archiveUrl = DEFAULT_ARCHIVE_INDEX_URL
): Promise<DedupReferenceItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_500);
  try {
    const res = await fetchImpl(archiveUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { items?: unknown; picks?: unknown };
    const list = Array.isArray(data.items)
      ? data.items
      : Array.isArray(data.picks)
        ? data.picks
        : [];
    return list
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => ({
        url: typeof item.url === 'string' ? item.url : undefined,
        title: typeof item.title === 'string' ? item.title : undefined,
        sourceName: typeof item.sourceName === 'string' ? item.sourceName : undefined,
        sourceDomain: typeof item.sourceDomain === 'string' ? item.sourceDomain : undefined,
        excerpt: typeof item.excerpt === 'string' ? item.excerpt : undefined,
        curatorNote: typeof item.curatorNote === 'string' ? item.curatorNote : undefined,
      }));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export interface ScoredResearchMaterial {
  material: ResearchMaterial;
  breakdown: ScoreBreakdown;
  quotes: ScoreEvidenceMap;
  cappedDimensions: DimensionKey[];
  capReasons: string[];
  score: number;
  tier: ScoreDecisionTier;
  passed: boolean;
  needsManualReview: boolean;
  domainId: DomainId;
  verdict: string;
  zhSummary: string;
  contentCharCount: number;
}

export interface ResearchCuratorInput {
  query: string;
  materials: readonly ResearchMaterial[];
  threshold?: number;
  reviewMinThreshold?: number;
  draft?: boolean;
  nowMs?: number;
  llmApiKey?: string;
  llmModel?: string;
  fetchImpl?: typeof fetch;
  historicalItems?: readonly DedupReferenceItem[];
  maxPerSource?: number;
}

export interface DedupedResearchMaterial {
  material: ResearchMaterial;
  reason: string;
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
  reviewMinThreshold: number;
  scoredMaterials: ScoredResearchMaterial[];
  selectedMaterials: ScoredResearchMaterial[];
  reviewMaterials: ScoredResearchMaterial[];
  filteredOutMaterials: ScoredResearchMaterial[];
  dedupedMaterials: DedupedResearchMaterial[];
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
  reviewMinThreshold?: number;
  draft?: boolean;
  nowMs?: number;
  fetchImpl?: typeof fetch;
  historicalItems?: readonly DedupReferenceItem[];
  maxPerSource?: number;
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
 * Resolves the body text window fed to Gemini (full text or >=2000 chars up to maxChars).
 */
export function getMaterialEvaluationBody(
  material: ResearchMaterial,
  maxChars = MAX_RESEARCH_MATERIAL_CHARS
): {
  evalText: string;
  actualCharCount: number;
  sufficientFullText: boolean;
} {
  const raw = typeof material.rawContent === 'string' ? material.rawContent.trim() : '';
  const snip = typeof material.snippet === 'string' ? material.snippet.trim() : '';
  const full = raw.length >= snip.length ? raw : snip;
  const actualCharCount =
    typeof material.contentCharCount === 'number' && material.contentCharCount > full.length
      ? material.contentCharCount
      : full.length;
  return {
    evalText: full.slice(0, maxChars),
    actualCharCount,
    sufficientFullText: actualCharCount >= MIN_FULLTEXT_CHARS,
  };
}

/**
 * Deterministic 5-dimension heuristic scorer for raw Tavily materials.
 * Uses full `rawContent` (falling back to `snippet`), extracts verbatim quotes,
 * enforces Rule 3 (<=8.9 without verified quote), Rule 4 (no inflation when body < 2000),
 * and Rule 5 (>9.2 auto_admit, 8.5-9.2 manual_review, <8.5 reject).
 */
export function heuristicScoreMaterial(
  material: ResearchMaterial,
  query: string,
  threshold: number = STRICT_SCORE_THRESHOLD,
  reviewMinThreshold: number = REVIEW_BAND_MIN_SCORE
): ScoredResearchMaterial {
  const { evalText, actualCharCount, sufficientFullText } = getMaterialEvaluationBody(material);
  const combined = `${material.title} ${evalText}`;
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

  const tavilyBoost =
    typeof material.tavilyScore === 'number' ? Math.min(0.55, material.tavilyScore * 0.55) : 0.25;

  let rawBreakdown: ScoreBreakdown;
  let baseVerdict: string;

  if (fluffHits > 0 || actualCharCount < 45) {
    rawBreakdown = {
      originality: clampScore(5.8 - fluffHits * 0.6),
      evidence: clampScore(5.2 - fluffHits * 0.7),
      precision: clampScore(6.0 - fluffHits * 0.5),
      interdisciplinary: clampScore(6.4 - fluffHits * 0.3),
      longevity: clampScore(5.5 - fluffHits * 0.5),
    };
    baseVerdict =
      fluffHits > 0
        ? '命中营销/水文特征（标题党或浅层清单体），缺乏一手证据与原创判断，予以筛除。'
        : '正文与摘要信息量过薄，难以支撑深度论证，予以筛除。';
  } else {
    const lengthBonus = sufficientFullText ? 1.05 : actualCharCount >= 600 ? 0.5 : 0.15;
    const isQualityVideo =
      material.kind === 'video' &&
      /(lecture|talk|course|symposium|documentary|公开课|讲座|访谈|深度|解析|ted)/i.test(lower);

    rawBreakdown = {
      originality: clampScore(
        7.5 + Math.min(2.2, originalityHits * 0.55) + (isQualityVideo ? 0.45 : 0) + tavilyBoost
      ),
      evidence: clampScore(
        7.3 + Math.min(2.4, evidenceHits * 0.55) + lengthBonus + (isQualityVideo ? 0.45 : 0)
      ),
      precision: clampScore(
        7.7 + Math.min(1.7, (evidenceHits + originalityHits) * 0.26) + lengthBonus * 0.5
      ),
      interdisciplinary: clampScore(
        7.5 + Math.min(1.8, (originalityHits + (material.kind === 'video' ? 1 : 0)) * 0.42)
      ),
      longevity: clampScore(
        7.6 + Math.min(1.9, evidenceHits * 0.36 + originalityHits * 0.34) + (material.publishedAt ? 0.35 : 0)
      ),
    };
    baseVerdict = '';
  }

  // Rule 3: Attach verbatim quotes from evaluated body text and enforce hard cap <= 8.9
  const rawQuotes = extractDeterministicEvidenceQuotes(evalText);
  const enforced = enforceDimensionEvidence(rawBreakdown, rawQuotes, evalText);
  const finalBreakdown: ScoreBreakdown = { ...enforced.breakdown };
  const cappedDimensions = [...enforced.cappedDimensions];
  const capReasons = [...enforced.capReasons];

  // Rule 4: Articles with insufficient body (< 2000 chars) cannot be inflated into >= 9.0
  if (material.kind === 'article' && !sufficientFullText) {
    let bodyCapped = false;
    for (const dim of DIMENSION_KEYS) {
      if (finalBreakdown[dim] >= 9.0) {
        finalBreakdown[dim] = MAX_UNVERIFIED_DIMENSION_SCORE;
        if (!cappedDimensions.includes(dim)) cappedDimensions.push(dim);
        bodyCapped = true;
      }
    }
    if (bodyCapped) {
      capReasons.push(
        `文章正文仅 ${actualCharCount} 字（不足 ${MIN_FULLTEXT_CHARS} 字），保守封顶至 <= ${MAX_UNVERIFIED_DIMENSION_SCORE.toFixed(1)}`
      );
    }
  }

  const score = computeWeightedScore(finalBreakdown);
  const tier = classifyScoreTier(score, threshold, reviewMinThreshold);
  const passed = tier === 'auto_admit';
  const needsManualReview = tier === 'manual_review';

  let verdict = baseVerdict;
  if (!verdict) {
    if (tier === 'auto_admit') {
      verdict = `信息密度高且具备可核验原文证据（正文 ${actualCharCount} 字），通过 >${threshold.toFixed(1)} 自动收录线。`;
    } else if (tier === 'manual_review') {
      verdict = `落在 ${reviewMinThreshold.toFixed(1)}–${threshold.toFixed(1)} 边界区间（正文 ${actualCharCount} 字），不自动收录，已转入 /studio 待人工确认。`;
    } else {
      verdict = `综合得分 ${score.toFixed(2)}（<${reviewMinThreshold.toFixed(1)}），证据深度或原创性不足，予以筛除。`;
    }
  }
  if (capReasons.length > 0) {
    verdict = `${verdict} [降档：${capReasons[0]}]`.slice(0, 180);
  }

  const cleanSnippet = stripInlineMarkup(sanitizeEditorialInput(material.snippet || evalText));
  const zhSummary = formatBilingualTypography(
    cleanSnippet.length > 140 ? `${cleanSnippet.slice(0, 138)}…` : cleanSnippet
  );

  return {
    material,
    breakdown: finalBreakdown,
    quotes: enforced.quotes,
    cappedDimensions,
    capReasons,
    score,
    tier,
    passed,
    needsManualReview,
    domainId: domainInfo.domainId,
    verdict,
    zhSummary,
    contentCharCount: actualCharCount,
  };
}

function escapeMdLinkText(text: string): string {
  return text.replace(/[\[\]]/g, '').trim();
}

function buildDeterministicDraftMarkdown(opts: {
  query: string;
  selected: readonly ScoredResearchMaterial[];
  review: readonly ScoredResearchMaterial[];
  filteredOut: readonly ScoredResearchMaterial[];
  threshold: number;
  reviewMinThreshold: number;
  category: string;
}): string {
  const { query, selected, review, filteredOut, threshold, reviewMinThreshold, category } = opts;
  const selectedArticles = selected.filter((s) => s.material.kind === 'article');
  const selectedVideos = selected.filter((s) => s.material.kind === 'video');

  const blocks: string[] = [];

  if (selected.length > 0) {
    blocks.push(
      `围绕「${query}」这一议题，本草稿先通过全网全文检索汇集原始文章与视频线索，再依据智站 5 维加权标尺（原创 25% · 深度 25% · 写作 20% · 跨学科可读性 15% · 耐读时效 15%，严格核验原文逐字引用证据）完成三档分流：自动入选（> ${threshold.toFixed(1)}）共 ${selected.length} 条（文章 ${selectedArticles.length} 篇 · 视频 ${selectedVideos.length} 个），边界待审（${reviewMinThreshold.toFixed(1)}–${threshold.toFixed(1)}，已转入 /studio 人工确认）${review.length} 条，筛除水文（< ${reviewMinThreshold.toFixed(1)}）${filteredOut.length} 条，归入「${category}」专栏待进一步成稿。`
    );
    blocks.push(
      `本质上，研究「${query}」最容易陷入二手复述与情绪化结论；真正有价值的切入点，在于顺着下述通过 > ${threshold.toFixed(1)} 门槛且具备原文证据链的一手材料，拆解背后的核心机制、证据链与长期变量。`
    );
  } else {
    blocks.push(
      `围绕「${query}」执行全网全文检索后，本轮共有 ${review.length} 条候选落在 ${reviewMinThreshold.toFixed(1)}–${threshold.toFixed(1)} 边界区间（已转入 /studio 人工确认，未自动收录），另有 ${filteredOut.length} 条低于 ${reviewMinThreshold.toFixed(1)} 被筛除，暂未产生直接突破 > ${threshold.toFixed(1)} 的高置信精选。`
    );
    blocks.push(
      `关键在于，当一个主题在公开网络上充斥着浅层转述或边界材料时，先在 /studio 复核边界候选的原文引用证据，并补充英文学术关键词或原始报告名再次检索，才能触及真正耐读的一手证据。`
    );
  }

  if (selectedArticles.length > 0) {
    blocks.push(`## 高分精选文章（> ${threshold.toFixed(1)}）`);
    for (const item of selectedArticles) {
      const b = item.breakdown;
      blocks.push(
        `### [${escapeMdLinkText(item.material.title)}](${item.material.url})\n\n` +
          `> 来源：${item.material.source} · 综合评分：**${item.score.toFixed(2)}**（原创 ${b.originality} / 深度 ${b.evidence} / 写作 ${b.precision} / 可读性 ${b.interdisciplinary} / 时效 ${b.longevity}） · 正文 ${item.contentCharCount} 字\n\n` +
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
          `> 平台：${item.material.source} · 综合评分：**${item.score.toFixed(2)}**（原创 ${b.originality} / 深度 ${b.evidence} / 写作 ${b.precision} / 可读性 ${b.interdisciplinary} / 时效 ${b.longevity}） · 文本 ${item.contentCharCount} 字\n\n` +
          `${item.zhSummary}\n\n` +
          `策展判断：${item.verdict}`
      );
    }
  }

  if (review.length > 0) {
    blocks.push(`## 边界待审候选（${reviewMinThreshold.toFixed(1)}–${threshold.toFixed(1)}，已入 /studio 队列）`);
    const lines = review.map(
      (item) =>
        `- **${item.score.toFixed(2)}** · [${item.material.kind === 'video' ? '视频' : '文章'}] [${escapeMdLinkText(item.material.title)}](${item.material.url})（${item.material.source}）：${item.verdict}`
    );
    blocks.push(lines.join('\n'));
  }

  if (filteredOut.length > 0) {
    blocks.push(`## 筛除水文与未达标线索（< ${reviewMinThreshold.toFixed(1)}）`);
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
  threshold: number = STRICT_SCORE_THRESHOLD,
  reviewMinThreshold: number = REVIEW_BAND_MIN_SCORE
): string {
  const serialized = materials
    .map((m, idx) => {
      const { evalText, actualCharCount, sufficientFullText } = getMaterialEvaluationBody(m);
      const bodyWarning = sufficientFullText
        ? `full/long body >= ${MIN_FULLTEXT_CHARS} chars`
        : `SHORT/INCOMPLETE < ${MIN_FULLTEXT_CHARS} chars — DO NOT INFLATE SCORE`;
      return [
        `=== MATERIAL [${idx}] (${m.kind.toUpperCase()}) ===`,
        `Title: ${m.title}`,
        `Source: ${m.source}`,
        `URL: ${m.url}`,
        m.publishedAt ? `Published: ${m.publishedAt}` : '',
        `Body Length: ${actualCharCount} chars (fed: ${evalText.length} chars; ${bodyWarning})`,
        `Body Text:\n${evalText}`,
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');

  return [
    '你是 kraftwerk.site（智站-Be wise up）的主编兼研究助理。',
    '主人发来了一句话研究命题，Tavily 已经全网搜回了原始文章与视频正文材料。请你严格执行 5 条评分铁律，一次性完成两项工作并输出严格 JSON：',
    '',
    '【任务 1：严格 5 维加权打分、逐维原文证据引用与三档分流】',
    RUBRIC_DIMENSIONS_PROMPT,
    `- 对下方全部 ${materials.length} 条原材料逐一打出 1.0–10.0 分，后台严格按 25%/25%/20%/15%/15% 重算加权分并执行三档判定：> ${threshold.toFixed(1)} 自动入选，${reviewMinThreshold.toFixed(1)}–${threshold.toFixed(1)} 进入 /studio 人工确认队列，< ${reviewMinThreshold.toFixed(1)} 直接筛除。`,
    '- 每个维度（originality / evidence / precision / interdisciplinary / longevity）都必须返回 `{ "score": number, "quote": "从该材料 Body Text 中逐字复制的一句完整原文" }`；严禁编造、改写或留空！任何缺失可核验原文引用的维度将被后台硬封顶至 <= 8.9。',
    '- 凡是营销号、标题党、二手搬运、空洞清单、浅层资讯复述，必须如实打低分（<= 7.8）并在 verdict 说明筛除原因。',
    '- 为每条材料撰写 60–140 字克制、信息密度高的中文摘要（zhSummary），杜绝“总而言之/引人深思/干货满满”等 AI 套话。',
    '',
    '【任务 2：基于高分材料排版成结构化 Markdown 专栏草稿】',
    `- 只围绕真正值得深读的高置信精选材料（加权分 > ${threshold.toFixed(1)}）组织正文（若无材料超过 ${threshold.toFixed(1)}，则诚实说明，列出需去 /studio 人工复核的边界候选与下一步检索方向）。`,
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
    '      "breakdown": {',
    '        "originality": { "score": 9.4, "quote": "Exact verbatim sentence copied from Body Text" },',
    '        "evidence": { "score": 9.6, "quote": "Exact verbatim sentence copied from Body Text" },',
    '        "precision": { "score": 9.2, "quote": "Exact verbatim sentence copied from Body Text" },',
    '        "interdisciplinary": { "score": 8.6, "quote": "Exact verbatim sentence copied from Body Text" },',
    '        "longevity": { "score": 9.3, "quote": "Exact verbatim sentence copied from Body Text" }',
    '      },',
    '      "verdict": "简明中文评语或筛除理由（<= 80字）",',
    '      "zhSummary": "60-140字高密度中文摘要"',
    '    }',
    '  ],',
    '  "body": "完整的结构化 Markdown 草稿正文（不含一级标题和 frontmatter）"',
    '}',
    '',
    `【主人命题】${query}`,
    '',
    '【Tavily 全文/正文原材料】',
    serialized,
  ].join('\n');
}

function partitionScoredWithDedup(
  scoredMaterials: readonly ScoredResearchMaterial[],
  historicalItems: readonly DedupReferenceItem[] | undefined,
  maxPerSource: number
): {
  selectedMaterials: ScoredResearchMaterial[];
  reviewMaterials: ScoredResearchMaterial[];
  filteredOutMaterials: ScoredResearchMaterial[];
  dedupedMaterials: DedupedResearchMaterial[];
} {
  const dedupIndex = new CurationDedupIndex();
  if (historicalItems) {
    for (const h of historicalItems) {
      dedupIndex.addHistorical(h);
    }
  }

  const selectedMaterials: ScoredResearchMaterial[] = [];
  const reviewMaterials: ScoredResearchMaterial[] = [];
  const filteredOutMaterials: ScoredResearchMaterial[] = [];
  const dedupedMaterials: DedupedResearchMaterial[] = [];

  for (const item of scoredMaterials) {
    if (item.tier === 'reject') {
      filteredOutMaterials.push(item);
      continue;
    }

    const dedupRef: DedupReferenceItem = {
      url: item.material.url,
      title: item.material.title,
      sourceName: item.material.source,
      snippet: item.material.snippet,
      curatorNote: item.zhSummary,
      kind: item.material.kind,
    };

    const match = dedupIndex.check(dedupRef, {
      maxPerSource: item.material.kind === 'article' ? maxPerSource : Number.POSITIVE_INFINITY,
      checkTopicAgainstAdmitted: false,
    });
    if (match.isDuplicate) {
      const reason = match.reason || 'duplicate';
      dedupedMaterials.push({ material: item.material, reason });
      filteredOutMaterials.push({
        ...item,
        tier: 'reject',
        passed: false,
        needsManualReview: false,
        verdict: `${item.verdict} [去重/限流拦截：${reason}]`.slice(0, 220),
      });
      continue;
    }

    dedupIndex.recordAdmitted(dedupRef, {
      countTowardsSourceCap: item.material.kind === 'article',
    });
    if (item.tier === 'auto_admit') {
      selectedMaterials.push(item);
    } else {
      reviewMaterials.push(item);
    }
  }

  return { selectedMaterials, reviewMaterials, filteredOutMaterials, dedupedMaterials };
}

/**
 * Deterministic research curation & Markdown draft builder (100% available offline).
 */
export function curateResearchDeterministic(input: ResearchCuratorInput): ResearchDraftResult {
  const nowMs = input.nowMs ?? Date.now();
  const date = getBeijingDateString(nowMs);
  const threshold = input.threshold ?? STRICT_SCORE_THRESHOLD;
  const reviewMinThreshold = Math.min(input.reviewMinThreshold ?? REVIEW_BAND_MIN_SCORE, threshold);
  const maxPerSource =
    typeof input.maxPerSource === 'number' && input.maxPerSource > 0
      ? input.maxPerSource
      : DEFAULT_MAX_PER_SOURCE_PER_EDITION;
  const cleanQuery = formatBilingualTypography(sanitizeEditorialInput(input.query));

  const scoredMaterials = input.materials
    .map((m) => heuristicScoreMaterial(m, cleanQuery, threshold, reviewMinThreshold))
    .sort((a, b) => b.score - a.score);

  const { selectedMaterials, reviewMaterials, filteredOutMaterials, dedupedMaterials } =
    partitionScoredWithDedup(scoredMaterials, input.historicalItems, maxPerSource);

  const domainPool =
    selectedMaterials.length > 0
      ? selectedMaterials
      : reviewMaterials.length > 0
        ? reviewMaterials
        : scoredMaterials;
  const domainContext = `${cleanQuery}\n${domainPool
    .map((s) => `${s.material.title} ${s.material.snippet}`)
    .join('\n')}`;
  const { domainId, category } = classifyThoughtDomain(domainContext);

  const rawTitle =
    cleanQuery.length <= 22 ? `深研草稿：${cleanQuery}` : `${cleanQuery.slice(0, 22)}：深研草稿`;
  const title = formatBilingualTypography(rawTitle);

  const rawBody = buildDeterministicDraftMarkdown({
    query: cleanQuery,
    selected: selectedMaterials,
    review: reviewMaterials,
    filteredOut: filteredOutMaterials,
    threshold,
    reviewMinThreshold,
    category,
  });

  const highlighted = ensureEditorialHighlights(rawBody, 6);
  const summary = formatBilingualTypography(
    selectedMaterials.length > 0
      ? `围绕「${cleanQuery}」检索 ${scoredMaterials.length} 条材料，按 5 维标尺（>${threshold.toFixed(1)}）自动入选 ${selectedMaterials.length} 条、${reviewMinThreshold.toFixed(1)}–${threshold.toFixed(1)} 待审 ${reviewMaterials.length} 条、筛除 ${filteredOutMaterials.length} 条。`
      : `围绕「${cleanQuery}」检索 ${scoredMaterials.length} 条材料，${reviewMinThreshold.toFixed(1)}–${threshold.toFixed(1)} 待审 ${reviewMaterials.length} 条，筛除 ${filteredOutMaterials.length} 条，完成线索梳理。`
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
    reviewMinThreshold,
    scoredMaterials,
    selectedMaterials,
    reviewMaterials,
    filteredOutMaterials,
    dedupedMaterials,
    keywordCount: highlighted.keywordCount,
    boldParagraphCount: highlighted.boldParagraphCount,
    engine: 'deterministic',
  };
}

/**
 * Dual-engine research curator:
 * - Gemini 2.5 Flash (temperature = 0.1) evaluates full-body materials on the 5-dimension
 *   rubric with explicit 9/7 anchors and mandatory verbatim quotes per dimension.
 * - Deterministically verifies every quote against the fed body text (hard-capping missing/
 *   unverified dimensions to <= 8.9) and recomputes weighted scores in code.
 * - Splits results strictly into `> 9.2` (auto_admit), `8.5–9.2` (manual_review for /studio),
 *   and `< 8.5` (reject).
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
  const reviewMinThreshold = Math.min(input.reviewMinThreshold ?? REVIEW_BAND_MIN_SCORE, threshold);
  const cleanQuery = formatBilingualTypography(sanitizeEditorialInput(input.query));
  const model = input.llmModel?.trim() || 'gemini-2.5-flash';
  const fetchImpl = input.fetchImpl ?? fetch;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  // Rule 1: Pin scoring temperature strictly to 0.1
  const generationConfig: Record<string, unknown> = {
    temperature: SCORING_TEMPERATURE,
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
            parts: [
              {
                text: buildGeminiResearchPrompt(
                  cleanQuery,
                  input.materials,
                  threshold,
                  reviewMinThreshold
                ),
              },
            ],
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
          return heuristicScoreMaterial(material, cleanQuery, threshold, reviewMinThreshold);
        }
        const { evalText, actualCharCount, sufficientFullText } = getMaterialEvaluationBody(material);
        const parsedDim = parseDimensionBreakdownInput(ev.breakdown, ev.quotes ?? ev.evidenceQuotes);

        // Rule 3: Deterministic hard verification of per-dimension verbatim quotes
        const enforced = enforceDimensionEvidence(parsedDim.breakdown, parsedDim.quotes, evalText);
        const finalBreakdown: ScoreBreakdown = { ...enforced.breakdown };
        const cappedDimensions = [...enforced.cappedDimensions];
        const capReasons = [...enforced.capReasons];

        // Rule 4: Articles with insufficient body (< 2000 chars) cannot be inflated to >= 9.0
        if (material.kind === 'article' && !sufficientFullText) {
          let bodyCapped = false;
          for (const dim of DIMENSION_KEYS) {
            if (finalBreakdown[dim] >= 9.0) {
              finalBreakdown[dim] = MAX_UNVERIFIED_DIMENSION_SCORE;
              if (!cappedDimensions.includes(dim)) cappedDimensions.push(dim);
              bodyCapped = true;
            }
          }
          if (bodyCapped) {
            capReasons.push(
              `文章正文不足 ${MIN_FULLTEXT_CHARS} 字（仅 ${actualCharCount} 字），封顶至 <= ${MAX_UNVERIFIED_DIMENSION_SCORE.toFixed(1)}`
            );
          }
        }

        const score = computeWeightedScore(finalBreakdown);
        const tier = classifyScoreTier(score, threshold, reviewMinThreshold);
        const passed = tier === 'auto_admit';
        const needsManualReview = tier === 'manual_review';
        const domainId = sanitizeDomainId(ev.domain, fallbackDomain);

        const baseVerdict =
          typeof ev.verdict === 'string' && ev.verdict.trim()
            ? formatBilingualTypography(stripInlineMarkup(sanitizeEditorialInput(ev.verdict))).slice(0, 140)
            : tier === 'auto_admit'
              ? `综合评分 ${score.toFixed(2)}，通过 >${threshold.toFixed(1)} 自动入选线。`
              : tier === 'manual_review'
                ? `综合评分 ${score.toFixed(2)}，落入 ${reviewMinThreshold.toFixed(1)}–${threshold.toFixed(1)} 边界区间，待 /studio 人工确认。`
                : `综合评分 ${score.toFixed(2)}，低于 ${reviewMinThreshold.toFixed(1)} 筛除线。`;

        const verdict =
          capReasons.length > 0
            ? `${baseVerdict} [证据硬校验降档：${capReasons.join('；')}]`.slice(0, 220)
            : baseVerdict;

        const zhSummary =
          typeof ev.zhSummary === 'string' && ev.zhSummary.trim()
            ? formatBilingualTypography(stripInlineMarkup(sanitizeEditorialInput(ev.zhSummary))).slice(0, 220)
            : formatBilingualTypography(stripInlineMarkup(sanitizeEditorialInput(material.snippet))).slice(0, 160);

        return {
          material,
          breakdown: finalBreakdown,
          quotes: enforced.quotes,
          cappedDimensions,
          capReasons,
          score,
          tier,
          passed,
          needsManualReview,
          domainId,
          verdict,
          zhSummary,
          contentCharCount: actualCharCount,
        };
      })
      .sort((a, b) => b.score - a.score);

    const maxPerSource =
      typeof input.maxPerSource === 'number' && input.maxPerSource > 0
        ? input.maxPerSource
        : DEFAULT_MAX_PER_SOURCE_PER_EDITION;
    const { selectedMaterials, reviewMaterials, filteredOutMaterials, dedupedMaterials } =
      partitionScoredWithDedup(scoredMaterials, input.historicalItems, maxPerSource);

    const domainId = sanitizeDomainId(
      parsed.domain,
      selectedMaterials[0]?.domainId || reviewMaterials[0]?.domainId || fallbackDomain
    );
    const category = getDomainMeta(domainId).zh;

    const rawTitle =
      typeof parsed.title === 'string' && parsed.title.trim().length >= 2
        ? parsed.title.trim().slice(0, 64)
        : cleanQuery.length <= 22
          ? `深研草稿：${cleanQuery}`
          : `${cleanQuery.slice(0, 22)}：深研草稿`;
    const title = formatBilingualTypography(sanitizeEditorialInput(rawTitle));

    const llmBody = typeof parsed.body === 'string' ? parsed.body.trim() : '';
    const baseBody =
      llmBody.length >= 40
        ? sanitizeEditorialMarkdown(llmBody)
        : buildDeterministicDraftMarkdown({
            query: cleanQuery,
            selected: selectedMaterials,
            review: reviewMaterials,
            filteredOut: filteredOutMaterials,
            threshold,
            reviewMinThreshold,
            category,
          });

    const highlighted = ensureEditorialHighlights(baseBody, 6);

    const rawSummary =
      typeof parsed.summary === 'string' && parsed.summary.trim().length >= 8
        ? stripInlineMarkup(sanitizeEditorialInput(parsed.summary.trim()))
        : `围绕「${cleanQuery}」全网检索 ${scoredMaterials.length} 条原材料，按 5 维标尺（>${threshold.toFixed(1)}）精选 ${selectedMaterials.length} 条、边界待审 ${reviewMaterials.length} 条并生成中文研究草稿。`;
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
      reviewMinThreshold,
      scoredMaterials,
      selectedMaterials,
      reviewMaterials,
      filteredOutMaterials,
      dedupedMaterials,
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
 *  1) Tavily gathers 5 articles + 3 videos with full raw_content / HTML fallback (>=2000 chars),
 *     enforcing cross-edition topic dedup against published editions and same-source throttling.
 *  2) Gemini (temperature 0.1) evaluates with explicit 9/7 anchors + verbatim quotes,
 *     enforcing <=8.9 cap without quotes, splitting into >9.2 / 8.5-9.2 / <8.5 tiers, and
 *     re-verifying cross-edition topic & same-source caps after scoring.
 */
export async function runResearchToDraft(
  opts: RunResearchToDraftOptions
): Promise<RunResearchToDraftResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const historicalItems =
    opts.historicalItems !== undefined
      ? opts.historicalItems
      : await fetchPublishedHistoricalItems(fetchImpl);
  const maxPerSource =
    typeof opts.maxPerSource === 'number' && opts.maxPerSource > 0
      ? opts.maxPerSource
      : DEFAULT_MAX_PER_SOURCE_PER_EDITION;

  const search = await searchResearchMaterials({
    query: opts.query,
    apiKey: opts.tavilyApiKey,
    articleLimit: opts.articleLimit ?? 5,
    videoLimit: opts.videoLimit ?? 3,
    fetchImpl,
    historicalItems,
    maxPerSource,
  });

  const curated = await curateResearchMaterials({
    query: search.query,
    materials: search.materials,
    threshold: opts.threshold ?? STRICT_SCORE_THRESHOLD,
    reviewMinThreshold: opts.reviewMinThreshold ?? REVIEW_BAND_MIN_SCORE,
    draft: opts.draft ?? true,
    nowMs: opts.nowMs,
    llmApiKey: opts.llmApiKey,
    llmModel: opts.llmModel,
    fetchImpl,
    historicalItems,
    maxPerSource,
  });

  return { search, curated };
}
