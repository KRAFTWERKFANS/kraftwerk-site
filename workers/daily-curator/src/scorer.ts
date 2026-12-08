/**
 * scorer.ts — 5-dimension weighted rubric scorer enforcing all 5 Gemini Scoring Iron Laws:
 *  1. `temperature: 0.1` across all scoring providers (Gemini, OpenAI, Anthropic).
 *  2. Explicit 9-point (>=9.0) and 7-point (~7.0) anchors for all 5 dimensions from `rubric-core.ts`.
 *  3. Mandatory verbatim `quote` per dimension; missing/unverified quotes deterministically
 *     capped at <= 8.9 (never >= 9.0), with explicit downgrade reasons logged.
 *  4. Full text or >= 2000 body characters fed to Gemini (never title+snippet alone);
 *     candidates under 2000 body chars cannot be inflated >= 9.0.
 *  5. 3-tier decision thresholds: `> 9.2` auto-admit, `8.5–9.2` /studio manual review, `< 8.5` reject.
 */

import type { CandidateArticle } from './filters.ts';
import { countContentUnits, evaluateRuleFilter } from './filters.ts';
import {
  clampScore,
  classifyScoreTier,
  computeWeightedScore,
  DIMENSION_KEYS,
  enforceDimensionEvidence,
  extractDeterministicEvidenceQuotes,
  MAX_EVAL_BODY_CHARS_SINGLE,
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
} from '../../../src/lib/rubric-core.ts';

export {
  classifyScoreTier,
  computeWeightedScore,
  MAX_UNVERIFIED_DIMENSION_SCORE,
  MIN_FULLTEXT_CHARS,
  REVIEW_BAND_MIN_SCORE,
  SCORING_TEMPERATURE,
  STRICT_SCORE_THRESHOLD,
  type DimensionKey,
  type ScoreBreakdown,
  type ScoreDecisionTier,
  type ScoreEvidenceMap,
};

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const GEMINI_FALLBACK_MODELS: readonly string[] = [
  'gemini-3.5-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.8-flash',
];
const GEMINI_RETRYABLE_FALLBACK_STATUSES = new Set([404, 429, 500, 502, 503, 504]);

export interface ScoredCandidate {
  candidate: CandidateArticle;
  score: number;
  breakdown: ScoreBreakdown;
  quotes: ScoreEvidenceMap;
  cappedDimensions?: DimensionKey[];
  capReasons?: string[];
  decisionTier: ScoreDecisionTier;
  needsManualReview: boolean;
  contentCharCount?: number;
  curatorNote: string;
  excerpt: string;
  satireScene?: string;
  readingMinutes: number;
  passedThreshold: boolean;
  providerUsed: string;
}

export interface LlmConfig {
  provider: 'openai' | 'gemini' | 'anthropic' | 'heuristic';
  apiKey?: string;
  model?: string;
  baseUrl?: string;
}

export interface DownvotedPickSample {
  id?: string;
  title: string;
  sourceName?: string;
  domain?: string;
  url?: string;
  count: number;
}

export const BATCH_SCORE_SIZE = 6;

export const DAILY_MAX_PICKS = 90;
export const PICKS_PER_DOMAIN = 10;
export const NINE_DOMAINS = [
  'art-music',
  'film',
  'finance',
  'tech',
  'science',
  'psychology',
  'consciousness',
  'politics',
  'history',
] as const;

const NINE_DOMAINS_SET = new Set<string>(NINE_DOMAINS);

export function sanitizeDomain(raw: unknown, fallback: string): string {
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (NINE_DOMAINS_SET.has(clean)) return clean;
  }
  return NINE_DOMAINS_SET.has(fallback) ? fallback : 'tech';
}

export function selectTopPicks(
  scored: ScoredCandidate[],
  threshold = STRICT_SCORE_THRESHOLD,
  maxPicks = DAILY_MAX_PICKS
): ScoredCandidate[] {
  return scored
    .filter((item) => item.score > threshold)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxPicks);
}

/**
 * Selects top `perDomainMax` (default 10) high-score articles for each of the
 * 9 domains (total up to 90), strictly requiring score > `threshold` (default > 9.2).
 */
export function selectTopPicksByDomain(
  scored: ScoredCandidate[],
  threshold = STRICT_SCORE_THRESHOLD,
  perDomainMax = PICKS_PER_DOMAIN,
  domains: readonly string[] = NINE_DOMAINS
): ScoredCandidate[] {
  const byDomain = new Map<string, ScoredCandidate[]>();
  for (const d of domains) byDomain.set(d, []);

  for (const item of scored) {
    if (item.score <= threshold) continue;
    const list = byDomain.get(item.candidate.domain);
    if (list) list.push(item);
  }

  const selected: ScoredCandidate[] = [];
  for (const d of domains) {
    const list = (byDomain.get(d) || []).sort((a, b) => b.score - a.score);
    selected.push(...list.slice(0, perDomainMax));
  }

  return selected.sort((a, b) => b.score - a.score);
}

