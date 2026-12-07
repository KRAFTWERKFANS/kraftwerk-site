import type { APIRoute, GetStaticPaths } from 'astro';
import { getStaticHistoryRailSvgSpecs, type StaticHistoryRailSvgSpec } from '../../../lib/history-rail';
import { renderHistoryRailArtSvg } from '../../../lib/history-rail-art';

export const prerender = true;

export const getStaticPaths: GetStaticPaths = () => {
  return getStaticHistoryRailSvgSpecs().map((spec) => ({
    params: { slug: spec.slug },
    props: { spec },
  }));
};

export const GET: APIRoute = ({ props }) => {
  const spec = (props as { spec: StaticHistoryRailSvgSpec }).spec;
  const svg = renderHistoryRailArtSvg({
    scene: spec.scene,
    seed: spec.seed,
    title: spec.title,
  });
  return new Response(svg, {
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
};
