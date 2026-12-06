/**
 * scorer.ts — 5-dimension weighted rubric scorer (>9.0 strict threshold, max 5/day).
 * Supports OpenAI-compatible, Gemini, and Anthropic APIs plus a deterministic
 * heuristic fallback for dry-runs and offline calibration testing.
 */

import type { CandidateArticle } from './filters.ts';
import { countContentUnits, evaluateRuleFilter } from './filters.ts';

export interface ScoreBreakdown {
  originality: number;
  evidence: number;
  precision: number;
  interdisciplinary: number;
  longevity: number;
}

export interface ScoredCandidate {
  candidate: CandidateArticle;
  score: number;
  breakdown: ScoreBreakdown;
  curatorNote: string;
  excerpt: string;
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

export const STRICT_SCORE_THRESHOLD = 9.0;
export const DAILY_MAX_PICKS = 80;
export const PICKS_PER_DOMAIN = 10;
export const EIGHT_DOMAINS = [
  'art-music',
  'film',
  'finance',
  'emerging',
  'psychology',
  'consciousness',
  'politics',
  'history',
] as const;

export function computeWeightedScore(b: ScoreBreakdown): number {
  const raw =
    b.originality * 0.25 +
    b.evidence * 0.25 +
    b.precision * 0.2 +
    b.interdisciplinary * 0.15 +
    b.longevity * 0.15;
  return Math.round(raw * 100) / 100;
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
 * 8 domains (total up to 80), strictly preferring articles above `threshold` (> 9.0).
 */
export function selectTopPicksByDomain(
  scored: ScoredCandidate[],
  threshold = STRICT_SCORE_THRESHOLD,
  perDomainMax = PICKS_PER_DOMAIN,
  domains: readonly string[] = EIGHT_DOMAINS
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

function clampScore(v: number): number {
  return Math.round(Math.max(1, Math.min(10, v)) * 10) / 10;
}

/**
 * Deterministic calibrated rubric heuristic (used for offline dry-runs and
 * fast pre-LLM calibration). Strictly separates primary-evidence longform essays
 * from SEO farms, thin notes, and generic listicles.
 */
export function heuristicScoreArticle(article: CandidateArticle): {
  breakdown: ScoreBreakdown;
  score: number;
  curatorNote: string;
  excerpt: string;
} {
  const rule = evaluateRuleFilter(article);
  const { effectiveWords } = countContentUnits(article.text || '');
  const text = article.text || '';
  const lower = `${article.title} ${text}`.toLowerCase();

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
      score: computeWeightedScore(breakdown),
      curatorNote: `规则引擎筛除（${rule.reasons.join(', ')}）。`,
      excerpt: text.slice(0, 180).trim(),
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

  const originality = clampScore(6.8 + Math.min(2.3, originalitySignals * 0.4) + lengthBonus * 0.7);
  const evidence = clampScore(6.7 + Math.min(2.4, evidenceSignals * 0.38) + lengthBonus * 0.8);
  const precision = clampScore(
    6.9 + Math.min(1.8, Math.max(0, (uniqueRatio - 0.42) * 7.0)) + lengthBonus * 0.9
  );
  const interdisciplinary = clampScore(6.5 + Math.min(2.7, clusterHits * 0.58) + lengthBonus * 0.45);
  const longevity = clampScore(
    6.8 +
      (clusterHits >= 3 ? 1.15 : 0.4) +
      (evidenceSignals >= 3 ? 1.0 : 0.3) +
      lengthBonus * 0.7
  );

  const breakdown: ScoreBreakdown = {
    originality,
    evidence,
    precision,
    interdisciplinary,
    longevity,
  };
  const score = computeWeightedScore(breakdown);

  // Extract a clean short sentence excerpt (copyright-safe <= 220 chars)
  const sentences = text.split(/(?<=[.!?。！？])\s+/).filter((s) => s.length >= 60 && s.length <= 240);
  const excerpt = (sentences[0] || text.slice(0, 200)).slice(0, 220).trim();

  const curatorNote = `来自独立站点 ${article.sourceName}（作者：${article.author}）的深度长文，全文约 ${effectiveWords} 词，在论证密度与跨学科结构分析上表现突出，建议点击原文直链完整阅读。`;

  return { breakdown, score, curatorNote, excerpt };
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
      `  ${i + 1}. "${s.title}" (${s.sourceName || 'unknown'}, domain=${s.domain || 'general'}, downvoted ${s.count}x as NOT worth >9.0)`
  );
  return [
    'Reader feedback calibration (CRITICAL): Readers flagged these previously high-scored pieces as overrated / NOT worth >9.0. Penalize similar fluff, shallow summaries, or generic takes below 8.5:',
    ...lines,
    '',
  ].join('\n');
}

function buildRubricPrompt(
  article: CandidateArticle,
  calibrationSamples?: readonly DownvotedPickSample[]
): string {
  const truncated = article.text.slice(0, 9000);
  const calibHint = formatCalibrationHint(calibrationSamples);
  return [
    'You are the chief editor of 智站-Be wise up (kraftwerk.site), an ultra-selective independent writing and deep-media library.',
    'Grade the following independent blog article strictly on a 1.0–10.0 scale across 5 dimensions.',
    'Calibration rule: 7.0 = decent blog post; 8.5 = very good; >9.0 is reserved ONLY for rare, enduring, primary-evidence masterworks (top 2% of independent writing). Do NOT inflate scores.',
    'Dimensions and weights:',
    '- originality (25%): non-obvious thesis, original mental model, zero news-rewrite.',
    '- evidence (25%): primary sources, data, archives, experiments, or deep domain mechanics.',
    '- precision (20%): lucid, restrained prose with zero SEO filler or generic AI phrasing.',
    '- interdisciplinary (15%): meaningful structural synthesis across disciplines.',
    '- longevity (15%): remains valuable 5+ years from now.',
    calibHint,
    'Copyright rule: NEVER reproduce full text. Return ONLY a strict JSON object with keys:',
    '{ "breakdown": { "originality": number, "evidence": number, "precision": number, "interdisciplinary": number, "longevity": number }, "curatorNote": "100-180字中文策展导读", "excerpt": "single short quote <= 220 chars from the article" }',
    '',
    `Title: ${article.title}`,
    `Author: ${article.author}`,
    `Source: ${article.sourceName} (${article.url})`,
    `Domain: ${article.domain}`,
    `Published: ${article.publishedAt}`,
    '',
    'Article text (truncated for evaluation):',
    truncated,
  ].join('\n');
}

export function buildBatchRubricPrompt(
  articles: readonly CandidateArticle[],
  calibrationSamples?: readonly DownvotedPickSample[]
): string {
  const calibHint = formatCalibrationHint(calibrationSamples);
  const perArticleLimit = articles.length > 4 ? 2600 : 3800;
  const serialized = articles
    .map((article, idx) =>
      [
        `=== ARTICLE [${idx}] ===`,
        `Title: ${article.title}`,
        `Author: ${article.author}`,
        `Source: ${article.sourceName} (${article.url})`,
        `Domain: ${article.domain}`,
        `Published: ${article.publishedAt}`,
        `Text:\n${(article.text || '').slice(0, perArticleLimit)}`,
      ].join('\n')
    )
    .join('\n\n');

  return [
    'You are the chief editor of 智站-Be wise up (kraftwerk.site), an ultra-selective independent writing and deep-media library.',
    `Evaluate ALL ${articles.length} candidate articles below in a single batch on a 1.0–10.0 scale across 5 dimensions.`,
    'Calibration rule: 7.0 = decent post; 8.5 = very good; >9.0 is reserved ONLY for rare, enduring, primary-evidence masterworks (top 2%). Do NOT inflate scores.',
    'Dimensions and weights:',
    '- originality (25%): non-obvious thesis, original mental model, zero news-rewrite.',
    '- evidence (25%): primary sources, data, archives, experiments, or deep domain mechanics.',
    '- precision (20%): lucid, restrained prose with zero SEO filler or generic AI phrasing.',
    '- interdisciplinary (15%): meaningful structural synthesis across disciplines.',
    '- longevity (15%): remains valuable 5+ years from now.',
    calibHint,
    'Copyright rule: NEVER reproduce full text. Return ONLY a strict JSON array with one object per article in exact index order:',
    '[ { "index": 0, "breakdown": { "originality": number, "evidence": number, "precision": number, "interdisciplinary": number, "longevity": number }, "curatorNote": "100-180字中文策展导读", "excerpt": "single short quote <= 220 chars from the article" } ]',
    '',
    serialized,
  ].join('\n');
}

interface ParsedBatchItem {
  index?: number;
  breakdown: ScoreBreakdown;
  curatorNote: string;
  excerpt: string;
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
      const b = (item.breakdown as Record<string, unknown>) || {};
      return {
        index: typeof item.index === 'number' ? item.index : pos,
        breakdown: {
          originality: clampScore(Number(b.originality || 5)),
          evidence: clampScore(Number(b.evidence || 5)),
          precision: clampScore(Number(b.precision || 5)),
          interdisciplinary: clampScore(Number(b.interdisciplinary || 5)),
          longevity: clampScore(Number(b.longevity || 5)),
        },
        curatorNote: String(item.curatorNote || '').slice(0, 260),
        excerpt: String(item.excerpt || '').slice(0, 240),
      };
    });
}

