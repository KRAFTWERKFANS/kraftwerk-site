/**
 * Shared single-source-of-truth edition statistics and dynamic editorial intro generator.
 * Used by both Astro site rendering (`src/lib/picks.ts`) and the daily curator Worker
 * (`workers/daily-curator/src/`) so pick counts, new-vs-classic-reread counts, and
 * verified source totals are always computed from live data without handwritten drift.
 */

export interface IssuePickStatInput {
  publishedAt?: string;
  tier?: string;
  domain?: string;
}

export interface IssueComputedStats {
  totalPicks: number;
  freshCount: number;
  classicCount: number;
  totalSources: number;
  mainstreamCount: number;
  indieCount: number;
  domainCount: number;
}

export function isClassicPickForDate(publishedAt: string | undefined, referenceDate: string): boolean {
  const pubMs = Date.parse(`${String(publishedAt || '').slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(pubMs)) return false;
  const refMs = Date.parse(`${String(referenceDate || '').slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(refMs)) return false;
  const ageDays = (refMs - pubMs) / 86_400_000;
  return ageDays > 30;
}

export function computeIssueStats(
  picks: readonly IssuePickStatInput[],
  referenceDate: string,
  totalSources: number
): IssueComputedStats {
  let classicCount = 0;
  let mainstreamCount = 0;
  const domains = new Set<string>();

  for (const pick of picks) {
    if (isClassicPickForDate(pick.publishedAt, referenceDate)) {
      classicCount += 1;
    }
    if (pick.tier === 'mainstream') {
      mainstreamCount += 1;
    }
    if (pick.domain) {
      domains.add(String(pick.domain));
    }
  }

  const totalPicks = picks.length;
  const freshCount = totalPicks - classicCount;
  const indieCount = totalPicks - mainstreamCount;

  return {
    totalPicks,
    freshCount,
    classicCount,
    totalSources: Math.max(0, Math.floor(Number(totalSources) || 0)),
    mainstreamCount,
    indieCount,
    domainCount: domains.size,
  };
}

export interface DynamicEditorialIntroOptions {
  picks: readonly IssuePickStatInput[];
  referenceDate: string;
  totalSources: number;
  threshold?: number;
  editorialNote?: string;
  footer?: string;
}

const DEFAULT_EDITORIAL_FOOTER = '本站绝不搬运原文全文，仅提供中文导读、5 维评分与原文直链。';

export function buildDynamicEditorialIntro(opts: DynamicEditorialIntroOptions): string {
  const stats = computeIssueStats(opts.picks, opts.referenceDate, opts.totalSources);
  const threshold = typeof opts.threshold === 'number' && Number.isFinite(opts.threshold) ? opts.threshold : 9.0;
  const lead =
    `全站实测 ${stats.totalSources} 个信源 · 本期共收录 ${stats.totalPicks} 篇` +
    `（新篇 ${stats.freshCount} 篇 · 经典重读 ${stats.classicCount} 篇，` +
    `深度媒体 ${stats.mainstreamCount} 篇 / 独立博客 ${stats.indieCount} 篇，` +
    `覆盖 ${stats.domainCount} 大板块，加权总分严格 >${threshold.toFixed(1)}/10）。`;

  const note = String(opts.editorialNote || '').trim();
  const normalizedNote = note ? (/[。！？.!?]$/.test(note) ? note : `${note}。`) : '';
  const footer = (opts.footer ?? DEFAULT_EDITORIAL_FOOTER).trim();

  return `${lead}${normalizedNote}${footer}`;
}
