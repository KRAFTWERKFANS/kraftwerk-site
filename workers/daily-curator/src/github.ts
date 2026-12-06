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

export interface ExistingLibraryState {
  picks: StoredPick[];
  historicalUrls: Set<string>;
  latestFilePath?: string;
  latestDate?: string;
  filesLoaded: number;
}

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
    Authorization: `Bearer ${token}`,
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
 * Lists and loads existing JSON snapshots from `src/data/picks/*.json` in GitHub.
 * - Preserves all active picks from the latest snapshot (or union of legacy daily files).
 * - Aggregates every URL ever recorded across all snapshots into `historicalUrls` for strict dedupe.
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
    const apiBase = `https://api.github.com/repos/${opts.repo}`;
    const listRes = await fetchImpl(
      `${apiBase}/contents/src/data/picks?ref=${encodeURIComponent(opts.branch || 'main')}`,
      { headers: githubHeaders(opts.token) }
    );
    if (!listRes.ok) {
      return { picks: seedFallback, historicalUrls, filesLoaded: 0 };
    }
    const entries = (await listRes.json()) as Array<{ name?: string; path?: string; type?: string }>;
    const jsonFiles = entries
      .filter((e) => e.type === 'file' && e.name && e.name.endsWith('.json') && e.path)
      .sort((a, b) => (b.name || '').localeCompare(a.name || ''));

    if (jsonFiles.length === 0) {
      return { picks: seedFallback, historicalUrls, filesLoaded: 0 };
    }

    // Load newest snapshots (cap at 12 files to stay comfortably inside subrequest limits)
    const toLoad = jsonFiles.slice(0, 12);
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
      return { picks: seedFallback, historicalUrls, filesLoaded: 0 };
    }

    // Collect EVERY historical URL from all loaded snapshots
    for (const item of validLoaded) {
      for (const p of item.payload!.picks || []) {
        if (p.url) historicalUrls.add(canonicalizeUrl(p.url));
      }
    }

    const latest = validLoaded[0];
    const isContinuousLatest = latest.payload!.mode === 'continuous';
    const activeSources = isContinuousLatest ? [latest] : validLoaded;

    const byUrl = new Map<string, StoredPick>();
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
      filesLoaded: validLoaded.length,
    };
  } catch {
    return { picks: seedFallback, historicalUrls, filesLoaded: 0 };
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
    filesToCommit.push({ path: picksPath, content: opts.jsonContent, encoding: 'utf-8' });
  }
  if (opts.dailyEditionJsonContent) {
    filesToCommit.push({
      path: 'src/data/daily-edition.json',
      content: opts.dailyEditionJsonContent,
      encoding: 'utf-8',
    });
  }
  if (opts.extraFiles?.length) {
    filesToCommit.push(...opts.extraFiles);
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

  const treeEntries: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string }> = [];
  for (const file of filesToCommit) {
    const blobRes = await fetchImpl(`${apiBase}/git/blobs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        content: file.content,
        encoding: file.encoding || 'utf-8',
      }),
    });
    if (!blobRes.ok) {
      throw new Error(`GitHub blob create failed for ${file.path} (${blobRes.status}): ${await blobRes.text()}`);
    }
    const blobJson = (await blobRes.json()) as { sha: string };
    treeEntries.push({
      path: file.path,
      mode: '100644',
      type: 'blob',
      sha: blobJson.sha,
    });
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
  let commitMessage: string;
  if (opts.jsonContent && opts.dailyEditionJsonContent) {
    commitMessage = `curate(v5): ${opts.date} (+${addedCount} better picks, ${replacedCount} upgraded, total ${opts.pickCount} + daily cover${hasVinylUpdate ? ' + vinyl' : ''})`;
  } else if (opts.jsonContent) {
    commitMessage = `curate(v5): ${opts.date} (+${addedCount} better picks, ${replacedCount} upgraded, total ${opts.pickCount}${hasVinylUpdate ? ' + vinyl' : ''})`;
  } else if (opts.dailyEditionJsonContent) {
    commitMessage = `curate(cover): ${opts.date} rotate daily 4K archival cover${opts.coverTitle ? ` (${opts.coverTitle})` : ''}${hasVinylUpdate ? ' + vinyl' : ''}`;
  } else if (hasVinylUpdate) {
    commitMessage = `curate(vinyl): ${opts.date} append verified high-acclaim cult vinyl album`;
  } else {
    commitMessage = `curate(v5): ${opts.date} update catalog`;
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
