/**
 * vinyl-curator.ts — Compliant continuous discovery of critically acclaimed
 * cult / indie / art albums for the kraftwerk.site VINYL MOOD widget.
 *
 * Compliance & Rate-Limit Rules:
 *  - NEVER scrapes or touches anti-bot sites (albumoftheyear.org / rateyourmusic.com).
 *  - Reads ONLY compliant public music journalism RSS feeds (Pitchfork, Aquarium Drunkard,
 *    Stereogum, NPR Music, Bandcamp Daily, The Quietus, etc.).
 *  - Uses `gemini-2.5-flash` (or configured LLM) to identify acclaimed indie/cult albums
 *    scoring strictly > 9.0 with concise Chinese listening notes.
 *  - Verifies album existence via the official open MusicBrainz API
 *    (`musicbrainz.org/ws/2/release-group/`) with polite User-Agent & >= 1.1s spacing.
 *  - Deduplicates and caps `src/data/vinyl-albums.json` at 60 albums; exits silently
 *    when no new qualified album is found.
 */

import { parseFeedXml } from './extractor.ts';
import type { SeedSource } from './pipeline.ts';
import type { LlmConfig } from './scorer.ts';

export const MAX_VINYL_ALBUMS = 60;
export const VINYL_SCORE_THRESHOLD = 9.0;
export const MUSICBRAINZ_USER_AGENT = 'KraftwerkSite/2.0 (https://kraftwerk.site)';
const MB_RATE_LIMIT_MS = 1150;

export interface VinylAlbumEntry {
  id: string;
  artist: string;
  album: string;
  year: string;
  genres: string[];
  rymScore: string;
  aotyScore: string;
  note: string;
  aotyUrl: string;
  rymUrl: string;
  cover: string;
  accentColor: string;
  discoveredAt?: string;
  sourceUrl?: string;
}

export interface VinylCatalogFile {
  schemaVersion: string;
  description: string;
  updatedAt: string;
  albums: VinylAlbumEntry[];
}

export interface MusicFeedTarget {
  id: string;
  title: string;
  feedUrl: string;
}

export interface MusicReviewFeedItem {
  sourceTitle: string;
  title: string;
  url: string;
  publishedAt: string;
  summary: string;
}

export interface DiscoveredAlbumCandidate {
  artist: string;
  album: string;
  year: string;
  genres: string[];
  note: string;
  estimatedScore: number;
  estimatedRymScore?: string;
  estimatedAotyScore?: string;
  accentColor?: string;
  sourceUrl?: string;
}

export interface MusicBrainzVerification {
  verified: boolean;
  mbid?: string;
  canonicalTitle?: string;
  coverUrl?: string;
}

export interface MergeVinylResult {
  merged: VinylAlbumEntry[];
  added: VinylAlbumEntry[];
  skippedDuplicates: number;
  changed: boolean;
}

export interface VinylDiscoveryOptions {
  sources: readonly SeedSource[];
  existingCatalog: VinylCatalogFile;
  shardIndex: number;
  shardCount: number;
  date: string;
  llm: LlmConfig;
  maxAlbums?: number;
  minScore?: number;
  maxFeedsPerCycle?: number;
  maxVerificationsPerCycle?: number;
  skipCoverHeadCheck?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  verifyAlbumFn?: (artist: string, album: string) => Promise<MusicBrainzVerification>;
  extractAlbumsFn?: (
    items: readonly MusicReviewFeedItem[],
    llm: LlmConfig
  ) => Promise<DiscoveredAlbumCandidate[]>;
}

export interface VinylDiscoveryReport {
  scannedFeeds: number;
  fetchedItems: number;
  extractedCandidates: number;
  qualifiedCandidates: number;
  verifiedCount: number;
  added: VinylAlbumEntry[];
  totalAlbums: number;
  changed: boolean;
  catalogJson: VinylCatalogFile;
}