function applyEvidenceAndLengthGuards(
  rawBreakdown: ScoreBreakdown,
  rawQuotes: Partial<ScoreEvidenceMap> | undefined,
  evalWindowText: string,
  fullBodyCharCount: number
): {
  breakdown: ScoreBreakdown;
  quotes: ScoreEvidenceMap;
  score: number;
  cappedDimensions: DimensionKey[];
  capReasons: string[];
} {
  const enforced = enforceDimensionEvidence(rawBreakdown, rawQuotes, evalWindowText);
  const breakdown: ScoreBreakdown = { ...enforced.breakdown };
  const cappedDimensions = [...enforced.cappedDimensions];
  const capReasons = [...enforced.capReasons];

  if (fullBodyCharCount < MIN_FULLTEXT_CHARS) {
    let bodyCapped = false;
    for (const dim of DIMENSION_KEYS) {
      if (breakdown[dim] >= 9.0) {
        breakdown[dim] = MAX_UNVERIFIED_DIMENSION_SCORE;
        if (!cappedDimensions.includes(dim)) cappedDimensions.push(dim);
        bodyCapped = true;
      }
    }
    if (bodyCapped) {
      capReasons.push(
        `正文仅 ${fullBodyCharCount} 字符（不足 ${MIN_FULLTEXT_CHARS} 字符），禁止仅凭摘要打 >=9.0，硬封顶至 ${MAX_UNVERIFIED_DIMENSION_SCORE.toFixed(1)}`
      );
    }
  }

  return {
    breakdown,
    quotes: enforced.quotes,
    score: computeWeightedScore(breakdown),
    cappedDimensions,
    capReasons,
  };
}

/**
 * Deterministic calibrated rubric heuristic (used for offline dry-runs and
 * fast pre-LLM calibration). Strictly separates primary-evidence longform essays
 * from SEO farms, thin notes, and generic listicles.
 */
