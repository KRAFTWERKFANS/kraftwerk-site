/**
 * github.ts (V4) — Atomically commit copyright-safe daily picks JSON,
 * daily-edition.json (daily single cover + content-synced mural), and any
 * optional generated daily mural assets to GitHub in ONE commit via Git Data API.
 * Supports Pull Request mode (CURATOR_MODE=pr, default) or direct commit (direct).
 */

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
  jsonContent: string;
  pickCount: number;
  dailyEditionJsonContent?: string;
  coverTitle?: string;
  muralThemeTitle?: string;
  extraFiles?: ExtraCommitFile[];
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
    'User-Agent': 'kraftwerk-daily-curator/4.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

/**
 * Fetches and parses a JSON file from the target GitHub repo branch
 * (e.g. `src/data/daily-edition.json` to read recentCoverIds, or `src/data/covers.json`).
 * Returns null gracefully if missing or inaccessible.
 */
export async function fetchRepoJsonFile<T>(opts: {
  repo: string;
  branch: string;
  path: string;
  token: string;
}): Promise<T | null> {
  try {
    const apiBase = `https://api.github.com/repos/${opts.repo}`;
    const res = await fetch(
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

export async function commitDailyPicksToGitHub(opts: CommitPicksOptions): Promise<{
  mode: 'pr' | 'direct';
  branch: string;
  path: string;
  updatedPaths: string[];
  commitUrl?: string;
  prUrl?: string;
}> {
  const apiBase = `https://api.github.com/repos/${opts.repo}`;
  const picksPath = `src/data/picks/${opts.date}.json`;
  const headers = githubHeaders(opts.token);

  const filesToCommit: ExtraCommitFile[] = [
    { path: picksPath, content: opts.jsonContent, encoding: 'utf-8' },
  ];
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
  const refRes = await fetch(`${apiBase}/git/ref/heads/${encodeURIComponent(baseBranch)}`, {
    headers,
  });
  if (!refRes.ok) {
    throw new Error(`GitHub ref lookup failed (${refRes.status}): ${await refRes.text()}`);
  }
  const refJson = (await refRes.json()) as { object: { sha: string } };
  const baseCommitSha = refJson.object.sha;

  // Read base commit to obtain its tree SHA
  const commitInfoRes = await fetch(`${apiBase}/git/commits/${baseCommitSha}`, { headers });
  if (!commitInfoRes.ok) {
    throw new Error(`GitHub commit lookup failed (${commitInfoRes.status}): ${await commitInfoRes.text()}`);
  }
  const commitInfo = (await commitInfoRes.json()) as { tree: { sha: string } };

  let targetBranch = baseBranch;
  if (opts.mode === 'pr') {
    const newBranch = `curator/${opts.date}-${Date.now().toString(36)}`;
    const createRes = await fetch(`${apiBase}/git/refs`, {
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

  // Create Git blobs for each file so all files land in ONE atomic commit
  const treeEntries: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string }> = [];
  for (const file of filesToCommit) {
    const blobRes = await fetch(`${apiBase}/git/blobs`, {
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

  const treeRes = await fetch(`${apiBase}/git/trees`, {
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

  const commitMessage = opts.dailyEditionJsonContent
    ? `curate(edition): ${opts.date} (${opts.pickCount} picks >9.0 + daily cover & mural)`
    : `curate(picks): ${opts.date} (${opts.pickCount} picks >9.0)`;

  const newCommitRes = await fetch(`${apiBase}/git/commits`, {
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

  const updateRefRes = await fetch(`${apiBase}/git/refs/heads/${encodeURIComponent(targetBranch)}`, {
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
      `Automated daily edition run for **${opts.date}**.`,
      '',
      `- Updated files: ${updatedPaths.map((p) => `\`${p}\``).join(', ')}`,
      `- Selected essays: **${opts.pickCount}** (8 domains × Top 10, strictly > 9.0/10, copyright-safe summaries + direct links only)`,
    ];
    if (opts.coverTitle) prLines.push(`- Daily 4K Cover: **${opts.coverTitle}**`);
    if (opts.muralThemeTitle) prLines.push(`- Daily Mural Theme: **${opts.muralThemeTitle}**`);
    prLines.push('- Merge this PR to trigger Cloudflare Pages rebuild.');

    const prRes = await fetch(`${apiBase}/pulls`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: `Daily Edition Update — ${opts.date} (${opts.pickCount} essays + cover & mural)`,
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

  return {
    mode: opts.mode,
    branch: targetBranch,
    path: picksPath,
    updatedPaths,
    commitUrl: newCommitJson.html_url,
    prUrl,
  };
}
