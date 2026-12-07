import type { APIRoute } from 'astro';
import { getAllPicksFlat } from '../../lib/picks';
import { getDomainMeta } from '../../lib/categories';
import { SITE } from '../../lib/site';

function escapeXml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export const GET: APIRoute = async () => {
  const picks = getAllPicksFlat();

  const itemsXml = picks
    .map((pick) => {
      const domain = getDomainMeta(pick.domain);
      const pubDate = new Date(`${pick.publishedAt}T12:00:00Z`).toUTCString();
      const summary = `[${pick.score.toFixed(2)}/10 · ${domain.zh}] 作者：${pick.author}（${pick.sourceName}）。${pick.curatorNote} 短摘：“${pick.excerpt}” —— 原文直链：${pick.url}`;
      const issueUrl = `${SITE.url}/picks/${pick.issueDate}`;
      return `    <item>
      <title>${escapeXml(`[${pick.score.toFixed(2)}] ${pick.title} — ${pick.sourceName}`)}</title>
      <link>${escapeXml(pick.url)}</link>
      <guid isPermaLink="false">${escapeXml(pick.id)}</guid>
      <pubDate>${pubDate}</pubDate>
      <category>${escapeXml(domain.zh)}</category>
      <comments>${escapeXml(issueUrl)}</comments>
      <description>${escapeXml(summary)}</description>
    </item>`;
    })
    .join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(`${SITE.name} — 持续精选文库 (加权总分 >9.0)`)}</title>
    <link>${SITE.url}/library/</link>
    <description>${escapeXml(`${SITE.name} 全网主流深度媒体与独立博客持续精选文库：仅提供中文导读、评分与原文直链，绝不搬运全文。`)}</description>
    <language>zh-CN</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
    <atom:link href="${SITE.url}/picks/rss.xml" rel="self" type="application/rss+xml" />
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
