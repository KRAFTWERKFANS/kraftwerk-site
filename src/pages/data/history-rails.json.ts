import type { APIRoute } from 'astro';
import { buildHistoryRailsClientManifest } from '../../lib/history-rail';

export const prerender = true;

export const GET: APIRoute = () => {
  return new Response(JSON.stringify(buildHistoryRailsClientManifest()), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600',
    },
  });
};
