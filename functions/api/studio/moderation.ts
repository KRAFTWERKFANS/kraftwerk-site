import {
  deletePendingCurationReview,
  getCuratorTelemetry,
  getPendingCurationReview,
  jsonNoStore,
  listApprovedGuestbookNotes,
  listPendingCurationReviews,
  listPendingGuestbookNotes,
  listPickFeedbacks,
  listRecentFeedbacks,
  moderateGuestbookNote,
  PICK_FEEDBACK_PREFIX,
  removeApprovedGuestbookNote,
  SITE_ORIGIN,
  type CommunityEnv,
  type PendingCurationReviewRecord,
} from '../../../src/lib/community-core.ts';
import { getDomainMeta, type DomainId } from '../../../src/lib/categories.ts';
import {
  buildMarkdownDocument,
  commitFileToGitHub,
  encodeBase64Utf8,
  verifyRequestAuth,
} from '../../../src/lib/publish-core.ts';
import { DIMENSION_KEYS } from '../../../src/lib/rubric-core.ts';
import { buildArticleSlug, getBeijingDateString } from '../../../src/lib/telegram-editorial.ts';

const DEFAULT_GITHUB_REPO = 'KRAFTWERKFANS/kraftwerk-site';
const LATEST_INDEX_PATH = 'src/data/picks/latest-index.json';

export interface StudioModerationDeps {
  fetchImpl?: typeof fetch;
  nowMs?: number;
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

function canonicalizePickUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
    u.protocol = 'https:';
    u.hash = '';
    u.hostname = u.hostname.toLowerCase();
    if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
      u.pathname = u.pathname.slice(0, -1);
    }
    return u.toString();
  } catch {
    return rawUrl.trim();
  }
}

