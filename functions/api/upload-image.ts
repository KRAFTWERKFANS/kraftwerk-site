import {
  commitFileToGitHub,
  encodeBase64Bytes,
  validateImageUpload,
  verifyRequestAuth,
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
    const contentType = context.request.headers.get('content-type') || '';
    let filename = '';
    let contentBase64 = '';
    let byteLength = 0;
    let bodyToken: string | undefined;

    if (contentType.includes('multipart/form-data')) {
      const formData = await context.request.formData();
      const file = formData.get('file');
      bodyToken = typeof formData.get('token') === 'string' ? String(formData.get('token')) : undefined;
      if (!(file instanceof File)) {
        return json({ ok: false, error: 'Missing file field in multipart upload.' }, 400);
      }
      filename = file.name;
      const bytes = new Uint8Array(await file.arrayBuffer());
      byteLength = bytes.byteLength;
      contentBase64 = encodeBase64Bytes(bytes);
    } else {
      const body = (await context.request.json()) as {
        filename?: string;
        contentBase64?: string;
        token?: string;
      };
      filename = String(body?.filename || '');
      contentBase64 = String(body?.contentBase64 || '');
      bodyToken = body?.token;
      byteLength = Math.floor((contentBase64.replace(/=+$/, '').length * 3) / 4);
    }

    const auth = await verifyRequestAuth(context.request, bodyToken, context.env.PUBLISH_TOKEN);
    if (!auth.authorized) {
      return json({ ok: false, error: auth.reason || 'Unauthorized' }, 401);
    }

    const validated = validateImageUpload(filename, byteLength);
    if (!validated.ok) {
      return json({ ok: false, error: validated.error }, validated.status);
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
      filePath: validated.relativeRepoPath,
      contentBase64,
      commitMessage: `upload(image): ${validated.safeFilename}`,
      prTitle: `Upload image: ${validated.safeFilename}`,
      branchPrefix: 'writing-img',
    });

    return json({
      ok: true,
      mode: result.mode,
      path: validated.relativeRepoPath,
      url: validated.publicUrl,
      commitUrl: result.commitUrl,
      prUrl: result.prUrl,
    });
  } catch (err) {
    return json(
      { ok: false, error: err instanceof Error ? err.message : 'Unexpected upload error.' },
      500
    );
  }
};