export function heuristicScoreArticle(article: CandidateArticle): {
  breakdown: ScoreBreakdown;
  quotes: ScoreEvidenceMap;
  cappedDimensions: DimensionKey[];
  capReasons: string[];
  score: number;
  curatorNote: string;
  excerpt: string;
  satireScene: string;
} {
  const rule = evaluateRuleFilter(article);
  const { effectiveWords } = countContentUnits(article.text || '');
  const text = article.text || '';
  const lower = `${article.title} ${text}`.toLowerCase();
  const extractedQuotes = extractDeterministicEvidenceQuotes(text);

  // If rejected by rule filter, score stays firmly below threshold
  if (!rule.pass) {
    const breakdown: ScoreBreakdown = {
      originality: 4.5,
      evidence: 4.0,
      precision: 4.5,
      interdisciplinary: 4.0,
      longevity: 3.5,
    };
    return {
      breakdown,
      quotes: extractedQuotes,
      cappedDimensions: [],
      capReasons: [],
      score: computeWeightedScore(breakdown),
      curatorNote: `规则引擎筛除（${rule.reasons.join(', ')}）。`,
      excerpt: text.slice(0, 180).trim(),
      satireScene: inferHeuristicSatireScene(article),
    };
  }

  // Primary-evidence & scholarly/empirical signals
  const evidenceSignals = (
    lower.match(
      /\b(archive|manuscript|dataset|empirical|experiment|census|ledger|statute|indictment|bibliography|footnote|table \d|fig\.|cohort|longitudinal|correspondence|primary source|benchmark|measurement|latency|metallurgy|clinical trial|regulatory|patent|archaeolog|historiograph)\b/g
    ) || []
  ).length;

  // Original framing / counter-intuitive analytical signals
  const originalitySignals = (
    lower.match(
      /\b(paradox|counterintuitive|hypothesis|mechanism|incentive|structural|taxonomy|ontology|phenomenology|epistem|model|counterfactual|asymmetry|bottleneck|equilibrium|emergence|critique|re-evaluat|thesis)\b/g
    ) || []
  ).length;

  // Cross-disciplinary vocabulary clusters
  const clusters = [
    /\b(history|ancient|medieval|century|archive|empire|chronicle)\b/,
    /\b(economics|market|banking|incentive|capital|tariff|pricing|clearing)\b/,
    /\b(cognitive|psychology|perception|memory|attention|behavior|bias)\b/,
    /\b(consciousness|qualia|philosophy|ethics|agency|epistemic|mind)\b/,
    /\b(cinema|montage|aesthetics|music|harmony|typography|narrative)\b/,
    /\b(engineering|semiconductor|biology|thermodynamic|algorithm|infrastructure)\b/,
    /\b(state|governance|treaty|strategy|institution|sovereignty|policy)\b/,
  ];
  const clusterHits = clusters.filter((re) => re.test(lower)).length;

  // Lexical diversity & sentence craft proxy
  const words = lower.replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 4);
  const sampleWords = words.slice(0, 500);
  const uniqueRatio = sampleWords.length ? new Set(sampleWords).size / sampleWords.length : 0.4;

  // Depth bonus from sustained longform
  const lengthBonus = effectiveWords >= 950 ? 1.0 : effectiveWords >= 550 ? 0.85 : 0.25;

  // Compute article age for realistic timeliness differentiation (old classics drop to 7.2–8.3)
  const pubMs = Date.parse(`${String(article.publishedAt || '').slice(0, 10)}T00:00:00Z`);
  const ageDays = Number.isNaN(pubMs) ? 7 : Math.max(0, (Date.now() - pubMs) / 86_400_000);
  // Prose density proxy for readability differentiation (very dense academic/technical prose scores 7.6–8.6)
  const avgWordLen =
    sampleWords.length > 0
      ? sampleWords.reduce((sum, w) => sum + w.length, 0) / sampleWords.length
      : 5.5;
  const densityPenalty = avgWordLen > 7.4 ? 1.3 : avgWordLen > 6.7 ? 0.75 : avgWordLen > 6.2 ? 0.35 : 0;

  const originality = clampScore(6.9 + Math.min(2.3, originalitySignals * 0.4) + lengthBonus * 0.7);
  const evidence = clampScore(6.8 + Math.min(2.4, evidenceSignals * 0.38) + lengthBonus * 0.8);
  const precision = clampScore(
    7.0 + Math.min(1.8, Math.max(0, (uniqueRatio - 0.42) * 7.0)) + lengthBonus * 0.9
  );
  const interdisciplinary = clampScore(
    6.8 + Math.min(2.4, clusterHits * 0.5) + lengthBonus * 0.45 - densityPenalty
  );
  let longevity: number;
  if (ageDays > 365) {
    longevity = clampScore(7.3 + (evidenceSignals >= 3 ? 0.3 : 0));
  } else if (ageDays > 180) {
    longevity = clampScore(7.7 + (evidenceSignals >= 3 ? 0.3 : 0));
  } else if (ageDays > 30) {
    longevity = clampScore(8.0 + (evidenceSignals >= 3 ? 0.3 : 0));
  } else {
    longevity = clampScore(
      7.1 +
        (clusterHits >= 3 ? 1.15 : 0.4) +
        (evidenceSignals >= 3 ? 1.0 : 0.3) +
        lengthBonus * 0.7
    );
  }

  const rawBreakdown: ScoreBreakdown = {
    originality,
    evidence,
    precision,
    interdisciplinary,
    longevity,
  };

  const guarded = applyEvidenceAndLengthGuards(
    rawBreakdown,
    extractedQuotes,
    text.slice(0, MAX_EVAL_BODY_CHARS_SINGLE),
    text.length
  );

  // Extract a clean short sentence excerpt (copyright-safe <= 220 chars)
  const sentences = text.split(/(?<=[.!?。！？])\s+/).filter((s) => s.length >= 60 && s.length <= 240);
  const excerpt = (sentences[0] || text.slice(0, 200)).slice(0, 220).trim();

  const baseNote = `来自独立站点 ${article.sourceName}（作者：${article.author}）的深度长文，全文约 ${effectiveWords} 词，在论证密度与跨学科结构分析上表现突出，建议点击原文直链完整阅读。`;
  const curatorNote =
    guarded.capReasons.length > 0
      ? `${baseNote} [证据/正文校验降档：${guarded.capReasons[0]}]`.slice(0, 260)
      : baseNote;
  const satireScene = inferHeuristicSatireScene(article);

  return {
    breakdown: guarded.breakdown,
    quotes: guarded.quotes,
    cappedDimensions: guarded.cappedDimensions,
    capReasons: guarded.capReasons,
    score: guarded.score,
    curatorNote,
    excerpt,
    satireScene,
  };
}

const VALID_SATIRE_ACTORS = new Set([
  'philosopher', 'scientist', 'detective', 'robot', 'goose', 'cat',
  'bureaucrat', 'director', 'musician', 'historian', 'banker', 'kid',
]);
const VALID_SATIRE_PROPS = new Set([
  'scales', 'vending', 'labyrinth', 'megaphone', 'telescope', 'hourglass',
  'cage', 'pedestal', 'typewriter', 'blueprint', 'mirror', 'boat',
]);
const VALID_SATIRE_TWISTS = new Set([
  'clouds', 'lightning', 'spotlight', 'orbit', 'stairs', 'curtain', 'rain', 'stars',
]);

