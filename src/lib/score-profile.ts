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
 * Editorial 6.5–10.0 visual scale so 7.6 vs 8.5 vs 9.2 vs 9.8 read with instant clarity.
 */
export function scaleDimPercent(val: number): number {
  return Math.max(8, Math.min(100, Math.round(((val - 6.5) / 3.5) * 100)));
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
    { key: 'evidence', label: '深度', shortLabel: '深度' },
    { key: 'originality', label: '原创', shortLabel: '原创' },
    { key: 'longevity', label: '时效', shortLabel: '时效' },
    { key: 'precision', label: '写作', shortLabel: '写作' },
    { key: 'interdisciplinary', label: '可读性', shortLabel: '可读' },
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
 * Strength tags strictly sort all 5 dimensions descending and pair the true top two dimensions.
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
      text: `偏硬核 · 可读 ${weakest.value.toFixed(1)}`,
      tone: 'is-hardcore',
    };
  }
  if ((isClassic && longevityBar.value < 8.5) || (weakest.key === 'longevity' && weakest.value < 8.5)) {
    return {
      text: `经典长青 · 时效 ${longevityBar.value.toFixed(1)}`,
      tone: 'is-archival',
    };
  }
  return {
    text: `强项：${strongest.shortLabel} ${strongest.value.toFixed(1)} · ${secondStrongest.shortLabel} ${secondStrongest.value.toFixed(1)}`,
    tone: weakest.value < 8.8 ? 'is-contrast' : 'is-peak',
  };
}