const KNOWN_MUSIC_SOURCE_IDS = new Set([
  'pitchfork-reviews',
  'pitchfork-features',
  'aquarium-drunkard',
  'stereogum',
  'npr-music',
  'rolling-stone-music',
  'honest-broker',
]);

const COMPLIANT_EXTRA_MUSIC_FEEDS: readonly MusicFeedTarget[] = [
  {
    id: 'bandcamp-daily',
    title: 'Bandcamp Daily',
    feedUrl: 'https://daily.bandcamp.com/feed',
  },
  {
    id: 'the-quietus',
    title: 'The Quietus',
    feedUrl: 'https://thequietus.com/feed',
  },
  {
    id: 'resident-advisor',
    title: 'Resident Advisor',
    feedUrl: 'https://ra.co/xml/rss.aspx',
  },
];

const ACCENT_PALETTE = [
  '#3E6742',
  '#4A6D8C',
  '#8E3538',
  '#7A5A3A',
  '#5E6E52',
  '#6E4B7E',
  '#3A7C7E',
  '#9A6B3F',
];

/**
 * Strips diacritics, punctuation, and case to form a canonical deduplication key.
 */
export function normalizeAlbumKey(artist: string, album: string): string {
  const clean = (s: string) =>
    String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g, ' ')
      .trim()
      .replace(/\s+/g, ' ');
  return `${clean(artist)}::${clean(album)}`;
}

/**
 * Builds a clean URL-safe kebab-case slug ID for an album entry.
 */
export function slugifyAlbumId(artist: string, album: string): string {
  const raw = `${artist} ${album}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return raw || `album-${Date.now().toString(36)}`;
}

/**
 * Generates compliant search direct link to Album of the Year (zero scraping).
 */
export function buildAotySearchUrl(artist: string, album: string): string {
  const q = `${artist.trim()} ${album.trim()}`.trim();
  const params = new URLSearchParams({ q });
  return `https://www.albumoftheyear.org/search/albums/?${params.toString()}`;
}

/**
 * Generates compliant search direct link to Rate Your Music (zero scraping).
 */
export function buildRymSearchUrl(artist: string, album: string): string {
  const term = `${artist.trim()} ${album.trim()}`.trim();
  const params = new URLSearchParams({ searchterm: term, searchtype: 'l' });
  return `https://rateyourmusic.com/search?${params.toString()}`;
}

/**
 * Strictly validates that a discovered album candidate meets the > 9.0 bar
 * and carries complete metadata.
 */
export function passesVinylThreshold(
  candidate: DiscoveredAlbumCandidate,
  minScore = VINYL_SCORE_THRESHOLD
): boolean {
  if (!candidate) return false;
  const artist = String(candidate.artist || '').trim();
  const album = String(candidate.album || '').trim();
  const yearNum = Number(String(candidate.year || '').trim());
  const note = String(candidate.note || '').trim();
  const score = Number(candidate.estimatedScore);

  if (!artist || artist.length < 2 || artist.length > 80) return false;
  if (!album || album.length < 2 || album.length > 100) return false;
  if (!Number.isFinite(yearNum) || yearNum < 1950 || yearNum > 2035) return false;
  if (!note || note.length < 8 || note.length > 90) return false;
  if (!Number.isFinite(score) || score <= minScore || score > 10) return false;

  return true;
}

function clampRymScore(raw: string | undefined, estimatedScore: number): string {
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed >= 3.5 && parsed <= 4.6) {
    return parsed.toFixed(2);
  }
  const mapped = Math.min(4.35, Math.max(3.85, 3.3 + (estimatedScore - 8.5) * 0.65));
  return mapped.toFixed(2);
}

function clampAotyScore(raw: string | undefined, estimatedScore: number): string {
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed >= 75 && parsed <= 98) {
    return String(Math.round(parsed));
  }
  const mapped = Math.min(95, Math.max(84, Math.round(estimatedScore * 9.5)));
  return String(mapped);
}

