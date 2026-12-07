/**
 * Single Source of Truth for kraftwerk.site's 5-dimension weighted editorial rubric
 * and the 5 Gemini Scoring Iron Laws:
 *  1. Scoring temperature strictly pinned to 0.1 (SCORING_TEMPERATURE = 0.1).
 *  2. Explicit 9-point (>=9.0) and 7-point (~7.0) anchor criteria for all 5 dimensions.
 *  3. Mandatory verbatim source-text quote per dimension; missing/unverified quotes
 *     are deterministically capped at <= 8.9 (NEVER >= 9.0).
 *  4. Full text or at least first 2000 body characters fed to Gemini (never title+snippet only).
 *  5. 3-tier decision thresholds:
 *     - > 9.2  : auto_admit (high-confidence automatic curation/publishing)
 *     - 8.5–9.2: manual_review (held in COMMUNITY_KV for /studio human confirmation)
 *     - < 8.5  : reject (filtered out as fluff/sub-threshold)
 *
 * Shared by:
 *  - workers/daily-curator/src/scorer.ts & pipeline.ts & index.ts
 *  - src/lib/research-curator.ts & src/lib/tavily-research.ts
 *  - functions/api/research-draft.ts & functions/api/studio/moderation.ts
 */

export type DimensionKey =
  | 'originality'
  | 'evidence'
  | 'precision'
  | 'interdisciplinary'
  | 'longevity';

export const DIMENSION_KEYS: readonly DimensionKey[] = [
  'originality',
  'evidence',
  'precision',
  'interdisciplinary',
  'longevity',
] as const;

export interface ScoreBreakdown {
  originality: number;
  evidence: number;
  precision: number;
  interdisciplinary: number;
  longevity: number;
}

export type ScoreEvidenceMap = Record<DimensionKey, string>;

export interface DimensionAnchor {
  key: DimensionKey;
  weight: number;
  weightPercent: number;
  labelZh: string;
  labelEn: string;
  anchor9: string;
  anchor7: string;
}

export interface EvidenceAuditItem {
  dimension: DimensionKey;
  rawScore: number;
  finalScore: number;
  quote: string;
  verified: boolean;
  capped: boolean;
  reason?: string;
}

export interface EvidenceEnforcementResult {
  breakdown: ScoreBreakdown;
  quotes: ScoreEvidenceMap;
  audits: EvidenceAuditItem[];
  cappedDimensions: DimensionKey[];
  capReasons: string[];
  weightedScore: number;
}

export type ScoreDecisionTier = 'auto_admit' | 'manual_review' | 'reject';

export const SCORE_WEIGHTS: Record<DimensionKey, number> = {
  originality: 0.25,
  evidence: 0.25,
  precision: 0.2,
  interdisciplinary: 0.15,
  longevity: 0.15,
} as const;

/** Rule 1: Pin all scoring/filtering LLM calls to temperature 0.1 */
export const SCORING_TEMPERATURE = 0.1;

/** Rule 3: Hard cap for any dimension lacking a verified verbatim source quote */
export const MAX_UNVERIFIED_DIMENSION_SCORE = 8.9;

/** Rule 4: Minimum full-body character target fed to Gemini for evaluation */
export const MIN_FULLTEXT_CHARS = 2000;
export const MAX_EVAL_BODY_CHARS_SINGLE = 9000;
export const MAX_EVAL_BODY_CHARS_BATCH = 3200;
export const MAX_RESEARCH_MATERIAL_CHARS = 4500;

/** Rule 5: 3-tier decision boundaries (>9.2 auto-admit, 8.5-9.2 /studio review, <8.5 reject) */
export const AUTO_ADMIT_SCORE_THRESHOLD = 9.2;
export const REVIEW_BAND_MIN_SCORE = 8.5;
export const REVIEW_BAND_MAX_SCORE = 9.2;
export const STRICT_SCORE_THRESHOLD = AUTO_ADMIT_SCORE_THRESHOLD;

