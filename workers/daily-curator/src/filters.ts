/**
 * filters.ts — URL canonicalization, deduplication, domain blocklist,
 * and anti-SEO-farm / low-quality short-post rule engine.
 */

import {
  CurationDedupIndex,
  type DedupReferenceItem,
} from '../../../src/lib/curation-dedup.ts';

export const BLOCKED_DOMAINS: ReadonlySet<string> = new Set([
  'buzzfeed.com',
  'boredpanda.com',
  'medium.com',
  'forbes.com',
  'businessinsider.com',
  'entrepreneur.com',
  'inc.com',
  'hubspot.com',
  'neilpatel.com',
  'backlinko.com',
  'quora.com',
  'reddit.com',
  'pinterest.com',
  'wikihow.com',
  'makeuseof.com',
  'howtogeek.com',
  'screenrant.com',
  'cbr.com',
  'collider.com',
  'gamerant.com',
  'msn.com',
  'yahoo.com',
  'dailymail.co.uk',
  'thesun.co.uk',
  'prnewswire.com',
  'businesswire.com',
  'globenewswire.com',
  'contentfarm.example',
  'seo-mill.example',
  'clickbait-daily.example',
]);

const TRACKING_PARAM_PREFIXES = ['utm_', 'mc_', 'fbclid', 'gclid', 'igshid', 'spm', 'ref', 'source', 'campaign'];

const SEO_TITLE_PATTERNS: readonly RegExp[] = [
  /^\s*(?:top\s+\d+|\d+\s+(?:best|ways|tips|tricks|hacks|reasons|things|secrets|tools|apps))/i,
  /\b(?:ultimate|complete|definitive)\s+guide\s+to\b.*\b20\d{2}\b/i,
  /\byou\s+won['’]?t\s+believe\b/i,
  /\b(?:doctors|experts|banks)\s+hate\s+this\b/i,
  /\b(?:best|cheapest|top)\s+.+\s+in\s+20\d{2}\s*(?:\(reviewed|\(tested|buying\s+guide)/i,
  /\bsponsored\s+post\b|\bpress\s+release\b|\baffiliate\s+roundup\b/i,
  /(?:必看|震惊|不转不是|干货合集|保姆级教程|月入过万|十大推荐|全网最全)/,
];

const SEO_BODY_SPAM_PATTERNS: readonly RegExp[] = [
  /as an amazon associate,?\s+i earn from qualifying purchases/i,
  /this post contains affiliate links/i,
  /in today['’]?s fast-paced digital (?:world|landscape)/i,
  /in conclusion,?\s+.{0,40}\s+is a game-changer/i,
  /click here to buy now|use promo code|limited time offer/i,
  /subscribe to our newsletter for more tips and tricks/i,
  /本文包含推广链接|点击下方链接领取优惠|限时折扣码/,
];

export function canonicalizeUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
    u.protocol = 'https:';
    u.hash = '';
    u.hostname = u.hostname.toLowerCase();
    const keysToDelete: string[] = [];
    u.searchParams.forEach((_val, key) => {
      const lower = key.toLowerCase();
      if (TRACKING_PARAM_PREFIXES.some((p) => lower === p || lower.startsWith(p))) {
        keysToDelete.push(key);
      }
    });
    for (const key of keysToDelete) {
      u.searchParams.delete(key);
    }
    u.searchParams.sort();
    if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
      u.pathname = u.pathname.slice(0, -1);
    }
    return u.toString();
  } catch {
    return rawUrl.trim();
  }
}

export function extractRegistrableDomain(rawUrl: string): string {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    return host;
  } catch {
    return '';
  }
}

export function isDomainBlocked(rawUrl: string): boolean {
  const host = extractRegistrableDomain(rawUrl);
  if (!host) return true;
  if (BLOCKED_DOMAINS.has(host)) return true;
  for (const blocked of BLOCKED_DOMAINS) {
    if (host.endsWith(`.${blocked}`)) return true;
  }
  return false;
}

export type SourceTier = 'mainstream' | 'indie';

export interface CandidateArticle {
  url: string;
  title: string;
  author: string;
  sourceName: string;
  domain: string;
  tier?: SourceTier;
  publishedAt: string;
  text: string;
  linkCount?: number;
}

export interface FilterResult {
  pass: boolean;
  reasons: string[];
  wordCount: number;
  cjkCharCount: number;
}