function pickAccentColor(id: string, candidateColor?: string): string {
  if (candidateColor && /^#[0-9a-fA-F]{6}$/.test(candidateColor.trim())) {
    return candidateColor.trim();
  }
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return ACCENT_PALETTE[hash % ACCENT_PALETTE.length];
}

/**
 * Converts a verified candidate into a full VinylAlbumEntry with AOTY & RYM URLs.
 */
export function toVinylAlbumEntry(
  candidate: DiscoveredAlbumCandidate,
  verification: MusicBrainzVerification,
  date: string
): VinylAlbumEntry {
  const artist = candidate.artist.trim();
  const album = candidate.album.trim();
  const id = slugifyAlbumId(artist, album);
  const genres = (Array.isArray(candidate.genres) ? candidate.genres : [])
    .map((g) => String(g || '').trim())
    .filter(Boolean)
    .slice(0, 2);

  return {
    id,
    artist,
    album,
    year: String(candidate.year).trim().slice(0, 4),
    genres: genres.length > 0 ? genres : ['Indie', 'Art Pop'],
    rymScore: clampRymScore(candidate.estimatedRymScore, candidate.estimatedScore),
    aotyScore: clampAotyScore(candidate.estimatedAotyScore, candidate.estimatedScore),
    note: candidate.note.trim(),
    aotyUrl: buildAotySearchUrl(artist, album),
    rymUrl: buildRymSearchUrl(artist, album),
    cover: verification.coverUrl || '/vinyl/fallback-disc.svg',
    accentColor: pickAccentColor(id, candidate.accentColor),
    discoveredAt: date,
    ...(candidate.sourceUrl ? { sourceUrl: candidate.sourceUrl } : {}),
  };
}

/**
 * Deduplicates and appends newly discovered albums up to `maxAlbums` (default 60).
 */
export function mergeDiscoveredVinylAlbums(
  existing: readonly VinylAlbumEntry[],
  incoming: readonly VinylAlbumEntry[],
  maxAlbums = MAX_VINYL_ALBUMS
): MergeVinylResult {
  const cap = Math.max(1, maxAlbums);
  const merged = existing.slice(0, cap).map((a) => ({ ...a }));
  const seenKeys = new Set<string>();
  const seenIds = new Set<string>();

  for (const item of merged) {
    seenKeys.add(normalizeAlbumKey(item.artist, item.album));
    seenIds.add(item.id.toLowerCase());
  }

  const added: VinylAlbumEntry[] = [];
  let skippedDuplicates = 0;

  for (const cand of incoming) {
    const key = normalizeAlbumKey(cand.artist, cand.album);
    const idLower = cand.id.toLowerCase();
    if (seenKeys.has(key) || seenIds.has(idLower)) {
      skippedDuplicates += 1;
      continue;
    }
    if (merged.length >= cap) {
      break;
    }
    seenKeys.add(key);
    seenIds.add(idLower);
    merged.push({ ...cand });
    added.push({ ...cand });
  }

  return {
    merged,
    added,
    skippedDuplicates,
    changed: added.length > 0,
  };
}

/**
 * Collects compliant music review feeds from the seed registry + extra indie music RSS feeds,
 * then selects a small deterministic rolling window for the current shard cycle.
 */
export function selectMusicReviewFeeds(
  sources: readonly SeedSource[],
  shardIndex: number,
  maxFeedsPerCycle = 2
): MusicFeedTarget[] {
  const pool: MusicFeedTarget[] = [];
  const seenUrls = new Set<string>();

  for (const src of sources) {
    if (src.domain !== 'art-music') continue;
    if (!KNOWN_MUSIC_SOURCE_IDS.has(src.id)) continue;
    if (!src.feedUrl || seenUrls.has(src.feedUrl)) continue;
    seenUrls.add(src.feedUrl);
    pool.push({ id: src.id, title: src.title, feedUrl: src.feedUrl });
  }

  for (const extra of COMPLIANT_EXTRA_MUSIC_FEEDS) {
    if (!seenUrls.has(extra.feedUrl)) {
      seenUrls.add(extra.feedUrl);
      pool.push(extra);
    }
  }

  if (pool.length === 0) return [];
  const count = Math.min(pool.length, Math.max(1, maxFeedsPerCycle));
  const start = (((shardIndex % pool.length) + pool.length) % pool.length);
  const selected: MusicFeedTarget[] = [];
  for (let i = 0; i < count; i += 1) {
    selected.push(pool[(start + i) % pool.length]);
  }
  return selected;
}

