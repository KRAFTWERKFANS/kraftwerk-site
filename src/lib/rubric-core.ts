/**
 * Single Source of Truth for kraftwerk.site's 5-dimension weighted editorial rubric.
 * Shared by:
 *  - workers/daily-curator/src/scorer.ts (daily independent writing radar)
 *  - src/lib/research-curator.ts (Tavily + Gemini research-to-draft pipeline)
 */

export interface ScoreBreakdown {
  originality: number;
  evidence: number;
  precision: number;
  interdisciplinary: number;
  longevity: number;
}

export const SCORE_WEIGHTS = {
  originality: 0.25,
  evidence: 0.25,
  precision: 0.2,
  interdisciplinary: 0.15,
  longevity: 0.15,
} as const;

export const STRICT_SCORE_THRESHOLD = 9.0;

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

export const RUBRIC_DIMENSIONS_PROMPT = [
  'Calibration rule: 7.0 = decent post/video; 8.5 = very good; weighted total >9.0 is reserved ONLY for rare, enduring, primary-evidence masterworks (top 2%). Do NOT inflate scores. Clickbait, SEO listicles, thin news rewrites, and superficial summaries MUST score <= 7.8.',
  'STRICT DIFFERENTIATION RULE (MANDATORY): NEVER flatten or cluster all 5 sub-dimensions into 9.0–9.9! Every candidate MUST display authentic structural strengths and trade-offs (individual sub-dimensions may span 6.5–9.9 even when weighted total > 9.0).',
  'Dimensions and exact weights:',
  '- originality (25%, 原创): non-obvious thesis, original mental model, zero news-rewrite or clickbait.',
  '- evidence (25%, 深度): primary sources, data, archives, experiments, or deep domain mechanics.',
  '- precision (20%, 写作/表达): lucid, restrained prose or tightly structured presentation with zero filler.',
  '- interdisciplinary (15%, 可读性/跨学科视野): clarity, narrative accessibility, and cross-domain insight (penalize overly dense jargon to 7.6–8.6).',
  '- longevity (15%, 时效/耐读度): timeliness & enduring analytical value relative to today.',
  'DOMAIN CLASSIFICATION RULES (MANDATORY — choose exact 1 of the 9 domains: art-music | film | finance | tech | science | psychology | consciousness | politics | history):',
  '  * HARD BOUNDARY — psychology vs consciousness: 讲机制的放心理学 (psychology: 认知偏差、行为机制、实验心理、记忆决策、神经行为学与社会心理机制); 讲“是什么”的放意识 (consciousness: 主观体验、感质 qualia、心身问题、意识本体论、自我本质与现象学追问).',
  '  * BOUNDARY — tech vs science: AI/软件工程/计算架构/产品生态/技术趋势放 tech; 基础物理/生命科学/数学/天体生物/科研方法论与科学史放 science.',
  '  * POSITIONING — finance: 仅限商业模式、金融制度、清算架构、经济史与产业政策，坚决拒绝炒股行情、个股荐股与短期价格波动噪音。',
].join('\n');
