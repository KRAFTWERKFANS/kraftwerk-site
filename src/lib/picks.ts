import type { DomainId } from './categories';
import { SITE } from './site';
import seedSourcesData from '../../data/seed-sources.json';
import {
  buildDynamicEditorialIntro,
  computeIssueStats,
  isClassicPickForDate,
  type IssueComputedStats,
} from './edition-intro';

export { buildDynamicEditorialIntro, computeIssueStats, type IssueComputedStats };
export const TOTAL_SEED_SOURCES = Array.isArray(seedSourcesData.sources)
  ? seedSourcesData.sources.length
  : Number(seedSourcesData.totalSources || 0);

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
  slug?: string;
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
  quotes?: Partial<Record<keyof ScoreBreakdown, string>>;
  curatorNote: string;
  excerpt: string;
  readingMinutes?: number;
  coverImage?: string;
  illustrationUrl?: string;
  illustrationAlt?: string;
  satireScene?: string;
}

export interface HistoryRailEra {
  id: string;
  year: string;
  title: string;
  description: string;
  scene: string;
  image?: string;
  imageUrl?: string;
  alt: string;
  relatedDomain?: string;
}

export interface HistoryRailEdition {
  issueNumber: string;
  date: string;
  themeTitle: string;
  subtitle: string;
  generatedBy?: string;
  eras: HistoryRailEra[];
  panels?: HistoryRailEra[];
}

export interface DailyPickIssueHeroImage {
  src: string;
  alt: string;
  pickId?: string;
  caption?: string;
}

export interface DailyPickIssue {
  date: string;
  issueNumber: string;
  editionTitle: string;
  editorialIntro: string;
  editorialNote?: string;
  generatedAt: string;
  mode?: 'daily' | 'continuous';
  scannedSources: number;
  evaluatedCandidates: number;
  adaptiveWindow?: string;
  tierDistribution?: { mainstream: number; indie: number };
  domainDistribution?: Record<string, number>;
  stats?: IssueComputedStats;
  heroImage?: DailyPickIssueHeroImage;
  historyRail?: HistoryRailEdition;
  picks: CuratedPick[];
}

function canonicalizePickUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
    u.protocol = 'https:';
    u.hash = '';
    u.hostname = u.hostname.toLowerCase();
    if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
      u.pathname = u.pathname.slice(0, -1);
    }
    return u.toString();
  } catch {
    return rawUrl.trim();
  }
}

const DATE_ISSUE_PATH_RE = /\/\d{4}-\d{2}-\d{2}\.json$/;

const issueModules = import.meta.glob<DailyPickIssue>('../data/picks/*.json', {
  eager: true,
  import: 'default',
});

export function getAllPickIssues(): DailyPickIssue[] {
  return Object.entries(issueModules)
    .filter(([filePath, issue]) => DATE_ISSUE_PATH_RE.test(filePath) && Array.isArray(issue?.picks))
    .map(([, issue]) => {
      // Hard guard: only display items strictly > 9.0
      const filteredPicks = issue.picks
        .filter((p) => Number(p.score) > SITE.picksThreshold)
        .sort((a, b) => b.score - a.score);
      const stats = computeIssueStats(filteredPicks, issue.date, TOTAL_SEED_SOURCES);
      const domainDistribution: Record<string, number> = {};
      for (const p of filteredPicks) {
        domainDistribution[p.domain] = (domainDistribution[p.domain] || 0) + 1;
      }
      return {
        ...issue,
        picks: filteredPicks,
        tierDistribution: {
          mainstream: stats.mainstreamCount,
          indie: stats.indieCount,
        },
        domainDistribution,
        stats,
        editorialIntro: buildDynamicEditorialIntro({
          picks: filteredPicks,
          referenceDate: issue.date,
          totalSources: TOTAL_SEED_SOURCES,
          threshold: SITE.picksThreshold,
          editorialNote: issue.editorialNote,
        }),
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

export function isClassicReread(publishedAt: string, referenceDate?: string): boolean {
  const refIso = referenceDate || getLatestPickIssue()?.date || new Date().toISOString().slice(0, 10);
  return isClassicPickForDate(publishedAt, refIso);
}

export function estimateIssueReadingMinutes(issue: Pick<DailyPickIssue, 'picks'>): number {
  return issue.picks.reduce((sum, p) => sum + Math.max(3, Number(p.readingMinutes || 10)), 0);
}

export function getLatestPickIssue(): DailyPickIssue | undefined {
  return getAllPickIssues()[0];
}

export function getPickIssueByDate(date: string): DailyPickIssue | undefined {
  return getAllPickIssues().find((i) => i.date === date);
}

export function getAllPicksFlat(): Array<CuratedPick & { issueDate: string; issueNumber: string }> {
  const issues = getAllPickIssues();
  if (issues.length === 0) return [];

  // If the latest issue is a continuous cumulative library snapshot, use it directly
  // so replaced lower-score items do not reappear from older archived snapshots.
  const latest = issues[0];
  const sourceIssues = latest.mode === 'continuous' ? [latest] : issues;

  const byUrl = new Map<string, CuratedPick & { issueDate: string; issueNumber: string }>();
  for (const issue of sourceIssues) {
    for (const pick of issue.picks) {
      const canon = canonicalizePickUrl(pick.url);
      const existing = byUrl.get(canon);
      if (!existing || pick.score > existing.score) {
        byUrl.set(canon, {
          ...pick,
          tier: pick.tier ?? 'indie',
          issueDate: issue.date,
          issueNumber: issue.issueNumber,
        });
      }
    }
  }
  return Array.from(byUrl.values()).sort((a, b) => b.score - a.score);
}

export function getPicksByDomain(
  domain: DomainId
): Array<CuratedPick & { issueDate: string; issueNumber: string }> {
  return getAllPicksFlat().filter((p) => p.domain === domain);
}

export function getPickDetailHref(pick: Pick<CuratedPick, 'id'>): string {
  return `/pick/${encodeURIComponent(pick.id)}/`;
}

export function getPickWithIssueById(id: string): {
  pick: CuratedPick;
  issue: DailyPickIssue;
  isLatest: boolean;
  rankInIssue: number;
  otherPicks: CuratedPick[];
} | undefined {
  const issues = getAllPickIssues();
  for (let i = 0; i < issues.length; i += 1) {
    const issue = issues[i];
    const idx = issue.picks.findIndex((p) => p.id === id);
    if (idx !== -1) {
      const pick = issue.picks[idx];
      return {
        pick,
        issue,
        isLatest: i === 0,
        rankInIssue: idx + 1,
        otherPicks: issue.picks.filter((p) => p.id !== id),
      };
    }
  }
  return undefined;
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
