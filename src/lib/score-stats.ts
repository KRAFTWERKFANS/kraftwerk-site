import type { CuratedPick } from './picks';

export interface ScoreRangeStats {
  count: number;
  scoreMin: number;
  scoreMax: number;
  dimMin: number;
  dimMax: number;
  scoreRangeText: string;
  dimRangeText: string;
}

const DIM_KEYS = [
  'originality',
  'evidence',
  'precision',
  'interdisciplinary',
  'longevity',
] as const;

export function computePickScoreStats(
  picks: ReadonlyArray<Pick<CuratedPick, 'score' | 'breakdown'>>
): ScoreRangeStats {
  if (!picks || picks.length === 0) {
    return {
      count: 0,
      scoreMin: 0,
      scoreMax: 0,
      dimMin: 0,
      dimMax: 0,
      scoreRangeText: '—',
      dimRangeText: '—',
    };
  }

  let scoreMin = Infinity;
  let scoreMax = -Infinity;
  let dimMin = Infinity;
  let dimMax = -Infinity;

  for (const p of picks) {
    const sc = Number(p.score);
    if (Number.isFinite(sc)) {
      if (sc < scoreMin) scoreMin = sc;
      if (sc > scoreMax) scoreMax = sc;
    }
    const b = p.breakdown;
    for (const k of DIM_KEYS) {
      const v = Number(b?.[k] ?? sc);
      if (Number.isFinite(v)) {
        if (v < dimMin) dimMin = v;
        if (v > dimMax) dimMax = v;
      }
    }
  }

  if (!Number.isFinite(scoreMin)) scoreMin = 0;
  if (!Number.isFinite(scoreMax)) scoreMax = 0;
  if (!Number.isFinite(dimMin)) dimMin = scoreMin;
  if (!Number.isFinite(dimMax)) dimMax = scoreMax;

  return {
    count: picks.length,
    scoreMin,
    scoreMax,
    dimMin,
    dimMax,
    scoreRangeText: `${scoreMin.toFixed(2)}–${scoreMax.toFixed(2)}`,
    dimRangeText: `${dimMin.toFixed(1)}–${dimMax.toFixed(1)}`,
  };
}

export function buildScoreTooltip(opts: {
  scopeLabel?: string;
  scopeDimRange?: string;
  libraryDimRange: string;
}): string {
  const { scopeLabel, scopeDimRange, libraryDimRange } = opts;
  if (scopeLabel && scopeDimRange && scopeLabel !== '全库') {
    return `总分/10 · ${scopeLabel}单维 ${scopeDimRange} · 全库 ${libraryDimRange}`;
  }
  return `总分/10 · 全库单维 ${libraryDimRange}`;
}