export function sanitizeSatireScene(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const parts = raw.trim().toLowerCase().split(/[:/|,\s]+/).filter(Boolean);
  if (parts.length < 3) return undefined;
  const [actor, prop, twist] = parts;
  if (VALID_SATIRE_ACTORS.has(actor) && VALID_SATIRE_PROPS.has(prop) && VALID_SATIRE_TWISTS.has(twist)) {
    return `${actor}:${prop}:${twist}`;
  }
  return undefined;
}

function inferHeuristicSatireScene(article: CandidateArticle): string {
  const text = `${article.title} ${article.text.slice(0, 600)}`.toLowerCase();
  const actor =
    /(ai|llm|robot|code|algorithm|模型|算法)/.test(text) ? 'robot' :
    /(film|cinema|movie|director|电影|纪录片)/.test(text) ? 'director' :
    /(music|song|album|opera|音乐|唱片)/.test(text) ? 'musician' :
    /(bank|money|finance|market|金融|银行)/.test(text) ? 'banker' :
    /(law|court|state|policy|regulation|政治|制度)/.test(text) ? 'bureaucrat' :
    /(history|empire|century|war|历史|帝国)/.test(text) ? 'historian' :
    /(physics|biology|quantum|math|科学|物理|生物)/.test(text) ? 'scientist' :
    /(mind|conscious|self|philosophy|意识|哲学)/.test(text) ? 'philosopher' : 'goose';
  const prop =
    /(law|fair|court|制度|法律)/.test(text) ? 'scales' :
    /(money|price|market|经济|成本)/.test(text) ? 'vending' :
    /(media|tv|news|舆论|传播)/.test(text) ? 'megaphone' :
    /(history|time|century|历史|时间)/.test(text) ? 'hourglass' :
    /(write|book|language|写作|语言)/.test(text) ? 'typewriter' :
    /(tech|machine|design|技术|工程)/.test(text) ? 'blueprint' : 'labyrinth';
  const twist =
    /(mind|conscious|philosophy|意识)/.test(text) ? 'clouds' :
    /(science|space|quantum|科学|量子)/.test(text) ? 'orbit' :
    /(film|stage|art|电影|艺术)/.test(text) ? 'spotlight' : 'stars';
  return `${actor}:${prop}:${twist}`;
}

