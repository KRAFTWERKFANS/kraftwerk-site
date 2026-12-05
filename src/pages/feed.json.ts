import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { getAllPicksFlat } from '../lib/picks';
import { getDomainMeta } from '../lib/categories';
import { SITE } from '../lib/site';

export const GET: APIRoute = async () => {
  const posts = (await getCollection('writing', ({ data }) => !data.draft)).sort(
    (a, b) => b.data.date.getTime() - a.data.date.getTime()
  );
  const picks = getAllPicksFlat();

  const items = [
    ...posts.map((post) => ({
      id: `${SITE.url}/writing/${post.id}`,
      url: `${SITE.url}/writing/${post.id}`,
      title: post.data.title,
      summary: post.data.summary,
      content_text: post.data.summary,
      date_published: post.data.date.toISOString(),
      tags: [post.data.category, ...post.data.tags],
      authors: [{ name: SITE.author, url: SITE.url }],
    })),
    ...picks.map((pick) => {
      const domain = getDomainMeta(pick.domain);
      return {
        id: `${SITE.url}/picks/${pick.issueDate}#${pick.id}`,
        url: `${SITE.url}/picks/${pick.issueDate}`,
        external_url: pick.url,
        title: `[${pick.score.toFixed(2)}/10] ${pick.title}`,
        summary: pick.curatorNote,
        content_text: `${pick.curatorNote}\n\n短摘：“${pick.excerpt}”\n原文直链：${pick.url}`,
        date_published: `${pick.publishedAt}T07:00:00Z`,
        tags: ['每日雷达', domain.zh, domain.en],
        authors: [{ name: `${pick.author} (${pick.sourceName})` }],
      };
    }),
  ].sort((a, b) => b.date_published.localeCompare(a.date_published));

  const feed = {
    version: 'https://jsonfeed.org/version/1.1',
    title: SITE.title,
    home_page_url: SITE.url,
    feed_url: `${SITE.url}/feed.json`,
    description: SITE.description,
    language: SITE.language,
    authors: [{ name: SITE.author, url: SITE.url }],
    items,
  };

  return new Response(JSON.stringify(feed, null, 2) + '\n', {
    headers: {
      'Content-Type': 'application/feed+json; charset=utf-8',
    },
  });
};