function parseJsonFromLlm(raw: string): {
  breakdown: ScoreBreakdown;
  curatorNote: string;
  excerpt: string;
} {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('LLM response did not contain JSON.');
  const parsed = JSON.parse(match[0]);
  const b = parsed.breakdown || {};
  const breakdown: ScoreBreakdown = {
    originality: clampScore(Number(b.originality || 5)),
    evidence: clampScore(Number(b.evidence || 5)),
    precision: clampScore(Number(b.precision || 5)),
    interdisciplinary: clampScore(Number(b.interdisciplinary || 5)),
    longevity: clampScore(Number(b.longevity || 5)),
  };
  return {
    breakdown,
    curatorNote: String(parsed.curatorNote || '').slice(0, 260),
    excerpt: String(parsed.excerpt || '').slice(0, 240),
  };
}

async function callLlmPrompt(
  prompt: string,
  config: LlmConfig,
  fetchImpl: typeof fetch = fetch,
  maxTokens = 2400
): Promise<string> {
  if (config.provider === 'openai') {
    const base = (config.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    const res = await fetchImpl(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.model || 'gpt-4.1-mini',
        temperature: 0.1,
        messages: [
          { role: 'system', content: 'Return strict JSON only.' },
          { role: 'user', content: prompt },
        ],
      }),
    });
    if (!res.ok) throw new Error(`OpenAI API error ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return data.choices?.[0]?.message?.content || '';
  }

  if (config.provider === 'gemini') {
    const model = config.model || 'gemini-2.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.apiKey || '')}`;
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      }),
    });
    if (!res.ok) throw new Error(`Gemini API error ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }

  if (config.provider === 'anthropic') {
    const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': config.apiKey || '',
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.model || 'claude-3-7-sonnet-latest',
        max_tokens: maxTokens,
        temperature: 0.1,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) throw new Error(`Anthropic API error ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as { content?: Array<{ text?: string }> };
    return data.content?.[0]?.text || '';
  }

  return '';
}