function formatCalibrationHint(samples?: readonly DownvotedPickSample[]): string {
  if (!samples || samples.length === 0) return '';
  const top = [...samples]
    .filter((s) => s && s.title && Number(s.count) > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
  if (top.length === 0) return '';
  const lines = top.map(
    (s, i) =>
      `  ${i + 1}. "${s.title}" (${s.sourceName || 'unknown'}, domain=${s.domain || 'general'}, downvoted ${s.count}x as NOT worth >9.2)`
  );
  return [
    'Reader feedback calibration (CRITICAL): Readers flagged these previously high-scored pieces as overrated / NOT worth auto-admission (>9.2). Penalize similar fluff, shallow summaries, or generic takes below 8.5:',
    ...lines,
    '',
  ].join('\n');
}

export function getBatchPerArticleCharLimit(articleCount: number): number {
  return Math.max(MIN_FULLTEXT_CHARS, articleCount > 4 ? 2600 : 3800);
}

export function buildRubricPrompt(
  article: CandidateArticle,
  calibrationSamples?: readonly DownvotedPickSample[]
): string {
  const fullText = article.text || '';
  const truncated = fullText.slice(0, MAX_EVAL_BODY_CHARS_SINGLE);
  const calibHint = formatCalibrationHint(calibrationSamples);
  const bodyNotice =
    fullText.length >= MIN_FULLTEXT_CHARS
      ? `Body Length: ${fullText.length} chars (fed: ${truncated.length} chars; >= ${MIN_FULLTEXT_CHARS} full/long body)`
      : `Body Length: ${fullText.length} chars (WARNING: SHORT BODY < ${MIN_FULLTEXT_CHARS} chars — DO NOT INFLATE SCORE >= 9.0)`;

  return [
    'You are the chief editor of 智站-Be wise up (kraftwerk.site), an ultra-selective independent writing and deep-media library.',
    'Grade the following independent blog article strictly on a 1.0–10.0 scale across 5 dimensions.',
    RUBRIC_DIMENSIONS_PROMPT,
    'ADDITIONAL EDITORIAL CONTEXT RULES:',
    '  * Classic / archival pieces (>30 days old): longevity (时效/耐读度) should reflect archival status (typically 7.2–8.3 unless uniquely timeless); they earn >9.2 through extraordinary evidence (9.6–9.9), originality (9.5–9.8), or precision (9.4–9.8).',
    '  * Dense academic / technical / legal / philosophy essays: interdisciplinary (可读性) should sit around 7.6–8.6, winning via evidence (9.6–9.9) and originality (9.5–9.9).',
    '  * Cross-domain general longform magazines (The Point, n+1, Harper\'s, Aeon, etc.) MUST be routed by each article\'s actual subject matter rather than source default.',
    calibHint,
    'Satire illustration tag: include "satireScene" formatted as "actor:prop:twist" choosing the most witty, absurdly fitting combination from:',
    '  actors=[philosopher,scientist,detective,robot,goose,cat,bureaucrat,director,musician,historian,banker,kid]',
    '  props=[scales,vending,labyrinth,megaphone,telescope,hourglass,cage,pedestal,typewriter,blueprint,mirror,boat]',
    '  twists=[clouds,lightning,spotlight,orbit,stairs,curtain,rain,stars]',
    'Copyright rule: NEVER reproduce full text. Each dimension quote must be ONE short verbatim sentence copied directly from Article text below.',
    'Return ONLY a strict JSON object with keys:',
    '{ "domain": "one of the 9 domain IDs", "breakdown": { "originality": { "score": number, "quote": "exact verbatim sentence from article text" }, "evidence": { "score": number, "quote": "exact verbatim sentence from article text" }, "precision": { "score": number, "quote": "exact verbatim sentence from article text" }, "interdisciplinary": { "score": number, "quote": "exact verbatim sentence from article text" }, "longevity": { "score": number, "quote": "exact verbatim sentence from article text" } }, "curatorNote": "100-180字中文策展导读", "excerpt": "single short quote <= 220 chars from the article", "satireScene": "actor:prop:twist" }',
    '',
    `Title: ${article.title}`,
    `Author: ${article.author}`,
    `Source: ${article.sourceName} (${article.url})`,
    `Suggested Domain: ${article.domain}`,
    `Published: ${article.publishedAt}`,
    bodyNotice,
    '',
    'Article text (full body or leading evaluation window):',
    truncated,
  ].join('\n');
}

export function buildBatchRubricPrompt(
  articles: readonly CandidateArticle[],
  calibrationSamples?: readonly DownvotedPickSample[]
): string {
  const calibHint = formatCalibrationHint(calibrationSamples);
  const perArticleLimit = getBatchPerArticleCharLimit(articles.length);
  const serialized = articles
    .map((article, idx) => {
      const fullText = article.text || '';
      const windowText = fullText.slice(0, perArticleLimit);
      const bodyNotice =
        fullText.length >= MIN_FULLTEXT_CHARS
          ? `${fullText.length} chars (fed: ${windowText.length} chars)`
          : `${fullText.length} chars (WARNING: < ${MIN_FULLTEXT_CHARS} chars — DO NOT INFLATE >= 9.0)`;
      return [
        `=== ARTICLE [${idx}] ===`,
        `Title: ${article.title}`,
        `Author: ${article.author}`,
        `Source: ${article.sourceName} (${article.url})`,
        `Suggested Domain: ${article.domain}`,
        `Published: ${article.publishedAt}`,
        `Body Length: ${bodyNotice}`,
        `Text:\n${windowText}`,
      ].join('\n');
    })
    .join('\n\n');

  return [
    'You are the chief editor of 智站-Be wise up (kraftwerk.site), an ultra-selective independent writing and deep-media library.',
    `Evaluate ALL ${articles.length} candidate articles below in a single batch on a 1.0–10.0 scale across 5 dimensions.`,
    RUBRIC_DIMENSIONS_PROMPT,
    'ADDITIONAL EDITORIAL CONTEXT RULES:',
    '  * Classic / archival pieces (>30 days old): longevity (时效/耐读度) typically falls in 7.2–8.3 unless uniquely timeless, earning >9.2 via evidence / originality / precision.',
    '  * Dense academic / technical / legal / philosophy essays: interdisciplinary (可读性) typically falls in 7.6–8.6, winning via evidence / originality.',
    '  * Cross-domain general longform magazines (The Point, n+1, Harper\'s, Aeon, etc.) MUST be routed by each article\'s actual subject matter rather than source default.',
    calibHint,
    'Satire illustration tag: include "satireScene" formatted as "actor:prop:twist" picking the wittiest absurd visual metaphor from:',
    '  actors=[philosopher,scientist,detective,robot,goose,cat,bureaucrat,director,musician,historian,banker,kid]',
    '  props=[scales,vending,labyrinth,megaphone,telescope,hourglass,cage,pedestal,typewriter,blueprint,mirror,boat]',
    '  twists=[clouds,lightning,spotlight,orbit,stairs,curtain,rain,stars]',
    'Copyright rule: NEVER reproduce full text. Every dimension MUST cite ONE verbatim sentence copied directly from that article\'s Text below.',
    'Return ONLY a strict JSON array with one object per article in exact index order:',
    '[ { "index": 0, "domain": "one of the 9 domain IDs", "breakdown": { "originality": { "score": number, "quote": "exact verbatim sentence from article Text" }, "evidence": { "score": number, "quote": "exact verbatim sentence from article Text" }, "precision": { "score": number, "quote": "exact verbatim sentence from article Text" }, "interdisciplinary": { "score": number, "quote": "exact verbatim sentence from article Text" }, "longevity": { "score": number, "quote": "exact verbatim sentence from article Text" } }, "curatorNote": "100-180字中文策展导读", "excerpt": "single short quote <= 220 chars from the article", "satireScene": "actor:prop:twist" } ]',
    '',
    serialized,
  ].join('\n');
}

interface ParsedBatchItem {
  index?: number;
  domain?: string;
  breakdown: ScoreBreakdown;
  quotes: ScoreEvidenceMap;
  curatorNote: string;
  excerpt: string;
  satireScene?: string;
}

export function parseBatchJsonFromLlm(raw: string): ParsedBatchItem[] {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const arrMatch = cleaned.match(/\[[\s\S]*\]/);
    if (!arrMatch) throw new Error('Batch LLM response did not contain JSON array.');
    parsed = JSON.parse(arrMatch[0]);
  }
  const items: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { results?: unknown[] }).results)
      ? (parsed as { results: unknown[] }).results
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown[] }).items)
        ? (parsed as { items: unknown[] }).items
        : [];

  return items
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    .map((item, pos) => {
      const parsedDim = parseDimensionBreakdownInput(
        item.breakdown,
        item.quotes ?? item.evidenceQuotes
      );
      return {
        index: typeof item.index === 'number' ? item.index : pos,
        domain: typeof item.domain === 'string' ? item.domain.trim().toLowerCase() : undefined,
        breakdown: parsedDim.breakdown,
        quotes: parsedDim.quotes,
        curatorNote: String(item.curatorNote || '').slice(0, 260),
        excerpt: String(item.excerpt || '').slice(0, 240),
        satireScene: sanitizeSatireScene(item.satireScene),
      };
    });
}

