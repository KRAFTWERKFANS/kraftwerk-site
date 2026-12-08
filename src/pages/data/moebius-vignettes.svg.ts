import type { APIRoute } from 'astro';
import { renderMoebiusVignetteSprite } from '../../lib/moebius-vignettes';

export const prerender = true;

export const GET: APIRoute = () => {
  const raw = renderMoebiusVignetteSprite();
  const xml = raw.replace(
    '<svg ',
    '<svg xmlns="http://www.w3.org/2000/svg" '
  );
  return new Response(xml, {
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=86400, immutable',
    },
  });
};