export async function scoreArticle(
  article: CandidateArticle,
  config: LlmConfig,
  opts?: { calibrationSamples?: readonly DownvotedPickSample[]; fetchImpl?: typeof fetch }
): Promise<ScoredCandidate> {
  const { effectiveWords } = countContentUnits(article.text || '');
  const readingMinutes = Math.max(2, Math.round(effectiveWords / 220));

  if (config.provider === 'heuristic' || !config.apiKey) {
    const h = heuristicScoreArticle(article);
    return {
      candidate: article,
      score: h.score,
      breakdown: h.breakdown,
      curatorNote: h.curatorNote,
      excerpt: h.excerpt,
      readingMinutes,
      passedThreshold: h.score > STRICT_SCORE_THRESHOLD,
      providerUsed: 'heuristic',
    };
  }

  const prompt = buildRubricPrompt(article, opts?.calibrationSamples);
  const rawText = await callLlmPrompt(prompt, config, opts?.fetchImpl ?? fetch, 700);
  const parsed = parseJsonFromLlm(rawText);
  const score = computeWeightedScore(parsed.breakdown);

  return {
    candidate: article,
    score,
    breakdown: parsed.breakdown,
    curatorNote: parsed.curatorNote,
    excerpt: parsed.excerpt,
    readingMinutes,
    passedThreshold: score > STRICT_SCORE_THRESHOLD,
    providerUsed: `${config.provider}:${config.model || 'default'}`,
  };
}