function parseJsonFromLlm(raw: string): {
  domain?: string;
  breakdown: ScoreBreakdown;
  quotes: ScoreEvidenceMap;
  curatorNote: string;
  excerpt: string;
  satireScene?: string;
} {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('LLM response did not contain JSON.');
  const parsed = JSON.parse(match[0]) as Record<string, unknown>;
  const parsedDim = parseDimensionBreakdownInput(
    parsed.breakdown,
    parsed.quotes ?? parsed.evidenceQuotes
  );
  return {
    domain: typeof parsed.domain === 'string' ? parsed.domain.trim().toLowerCase() : undefined,
    breakdown: parsedDim.breakdown,
    quotes: parsedDim.quotes,
    curatorNote: String(parsed.curatorNote || '').slice(0, 260),
    excerpt: String(parsed.excerpt || '').slice(0, 240),
    satireScene: sanitizeSatireScene(parsed.satireScene),
  };
}

export async function callGeminiGenerateContent(opts: {
  prompt: string;
  apiKey: string;
  model?: string;
  temperature: number;
  maxOutputTokens?: number;
  responseMimeType?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ text: string; modelUsed: string }> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const apiKey = (opts.apiKey || '').trim();
  const primary = (opts.model || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
  const modelsToTry = [primary, ...GEMINI_FALLBACK_MODELS.filter((m) => m !== primary)];
  let lastError: Error | null = null;

  for (let idx = 0; idx < modelsToTry.length; idx += 1) {
    const model = modelsToTry[idx];
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const generationConfig: Record<string, unknown> = {
      temperature: opts.temperature,
      ...(opts.responseMimeType ? { responseMimeType: opts.responseMimeType } : {}),
      ...(opts.maxOutputTokens ? { maxOutputTokens: opts.maxOutputTokens } : {}),
    };
    if (/2\.5-flash/i.test(model)) {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    } else if (/3\.[56]-flash/i.test(model)) {
      generationConfig.thinkingConfig = { thinkingLevel: 'minimal' };
    } else if (/3\.8-flash/i.test(model)) {
      generationConfig.thinkingConfig = { thinkingLevel: 'low' };
    }

    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: opts.prompt }] }],
          generationConfig,
        }),
      });
    } catch (fetchErr) {
      if (lastError) throw lastError;
      throw fetchErr;
    }

    if (res.ok) {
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
      return {
        text: nonThought || parts[0]?.text || '',
        modelUsed: model,
      };
    }

    const errText = (await res.text()).slice(0, 300);
    lastError = new Error(`Gemini API error ${res.status}: ${errText}`);
    // Automatically fall back to next active Gemini Flash model on 404 (retired) or 429/5xx (demand spike/outage)
    if (GEMINI_RETRYABLE_FALLBACK_STATUSES.has(res.status) && idx < modelsToTry.length - 1) {
      continue;
    }
    throw lastError;
  }

  throw lastError ?? new Error('Gemini API error: no available model');
}

