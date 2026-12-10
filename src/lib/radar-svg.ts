/**
 * Pure 8.0–10.0 Scale 5-Dimension Pentagon Radar SVG Geometry (Stitch B3 spec).
 *
 * Geometry matches Stitch `03.html`:
 *  - ViewBox: 0 0 280 256, Center: (140, 128), Max Radius R = 80
 *  - 4 concentric pentagon grid rings at 8.5 (25%), 9.0 (50%), 9.5 (75%), 10.0 (100%)
 *  - 5 axes starting at top (-90 deg) stepping clockwise by 72 deg
 *  - Data vertex radius: r = R * clamp((score - 8.0) / 2.0, 0, 1)
 */

import type { ScoreBarItem } from './score-profile';

export interface RadarPoint {
  x: number;
  y: number;
}

export interface RadarAxisVertex {
  key: string;
  label: string;
  value: number;
  ratio: number;
  pct: number;
  spokeEnd: RadarPoint;
  dataPoint: RadarPoint;
  labelPos: RadarPoint;
  textAnchor: 'start' | 'middle' | 'end';
}

export interface RadarGeometry {
  cx: number;
  cy: number;
  radius: number;
  rings: Array<{ level: number; ratio: number; points: string }>;
  axes: RadarAxisVertex[];
  dataPolygonPoints: string;
  ariaLabel: string;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function scaleRadarRatio(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.max(0, Math.min(1, (score - 8.0) / 2.0));
}

export function buildRadarGeometry(
  bars: readonly ScoreBarItem[],
  options: { cx?: number; cy?: number; radius?: number } = {}
): RadarGeometry {
  const cx = options.cx ?? 140;
  const cy = options.cy ?? 128;
  const radius = options.radius ?? 80;
  const count = bars.length || 5;

  const angleFor = (idx: number): number => -Math.PI / 2 + (idx * 2 * Math.PI) / count;
  const pointAt = (angle: number, r: number): RadarPoint => ({
    x: round1(cx + r * Math.cos(angle)),
    y: round1(cy + r * Math.sin(angle)),
  });

  const ringLevels = [10.0, 9.5, 9.0, 8.5];
  const rings = ringLevels.map((level) => {
    const ratio = scaleRadarRatio(level);
    const pts = Array.from({ length: count }, (_, idx) => {
      const p = pointAt(angleFor(idx), radius * ratio);
      return `${p.x},${p.y}`;
    }).join(' ');
    return { level, ratio, points: pts };
  });

  const axes: RadarAxisVertex[] = bars.map((bar, idx) => {
    const angle = angleFor(idx);
    const ratio = scaleRadarRatio(bar.value);
    const spokeEnd = pointAt(angle, radius);
    const dataPoint = pointAt(angle, radius * ratio);

    // Label placement matching Stitch 03.html ergonomics (no clipping inside 280x256 viewBox)
    let labelPos: RadarPoint;
    let textAnchor: 'start' | 'middle' | 'end' = 'middle';
    if (idx === 0) {
      labelPos = { x: cx, y: round1(cy - radius - 14) };
      textAnchor = 'middle';
    } else if (idx === 1) {
      labelPos = { x: round1(spokeEnd.x + 8), y: round1(spokeEnd.y - 1) };
      textAnchor = 'start';
    } else if (idx === 2) {
      labelPos = { x: round1(spokeEnd.x + 7), y: round1(spokeEnd.y + 19) };
      textAnchor = 'middle';
    } else if (idx === 3) {
      labelPos = { x: round1(spokeEnd.x - 7), y: round1(spokeEnd.y + 19) };
      textAnchor = 'middle';
    } else {
      labelPos = { x: round1(spokeEnd.x - 8), y: round1(spokeEnd.y - 1) };
      textAnchor = 'end';
    }

    return {
      key: bar.key,
      label: bar.label,
      value: bar.value,
      ratio,
      pct: Math.round(ratio * 100),
      spokeEnd,
      dataPoint,
      labelPos,
      textAnchor,
    };
  });

  const dataPolygonPoints = axes.map((a) => `${a.dataPoint.x},${a.dataPoint.y}`).join(' ');
  const ariaLabel = `五维评分雷达图（8.0–10.0 刻度）：${axes
    .map((a) => `${a.label} ${a.value.toFixed(1)}`)
    .join('，')}`;

  return {
    cx,
    cy,
    radius,
    rings,
    axes,
    dataPolygonPoints,
    ariaLabel,
  };
}