/**
 * Batch scores up to `batchSize` (default 6) candidate articles per single LLM API call,
 * slashing Worker subrequests from 12 down to 1-2 while injecting reader downvote calibration.
 */
export async function scoreArticlesBatch(
  articles: readonly CandidateArticle[],
  config: LlmConfig,
  opts?: {
    batchSize?: number;
    calibrationSamples?: readonly DownvotedPickSample[];
    fetchImpl?: typeof fetch;
  }
): Promise<{ scored: ScoredCandidate[]; apiCalls: number }> {
  if (articles.length === 0) return { scored: [], apiCalls: 0 };

  if (config.provider === 'heuristic' || !config.apiKey) {
    const scored = articles.map((article) => {
      const { effectiveWords } = countContentUnits(article.text || '');
      const readingMinutes = Math.max(2, Math.round(effectiveWords / 220));
      const h = heuristicScoreArticle(article);
      return {
        candidate: article,
        score: h.score,
        breakdown: h.breakdown,
        curatorNote: h.curatorNote,
        excerpt: h.excerpt,
        readingMinutes,
        passedThreshold: h.score > STRICT_SCORE_THRESHOLD,
        providerUsed: 'heuristic',
      };
    });
    return { scored, apiCalls: 0 };
  }

  const batchSize = Math.max(1, Math.min(BATCH_SCORE_SIZE, opts?.batchSize ?? BATCH_SCORE_SIZE));
  const fetchImpl = opts?.fetchImpl ?? fetch;
  const scored: ScoredCandidate[] = [];
  let apiCalls = 0;

  for (let offset = 0; offset < articles.length; offset += batchSize) {
    const chunk = articles.slice(offset, offset + batchSize);
    const prompt = buildBatchRubricPrompt(chunk, opts?.calibrationSamples);
    apiCalls += 1;
    try {
      const rawText = await callLlmPrompt(prompt, config, fetchImpl, 2600);
      const parsedItems = parseBatchJsonFromLlm(rawText);
      const byIndex = new Map<number, ParsedBatchItem>();
      parsedItems.forEach((item, pos) => {
        const idx = typeof item.index === 'number' && item.index >= 0 && item.index < chunk.length ? item.index : pos;
        if (!byIndex.has(idx)) byIndex.set(idx, item);
      });

      for (let i = 0; i < chunk.length; i += 1) {
        const article = chunk[i];
        const parsed = byIndex.get(i);
        if (!parsed) continue;
        const { effectiveWords } = countContentUnits(article.text || '');
        const readingMinutes = Math.max(2, Math.round(effectiveWords / 220));
        const score = computeWeightedScore(parsed.breakdown);
        scored.push({
          candidate: article,
          score,
          breakdown: parsed.breakdown,
          curatorNote: parsed.curatorNote,
          excerpt: parsed.excerpt,
          readingMinutes,
          passedThreshold: score > STRICT_SCORE_THRESHOLD,
          providerUsed: `${config.provider}:${config.model || 'default'}:batch`,
        });
      }
    } catch {
      // Skip transient batch error without bursting subrequests
    }
  }

  return { scored, apiCalls };
}
