import type { CollectionEntry } from 'astro:content';
import { getDomainMeta } from './categories';
import type { CuratedPick } from './picks';

export interface PickPreviewPayload {
  kind: 'pick';
  id: string;
  title: string;
  author: string;
  sourceName: string;
  sourceDomain: string;
  tier: 'mainstream' | 'indie';
  tierLabel: string;
  publishedAt: string;
  domain: string;
  domainZh: string;
  domainEn: string;
  domainIndex: string;
  score: number;
  scores: {
    originality: number;
    evidence: number;
    craft: number;
    depth: number;
    longevity: number;
  };
  summary: string;
  readingMinutes?: number;
  coverImage?: string;
  url: string;
}

export interface WritingSectionSegment {
  title: string;
  ratio: number;
}

export interface WritingPreviewPayload {
  kind: 'writing';
  id: string;
  title: string;
  category: string;
  tags: string[];
  date: string;
  summary: string;
  readingMinutes: number;
  charCount: number;
  sections: WritingSectionSegment[];
  coverImage?: string;
  href: string;
}

export function buildPickPreview(pick: CuratedPick): PickPreviewPayload {
  const domain = getDomainMeta(pick.domain);
  const tier = pick.tier === 'mainstream' ? 'mainstream' : 'indie';
  return {
    kind: 'pick',
    id: pick.id,
    title: pick.title,
    author: pick.author,
    sourceName: pick.sourceName,
    sourceDomain: pick.sourceDomain,
    tier,
    tierLabel: tier === 'mainstream' ? '深度媒体' : '独立博客',
    publishedAt: pick.publishedAt,
    domain: pick.domain,
    domainZh: domain.zh,
    domainEn: domain.en,
    domainIndex: domain.index,
    score: Number(pick.score.toFixed(2)),
    scores: {
      originality: Number(pick.breakdown.originality.toFixed(1)),
      evidence: Number(pick.breakdown.evidence.toFixed(1)),
      craft: Number(pick.breakdown.precision.toFixed(1)),
      depth: Number(pick.breakdown.interdisciplinary.toFixed(1)),
      longevity: Number(pick.breakdown.longevity.toFixed(1)),
    },
    summary: pick.curatorNote,
    readingMinutes: pick.readingMinutes,
    coverImage: pick.coverImage,
    url: pick.url,
  };
}

/**
 * Compact payload for SSR cards: omits title, curatorNote summary, and url
 * which are already in the card DOM (.kw-card-title / .kw-card-summary / a[href]),
 * cutting data-hover-preview HTML bytes by ~65% with zero loss of hover preview detail.
 */
export function buildCompactPickPreview(pick: CuratedPick): Record<string, unknown> {
  const domain = getDomainMeta(pick.domain);
  const tier = pick.tier === 'mainstream' ? 'mainstream' : 'indie';
  return {
    kind: 'pick',
    id: pick.id,
    author: pick.author,
    sourceName: pick.sourceName,
    tier,
    tierLabel: tier === 'mainstream' ? '深度媒体' : '独立博客',
    publishedAt: pick.publishedAt,
    domain: pick.domain,
    domainZh: domain.zh,
    domainEn: domain.en,
    domainIndex: domain.index,
    score: Number(pick.score.toFixed(2)),
    scores: {
      originality: Number(pick.breakdown.originality.toFixed(1)),
      evidence: Number(pick.breakdown.evidence.toFixed(1)),
      craft: Number(pick.breakdown.precision.toFixed(1)),
      depth: Number(pick.breakdown.interdisciplinary.toFixed(1)),
      longevity: Number(pick.breakdown.longevity.toFixed(1)),
    },
    readingMinutes: pick.readingMinutes,
    coverImage: pick.coverImage,
  };
}

function extractFirstImageFromBody(body: string): string | undefined {
  const htmlImg = body.match(/<img\b[^>]*\bsrc=["'](\/[^"']+|https?:\/\/[^"']+)["']/i);
  if (htmlImg?.[1]) return htmlImg[1];
  const mdImg = body.match(/!\[[^\]]*\]\((\/[^)\s]+|https?:\/\/[^)\s]+)\)/);
  if (mdImg?.[1]) return mdImg[1];
  return undefined;
}

function extractSectionsFromBody(body: string): WritingSectionSegment[] {
  const lines = body.split(/\r?\n/);
  const markers: Array<{ title: string; offset: number }> = [];
  let charPos = 0;

  for (const line of lines) {
    const m = line.match(/^#{2,3}\s+(.+)$/);
    if (m) {
      const clean = m[1]
        .replace(/[`*_~]/g, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .trim();
      if (clean) {
        markers.push({ title: clean, offset: charPos });
      }
    }
    charPos += line.length + 1;
  }

  if (markers.length === 0) {
    return [{ title: '正文论述', ratio: 1 }];
  }

  const totalLen = Math.max(1, body.length - markers[0].offset);
  const raw = markers.slice(0, 6).map((m, idx) => {
    const nextOffset = idx + 1 < markers.length ? markers[idx + 1].offset : body.length;
    const len = Math.max(120, nextOffset - m.offset);
    return { title: m.title, len };
  });

  const sum = raw.reduce((acc, s) => acc + s.len, 0) || totalLen;
  return raw.map((s) => ({
    title: s.title,
    ratio: Number((s.len / sum).toFixed(3)),
  }));
}

export function buildWritingPreview(post: CollectionEntry<'writing'>): WritingPreviewPayload {
  const body = post.body || '';
  const charCount = body.replace(/\s+/g, '').length;
  const readingMinutes = Math.max(3, Math.round(charCount / 380));
  const coverImage = post.data.cover || extractFirstImageFromBody(body);

  return {
    kind: 'writing',
    id: post.id,
    title: post.data.title,
    category: post.data.category,
    tags: post.data.tags.slice(0, 4),
    date: post.data.date.toISOString().slice(0, 10),
    summary: post.data.summary,
    readingMinutes,
    charCount,
    sections: extractSectionsFromBody(body),
    coverImage,
    href: `/writing/${post.id}/`,
  };
}