async function commitApprovedPickToLibrary(opts: {
  item: PendingCurationReviewRecord;
  repo: string;
  baseBranch: string;
  token: string;
  mode: 'direct' | 'pr';
  pagesDeployHookUrl?: string;
  fetchImpl: typeof fetch;
  nowMs: number;
}): Promise<{ path: string; commitUrl?: string; prUrl?: string; deployHookTriggered: boolean }> {
  const { item, repo, baseBranch, token, mode, fetchImpl, nowMs } = opts;
  const apiBase = `https://api.github.com/repos/${repo}`;
  const headers = {
    Authorization: `Bearer ${token.trim()}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'kraftwerk.site-studio/2.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  const getRes = await fetchImpl(
    `${apiBase}/contents/${LATEST_INDEX_PATH}?ref=${encodeURIComponent(baseBranch)}`,
    { headers }
  );
  if (!getRes.ok) {
    throw new Error(`Failed to fetch ${LATEST_INDEX_PATH} (${getRes.status}): ${await getRes.text()}`);
  }
  const fileData = (await getRes.json()) as { content?: string; encoding?: string };
  if (!fileData.content) {
    throw new Error(`Empty content returned for ${LATEST_INDEX_PATH}`);
  }
  const decoded =
    fileData.encoding === 'base64' ? decodeBase64Utf8(fileData.content) : fileData.content;
  const indexJson = JSON.parse(decoded) as {
    schemaVersion?: string;
    latestDate?: string;
    latestCoverDate?: string;
    latestEditionNumber?: string;
    updatedAt?: string;
    editions?: string[];
    totalPicks?: number;
    recentCoverIds?: string[];
    lastCoverKind?: string;
    historicalUrls?: string[];
    picks?: Array<Record<string, unknown>>;
  };

  const today = getBeijingDateString(nowMs);
  const canonUrl = canonicalizePickUrl(item.url);
  const existingPicks = Array.isArray(indexJson.picks) ? [...indexJson.picks] : [];
  const hostSlug = (item.sourceDomain || 'web').replace(/[^a-z0-9]+/g, '-');

  const newPickRecord: Record<string, unknown> = {
    id: `${today}-studio-${item.id.slice(-8)}-${hostSlug}`,
    title: item.title,
    author: item.author || item.sourceName,
    sourceName: item.sourceName,
    sourceDomain: item.sourceDomain,
    tier: item.tier || 'indie',
    url: canonUrl,
    publishedAt: item.publishedAt || today,
    domain: item.domain || 'tech',
    score: item.score,
    breakdown: item.breakdown,
    quotes: item.quotes,
    curatorNote: item.curatorNote,
    excerpt: item.excerpt || item.quotes.originality || item.quotes.evidence || '',
    ...(item.satireScene ? { satireScene: item.satireScene } : {}),
    readingMinutes: item.readingMinutes || 6,
    manuallyApproved: true,
  };

  const filteredPicks = existingPicks.filter(
    (p) => canonicalizePickUrl(String(p.url || '')) !== canonUrl
  );
  filteredPicks.push(newPickRecord);
  filteredPicks.sort((a, b) => {
    const scoreDiff = Number(b.score || 0) - Number(a.score || 0);
    if (scoreDiff !== 0) return scoreDiff;
    return String(b.publishedAt || '').localeCompare(String(a.publishedAt || ''));
  });

  const historicalUrls = Array.from(
    new Set([
      ...(Array.isArray(indexJson.historicalUrls) ? indexJson.historicalUrls : []),
      canonUrl,
    ])
  );

  const nextIndex = {
    ...indexJson,
    updatedAt: new Date(nowMs).toISOString(),
    totalPicks: filteredPicks.length,
    historicalUrls,
    picks: filteredPicks,
  };

  const commitRes = await commitFileToGitHub({
    repo,
    baseBranch,
    token,
    mode,
    filePath: LATEST_INDEX_PATH,
    contentBase64: encodeBase64Utf8(JSON.stringify(nextIndex, null, 2) + '\n'),
    commitMessage: `curate(studio): manually approve ${item.score.toFixed(2)} pick — ${item.title.slice(0, 60)}`,
    prTitle: `[Studio Approve ${item.score.toFixed(2)}] ${item.title}`,
    prBody: [
      `Manually approved in /studio from the 8.5–9.2 borderline review queue.`,
      '',
      `- URL: ${canonUrl}`,
      `- Score: **${item.score.toFixed(2)}** (${item.domain})`,
      `- Source: ${item.source}`,
    ].join('\n'),
    branchPrefix: `studio-pick/${item.id.slice(0, 24)}`,
    fetchImpl,
  });

  let deployHookTriggered = false;
  if (opts.pagesDeployHookUrl?.trim()) {
    try {
      const hookRes = await fetchImpl(opts.pagesDeployHookUrl.trim(), { method: 'POST' });
      deployHookTriggered = hookRes.ok;
    } catch {
      deployHookTriggered = false;
    }
  }

  return {
    path: LATEST_INDEX_PATH,
    commitUrl: commitRes.commitUrl,
    prUrl: commitRes.prUrl,
    deployHookTriggered,
  };
}

const DIM_LABELS: Record<(typeof DIMENSION_KEYS)[number], string> = {
  originality: '原创性 (25%)',
  evidence: '证据深度 (25%)',
  precision: '写作精度 (20%)',
  interdisciplinary: '跨学科/可读性 (15%)',
  longevity: '时效/耐读度 (15%)',
};

async function commitApprovedResearchDraft(opts: {
  item: PendingCurationReviewRecord;
  repo: string;
  baseBranch: string;
  token: string;
  mode: 'direct' | 'pr';
  fetchImpl: typeof fetch;
  nowMs: number;
}): Promise<{ path: string; slug: string; url: string; commitUrl?: string; prUrl?: string }> {
  const { item, repo, baseBranch, token, mode, fetchImpl, nowMs } = opts;
  const date = getBeijingDateString(nowMs);
  const domainMeta = getDomainMeta((item.domain || 'tech') as DomainId);
  const category = domainMeta?.zh || '随笔';
  const slug = buildArticleSlug(date, item.title, `studio-${item.id.slice(4, 12)}`, nowMs);

  const quoteLines = DIMENSION_KEYS.map((dim) => {
    const scoreVal = item.breakdown[dim];
    const quoteVal = item.quotes[dim] || '（未记录原句）';
    return `- **${DIM_LABELS[dim]} — ${scoreVal.toFixed(1)}**：> 「${quoteVal}」`;
  });

  const body = [
    `本草稿由主人于 \`/studio\` 人工确认收录（原评 **${item.score.toFixed(2)}**，落于 8.5–9.2 边界复核区间）。`,
    '',
    `## 原始材料`,
    `- 标题：[${item.title.replace(/[\[\]]/g, '')}](${item.url})`,
    `- 来源：${item.sourceName}（${item.kind === 'video' ? '视频' : '文章'}）`,
    `- 板块：${category}（\`${item.domain}\`）`,
    ...(item.researchQuery ? [`- 原始研究命题：${item.researchQuery}`] : []),
    ...(typeof item.contentCharCount === 'number' ? [`- 评估正文长度：${item.contentCharCount} 字符`] : []),
    '',
    `## 中文导读与摘要`,
    item.curatorNote || item.excerpt || '人工复核通过的高价值参考线索。',
    '',
    `## 5 维评分与原文引用证据`,
    ...quoteLines,
    ...(item.capReasons && item.capReasons.length > 0
      ? ['', `> 证据硬校验记录：${item.capReasons.join('；')}`]
      : []),
  ].join('\n');

  const doc = buildMarkdownDocument({
    title: `复核收录：${item.title}`.slice(0, 68),
    slug,
    date,
    category,
    tags: [category, '人工复核', '研究草稿'],
    summary: (item.curatorNote || item.excerpt || `人工确认收录 ${item.title}`).slice(0, 150),
    body,
    draft: true,
  });

  if (!doc.ok) {
    throw new Error(doc.error);
  }

  const commitRes = await commitFileToGitHub({
    repo,
    baseBranch,
    token,
    mode,
    filePath: doc.repoPath,
    contentBase64: encodeBase64Utf8(doc.markdown),
    commitMessage: `draft(studio-approve): ${doc.slug}`,
    prTitle: `[Studio Draft Approve ${item.score.toFixed(2)}] ${item.title}`,
    prBody: `Manually confirmed in /studio from 8.5–9.2 review queue.\n\n- Source URL: ${item.url}\n- Score: ${item.score.toFixed(2)}`,
    branchPrefix: `studio-draft/${doc.slug}`,
    fetchImpl,
  });

  return {
    path: doc.repoPath,
    slug: doc.slug,
    url: `${SITE_ORIGIN}/writing/${doc.slug}/`,
    commitUrl: commitRes.commitUrl,
    prUrl: commitRes.prUrl,
  };
}

