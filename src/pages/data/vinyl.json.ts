import type { APIRoute } from 'astro';
import vinylCatalog from '../../data/vinyl-albums.json';

export const prerender = true;

export const GET: APIRoute = () => {
  return new Response(JSON.stringify(vinylCatalog.albums || []), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600',
    },
  });
};