export function countContentUnits(text: string): { wordCount: number; cjkCharCount: number; effectiveWords: number } {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  const cjkMatches = cleaned.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || [];
  const latinWords = cleaned
    .replace(/[\u4e00-\u9fff\u3400-\u4dbf]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  const cjkCharCount = cjkMatches.length;
  const wordCount = latinWords.length;
  // ~1.8 CJK chars roughly equal 1 English word in semantic density
  const effectiveWords = Math.round(wordCount + cjkCharCount / 1.8);
  return { wordCount, cjkCharCount, effectiveWords };
}

export function evaluateRuleFilter(article: CandidateArticle): FilterResult {
  const reasons: string[] = [];
  const { wordCount, cjkCharCount, effectiveWords } = countContentUnits(article.text || '');

  if (isDomainBlocked(article.url)) {
    reasons.push(`blocked-domain:${extractRegistrableDomain(article.url)}`);
  }

  for (const pat of SEO_TITLE_PATTERNS) {
    if (pat.test(article.title || '')) {
      reasons.push('seo-clickbait-title');
      break;
    }
  }

  let spamHits = 0;
  for (const pat of SEO_BODY_SPAM_PATTERNS) {
    if (pat.test(article.text || '')) {
      spamHits += 1;
    }
  }
  if (spamHits >= 1) {
    reasons.push(`seo-body-template-hits:${spamHits}`);
  }

  if (effectiveWords < 420) {
    reasons.push(`too-short:${effectiveWords}w`);
  }

  // Excessive outbound link density (classic link-roundup or affiliate spam)
  if (typeof article.linkCount === 'number' && effectiveWords > 0) {
    const linksPer100Words = (article.linkCount / effectiveWords) * 100;
    if (article.linkCount >= 25 && linksPer100Words > 6.5) {
      reasons.push(`link-farm-density:${linksPer100Words.toFixed(1)}`);
    }
  }

  // Repetitive keyword stuffing heuristic
  if (wordCount >= 120) {
    const tokens = article.text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 5);
    const freq = new Map<string, number>();
    for (const t of tokens) {
      freq.set(t, (freq.get(t) || 0) + 1);
    }
    let maxRatio = 0;
    for (const c of freq.values()) {
      const ratio = c / Math.max(1, tokens.length);
      if (ratio > maxRatio) maxRatio = ratio;
    }
    if (maxRatio > 0.14) {
      reasons.push(`keyword-stuffing:${(maxRatio * 100).toFixed(1)}%`);
    }
  }

  return {
    pass: reasons.length === 0,
    reasons,
    wordCount,
    cjkCharCount,
  };
}

export interface DeduplicateCandidatesOptions {
  historicalItems?: readonly DedupReferenceItem[];
  maxPerSource?: number;
  checkInBatchTopic?: boolean;
}

export function deduplicateCandidates<
  T extends {
    url: string;
    title: string;
    sourceName?: string;
    sourceDomain?: string;
    summary?: string;
    excerpt?: string;
    curatorNote?: string;
  },
>(
  items: T[],
  seenUrls: ReadonlySet<string> = new Set(),
  opts?: DeduplicateCandidatesOptions
): T[] {
  const dedupIndex = new CurationDedupIndex();
  for (const u of seenUrls) {
    if (u) dedupIndex.addHistoricalUrl(canonicalizeUrl(u));
  }
  if (opts?.historicalItems) {
    for (const hist of opts.historicalItems) {
      dedupIndex.addHistorical(hist);
    }
  }
  const maxPerSource = opts?.maxPerSource ?? Number.POSITIVE_INFINITY;
  const checkTopicAgainstAdmitted = opts?.checkInBatchTopic === true;
  const out: T[] = [];

  for (const item of items) {
    const canon = canonicalizeUrl(item.url);
    const ref: DedupReferenceItem = {
      url: canon,
      title: item.title,
      sourceName: item.sourceName,
      sourceDomain: item.sourceDomain,
      summary: item.summary,
      excerpt: item.excerpt,
      curatorNote: item.curatorNote,
    };
    const match = dedupIndex.check(ref, { maxPerSource, checkTopicAgainstAdmitted });
    if (match.isDuplicate) {
      continue;
    }
    dedupIndex.recordAdmitted(ref, { countTowardsSourceCap: Number.isFinite(maxPerSource) });
    out.push({ ...item, url: canon });
  }
  return out;
}