/** Rule 2: Explicit 9-point (>=9.0) and 7-point (~7.0) anchor criteria for all 5 dimensions */
export const RUBRIC_DIMENSION_ANCHORS: readonly DimensionAnchor[] = [
  {
    key: 'originality',
    weight: 0.25,
    weightPercent: 25,
    labelZh: '原创性',
    labelEn: 'Originality',
    anchor9:
      '9分基准 (>=9.0)：提出非显然的核心命题、独立分析框架或反直觉机制模型，能够修正主流认知或给出可迁移的判断工具，彻底摆脱新闻转述与共识复读。',
    anchor7:
      '7分基准 (~7.0)：观点正确且梳理有条理，但本质上仍在既有共识或主流讨论框架内做归纳总结或常规延伸评论，缺乏迫使读者重估前提的原创视角。',
  },
  {
    key: 'evidence',
    weight: 0.25,
    weightPercent: 25,
    labelZh: '证据深度',
    labelEn: 'Evidence & Primary Depth',
    anchor9:
      '9分基准 (>=9.0)：直接调用一手原始材料（实证实验、原始数据集、系统基准测试、历史档案、法规/法庭记录、源码/数学推导或长期田野追踪），且证据链可核验地支撑核心论点。',
    anchor7:
      '7分基准 (~7.0)：主要依赖二手报道、常见公开案例或一般经验观察，能自圆其说，但缺乏可核验的一手数据、原始文献或底层机制拆解。',
  },
  {
    key: 'precision',
    weight: 0.2,
    weightPercent: 20,
    labelZh: '写作/表达精度',
    labelEn: 'Precision & Craft',
    anchor9:
      '9分基准 (>=9.0)：行文克制凝练、概念边界清晰、推理链条严密，几乎零废话、零情绪煽动、零 SEO/AI 套话，每一段都在实质推进论证。',
    anchor7:
      '7分基准 (~7.0)：表达通顺可读、结构基本完整，但存在局部赘述、口号式概括、论证跳步或泛泛而谈的过渡段落。',
  },
  {
    key: 'interdisciplinary',
    weight: 0.15,
    weightPercent: 15,
    labelZh: '跨学科视野/可读性',
    labelEn: 'Interdisciplinary Insight & Readability',
    anchor9:
      '9分基准 (>=9.0)：在两个及以上学科/领域间建立实质性结构类比或因果桥接（非硬凑名言），同时保持叙事流畅与外行可读性，让跨领域读者获得真实启发。',
    anchor7:
      '7分基准 (~7.0)：局限于单一专业圈内语境，或跨学科引用仅停留在表面比喻/名词点缀；术语过度晦涩堆砌的硬核长文也应压低至 7.4–8.5。',
  },
  {
    key: 'longevity',
    weight: 0.15,
    weightPercent: 15,
    labelZh: '时效/耐读度',
    labelEn: 'Timeliness & Longevity',
    anchor9:
      '9分基准 (>=9.0)：既精准切中当下关键演进窗口（或具有不可替代的结构性洞察），又在 3–5 年后仍具重读与引用价值，不随一周新闻周期消散。',
    anchor7:
      '7分基准 (~7.0)：绑定短期新闻事件、单次版本发布或阶段性情绪热点的评论，当下有参考价值但数月后明显衰减（或超过 30 天的常规旧文）。',
  },
] as const;

export function clampScore(v: number): number {
  if (!Number.isFinite(v)) return 5;
  return Math.round(Math.max(1, Math.min(10, v)) * 10) / 10;
}

export function computeWeightedScore(b: ScoreBreakdown): number {
  const raw =
    b.originality * SCORE_WEIGHTS.originality +
    b.evidence * SCORE_WEIGHTS.evidence +
    b.precision * SCORE_WEIGHTS.precision +
    b.interdisciplinary * SCORE_WEIGHTS.interdisciplinary +
    b.longevity * SCORE_WEIGHTS.longevity;
  return Math.round(raw * 100) / 100;
}

/**
 * Rule 5: 3-tier decision classifier.
 * - Strictly `score > autoThreshold` (default > 9.2): `auto_admit`
 * - `reviewMin <= score <= autoThreshold` (default 8.5–9.2 inclusive): `manual_review` (/studio queue)
 * - `score < reviewMin` (default < 8.5): `reject`
 */
export function classifyScoreTier(
  score: number,
  autoThreshold: number = AUTO_ADMIT_SCORE_THRESHOLD,
  reviewMin: number = REVIEW_BAND_MIN_SCORE
): ScoreDecisionTier {
  if (!Number.isFinite(score)) return 'reject';
  const effectiveReviewMin = Math.min(reviewMin, autoThreshold);
  if (score > autoThreshold) return 'auto_admit';
  if (score >= effectiveReviewMin) return 'manual_review';
  return 'reject';
}

const PLACEHOLDER_QUOTE_RE =
  /^(?:n\/a|na|none|null|undefined|unknown|not found|no quote|no evidence|无|暂无|无原文|未找到|略|-+)$/i;

