import type { ScoreBreakdown } from './picks';

export interface ScoreBarItem {
  key: keyof ScoreBreakdown;
  label: string;
  shortLabel: string;
  value: number;
  pct: number;
  tier: 'is-peak' | 'is-mid' | 'is-soft';
}

export interface ScoreProfileTag {
  text: string;
  tone: 'is-masterpiece' | 'is-hardcore' | 'is-archival' | 'is-contrast' | 'is-peak';
}

/**
 * Editorial 8.0–10.0 visual scale (Stitch B2/B3 spec):
 * width% = Math.max(0, Math.min(100, ((score - 8) / 2) * 100))
 * Examples: 9.7 -> 85%, 9.6 -> 80%, 9.5 -> 75%, 9.1 -> 55%, 8.7 -> 35%.
 */
export function scaleDimPercent(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(100, Math.round(((val - 8) / 2) * 100)));
}

export function getDimTier(val: number): 'is-peak' | 'is-mid' | 'is-soft' {
  if (val >= 9.5) return 'is-peak';
  if (val < 8.5) return 'is-soft';
  return 'is-mid';
}

export function buildScoreBars(breakdown: ScoreBreakdown | undefined, fallbackScore: number): ScoreBarItem[] {
  const b = breakdown || {
    originality: fallbackScore,
    evidence: fallbackScore,
    precision: fallbackScore,
    interdisciplinary: fallbackScore,
    longevity: fallbackScore,
  };
  const specs: Array<{ key: keyof ScoreBreakdown; label: string; shortLabel: string }> = [
    { key: 'originality', label: '原创', shortLabel: '原创' },
    { key: 'evidence', label: '证据', shortLabel: '证据' },
    { key: 'precision', label: '精确', shortLabel: '精确' },
    { key: 'interdisciplinary', label: '跨界', shortLabel: '跨界' },
    { key: 'longevity', label: '耐久', shortLabel: '耐久' },
  ];
  return specs.map((s) => {
    const val = Number(b[s.key] ?? fallbackScore);
    return {
      key: s.key,
      label: s.label,
      shortLabel: s.shortLabel,
      value: val,
      pct: scaleDimPercent(val),
      tier: getDimTier(val),
    };
  });
}

export function rankScoreBarsDesc(bars: readonly ScoreBarItem[]): ScoreBarItem[] {
  return [...bars].sort((a, b) => b.value - a.value);
}

/**
 * Compact 1-second editorial fingerprint badge explaining why a 9.66 differs from a 9.25.
 * Strength tags strictly sort all 5 true dimensions descending and pair the true top two dimensions.
 */
export function buildScoreProfileTag(
  breakdown: ScoreBreakdown | undefined,
  score: number,
  isClassic: boolean
): ScoreProfileTag {
  const bars = buildScoreBars(breakdown, score);
  const rankedDesc = rankScoreBarsDesc(bars);
  const strongest = rankedDesc[0];
  const secondStrongest = rankedDesc[1] ?? strongest;
  let weakest = bars[0];
  let longevityBar = bars[0];
  let highCount = 0;

  for (const bar of bars) {
    if (bar.value < weakest.value) weakest = bar;
    if (bar.key === 'longevity') longevityBar = bar;
    if (bar.value >= 9.3) highCount += 1;
  }

  if (score >= 9.5 && highCount >= 4) {
    return {
      text: `全维神作 · ${strongest.shortLabel} ${strongest.value.toFixed(1)}`,
      tone: 'is-masterpiece',
    };
  }
  if (weakest.key === 'interdisciplinary' && weakest.value < 8.5) {
    return {
      text: `偏硬核 · ${weakest.shortLabel} ${weakest.value.toFixed(1)}`,
      tone: 'is-hardcore',
    };
  }
  if ((isClassic && longevityBar.value < 8.5) || (weakest.key === 'longevity' && weakest.value < 8.5)) {
    return {
      text: `经典长青 · ${longevityBar.shortLabel} ${longevityBar.value.toFixed(1)}`,
      tone: 'is-archival',
    };
  }
  return {
    text: `强项：${strongest.shortLabel} ${strongest.value.toFixed(1)} · ${secondStrongest.shortLabel} ${secondStrongest.value.toFixed(1)}`,
    tone: weakest.value < 8.8 ? 'is-contrast' : 'is-peak',
  };
}

const SUMMARY_OPEN_TO_CLOSE: Record<string, string> = {
  '（': '）',
  '(': ')',
  '《': '》',
  '「': '」',
  '『': '』',
  '“': '”',
};
const SUMMARY_CLOSERS = new Set(Object.values(SUMMARY_OPEN_TO_CLOSE));
const SUMMARY_ZH_SENTENCE_END = new Set(['。', '！', '？']);
const SUMMARY_CLAUSE_BREAK = new Set(['；', '：', '，', '、', '—', ';', ':', ',']);

