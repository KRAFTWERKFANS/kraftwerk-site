import {
  buildMarkdownDocument,
  commitFileToGitHub,
  encodeBase64Utf8,
  verifyRequestAuth,
  type PublishPayload,
} from '../../src/lib/publish-core.ts';

interface Env {
  PUBLISH_TOKEN?: string;
  GITHUB_TOKEN?: string;
  GITHUB_REPO?: string;
  GITHUB_BRANCH?: string;
  PUBLISH_MODE?: 'direct' | 'pr';
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  try {
    const payload = (await context.request.json()) as PublishPayload;
    const auth = await verifyRequestAuth(
      context.request,
      payload?.token,
      context.env.PUBLISH_TOKEN
    );
    if (!auth.authorized) {
      return json({ ok: false, error: auth.reason || 'Unauthorized' }, 401);
    }

    const doc = buildMarkdownDocument(payload);
    if (!doc.ok) {
      return json({ ok: false, error: doc.error }, doc.status);
    }

    const repo = context.env.GITHUB_REPO?.trim();
    const ghToken = context.env.GITHUB_TOKEN?.trim();
    if (!repo || !ghToken) {
      return json(
        { ok: false, error: 'Missing GITHUB_REPO or GITHUB_TOKEN environment variables.' },
        500
      );
    }

    const mode = context.env.PUBLISH_MODE === 'pr' ? 'pr' : 'direct';
    const baseBranch = context.env.GITHUB_BRANCH?.trim() || 'main';
    const result = await commitFileToGitHub({
      repo,
      baseBranch,
      token: ghToken,
      mode,
      filePath: doc.repoPath,
      contentBase64: encodeBase64Utf8(doc.markdown),
      commitMessage: `publish(writing): ${doc.slug}`,
      prTitle: `Publish article: ${payload.title}`,
      prBody: `Published via private writing workbench.\n\n- Slug: \`${doc.slug}\`\n- Path: \`${doc.repoPath}\``,
      branchPrefix: `writing/${doc.slug}`,
    });

    return json({
      ok: true,
      mode: result.mode,
      slug: doc.slug,
      path: result.path,
      branch: result.branch,
      url: `/writing/${doc.slug}`,
      commitUrl: result.commitUrl,
      prUrl: result.prUrl,
    });
  } catch (err) {
    return json(
      { ok: false, error: err instanceof Error ? err.message : 'Unexpected publish error.' },
      500
    );
  }
};
