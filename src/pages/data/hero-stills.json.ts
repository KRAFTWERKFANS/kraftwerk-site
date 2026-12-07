import type { APIRoute } from 'astro';
import heroStillsManifest from '../../data/hero-stills.json';

export const prerender = true;

export const GET: APIRoute = () => {
  return new Response(JSON.stringify(heroStillsManifest.stills || []), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600',
    },
  });
};