async function callLlmPrompt(
  prompt: string,
  config: LlmConfig,
  fetchImpl: typeof fetch = fetch,
  maxTokens = 2400
): Promise<{ text: string; modelUsed: string }> {
  if (config.provider === 'openai') {
    const base = (config.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    const model = config.model || 'gpt-4.1-mini';
    const res = await fetchImpl(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: SCORING_TEMPERATURE,
        messages: [
          { role: 'system', content: 'Return strict JSON only.' },
          { role: 'user', content: prompt },
        ],
      }),
    });
    if (!res.ok) throw new Error(`OpenAI API error ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return { text: data.choices?.[0]?.message?.content || '', modelUsed: model };
  }

  if (config.provider === 'gemini') {
    return callGeminiGenerateContent({
      prompt,
      apiKey: config.apiKey || '',
      model: config.model || DEFAULT_GEMINI_MODEL,
      temperature: SCORING_TEMPERATURE,
      responseMimeType: 'application/json',
      maxOutputTokens: Math.max(maxTokens, 4096),
      fetchImpl,
    });
  }

  if (config.provider === 'anthropic') {
    const model = config.model || 'claude-3-7-sonnet-latest';
    const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': config.apiKey || '',
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        temperature: SCORING_TEMPERATURE,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) throw new Error(`Anthropic API error ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as { content?: Array<{ text?: string }> };
    return { text: data.content?.[0]?.text || '', modelUsed: model };
  }

  return { text: '', modelUsed: config.model || 'default' };
}

export async function scoreArticle(
  article: CandidateArticle,
  config: LlmConfig,
  opts?: {
    calibrationSamples?: readonly DownvotedPickSample[];
    fetchImpl?: typeof fetch;
    threshold?: number;
  }
): Promise<ScoredCandidate> {
  const fullText = article.text || '';
  const { effectiveWords } = countContentUnits(fullText);
  const readingMinutes = Math.max(2, Math.round(effectiveWords / 220));
  const threshold = opts?.threshold ?? STRICT_SCORE_THRESHOLD;

  if (config.provider === 'heuristic' || !config.apiKey) {
    const h = heuristicScoreArticle(article);
    const decisionTier = classifyScoreTier(h.score, threshold, REVIEW_BAND_MIN_SCORE);
    return {
      candidate: article,
      score: h.score,
      breakdown: h.breakdown,
      quotes: h.quotes,
      cappedDimensions: h.cappedDimensions,
      capReasons: h.capReasons,
      decisionTier,
      needsManualReview: decisionTier === 'manual_review',
      contentCharCount: fullText.length,
      curatorNote: h.curatorNote,
      excerpt: h.excerpt,
      satireScene: h.satireScene,
      readingMinutes,
      passedThreshold: decisionTier === 'auto_admit',
      providerUsed: 'heuristic',
    };
  }

  const evalWindowText = fullText.slice(0, MAX_EVAL_BODY_CHARS_SINGLE);
  const prompt = buildRubricPrompt(article, opts?.calibrationSamples);
  const llmOut = await callLlmPrompt(prompt, config, opts?.fetchImpl ?? fetch, 1400);
  const parsed = parseJsonFromLlm(llmOut.text);
  const guarded = applyEvidenceAndLengthGuards(
    parsed.breakdown,
    parsed.quotes,
    evalWindowText,
    fullText.length
  );
  const decisionTier = classifyScoreTier(guarded.score, threshold, REVIEW_BAND_MIN_SCORE);
  const resolvedDomain = sanitizeDomain(parsed.domain, article.domain);
  const curatorNote =
    guarded.capReasons.length > 0
      ? `${parsed.curatorNote} [证据硬校验降档：${guarded.capReasons.join('；')}]`.trim().slice(0, 320)
      : parsed.curatorNote;

  return {
    candidate: { ...article, domain: resolvedDomain },
    score: guarded.score,
    breakdown: guarded.breakdown,
    quotes: guarded.quotes,
    cappedDimensions: guarded.cappedDimensions,
    capReasons: guarded.capReasons,
    decisionTier,
    needsManualReview: decisionTier === 'manual_review',
    contentCharCount: fullText.length,
    curatorNote,
    excerpt: parsed.excerpt,
    satireScene: parsed.satireScene || inferHeuristicSatireScene(article),
    readingMinutes,
    passedThreshold: decisionTier === 'auto_admit',
    providerUsed: `${config.provider}:${llmOut.modelUsed || config.model || 'default'}`,
  };
}