/**
 * Private Studio Moderation, 8.5–9.2 Curation Confirmation & Feedback Inbox API (`/api/studio/moderation`).
 * Protected by BOTH `functions/api/_middleware.ts` AND an explicit auth check here.
 */
export async function handleStudioModerationGet(
  request: Request,
  env: CommunityEnv = {}
): Promise<Response> {
  const auth = await verifyRequestAuth(request, undefined, env.PUBLISH_TOKEN);
  if (!auth.authorized) {
    return jsonNoStore({ ok: false, error: 'Unauthorized' }, 401);
  }

  const [
    pendingCurationReviews,
    pendingNotes,
    approvedNotes,
    feedbacks,
    pickFeedbacks,
    curatorTelemetry,
  ] = await Promise.all([
    listPendingCurationReviews(env.COMMUNITY_KV, 60),
    listPendingGuestbookNotes(env.COMMUNITY_KV),
    listApprovedGuestbookNotes(env.COMMUNITY_KV),
    listRecentFeedbacks(env.COMMUNITY_KV, 50),
    listPickFeedbacks(env.COMMUNITY_KV, 50),
    getCuratorTelemetry(env.COMMUNITY_KV),
  ]);

  return jsonNoStore(
    {
      ok: true,
      kvBound: Boolean(env.COMMUNITY_KV),
      pendingCurationReviews,
      pendingNotes,
      approvedCount: approvedNotes.length,
      approvedNotes: approvedNotes.slice(0, 30),
      feedbacks,
      pickFeedbacks,
      curatorTelemetry,
    },
    200
  );
}

