import type { APIRoute, GetStaticPaths } from 'astro';
import { renderStandaloneMoebiusMuralSvg } from '../../lib/moebius-mural-panels';

export const prerender = true;

export const getStaticPaths: GetStaticPaths = () => {
  return Array.from({ length: 12 }, (_, idx) => ({
    params: { panel: String(idx + 1).padStart(2, '0') },
  }));
};

export const GET: APIRoute = ({ params }) => {
  const num = Number.parseInt(params.panel || '1', 10);
  const svg = renderStandaloneMoebiusMuralSvg(Number.isFinite(num) ? num : 1);
  return new Response(svg, {
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=86400, immutable',
    },
  });
};
