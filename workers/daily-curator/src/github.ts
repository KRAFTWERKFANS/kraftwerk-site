/**
 * github.ts — Commit copyright-safe daily picks JSON to GitHub repo
 * via Pull Request (CURATOR_MODE=pr, default) or direct commit (CURATOR_MODE=direct).
 */

export interface CommitPicksOptions {
  repo: string;
  baseBranch: string;
  token: string;
  mode: 'pr' | 'direct';
  date: string;
  jsonContent: string;
  pickCount: number;
}

function encodeBase64Utf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export async function commitDailyPicksToGitHub(opts: CommitPicksOptions): Promise<{
  mode: 'pr' | 'direct';
  branch: string;
  path: string;
  commitUrl?: string;
  prUrl?: string;
}> {
  const apiBase = `https://api.github.com/repos/${opts.repo}`;
  const filePath = `src/data/picks/${opts.date}.json`;
  const headers = {
    Authorization: `Bearer ${opts.token}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'kraftwerk-daily-curator/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  let targetBranch = opts.baseBranch || 'main';

  if (opts.mode === 'pr') {
    const refRes = await fetch(`${apiBase}/git/ref/heads/${encodeURIComponent(targetBranch)}`, {
      headers,
    });
    if (!refRes.ok) {
      throw new Error(`GitHub ref lookup failed (${refRes.status}): ${await refRes.text()}`);
    }
    const refJson = (await refRes.json()) as { object: { sha: string } };
    const newBranch = `curator/${opts.date}-${Date.now().toString(36)}`;
    const createRes = await fetch(`${apiBase}/git/refs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ref: `refs/heads/${newBranch}`,
        sha: refJson.object.sha,
      }),
    });
    if (!createRes.ok) {
      throw new Error(`GitHub branch create failed (${createRes.status}): ${await createRes.text()}`);
    }
    targetBranch = newBranch;
  }

  let existingSha: string | undefined;
  const checkRes = await fetch(
    `${apiBase}/contents/${filePath}?ref=${encodeURIComponent(targetBranch)}`,
    { headers }
  );
  if (checkRes.ok) {
    const existing = (await checkRes.json()) as { sha?: string };
    existingSha = existing.sha;
  }

  const putRes = await fetch(`${apiBase}/contents/${filePath}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      message: `curate(picks): ${opts.date} (${opts.pickCount} picks >9.0)`,
      content: encodeBase64Utf8(opts.jsonContent),
      branch: targetBranch,
      ...(existingSha ? { sha: existingSha } : {}),
    }),
  });
  if (!putRes.ok) {
    throw new Error(`GitHub Contents PUT failed (${putRes.status}): ${await putRes.text()}`);
  }
  const putJson = (await putRes.json()) as { commit?: { html_url?: string } };

  let prUrl: string | undefined;
  if (opts.mode === 'pr') {
    const prRes = await fetch(`${apiBase}/pulls`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        title: `Curated Library Update — ${opts.date} (${opts.pickCount} essays >9.0/10)`,
        head: targetBranch,
        base: opts.baseBranch || 'main',
        body: [
          `Automated daily curation run for **${opts.date}**.`,
          '',
          `- File: \`${filePath}\``,
          `- Selected essays: **${opts.pickCount}** (8 domains × Top 10, strictly > 9.0/10, copyright-safe summaries + direct links only)`,
          '- Merge this PR to trigger Cloudflare Pages rebuild.',
        ].join('\n'),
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
    path: filePath,
    commitUrl: putJson.commit?.html_url,
    prUrl,
  };
}
