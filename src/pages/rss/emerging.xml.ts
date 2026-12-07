import type { APIRoute } from 'astro';
import { getPicksByDomain } from '../../lib/picks';
import { SITE } from '../../lib/site';

function escapeXml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Backward-compatibility RSS feed for legacy `/rss/emerging.xml` bookmarks.
 * Combines `tech` + `science` picks while guiding readers to `/rss/tech.xml` and `/rss/science.xml`.
 */
export const GET: APIRoute = async () => {
  const picks = [...getPicksByDomain('tech'), ...getPicksByDomain('science')].sort(
    (a, b) => b.score - a.score
  );

  const itemsXml = picks
    .map((pick) => {
      const pubDate = new Date(`${pick.publishedAt}T07:00:00Z`).toUTCString();
      const domLabel = pick.domain === 'science' ? '科学' : '科技';
      const summary = `[${pick.score.toFixed(2)}/10 · ${domLabel}] 作者：${pick.author}（${pick.sourceName}）。${pick.curatorNote} 短摘：“${pick.excerpt}” —— 原文直链：${pick.url}`;
      const editionUrl = `${SITE.url}/editions/${pick.issueDate}/`;
      return `    <item>
      <title>${escapeXml(`[${pick.score.toFixed(2)}] ${pick.title} — ${pick.sourceName}`)}</title>
      <link>${escapeXml(pick.url)}</link>
      <guid isPermaLink="false">${escapeXml(pick.id)}</guid>
      <pubDate>${pubDate}</pubDate>
      <category>${escapeXml(domLabel)}</category>
      <comments>${escapeXml(editionUrl)}</comments>
      <description>${escapeXml(summary)}</description>
    </item>`;
    })
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(`${SITE.name} — 科技 & 科学兼容订阅源 (原新事物 加权总分 >9.0)`)}</title>
    <link>${SITE.url}/library/tech/</link>
    <description>${escapeXml(`原「新事物 (emerging)」订阅源已拆分为「科技」(${SITE.url}/rss/tech.xml) 与「科学」(${SITE.url}/rss/science.xml)，本兼容源持续合并推送两个板块的高分精选，避免旧订阅器断链。`)}</description>
    <language>zh-CN</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
    <atom:link href="${SITE.url}/rss/tech.xml" rel="self" type="application/rss+xml" />
${itemsXml}
  </channel>
</rss>
`;

  return new Response(xml, {
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
    },
  });
};
