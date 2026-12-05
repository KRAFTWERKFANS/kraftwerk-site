import type { DomainId } from './categories';
import { SITE } from './site';

export type SourceTier = 'mainstream' | 'indie';

export interface ScoreBreakdown {
  originality: number;
  evidence: number;
  precision: number;
  interdisciplinary: number;
  longevity: number;
}

export interface CuratedPick {
  id: string;
  title: string;
  author: string;
  sourceName: string;
  sourceDomain: string;
  tier?: SourceTier;
  url: string;
  publishedAt: string;
  domain: DomainId;
  score: number;
  breakdown: ScoreBreakdown;
  curatorNote: string;
  excerpt: string;
  readingMinutes?: number;
}

export interface DailyPickIssue {
  date: string;
  issueNumber: string;
  editionTitle: string;
  editorialIntro: string;
  generatedAt: string;
  scannedSources: number;
  evaluatedCandidates: number;
  adaptiveWindow?: string;
  tierDistribution?: { mainstream: number; indie: number };
  domainDistribution?: Record<string, number>;
  picks: CuratedPick[];
}

const issueModules = import.meta.glob<DailyPickIssue>('../data/picks/*.json', {
  eager: true,
  import: 'default',
});

export function getAllPickIssues(): DailyPickIssue[] {
  return Object.values(issueModules)
    .map((issue) => ({
      ...issue,
      // Hard guard: only display items strictly > 9.0
      picks: issue.picks
        .filter((p) => Number(p.score) > SITE.picksThreshold)
        .sort((a, b) => b.score - a.score),
    }))
    .sort((a, b) => b.date.localeCompare(a.date));
}

export function getLatestPickIssue(): DailyPickIssue | undefined {
  return getAllPickIssues()[0];
}

export function getPickIssueByDate(date: string): DailyPickIssue | undefined {
  return getAllPickIssues().find((i) => i.date === date);
}

export function getAllPicksFlat(): Array<CuratedPick & { issueDate: string; issueNumber: string }> {
  const out: Array<CuratedPick & { issueDate: string; issueNumber: string }> = [];
  for (const issue of getAllPickIssues()) {
    for (const pick of issue.picks) {
      out.push({
        ...pick,
        tier: pick.tier ?? 'indie',
        issueDate: issue.date,
        issueNumber: issue.issueNumber,
      });
    }
  }
  return out;
}

export function getPicksByDomain(
  domain: DomainId
): Array<CuratedPick & { issueDate: string; issueNumber: string }> {
  return getAllPicksFlat().filter((p) => p.domain === domain);
}

export function computeWeightedScore(b: ScoreBreakdown): number {
  const raw =
    b.originality * 0.25 +
    b.evidence * 0.25 +
    b.precision * 0.2 +
    b.interdisciplinary * 0.15 +
    b.longevity * 0.15;
  return Math.round(raw * 100) / 100;
}
