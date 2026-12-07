import type { APIRoute } from 'astro';
import { DOMAINS, type DomainMeta } from '../../lib/categories';
import { getPicksByDomain } from '../../lib/picks';
import { SITE } from '../../lib/site';

export function getStaticPaths() {
  return DOMAINS.map((domain) => ({
    params: { domain: domain.id },
    props: { domain },
  }));
}

function escapeXml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export const GET: APIRoute = async ({ props }) => {
  const domain = (props as { domain: DomainMeta }).domain;
  const picks = getPicksByDomain(domain.id);

  const itemsXml = picks
    .map((pick) => {
      const pubDate = new Date(`${pick.publishedAt}T07:00:00Z`).toUTCString();
      const summary = `[${pick.score.toFixed(2)}/10 · ${domain.zh}] 作者：${pick.author}（${pick.sourceName}）。${pick.curatorNote} 短摘：“${pick.excerpt}” —— 原文直链：${pick.url}`;
      const editionUrl = `${SITE.url}/editions/${pick.issueDate}/`;
      return `    <item>
      <title>${escapeXml(`[${pick.score.toFixed(2)}] ${pick.title} — ${pick.sourceName}`)}</title>
      <link>${escapeXml(pick.url)}</link>
      <guid isPermaLink="false">${escapeXml(pick.id)}</guid>
      <pubDate>${pubDate}</pubDate>
      <category>${escapeXml(domain.zh)}</category>
      <comments>${escapeXml(editionUrl)}</comments>
      <description>${escapeXml(summary)}</description>
    </item>`;
    })
    .join('\n');

  const selfUrl = `${SITE.url}/rss/${domain.id}.xml`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(`${SITE.name} — ${domain.zh} (${domain.en}) 精选 (加权总分 >9.0)`)}</title>
    <link>${SITE.url}/library/${domain.id}/</link>
    <description>${escapeXml(`${SITE.name}「${domain.zh}」板块独立订阅源：${domain.description} 仅提供中文导读、5 维评分与原文直链，绝不搬运全文。`)}</description>
    <language>zh-CN</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
    <atom:link href="${selfUrl}" rel="self" type="application/rss+xml" />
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