async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  headers: Record<string, string>,
  fetchImpl: typeof fetch
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Verifies an album exists via the official open MusicBrainz Release-Group API
 * and checks whether Cover Art Archive hosts its front sleeve.
 */
export async function verifyAlbumOnMusicBrainz(
  artist: string,
  album: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 10000,
  skipCoverHeadCheck = false
): Promise<MusicBrainzVerification> {
  const cleanArtist = artist.replace(/["']/g, '').trim();
  const cleanAlbum = album.replace(/["']/g, '').trim();
  if (!cleanArtist || !cleanAlbum) return { verified: false };

  const query = `releasegroup:"${cleanAlbum}" AND artist:"${cleanArtist}"`;
  const url = `https://musicbrainz.org/ws/2/release-group/?query=${encodeURIComponent(query)}&fmt=json&limit=3`;

  try {
    const res = await fetchWithTimeout(
      url,
      timeoutMs,
      {
        'User-Agent': MUSICBRAINZ_USER_AGENT,
        Accept: 'application/json',
      },
      fetchImpl
    );
    if (!res.ok) return { verified: false };

    const data = (await res.json()) as {
      'release-groups'?: Array<{
        id?: string;
        title?: string;
        score?: number | string;
        'artist-credit'?: Array<{ name?: string }>;
      }>;
    };

    const groups = Array.isArray(data['release-groups']) ? data['release-groups'] : [];
    const targetKey = normalizeAlbumKey(cleanArtist, cleanAlbum);
    const matched = groups.find((rg) => {
      if (!rg?.id) return false;
      const mbScore = Number(rg.score || 0);
      const rgArtist = rg['artist-credit']?.[0]?.name || '';
      const rgKey = normalizeAlbumKey(rgArtist, rg.title || '');
      return mbScore >= 80 || rgKey === targetKey;
    });

    if (!matched?.id) return { verified: false };

    let coverUrl: string | undefined;
    if (!skipCoverHeadCheck) {
      try {
        const caaUrl = `https://coverartarchive.org/release-group/${matched.id}/front-250`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 5000));
        try {
          const caaRes = await fetchImpl(caaUrl, {
            method: 'HEAD',
            redirect: 'manual',
            signal: controller.signal,
            headers: { 'User-Agent': MUSICBRAINZ_USER_AGENT },
          });
          if (caaRes.ok || caaRes.status === 307 || caaRes.status === 302) {
            coverUrl = caaUrl;
          }
        } finally {
          clearTimeout(timer);
        }
      } catch {
        // Optional cover lookup; MusicBrainz verification still succeeds
      }
    }

    return {
      verified: true,
      mbid: matched.id,
      canonicalTitle: matched.title,
      coverUrl,
    };
  } catch {
    return { verified: false };
  }
}

function buildVinylExtractionPrompt(items: readonly MusicReviewFeedItem[]): string {
  const digest = items
    .slice(0, 10)
    .map(
      (item, idx) =>
        `[${idx + 1}] Source: ${item.sourceTitle}\nTitle: ${item.title}\nURL: ${item.url}\nPublished: ${item.publishedAt}\nExcerpt: ${item.summary.slice(0, 420)}`
    )
    .join('\n\n');

  return [
    'You are the vinyl & independent music curator for 智站-Be wise up (kraftwerk.site).',
    'Inspect the following recent RSS entries from independent music journals (Pitchfork, Bandcamp Daily, Aquarium Drunkard, Stereogum, The Quietus, NPR Music).',
    'Identify ONLY genuinely acclaimed cult, indie, experimental, art-pop, ambient, post-rock, shoegaze, folk, or jazz ALBUMS being reviewed or profiled.',
    'Ignore single-track news, tour announcements, listicles, or gossip.',
    'Scoring discipline: estimatedScore is on a 1.0–10.0 scale. Reserve strictly > 9.0 ONLY for standout, enduring, high-craft albums (equivalent to Pitchfork Best New Music / RYM > 3.85 / AOTY > 84). Do NOT inflate.',
    'Return ONLY strict JSON: { "albums": [ { "artist": string, "album": string, "year": "YYYY", "genres": ["Genre1", "Genre2"], "note": "1句20-36字克制高审美中文听感推荐语", "estimatedScore": number, "estimatedRymScore": "3.92", "estimatedAotyScore": "86", "accentColor": "#4A6D8C", "sourceUrl": string } ] }',
    'If no entry features a standout > 9.0 album review, return { "albums": [] }.',
    '',
    digest,
  ].join('\n');
}

function parseVinylCandidatesFromLlm(raw: string): DiscoveredAlbumCandidate[] {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return [];
  try {
    const parsed = JSON.parse(match[0]) as { albums?: unknown[] };
    if (!Array.isArray(parsed.albums)) return [];
    return parsed.albums
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .map((item) => ({
        artist: String(item.artist || '').trim(),
        album: String(item.album || '').trim(),
        year: String(item.year || '').trim(),
        genres: Array.isArray(item.genres)
          ? item.genres.map((g) => String(g || '').trim()).filter(Boolean).slice(0, 2)
          : [],
        note: String(item.note || '').trim(),
        estimatedScore: Number(item.estimatedScore || 0),
        estimatedRymScore: item.estimatedRymScore ? String(item.estimatedRymScore) : undefined,
        estimatedAotyScore: item.estimatedAotyScore ? String(item.estimatedAotyScore) : undefined,
        accentColor: item.accentColor ? String(item.accentColor) : undefined,
        sourceUrl: item.sourceUrl ? String(item.sourceUrl) : undefined,
      }));
  } catch {
    return [];
  }
}

export async function extractHighScoreAlbumsWithLlm(
  items: readonly MusicReviewFeedItem[],
  llm: LlmConfig,
  fetchImpl: typeof fetch = fetch
): Promise<DiscoveredAlbumCandidate[]> {
  if (items.length === 0 || llm.provider === 'heuristic' || !llm.apiKey) {
    return [];
  }

  const prompt = buildVinylExtractionPrompt(items);
  let rawText = '';

  if (llm.provider === 'gemini') {
    const model = llm.model || 'gemini-2.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(llm.apiKey)}`;
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.15,
          responseMimeType: 'application/json',
        },
      }),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  } else if (llm.provider === 'openai') {
    const base = (llm.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
    const res = await fetchImpl(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${llm.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: llm.model || 'gpt-4.1-mini',
        temperature: 0.15,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'Return strict JSON only.' },
          { role: 'user', content: prompt },
        ],
      }),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    rawText = data.choices?.[0]?.message?.content || '';
  } else if (llm.provider === 'anthropic') {
    const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': llm.apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: llm.model || 'claude-3-7-sonnet-latest',
        max_tokens: 800,
        temperature: 0.15,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { content?: Array<{ text?: string }> };
    rawText = data.content?.[0]?.text || '';
  }

  return parseVinylCandidatesFromLlm(rawText);
}

