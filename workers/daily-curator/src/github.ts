/**
 * github.ts (V5) — GitHub Git Data API integration for continuous discovery:
 * 1. Read existing curated library files under `src/data/picks/*.json` to preserve all
 *    existing high-score essays and build a complete historical URL deduplication set.
 * 2. Atomically commit only changed files (picks JSON and/or daily-edition.json) in ONE
 *    commit (default `direct` to main, or `pr`).
 * 3. Optionally trigger a Cloudflare Pages Deploy Hook (`PAGES_DEPLOY_HOOK_URL`) after commit.
 */

import { canonicalizeUrl } from './filters.ts';
import type { StoredPick } from './pipeline.ts';

export interface ExtraCommitFile {
  path: string;
  content: string;
  encoding?: 'utf-8' | 'base64';
  /**
   * When true (or automatically for non-primary UTF-8 extraFiles), embed content directly
   * in GitHub's `POST /git/trees` payload instead of spending an extra `POST /git/blobs` subrequest.
   */
  inlineTree?: boolean;
}

export interface CommitPicksOptions {
  repo: string;
  baseBranch: string;
  token: string;
  mode: 'pr' | 'direct';
  date: string;
  jsonContent?: string;
  picksPath?: string;
  pickCount: number;
  addedCount?: number;
  replacedCount?: number;
  dailyEditionJsonContent?: string;
  coverTitle?: string;
  extraFiles?: ExtraCommitFile[];
  pagesDeployHookUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface LatestPicksIndexFile {
  schemaVersion: string;
  latestDate: string;
  latestCoverDate?: string;
  latestEditionNumber: string;
  updatedAt: string;
  editions: string[];
  totalPicks: number;
  recentCoverIds?: string[];
  lastCoverKind?: string;
  historicalUrls: string[];
  picks: StoredPick[];
}

export interface ExistingLibraryState {
  picks: StoredPick[];
  historicalUrls: Set<string>;
  latestFilePath?: string;
  latestDate?: string;
  latestCoverDate?: string;
  latestEditionNumber?: string;
  editions: string[];
  recentCoverIds?: string[];
  lastCoverKind?: string;
  filesLoaded: number;
  usedIndex: boolean;
}

const DATE_JSON_RE = /^\d{4}-\d{2}-\d{2}\.json$/;

interface PicksFilePayload {
  date?: string;
  mode?: 'daily' | 'continuous';
  picks?: StoredPick[];
}

function decodeBase64Utf8(base64: string): string {
  const clean = base64.replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function githubHeaders(token: string) {
  return {
    Authorization: `Bearer ${token.trim()}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'kraftwerk-daily-curator/5.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

/**
 * Fetches and parses a JSON file from the target GitHub repo branch.
 * Returns null gracefully if missing or inaccessible.
 */
export async function fetchRepoJsonFile<T>(opts: {
  repo: string;
  branch: string;
  path: string;
  token: string;
  fetchImpl?: typeof fetch;
}): Promise<T | null> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    const apiBase = `https://api.github.com/repos/${opts.repo}`;
    const res = await fetchImpl(
      `${apiBase}/contents/${opts.path}?ref=${encodeURIComponent(opts.branch || 'main')}`,
      { headers: githubHeaders(opts.token) }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { content?: string; encoding?: string };
    if (!data.content) return null;
    const text = data.encoding === 'base64' ? decodeBase64Utf8(data.content) : data.content;
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/**
 * Loads existing library state from GitHub in a SINGLE subrequest by prioritizing
 * `src/data/picks/latest-index.json`. Falls back to loading the newest 2 dated JSON
 * snapshots only if `latest-index.json` does not exist yet.
 */
export async function fetchExistingPicksFromGitHub(opts: {
  repo: string;
  branch: string;
  token: string;
  fallbackPicks?: readonly StoredPick[];
  fetchImpl?: typeof fetch;
}): Promise<ExistingLibraryState> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const historicalUrls = new Set<string>();
  const seedFallback = (opts.fallbackPicks || []).map((p) => ({ ...p }));
  for (const p of seedFallback) {
    if (p.url) historicalUrls.add(canonicalizeUrl(p.url));
  }

  try {
    // Fast path: 1 single GitHub request for latest-index.json
    const indexPayload = await fetchRepoJsonFile<LatestPicksIndexFile>({
      repo: opts.repo,
      branch: opts.branch,
      path: 'src/data/picks/latest-index.json',
      token: opts.token,
      fetchImpl,
    });
    if (indexPayload && Array.isArray(indexPayload.picks) && indexPayload.picks.length > 0) {
      for (const u of indexPayload.historicalUrls || []) {
        if (u) historicalUrls.add(canonicalizeUrl(u));
      }
      for (const p of indexPayload.picks) {
        if (p.url) historicalUrls.add(canonicalizeUrl(p.url));
      }
      return {
        picks: indexPayload.picks.map((p) => ({ ...p })),
        historicalUrls,
        latestFilePath: 'src/data/picks/latest-index.json',
        latestDate: indexPayload.latestDate,
        latestCoverDate: indexPayload.latestCoverDate || indexPayload.latestDate,
        latestEditionNumber: indexPayload.latestEditionNumber,
        editions: Array.isArray(indexPayload.editions) ? indexPayload.editions : [],
        recentCoverIds: indexPayload.recentCoverIds,
        lastCoverKind: indexPayload.lastCoverKind,
        filesLoaded: 1,
        usedIndex: true,
      };
    }

    // Fallback path: list directory & load at most 2 newest dated files (keeps subrequests <= 3)
    const apiBase = `https://api.github.com/repos/${opts.repo}`;
    const listRes = await fetchImpl(
      `${apiBase}/contents/src/data/picks?ref=${encodeURIComponent(opts.branch || 'main')}`,
      { headers: githubHeaders(opts.token) }
    );
    if (!listRes.ok) {
      return { picks: seedFallback, historicalUrls, editions: [], filesLoaded: 0, usedIndex: false };
    }
    const entries = (await listRes.json()) as Array<{ name?: string; path?: string; type?: string }>;
    const jsonFiles = entries
      .filter((e) => e.type === 'file' && e.name && DATE_JSON_RE.test(e.name) && e.path)
      .sort((a, b) => (b.name || '').localeCompare(a.name || ''));

    if (jsonFiles.length === 0) {
      return { picks: seedFallback, historicalUrls, editions: [], filesLoaded: 0, usedIndex: false };
    }

    const editions = jsonFiles.map((f) => f.name!.replace(/\.json$/, ''));
    const toLoad = jsonFiles.slice(0, 2);
    const loadedPayloads = await Promise.all(
      toLoad.map(async (f) => ({
        path: f.path!,
        payload: await fetchRepoJsonFile<PicksFilePayload>({
          repo: opts.repo,
          branch: opts.branch,
          path: f.path!,
          token: opts.token,
          fetchImpl,
        }),
      }))
    );

    const validLoaded = loadedPayloads.filter((x) => x.payload && Array.isArray(x.payload.picks));
    if (validLoaded.length === 0) {
      return { picks: seedFallback, historicalUrls, editions, filesLoaded: 0, usedIndex: false };
    }

    for (const item of validLoaded) {
      for (const p of item.payload!.picks || []) {
        if (p.url) historicalUrls.add(canonicalizeUrl(p.url));
      }
    }

    const latest = validLoaded[0];
    const isContinuousLatest = latest.payload!.mode === 'continuous';
    const activeSources = isContinuousLatest ? [latest] : validLoaded;

    const byUrl = new Map<string, StoredPick>();
    for (const p of seedFallback) {
      byUrl.set(canonicalizeUrl(p.url), p);
    }
    for (const src of activeSources) {
      for (const p of src.payload!.picks || []) {
        const canon = canonicalizeUrl(p.url);
        const existing = byUrl.get(canon);
        if (!existing || p.score > existing.score) {
          byUrl.set(canon, { ...p, url: p.url });
        }
      }
    }

    return {
      picks: Array.from(byUrl.values()).sort((a, b) => b.score - a.score),
      historicalUrls,
      latestFilePath: latest.path,
      latestDate: latest.payload!.date,
      editions,
      filesLoaded: validLoaded.length,
      usedIndex: false,
    };
  } catch {
    return { picks: seedFallback, historicalUrls, editions: [], filesLoaded: 0, usedIndex: false };
  }
}

export async function triggerPagesDeployHook(
  hookUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<boolean> {
  if (!hookUrl || !/^https:\/\/api\.cloudflare\.com\//i.test(hookUrl.trim())) {
    return false;
  }
  try {
    const res = await fetchImpl(hookUrl.trim(), { method: 'POST' });
    return res.ok;
  } catch {
    return false;
  }
}

export async function commitDailyPicksToGitHub(opts: CommitPicksOptions): Promise<{
  mode: 'pr' | 'direct';
  branch: string;
  path: string;
  updatedPaths: string[];
  commitUrl?: string;
  prUrl?: string;
  deployHookTriggered: boolean;
}> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const apiBase = `https://api.github.com/repos/${opts.repo}`;
  const picksPath = opts.picksPath || `src/data/picks/${opts.date}.json`;
  const headers = githubHeaders(opts.token);

  const filesToCommit: ExtraCommitFile[] = [];
  if (opts.jsonContent) {
    // Primary daily issue JSON goes via `/git/blobs` (1 subrequest; preserves blob audit trail)
    filesToCommit.push({
      path: picksPath,
      content: opts.jsonContent,
      encoding: 'utf-8',
      inlineTree: false,
    });
  }
  if (opts.dailyEditionJsonContent) {
    filesToCommit.push({
      path: 'src/data/daily-edition.json',
      content: opts.dailyEditionJsonContent,
      encoding: 'utf-8',
      inlineTree: true,
    });
  }
  if (opts.extraFiles?.length) {
    for (const f of opts.extraFiles) {
      filesToCommit.push({
        ...f,
        inlineTree: f.encoding === 'base64' ? false : (f.inlineTree ?? true),
      });
    }
  }

  const baseBranch = opts.baseBranch || 'main';
  if (filesToCommit.length === 0) {
    return {
      mode: opts.mode,
      branch: baseBranch,
      path: picksPath,
      updatedPaths: [],
      deployHookTriggered: false,
    };
  }

  const refRes = await fetchImpl(`${apiBase}/git/ref/heads/${encodeURIComponent(baseBranch)}`, {
    headers,
  });
  if (!refRes.ok) {
    throw new Error(`GitHub ref lookup failed (${refRes.status}): ${await refRes.text()}`);
  }
  const refJson = (await refRes.json()) as { object: { sha: string } };
  const baseCommitSha = refJson.object.sha;

  const commitInfoRes = await fetchImpl(`${apiBase}/git/commits/${baseCommitSha}`, { headers });
  if (!commitInfoRes.ok) {
    throw new Error(`GitHub commit lookup failed (${commitInfoRes.status}): ${await commitInfoRes.text()}`);
  }
  const commitInfo = (await commitInfoRes.json()) as { tree: { sha: string } };

  let targetBranch = baseBranch;
  if (opts.mode === 'pr') {
    const newBranch = `curator/${opts.date}-${Date.now().toString(36)}`;
    const createRes = await fetchImpl(`${apiBase}/git/refs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ref: `refs/heads/${newBranch}`,
        sha: baseCommitSha,
      }),
    });
    if (!createRes.ok) {
      throw new Error(`GitHub branch create failed (${createRes.status}): ${await createRes.text()}`);
    }
    targetBranch = newBranch;
  }

  type GitTreeEntry =
    | { path: string; mode: '100644'; type: 'blob'; sha: string }
    | { path: string; mode: '100644'; type: 'blob'; content: string };

  const treeEntries: GitTreeEntry[] = new Array(filesToCommit.length);
  const blobUploadIndices: number[] = [];

  for (let i = 0; i < filesToCommit.length; i += 1) {
    const file = filesToCommit[i];
    const useInline = file.encoding !== 'base64' && file.inlineTree === true;
    if (useInline) {
      treeEntries[i] = {
        path: file.path,
        mode: '100644',
        type: 'blob',
        content: file.content,
      };
    } else {
      blobUploadIndices.push(i);
    }
  }

  // Upload required blobs (binary PNG base64 assets + primary daily picks JSON) with bounded concurrency
  const BLOB_CONCURRENCY = 3;
  let uploadCursor = 0;
  async function uploadBlobWorker(): Promise<void> {
    while (true) {
      const pos = uploadCursor;
      if (pos >= blobUploadIndices.length) return;
      uploadCursor += 1;
      const fileIdx = blobUploadIndices[pos];
      const file = filesToCommit[fileIdx];
      const blobRes = await fetchImpl(`${apiBase}/git/blobs`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          content: file.content,
          encoding: file.encoding || 'utf-8',
        }),
      });
      if (!blobRes.ok) {
        throw new Error(
          `GitHub blob create failed for ${file.path} (${blobRes.status}): ${await blobRes.text()}`
        );
      }
      const blobJson = (await blobRes.json()) as { sha: string };
      treeEntries[fileIdx] = {
        path: file.path,
        mode: '100644',
        type: 'blob',
        sha: blobJson.sha,
      };
    }
  }

  const workerCount = Math.min(BLOB_CONCURRENCY, blobUploadIndices.length);
  if (workerCount > 0) {
    await Promise.all(Array.from({ length: workerCount }, () => uploadBlobWorker()));
  }

  const treeRes = await fetchImpl(`${apiBase}/git/trees`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      base_tree: commitInfo.tree.sha,
      tree: treeEntries,
    }),
  });
  if (!treeRes.ok) {
    throw new Error(`GitHub tree create failed (${treeRes.status}): ${await treeRes.text()}`);
  }
  const treeJson = (await treeRes.json()) as { sha: string };

  const addedCount = opts.addedCount ?? 0;
  const replacedCount = opts.replacedCount ?? 0;
  const hasVinylUpdate = Boolean(
    opts.extraFiles?.some((f) => f.path === 'src/data/vinyl-albums.json')
  );
  const artworkImageCount = (opts.extraFiles ?? []).filter(
    (f) => f.encoding === 'base64' && f.path.startsWith('public/daily/')
  ).length;
  const artworkSuffix = artworkImageCount > 0 ? ` + ${artworkImageCount} Moebius artworks` : '';
  let commitMessage: string;
  if (opts.jsonContent && opts.dailyEditionJsonContent) {
    commitMessage = `curate(v5): ${opts.date} (+${addedCount} better picks, ${replacedCount} upgraded, total ${opts.pickCount} + daily cover${artworkSuffix}${hasVinylUpdate ? ' + vinyl' : ''})`;
  } else if (opts.jsonContent) {
    commitMessage = `curate(v5): ${opts.date} (+${addedCount} better picks, ${replacedCount} upgraded, total ${opts.pickCount}${artworkSuffix}${hasVinylUpdate ? ' + vinyl' : ''})`;
  } else if (opts.dailyEditionJsonContent) {
    commitMessage = `curate(cover): ${opts.date} rotate daily 4K archival cover${opts.coverTitle ? ` (${opts.coverTitle})` : ''}${artworkSuffix}${hasVinylUpdate ? ' + vinyl' : ''}`;
  } else if (hasVinylUpdate) {
    commitMessage = `curate(vinyl): ${opts.date} append verified high-acclaim cult vinyl album`;
  } else {
    commitMessage = `curate(v5): ${opts.date} update catalog${artworkSuffix}`;
  }

  const newCommitRes = await fetchImpl(`${apiBase}/git/commits`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      message: commitMessage,
      tree: treeJson.sha,
      parents: [baseCommitSha],
    }),
  });
  if (!newCommitRes.ok) {
    throw new Error(`GitHub commit create failed (${newCommitRes.status}): ${await newCommitRes.text()}`);
  }
  const newCommitJson = (await newCommitRes.json()) as { sha: string; html_url?: string };

  const updateRefRes = await fetchImpl(`${apiBase}/git/refs/heads/${encodeURIComponent(targetBranch)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      sha: newCommitJson.sha,
      force: false,
    }),
  });
  if (!updateRefRes.ok) {
    throw new Error(`GitHub ref update failed (${updateRefRes.status}): ${await updateRefRes.text()}`);
  }

  const updatedPaths = filesToCommit.map((f) => f.path);

  let prUrl: string | undefined;
  if (opts.mode === 'pr') {
    const prLines = [
      `Automated continuous discovery update for **${opts.date}**.`,
      '',
      `- Updated files: ${updatedPaths.map((p) => `\`${p}\``).join(', ')}`,
      `- Library size: **${opts.pickCount}** (+${addedCount} new >9.0 essays, ${replacedCount} replaced lower-scored entries)`,
    ];
    if (opts.coverTitle) prLines.push(`- Daily 4K Cover: **${opts.coverTitle}**`);
    prLines.push('- Merge this PR to trigger Cloudflare Pages rebuild.');

    const prRes = await fetchImpl(`${apiBase}/pulls`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: `Continuous Discovery Update — ${opts.date} (+${addedCount} essays)`,
        head: targetBranch,
        base: baseBranch,
        body: prLines.join('\n'),
      }),
    });
    if (!prRes.ok) {
      throw new Error(`GitHub PR creation failed (${prRes.status}): ${await prRes.text()}`);
    }
    const prJson = (await prRes.json()) as { html_url?: string };
    prUrl = prJson.html_url;
  }

  let deployHookTriggered = false;
  if (opts.mode === 'direct' && opts.pagesDeployHookUrl) {
    deployHookTriggered = await triggerPagesDeployHook(opts.pagesDeployHookUrl, fetchImpl);
  }

  return {
    mode: opts.mode,
    branch: targetBranch,
    path: picksPath,
    updatedPaths,
    commitUrl: newCommitJson.html_url,
    prUrl,
    deployHookTriggered,
  };
}