export async function handleStudioModerationPost(
  request: Request,
  env: CommunityEnv = {},
  deps: StudioModerationDeps = {}
): Promise<Response> {
  const auth = await verifyRequestAuth(request, undefined, env.PUBLISH_TOKEN);
  if (!auth.authorized) {
    return jsonNoStore({ ok: false, error: 'Unauthorized' }, 401);
  }

  if (!env.COMMUNITY_KV) {
    return jsonNoStore({ ok: false, error: 'COMMUNITY_KV is not bound.' }, 503);
  }

  const body = (await request.json().catch(() => ({}))) as {
    action?: string;
    id?: string;
    kvKey?: string;
    targetOverride?: 'picks' | 'research-draft';
  };
  const action = String(body.action || '').trim();
  const id = String(body.id || '').trim();

  if (action === 'approve_curation') {
    const keyOrId = String(body.kvKey || id).trim();
    if (!keyOrId) {
      return jsonNoStore({ ok: false, error: 'Missing curation review id or kvKey.' }, 400);
    }
    const item = await getPendingCurationReview(env.COMMUNITY_KV, keyOrId);
    if (!item) {
      return jsonNoStore({ ok: false, error: 'Pending curation review item not found.' }, 404);
    }

    const ghToken = env.GITHUB_TOKEN?.trim();
    if (!ghToken) {
      return jsonNoStore(
        { ok: false, error: 'Missing GITHUB_TOKEN environment variable for confirming curation.' },
        500
      );
    }
    const repo = env.GITHUB_REPO?.trim() || DEFAULT_GITHUB_REPO;
    const baseBranch = env.GITHUB_BRANCH?.trim() || 'main';
    const mode = env.PUBLISH_MODE === 'pr' ? 'pr' : 'direct';
    const fetchImpl = deps.fetchImpl ?? fetch;
    const nowMs = deps.nowMs ?? Date.now();
    const resolvedTarget =
      body.targetOverride === 'picks' || body.targetOverride === 'research-draft'
        ? body.targetOverride
        : item.target;

    try {
      if (resolvedTarget === 'picks') {
        const res = await commitApprovedPickToLibrary({
          item,
          repo,
          baseBranch,
          token: ghToken,
          mode,
          pagesDeployHookUrl: env.PAGES_DEPLOY_HOOK_URL,
          fetchImpl,
          nowMs,
        });
        await deletePendingCurationReview(env.COMMUNITY_KV, item.kvKey);
        return jsonNoStore(
          {
            ok: true,
            action,
            id: item.id,
            kvKey: item.kvKey,
            target: 'picks',
            path: res.path,
            commitUrl: res.commitUrl,
            prUrl: res.prUrl,
            deployHookTriggered: res.deployHookTriggered,
            item: { ...item, status: 'approved' },
          },
          200
        );
      } else {
        const res = await commitApprovedResearchDraft({
          item,
          repo,
          baseBranch,
          token: ghToken,
          mode,
          fetchImpl,
          nowMs,
        });
        await deletePendingCurationReview(env.COMMUNITY_KV, item.kvKey);
        return jsonNoStore(
          {
            ok: true,
            action,
            id: item.id,
            kvKey: item.kvKey,
            target: 'research-draft',
            path: res.path,
            slug: res.slug,
            url: res.url,
            commitUrl: res.commitUrl,
            prUrl: res.prUrl,
            item: { ...item, status: 'approved' },
          },
          200
        );
      }
    } catch (err) {
      return jsonNoStore(
        {
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to commit approved curation item.',
        },
        502
      );
    }
  }

  if (action === 'reject_curation') {
    const keyOrId = String(body.kvKey || id).trim();
    if (!keyOrId) {
      return jsonNoStore({ ok: false, error: 'Missing curation review id or kvKey.' }, 400);
    }
    const existing = await getPendingCurationReview(env.COMMUNITY_KV, keyOrId);
    if (!existing) {
      return jsonNoStore({ ok: false, error: 'Pending curation review item not found.' }, 404);
    }
    await deletePendingCurationReview(env.COMMUNITY_KV, existing.kvKey);
    return jsonNoStore(
      {
        ok: true,
        action,
        id: existing.id,
        kvKey: existing.kvKey,
        item: { ...existing, status: 'rejected' },
      },
      200
    );
  }

  if (action === 'approve' || action === 'reject') {
    if (!id) return jsonNoStore({ ok: false, error: 'Missing note id.' }, 400);
    const res = await moderateGuestbookNote(env.COMMUNITY_KV, { action, noteId: id });
    if (!res.ok) return jsonNoStore({ ok: false, error: res.error }, res.status);
    return jsonNoStore({ ok: true, action: res.action, note: res.note }, 200);
  }

  if (action === 'delete_approved') {
    if (!id) return jsonNoStore({ ok: false, error: 'Missing note id.' }, 400);
    await removeApprovedGuestbookNote(env.COMMUNITY_KV, id);
    return jsonNoStore({ ok: true, action, id }, 200);
  }

  if (action === 'delete_feedback') {
    const kvKey = String(body.kvKey || '').trim();
    if (!kvKey.startsWith('feedback:')) {
      return jsonNoStore({ ok: false, error: 'Invalid feedback key.' }, 400);
    }
    await env.COMMUNITY_KV.delete(kvKey);
    return jsonNoStore({ ok: true, action, kvKey }, 200);
  }

  if (action === 'delete_pick_feedback') {
    const kvKey = String(body.kvKey || '').trim();
    if (!kvKey.startsWith(PICK_FEEDBACK_PREFIX)) {
      return jsonNoStore({ ok: false, error: 'Invalid pick feedback key.' }, 400);
    }
    await env.COMMUNITY_KV.delete(kvKey);
    return jsonNoStore({ ok: true, action, kvKey }, 200);
  }

  return jsonNoStore({ ok: false, error: 'Unknown moderation action.' }, 400);
}

export const onRequestGet: PagesFunction<CommunityEnv> = (context) =>
  handleStudioModerationGet(context.request, context.env);

export const onRequestPost: PagesFunction<CommunityEnv> = (context) =>
  handleStudioModerationPost(context.request, context.env);