/**
 * Batch scores up to `batchSize` (default 6) candidate articles per single LLM API call,
 * enforcing per-dimension verbatim quote evidence, >=2000-char body windows, and
 * 3-tier decision thresholds (>9.2 auto-admit / 8.5–9.2 /studio review / <8.5 reject).
 */
export async function scoreArticlesBatch(
  articles: readonly CandidateArticle[],
  config: LlmConfig,
  opts?: {
    batchSize?: number;
    calibrationSamples?: readonly DownvotedPickSample[];
    fetchImpl?: typeof fetch;
    threshold?: number;
  }
): Promise<{ scored: ScoredCandidate[]; apiCalls: number; errors: string[] }> {
  if (articles.length === 0) return { scored: [], apiCalls: 0, errors: [] };
  const threshold = opts?.threshold ?? STRICT_SCORE_THRESHOLD;

  if (config.provider === 'heuristic' || !config.apiKey?.trim()) {
    const scored = articles.map((article) => {
      const fullText = article.text || '';
      const { effectiveWords } = countContentUnits(fullText);
      const readingMinutes = Math.max(2, Math.round(effectiveWords / 220));
      const h = heuristicScoreArticle(article);
      const decisionTier = classifyScoreTier(h.score, threshold, REVIEW_BAND_MIN_SCORE);
      return {
        candidate: article,
        score: h.score,
        breakdown: h.breakdown,
        quotes: h.quotes,
        cappedDimensions: h.cappedDimensions,
        capReasons: h.capReasons,
        decisionTier,
        needsManualReview: decisionTier === 'manual_review',
        contentCharCount: fullText.length,
        curatorNote: h.curatorNote,
        excerpt: h.excerpt,
        satireScene: h.satireScene,
        readingMinutes,
        passedThreshold: decisionTier === 'auto_admit',
        providerUsed: 'heuristic',
      };
    });
    return { scored, apiCalls: 0, errors: [] };
  }

  const batchSize = Math.max(1, Math.min(BATCH_SCORE_SIZE, opts?.batchSize ?? BATCH_SCORE_SIZE));
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const scored: ScoredCandidate[] = [];
  const errors: string[] = [];
  let apiCalls = 0;

  for (let offset = 0; offset < articles.length; offset += batchSize) {
    const chunk = articles.slice(offset, offset + batchSize);
    const perArticleLimit = getBatchPerArticleCharLimit(chunk.length);
    const prompt = buildBatchRubricPrompt(chunk, opts?.calibrationSamples);
    apiCalls += 1;
    try {
      const llmOut = await callLlmPrompt(prompt, config, fetchImpl, 6144);
      const parsedItems = parseBatchJsonFromLlm(llmOut.text);
      const byIndex = new Map<number, ParsedBatchItem>();
      parsedItems.forEach((item, pos) => {
        const idx = typeof item.index === 'number' && item.index >= 0 && item.index < chunk.length ? item.index : pos;
        if (!byIndex.has(idx)) byIndex.set(idx, item);
      });

      for (let i = 0; i < chunk.length; i += 1) {
        const article = chunk[i];
        const parsed = byIndex.get(i);
        if (!parsed) continue;
        const fullText = article.text || '';
        const evalWindowText = fullText.slice(0, perArticleLimit);
        const { effectiveWords } = countContentUnits(fullText);
        const readingMinutes = Math.max(2, Math.round(effectiveWords / 220));
        const guarded = applyEvidenceAndLengthGuards(
          parsed.breakdown,
          parsed.quotes,
          evalWindowText,
          fullText.length
        );
        const decisionTier = classifyScoreTier(guarded.score, threshold, REVIEW_BAND_MIN_SCORE);
        const resolvedDomain = sanitizeDomain(parsed.domain, article.domain);
        const curatorNote =
          guarded.capReasons.length > 0
            ? `${parsed.curatorNote} [证据硬校验降档：${guarded.capReasons.join('；')}]`.trim().slice(0, 320)
            : parsed.curatorNote;

        scored.push({
          candidate: { ...article, domain: resolvedDomain },
          score: guarded.score,
          breakdown: guarded.breakdown,
          quotes: guarded.quotes,
          cappedDimensions: guarded.cappedDimensions,
          capReasons: guarded.capReasons,
          decisionTier,
          needsManualReview: decisionTier === 'manual_review',
          contentCharCount: fullText.length,
          curatorNote,
          excerpt: parsed.excerpt,
          satireScene: parsed.satireScene || inferHeuristicSatireScene(article),
          readingMinutes,
          passedThreshold: decisionTier === 'auto_admit',
          providerUsed: `${config.provider}:${llmOut.modelUsed || config.model || 'default'}:batch`,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`batch[${offset}]: ${msg.slice(0, 240)}`);
    }
  }

  return { scored, apiCalls, errors };
}