function stripWrappingQuoteMarks(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^[\s"'“”‘’「」『』《》〈〉`]+/, '')
    .replace(/[\s"'“”‘’「」『』《》〈〉`]+$/, '')
    .replace(/^(?:\.{2,}|…+)\s*/, '')
    .replace(/\s*(?:\.{2,}|…+)$/, '')
    .trim();
}

export function normalizeTextForQuoteMatch(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[‘’`´]/g, "'")
    .replace(/[“”「」『』]/g, '"')
    .replace(/[—–−]/g, '-')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function compactTextForQuoteMatch(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * Rule 3 deterministic verifier:
 * Checks that a dimension's `quote` is non-empty, non-placeholder, sentence-length
 * (>=8 CJK/compact chars or >=18 Latin chars with >=3 words), and matches as a
 * normalized substring inside the actual source text fed to Gemini.
 */
export function verifyQuoteInSourceText(
  quote: unknown,
  sourceText: string
): { valid: boolean; cleanedQuote: string; reason?: string } {
  if (typeof quote !== 'string') {
    return { valid: false, cleanedQuote: '', reason: '未提供原文引用句子' };
  }
  const cleanedQuote = stripWrappingQuoteMarks(quote).slice(0, 320);
  if (!cleanedQuote || PLACEHOLDER_QUOTE_RE.test(cleanedQuote)) {
    return { valid: false, cleanedQuote: '', reason: '原文引用为空或占位符' };
  }

  const cjkCount = (cleanedQuote.match(/[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  const normQuote = normalizeTextForQuoteMatch(cleanedQuote);
  const compactQuote = compactTextForQuoteMatch(cleanedQuote);

  if (cjkCount >= 6) {
    if (compactQuote.length < 8) {
      return { valid: false, cleanedQuote, reason: '中文引用过短（不足8字）' };
    }
  } else {
    const words = normQuote.split(' ').filter(Boolean);
    if (normQuote.length < 18 || words.length < 3) {
      return { valid: false, cleanedQuote, reason: '英文引用过短（需完整句子，>=18字符且>=3词）' };
    }
  }

  const body = String(sourceText || '');
  if (!body.trim()) {
    return { valid: false, cleanedQuote, reason: '缺少可核验的正文文本' };
  }

  const normSource = normalizeTextForQuoteMatch(body);
  if (normQuote && normSource.includes(normQuote)) {
    return { valid: true, cleanedQuote };
  }

  const compactSource = compactTextForQuoteMatch(body);
  const minCompactLen = cjkCount >= 6 ? 8 : 16;
  if (compactQuote.length >= minCompactLen && compactSource.includes(compactQuote)) {
    return { valid: true, cleanedQuote };
  }

  return { valid: false, cleanedQuote, reason: '引用句子未在送审正文中命中' };
}

/**
 * Parses LLM breakdown payloads supporting both the preferred nested object format:
 *   `breakdown: { originality: { score: 9.3, quote: "..." }, ... }`
 * and backward-compatible flat numeric breakdown + optional sibling `quotes` map.
 */
export function parseDimensionBreakdownInput(
  rawBreakdown: unknown,
  rawQuotes?: unknown
): { breakdown: ScoreBreakdown; quotes: ScoreEvidenceMap } {
  const bObj =
    rawBreakdown && typeof rawBreakdown === 'object'
      ? (rawBreakdown as Record<string, unknown>)
      : {};
  const qObj =
    rawQuotes && typeof rawQuotes === 'object'
      ? (rawQuotes as Record<string, unknown>)
      : {};

  const breakdown: ScoreBreakdown = {
    originality: 5,
    evidence: 5,
    precision: 5,
    interdisciplinary: 5,
    longevity: 5,
  };
  const quotes: ScoreEvidenceMap = {
    originality: '',
    evidence: '',
    precision: '',
    interdisciplinary: '',
    longevity: '',
  };

  for (const dim of DIMENSION_KEYS) {
    const entry = bObj[dim];
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const rec = entry as Record<string, unknown>;
      breakdown[dim] = clampScore(Number(rec.score ?? 5));
      const rawQ =
        typeof rec.quote === 'string'
          ? rec.quote
          : typeof rec.evidence === 'string'
            ? rec.evidence
            : typeof qObj[dim] === 'string'
              ? String(qObj[dim])
              : '';
      quotes[dim] = stripWrappingQuoteMarks(rawQ).slice(0, 320);
    } else {
      breakdown[dim] = clampScore(Number(entry ?? 5));
      const rawQ = typeof qObj[dim] === 'string' ? String(qObj[dim]) : '';
      quotes[dim] = stripWrappingQuoteMarks(rawQ).slice(0, 320);
    }
  }

  return { breakdown, quotes };
}

/**
 * Rule 3 backend hard enforcement:
 * Any dimension with score >= 9.0 MUST have a verified verbatim quote present in
 * `sourceText`. Otherwise its score is deterministically capped at <= 8.9.
 */
export function enforceDimensionEvidence(
  rawBreakdown: ScoreBreakdown,
  rawQuotes: Partial<ScoreEvidenceMap> | undefined,
  sourceText: string
): EvidenceEnforcementResult {
  const finalBreakdown: ScoreBreakdown = { ...rawBreakdown };
  const verifiedQuotes: ScoreEvidenceMap = {
    originality: '',
    evidence: '',
    precision: '',
    interdisciplinary: '',
    longevity: '',
  };
  const audits: EvidenceAuditItem[] = [];
  const cappedDimensions: DimensionKey[] = [];
  const capReasons: string[] = [];

  for (const dim of DIMENSION_KEYS) {
    const rawScore = clampScore(rawBreakdown[dim]);
    const check = verifyQuoteInSourceText(rawQuotes?.[dim], sourceText);
    verifiedQuotes[dim] = check.cleanedQuote;

    let finalScore = rawScore;
    let capped = false;
    let reason: string | undefined;

    if (!check.valid) {
      if (rawScore >= 9.0) {
        finalScore = MAX_UNVERIFIED_DIMENSION_SCORE;
        capped = true;
        reason = `${dim} 缺少有效原文引用（${check.reason}），硬封顶至 ${MAX_UNVERIFIED_DIMENSION_SCORE.toFixed(1)}（原评 ${rawScore.toFixed(1)}）`;
        cappedDimensions.push(dim);
        capReasons.push(reason);
      } else {
        reason = `${dim} 原文引用未核验（${check.reason}）`;
      }
    }

    finalBreakdown[dim] = finalScore;
    audits.push({
      dimension: dim,
      rawScore,
      finalScore,
      quote: check.cleanedQuote,
      verified: check.valid,
      capped,
      reason,
    });
  }

  return {
    breakdown: finalBreakdown,
    quotes: verifiedQuotes,
    audits,
    cappedDimensions,
    capReasons,
    weightedScore: computeWeightedScore(finalBreakdown),
  };
}

const DIM_SENTENCE_HINTS: Record<DimensionKey, RegExp> = {
  originality:
    /\b(paradox|counterintuitive|hypothesis|mechanism|model|taxonomy|ontology|thesis|framework|asymmetry|bottleneck|equilibrium|critique)\b|悖论|反直觉|假说|框架|机制|本体|模型|结构性/i,
  evidence:
    /\b(archive|manuscript|dataset|empirical|experiment|benchmark|census|ledger|statute|cohort|longitudinal|primary source|measurement|latency|proof|paper|arxiv|study)\b|实证|实验|档案|数据|基准|论文|统计|史料|证明/i,
  precision:
    /\b(specifically|precisely|defined|distinction|boundary|structural|therefore|however|consequently|trade-?off)\b|边界|定义|换言之|本质上|推演|准确|权衡/i,
  interdisciplinary:
    /\b(history|economics|cognitive|psychology|philosophy|consciousness|biology|thermodynamic|governance|institution|cinema|music|engineering)\b|历史|经济|心理|意识|哲学|物理|制度|工程|跨学科/i,
  longevity:
    /\b(century|decade|long-?term|enduring|historical|evolution|structural|fundamental|future|202\d)\b|长期|历史|演化|结构|持久|未来|年代/i,
};

/**
 * Extracts real verbatim sentences from `sourceText` for each of the 5 dimensions
 * so deterministic heuristic evaluations also provide verifiable source-text evidence.
 */
export function extractDeterministicEvidenceQuotes(sourceText: string): ScoreEvidenceMap {
  const cleaned = String(sourceText || '').replace(/\r\n?/g, '\n').trim();
  const rawSegments = cleaned
    .split(/(?<=[.!?。！？])\s+|\n+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 20 && s.length <= 280);

  const fallbackWindow = cleaned.replace(/\s+/g, ' ').trim().slice(0, 220);
  const candidates = rawSegments.length > 0 ? rawSegments : fallbackWindow ? [fallbackWindow] : [];

  const quotes: ScoreEvidenceMap = {
    originality: '',
    evidence: '',
    precision: '',
    interdisciplinary: '',
    longevity: '',
  };

  const usedIdx = new Set<number>();

  for (let dIdx = 0; dIdx < DIMENSION_KEYS.length; dIdx += 1) {
    const dim = DIMENSION_KEYS[dIdx];
    const hint = DIM_SENTENCE_HINTS[dim];
    let picked = -1;

    for (let i = 0; i < candidates.length; i += 1) {
      if (!usedIdx.has(i) && hint.test(candidates[i])) {
        picked = i;
        break;
      }
    }
    if (picked === -1) {
      for (let i = 0; i < candidates.length; i += 1) {
        if (!usedIdx.has(i)) {
          picked = i;
          break;
        }
      }
    }
    if (picked === -1 && candidates.length > 0) {
      picked = dIdx % candidates.length;
    }

    if (picked >= 0) {
      usedIdx.add(picked);
      quotes[dim] = candidates[picked].slice(0, 260);
    }
  }

  return quotes;
}

export const RUBRIC_DIMENSIONS_PROMPT = [
  `Calibration & Decision Tiers (MANDATORY):`,
  `  * > ${AUTO_ADMIT_SCORE_THRESHOLD.toFixed(1)} (top ~2%): high-confidence automatic admission — reserved ONLY for rare, enduring, primary-evidence masterworks.`,
  `  * ${REVIEW_BAND_MIN_SCORE.toFixed(1)}–${REVIEW_BAND_MAX_SCORE.toFixed(1)} (borderline band): held in /studio for human review — NEVER auto-admitted.`,
  `  * < ${REVIEW_BAND_MIN_SCORE.toFixed(1)}: rejected (clickbait, SEO listicles, thin news rewrites, and superficial summaries MUST score <= 7.8).`,
  'STRICT DIFFERENTIATION RULE (MANDATORY): NEVER flatten or cluster all 5 sub-dimensions into 9.0–9.9! Every candidate MUST display authentic structural strengths and trade-offs (individual sub-dimensions may span 6.5–9.9 even when weighted total > 9.2).',
  'MANDATORY FULL-TEXT & VERBATIM QUOTE EVIDENCE RULE (IRON LAW):',
  `  * You MUST evaluate based on the full body text or at least the first ${MIN_FULLTEXT_CHARS} body characters provided below — NEVER inflate scores from title + short snippet alone. If a candidate's body text is shorter than ${MIN_FULLTEXT_CHARS} chars (e.g. short video without full transcript or truncated summary), score conservatively and NEVER inflate above 8.9 without explicit textual support.`,
  '  * For EVERY SINGLE ONE of the 5 dimensions, you MUST return BOTH "score" (1.0–10.0) AND "quote" (ONE exact verbatim sentence copied directly from the provided body text proving why that dimension earned its score). Do NOT paraphrase, summarize, or invent quotes. Backend deterministic verification checks every quote against the body text: any dimension lacking a verifiable verbatim quote is HARD-CAPPED to <= 8.9 (cannot be >= 9.0).',
  'Dimensions, exact weights, and explicit 9-point vs 7-point anchors:',
  ...RUBRIC_DIMENSION_ANCHORS.flatMap((d) => [
    `- ${d.key} (${d.weightPercent}%, ${d.labelZh} / ${d.labelEn}):`,
    `    * ${d.anchor9}`,
    `    * ${d.anchor7}`,
  ]),
  'DOMAIN CLASSIFICATION RULES (MANDATORY — choose exact 1 of the 9 domains: art-music | film | finance | tech | science | psychology | consciousness | politics | history):',
  '  * HARD BOUNDARY — psychology vs consciousness: 讲机制的放心理学 (psychology: 认知偏差、行为机制、实验心理、记忆决策、神经行为学与社会心理机制); 讲“是什么”的放意识 (consciousness: 主观体验、感质 qualia、心身问题、意识本体论、自我本质与现象学追问).',
  '  * BOUNDARY — tech vs science: AI/软件工程/计算架构/产品生态/技术趋势放 tech; 基础物理/生命科学/数学/天体生物/科研方法论与科学史放 science.',
  '  * POSITIONING — finance: 仅限商业模式、金融制度、清算架构、经济史与产业政策，坚决拒绝炒股行情、个股荐股与短期价格波动噪音。',
].join('\n');