/**
 * End-to-end compliant vinyl discovery pass executed alongside the continuous essay curator.
 */
export async function runVinylDiscoveryPipeline(
  opts: VinylDiscoveryOptions
): Promise<VinylDiscoveryReport> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const maxAlbums = opts.maxAlbums ?? MAX_VINYL_ALBUMS;
  const minScore = opts.minScore ?? VINYL_SCORE_THRESHOLD;
  const maxFeeds = opts.maxFeedsPerCycle ?? 2;
  const maxVerifications = opts.maxVerificationsPerCycle ?? 2;
  const timeoutMs = opts.timeoutMs ?? 8000;

  const existingAlbums = Array.isArray(opts.existingCatalog?.albums)
    ? opts.existingCatalog.albums
    : [];

  if (existingAlbums.length >= maxAlbums) {
    return {
      scannedFeeds: 0,
      fetchedItems: 0,
      extractedCandidates: 0,
      qualifiedCandidates: 0,
      verifiedCount: 0,
      added: [],
      totalAlbums: existingAlbums.length,
      changed: false,
      catalogJson: opts.existingCatalog,
    };
  }

  const feeds = selectMusicReviewFeeds(opts.sources, opts.shardIndex, maxFeeds);
  const feedItems: MusicReviewFeedItem[] = [];

  for (const feed of feeds) {
    try {
      const res = await fetchWithTimeout(
        feed.feedUrl,
        timeoutMs,
        {
          'User-Agent': MUSICBRAINZ_USER_AGENT,
          Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9',
        },
        fetchImpl
      );
      if (!res.ok) continue;
      const xml = await res.text();
      const parsed = parseFeedXml(xml, feed.title, 5);
      for (const entry of parsed) {
        feedItems.push({
          sourceTitle: feed.title,
          title: entry.title,
          url: entry.url,
          publishedAt: entry.publishedAt,
          summary: entry.summary,
        });
      }
    } catch {
      // Non-fatal: continue scanning remaining compliant music feeds
    }
  }

  const extracted = opts.extractAlbumsFn
    ? await opts.extractAlbumsFn(feedItems, opts.llm)
    : await extractHighScoreAlbumsWithLlm(feedItems, opts.llm, fetchImpl);

  const existingKeys = new Set(existingAlbums.map((a) => normalizeAlbumKey(a.artist, a.album)));
  const qualified = extracted.filter(
    (c) => passesVinylThreshold(c, minScore) && !existingKeys.has(normalizeAlbumKey(c.artist, c.album))
  );

  const verifiedEntries: VinylAlbumEntry[] = [];
  const verifyFn =
    opts.verifyAlbumFn ??
    ((artist: string, album: string) =>
      verifyAlbumOnMusicBrainz(artist, album, fetchImpl, timeoutMs, Boolean(opts.skipCoverHeadCheck)));

  for (let i = 0; i < Math.min(qualified.length, maxVerifications); i += 1) {
    if (i > 0 && !opts.verifyAlbumFn) {
      await new Promise((r) => setTimeout(r, MB_RATE_LIMIT_MS));
    }
    const cand = qualified[i];
    const verification = await verifyFn(cand.artist, cand.album);
    if (!verification.verified) continue;
    verifiedEntries.push(toVinylAlbumEntry(cand, verification, opts.date));
  }

  const merge = mergeDiscoveredVinylAlbums(existingAlbums, verifiedEntries, maxAlbums);
  const catalogJson: VinylCatalogFile = merge.changed
    ? {
        schemaVersion: opts.existingCatalog.schemaVersion || '1.0',
        description:
          opts.existingCatalog.description ||
          'kraftwerk.site VINYL MOOD — RYM & AOTY acclaimed cult, indie, and art albums.',
        updatedAt: new Date().toISOString(),
        albums: merge.merged,
      }
    : opts.existingCatalog;

  return {
    scannedFeeds: feeds.length,
    fetchedItems: feedItems.length,
    extractedCandidates: extracted.length,
    qualifiedCandidates: qualified.length,
    verifiedCount: verifiedEntries.length,
    added: merge.added,
    totalAlbums: merge.merged.length,
    changed: merge.changed,
    catalogJson,
  };
}