/**
 * Formats card summaries cleanly without mid-sentence, mid-word, or unclosed-bracket clipping:
 *  1. Fits within maxChars -> returned intact.
 *  2. Prefers cutting right after the last complete sentence terminator (。/！/？/.) outside brackets.
 *  3. If a single sentence exceeds maxChars, cuts before any unclosed bracket at a clause/word
 *     boundary and terminates with "…".
 */
export function formatCardSummary(raw: string | undefined, maxChars = 110): string {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text || text.length <= maxChars) return text;

  const stack: Array<{ closer: string; pos: number }> = [];
  let lastSentenceEnd = -1;
  let lastClauseEnd = -1;
  const limit = Math.min(text.length, maxChars);

  for (let i = 0; i < limit; i += 1) {
    const ch = text[i];
    if (SUMMARY_OPEN_TO_CLOSE[ch]) {
      stack.push({ closer: SUMMARY_OPEN_TO_CLOSE[ch], pos: i });
      continue;
    }
    if (SUMMARY_CLOSERS.has(ch) && stack.length > 0 && stack[stack.length - 1].closer === ch) {
      stack.pop();
      continue;
    }
    if (stack.length > 0) continue;

    if (SUMMARY_ZH_SENTENCE_END.has(ch)) {
      lastSentenceEnd = i + 1;
    } else if (
      (ch === '.' || ch === '!' || ch === '?') &&
      (i + 1 === text.length || /\s/.test(text[i + 1])) &&
      !(ch === '.' && i > 0 && /\d/.test(text[i - 1]) && i + 1 < text.length && /\d/.test(text[i + 1]))
    ) {
      lastSentenceEnd = i + 1;
    } else if (SUMMARY_CLAUSE_BREAK.has(ch)) {
      lastClauseEnd = i;
    }
  }

  if (lastSentenceEnd >= 28) {
    return text.slice(0, lastSentenceEnd).trim();
  }

  const bracketSafeLimit = stack.length > 0 ? Math.min(maxChars - 1, stack[0].pos) : maxChars - 1;
  if (lastClauseEnd >= 24 && lastClauseEnd <= bracketSafeLimit) {
    const clause = text.slice(0, lastClauseEnd).replace(/[\s，、；：,:;—-]+$/, '').trim();
    if (clause) return `${clause}…`;
  }

  let cut = Math.max(20, bracketSafeLimit);
  while (cut > 20 && /[A-Za-z0-9]/.test(text[cut - 1]) && /[A-Za-z0-9]/.test(text[cut] || '')) {
    cut -= 1;
  }
  const clipped = text.slice(0, cut).replace(/[\s，、；：,:;—\-（(《「『“]+$/, '').trim();
  return clipped ? `${clipped}…` : `${text.slice(0, maxChars - 1).trim()}…`;
}

/**
 * A3: Word-boundary safe title formatter for archive & feed cards.
 * Never splits an English/Latin word in half (e.g. "lies on the other s").
 * Titles within maxChars are returned 100% intact; longer titles cut strictly
 * at the last word/space/dash boundary before maxChars and append "…".
 */
export function formatCardTitle(raw: string | undefined, maxChars = 108): string {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text || text.length <= maxChars) return text;

  let cut = maxChars;
  // Back off if cut lands inside an ASCII/Latin word or number
  while (cut > 24 && /[A-Za-z0-9'’-]/.test(text[cut - 1]) && /[A-Za-z0-9'’]/.test(text[cut] || '')) {
    cut -= 1;
  }
  // If we backed into a word char preceded by a word char, step back to whitespace or em-dash
  if (cut > 24 && /[A-Za-z0-9]/.test(text[cut - 1]) && /[A-Za-z0-9]/.test(text[cut] || '')) {
    const lastSpace = text.lastIndexOf(' ', maxChars);
    if (lastSpace >= 24) cut = lastSpace;
  }
  const clipped = text.slice(0, cut).replace(/[\s,;:—–\-（(《「『“]+$/, '').trim();
  return clipped ? `${clipped}…` : `${text.slice(0, maxChars).trim()}…`;
}

/**
 * Cleans scraper-truncated source quotes/excerpts (e.g. ending mid-word like "in particular f"
 * or "the dili") on a word boundary so detail pages never display broken half-words.
 */
export function cleanVerbatimQuote(raw: string | undefined): string {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  if (/[.!?。！？…"”’')\]）]$/.test(text)) return text;
  // Check if the trailing token looks like a mid-word cut (e.g. scraper hit a 240/320 char cap)
  if (text.length >= 160 && /\s+[A-Za-z]{1,6}$/.test(text)) {
    const idx = text.lastIndexOf(' ');
    if (idx > 60) {
      const trimmed = text.slice(0, idx).replace(/[,;:\s—–\-]+$/, '').trim();
      if (trimmed) return `${trimmed}…`;
    }
  }
  return text;
}
