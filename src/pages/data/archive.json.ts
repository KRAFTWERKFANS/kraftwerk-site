import type { APIRoute } from 'astro';
import { getAllPicksFlat, getLatestPickIssue, isClassicReread } from '../../lib/picks';
import { resolvePickIllustration, withDailyContentHash } from '../../lib/daily-art';
import { resolveMoebiusVignette } from '../../lib/moebius-vignettes';
import { computePickScoreStats } from '../../lib/score-stats';

export const prerender = true;

export const GET: APIRoute = async () => {
  const latestIssue = getLatestPickIssue();
  const allPicks = getAllPicksFlat();
  const libraryStats = computePickScoreStats(allPicks);
  const todayPicks = latestIssue ? latestIssue.picks.slice(0, 5) : [];
  const todayUrlSet = new Set(todayPicks.map((p) => p.url));
  const referenceDate = latestIssue?.date || new Date().toISOString().slice(0, 10);

  const archivePicks = allPicks.filter((p) => !todayUrlSet.has(p.url));

  const items = await Promise.all(
    allPicks.map(async (p) => {
      const resolvedArt = await resolvePickIllustration(
        p,
        p.issueDate,
        Boolean(latestIssue && p.issueDate === latestIssue.date)
      );
      const vignette = resolveMoebiusVignette(p);
      return {
        id: p.id,
        slug: p.slug,
        detailHref: `/pick/${encodeURIComponent(p.id)}/`,
        title: p.title,
        author: p.author,
        sourceName: p.sourceName,
        sourceDomain: p.sourceDomain,
        tier: p.tier === 'mainstream' ? 'mainstream' : 'indie',
        url: p.url,
        publishedAt: p.publishedAt,
        issueDate: p.issueDate,
        domain: p.domain,
        score: Number(p.score.toFixed(2)),
        breakdown: {
          originality: Number((p.breakdown?.originality ?? p.score).toFixed(1)),
          evidence: Number((p.breakdown?.evidence ?? p.score).toFixed(1)),
          precision: Number((p.breakdown?.precision ?? p.score).toFixed(1)),
          interdisciplinary: Number((p.breakdown?.interdisciplinary ?? p.score).toFixed(1)),
          longevity: Number((p.breakdown?.longevity ?? p.score).toFixed(1)),
        },
        curatorNote: p.curatorNote,
        readingMinutes: p.readingMinutes,
        coverImage: p.coverImage ? withDailyContentHash(p.coverImage) : p.coverImage,
        illustrationUrl: resolvedArt?.src,
        ...(resolvedArt?.originSrc ? { illustrationOriginUrl: resolvedArt.originSrc } : {}),
        illustrationAlt: resolvedArt?.alt,
        vignetteId: vignette.id,
        vignetteAlt: vignette.alt,
        isClassic: isClassicReread(p.publishedAt, referenceDate),
        inTodayFeatured: todayUrlSet.has(p.url),
      };
    })
  );

  const payload = {
    schemaVersion: '11.0',
    generatedAt: latestIssue?.generatedAt || new Date().toISOString(),
    referenceDate,
    totalLibrary: allPicks.length,
    featuredCount: todayPicks.length,
    totalArchive: archivePicks.length,
    ssrCount: 12,
    libraryStats,
    items,
  };

  return new Response(JSON.stringify(payload), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600',
    },
  });
};
