/**
 * Authenticated Research-to-Draft API (`POST /api/research-draft`).
 *
 * Protected by:
 *  1) `functions/api/_middleware.ts` (requires valid studio session cookie or Bearer PUBLISH_TOKEN)
 *  2) Defense-in-depth `verifyRequestAuth` inside this handler (supports session cookie, Bearer, or body token)
 *
 * Pipeline:
 *  - Tavily (`TAVILY_API_KEY`): searches the web for 5 articles + 3 videos as raw materials.
 *  - Gemini (`LLM_API_KEY`, fallback deterministic): applies the exact 5-dimension weighted rubric
 *    (originality 25%, evidence 25%, precision 20%, interdisciplinary 15%, longevity 15%, threshold > 9.0),
 *    filters fluff, writes Chinese summaries, and composes a structured Markdown draft with
 *    `<u class="kw-key">...</u>` and `**bold key paragraphs**`.
 *  - Optionally commits `src/content/writing/<slug>.md` to GitHub when `save: true`.
 */

import {
  buildMarkdownDocument,
  commitFileToGitHub,
  encodeBase64Utf8,
  verifyRequestAuth,
} from '../../src/lib/publish-core.ts';
import {
  enqueueCurationReviewItem,
  jsonNoStore,
  SITE_ORIGIN,
  type KVNamespaceLike,
} from '../../src/lib/community-core.ts';
import { runResearchToDraft } from '../../src/lib/research-curator.ts';
import { REVIEW_BAND_MIN_SCORE, STRICT_SCORE_THRESHOLD } from '../../src/lib/rubric-core.ts';

export interface ResearchDraftEnv {
  COMMUNITY_KV?: KVNamespaceLike;
  PUBLISH_TOKEN?: string;
  TAVILY_API_KEY?: string;
  LLM_API_KEY?: string;
  LLM_MODEL?: string;
  GITHUB_TOKEN?: string;
  GITHUB_REPO?: string;
  GITHUB_BRANCH?: string;
  PUBLISH_MODE?: 'direct' | 'pr';
}

export interface ResearchDraftDeps {
  fetchImpl?: typeof fetch;
  nowMs?: number;
}

interface ResearchDraftRequestBody {
  query?: string;
  save?: boolean;
  draft?: boolean;
  articleLimit?: number;
  videoLimit?: number;
  threshold?: number;
  token?: string;
}

const DEFAULT_GITHUB_REPO = 'KRAFTWERKFANS/kraftwerk-site';

export async function handleResearchDraftPost(
  request: Request,
  env: ResearchDraftEnv = {},
  deps: ResearchDraftDeps = {}
): Promise<Response> {
  if (request.method.toUpperCase() !== 'POST') {
    return jsonNoStore({ ok: false, error: 'Method not allowed.' }, 405);
  }

  let payload: ResearchDraftRequestBody;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonNoStore({ ok: false, error: 'Invalid JSON request body.' }, 400);
    }
    payload = parsed as ResearchDraftRequestBody;
  } catch {
    return jsonNoStore({ ok: false, error: 'Invalid JSON payload.' }, 400);
  }

  const auth = await verifyRequestAuth(request, payload.token, env.PUBLISH_TOKEN);
  if (!auth.authorized) {
    return jsonNoStore({ ok: false, error: auth.reason || 'Unauthorized' }, 401);
  }

  const query = typeof payload.query === 'string' ? payload.query.trim() : '';
  if (query.length < 2 || query.length > 500) {
    return jsonNoStore(
      { ok: false, error: 'Field "query" must be a string between 2 and 500 characters.' },
      400
    );
  }

  const tavilyApiKey = env.TAVILY_API_KEY?.trim();
  if (!tavilyApiKey) {
    return jsonNoStore({ ok: false, error: 'Missing TAVILY_API_KEY environment variable.' }, 500);
  }

  const articleLimit =
    typeof payload.articleLimit === 'number' && Number.isFinite(payload.articleLimit)
      ? Math.max(1, Math.min(8, Math.floor(payload.articleLimit)))
      : 5;
  const videoLimit =
    typeof payload.videoLimit === 'number' && Number.isFinite(payload.videoLimit)
      ? Math.max(1, Math.min(5, Math.floor(payload.videoLimit)))
      : 3;
  const threshold =
    typeof payload.threshold === 'number' && Number.isFinite(payload.threshold)
      ? Math.max(7.0, Math.min(9.8, Math.round(payload.threshold * 10) / 10))
      : STRICT_SCORE_THRESHOLD;

  const shouldSave = Boolean(payload.save);
  const isDraft = payload.draft !== false;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const nowMs = deps.nowMs ?? Date.now();

  try {
    const { search, curated } = await runResearchToDraft({
      query,
      tavilyApiKey,
      llmApiKey: env.LLM_API_KEY,
      llmModel: env.LLM_MODEL,
      articleLimit,
      videoLimit,
      threshold,
      draft: isDraft,
      nowMs,
      fetchImpl,
    });

    const doc = buildMarkdownDocument({
      title: curated.title,
      slug: curated.slug,
      date: curated.date,
      category: curated.category,
      tags: curated.tags,
      summary: curated.summary,
      body: curated.body,
      draft: curated.draft,
    });
    if (!doc.ok) {
      return jsonNoStore({ ok: false, error: doc.error }, doc.status);
    }

    // Rule 5: Queue 8.5–9.2 borderline candidates into COMMUNITY_KV for /studio human confirmation
    const queuedReviewIds: string[] = [];
    if (env.COMMUNITY_KV && curated.reviewMaterials.length > 0) {
      for (const item of curated.reviewMaterials) {
        const enq = await enqueueCurationReviewItem(env.COMMUNITY_KV, {
          source: 'research-draft',
          target: 'research-draft',
          kind: item.material.kind,
          title: item.material.title,
          url: item.material.url,
          author: item.material.source,
          sourceName: item.material.source,
          tier: 'indie',
          domain: item.domainId,
          publishedAt: item.material.publishedAt || curated.date,
          score: item.score,
          breakdown: item.breakdown,
          quotes: item.quotes,
          capReasons: item.capReasons,
          curatorNote: `${item.zhSummary}${item.verdict ? `（${item.verdict}）` : ''}`,
          excerpt: item.material.snippet.slice(0, 220),
          contentCharCount: item.contentCharCount,
          researchQuery: curated.query,
          providerUsed: curated.engine,
          createdAt: new Date(nowMs).toISOString(),
        });
        if (enq.saved) queuedReviewIds.push(enq.record.id);
      }
    }

    let commitUrl: string | undefined;
    let prUrl: string | undefined;
    let savedMode: 'direct' | 'pr' | undefined;
    let savedBranch: string | undefined;

    if (shouldSave) {
      const ghToken = env.GITHUB_TOKEN?.trim();
      const repo = env.GITHUB_REPO?.trim() || DEFAULT_GITHUB_REPO;
      if (!ghToken) {
        return jsonNoStore(
          { ok: false, error: 'Missing GITHUB_TOKEN environment variable for saving draft.' },
          500
        );
      }
      const mode = env.PUBLISH_MODE === 'pr' ? 'pr' : 'direct';
      const baseBranch = env.GITHUB_BRANCH?.trim() || 'main';
      const commitRes = await commitFileToGitHub({
        repo,
        baseBranch,
        token: ghToken,
        mode,
        filePath: doc.repoPath,
        contentBase64: encodeBase64Utf8(doc.markdown),
        commitMessage: `${isDraft ? 'draft' : 'publish'}(research): ${doc.slug}`,
        prTitle: `${isDraft ? '[Research Draft] ' : '[Research] '}${curated.title}`,
        prBody: [
          `Generated via Tavily + Gemini 5D (> ${threshold.toFixed(1)} auto / ${REVIEW_BAND_MIN_SCORE.toFixed(1)}–${threshold.toFixed(1)} /studio review) research curator.`,
          '',
          `- Query: ${curated.query}`,
          `- Raw materials: ${search.articles.length} articles + ${search.videos.length} videos`,
          `- Auto-selected (> ${threshold.toFixed(1)}): ${curated.selectedMaterials.length}`,
          `- Borderline queued for /studio (${curated.reviewMinThreshold.toFixed(1)}–${threshold.toFixed(1)}): ${curated.reviewMaterials.length}`,
          `- Filtered out (< ${curated.reviewMinThreshold.toFixed(1)}): ${curated.filteredOutMaterials.length}`,
          `- Slug: \`${doc.slug}\``,
          `- Path: \`${doc.repoPath}\``,
        ].join('\n'),
        branchPrefix: `research/${doc.slug}`,
        fetchImpl,
      });
      commitUrl = commitRes.commitUrl;
      prUrl = commitRes.prUrl;
      savedMode = commitRes.mode;
      savedBranch = commitRes.branch;
    }

    return jsonNoStore(
      {
        ok: true,
        query: curated.query,
        saved: shouldSave,
        mode: savedMode,
        branch: savedBranch,
        draft: curated.draft,
        engine: curated.engine,
        threshold: curated.threshold,
        reviewBand: {
          min: curated.reviewMinThreshold,
          max: curated.threshold,
        },
        studioReviewUrl: `${SITE_ORIGIN}/studio#curation-review-panel`,
        stats: {
          rawArticles: search.articles.length,
          rawVideos: search.videos.length,
          totalRaw: search.materials.length,
          passedCount: curated.selectedMaterials.length,
          pendingReviewCount: curated.reviewMaterials.length,
          queuedToStudioCount: queuedReviewIds.length,
          filteredCount: curated.filteredOutMaterials.length,
          dedupedCount: curated.dedupedMaterials.length,
          keywordCount: curated.keywordCount,
          boldParagraphCount: curated.boldParagraphCount,
        },
        article: {
          title: curated.title,
          slug: doc.slug,
          date: curated.date,
          domainId: curated.domainId,
          category: curated.category,
          tags: curated.tags,
          summary: curated.summary,
          body: curated.body,
          markdown: doc.markdown,
          path: doc.repoPath,
          url: `${SITE_ORIGIN}/writing/${doc.slug}/`,
        },
        materials: {
          selected: curated.selectedMaterials,
          pendingReview: curated.reviewMaterials,
          filteredOut: curated.filteredOutMaterials,
        },
        queuedReviewIds,
        warnings: search.warnings,
        commitUrl,
        prUrl,
      },
      200
    );
  } catch (err) {
    return jsonNoStore(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Unexpected research draft error.',
      },
      502
    );
  }
}

export const onRequestPost: PagesFunction<ResearchDraftEnv> = (context) =>
  handleResearchDraftPost(context.request, context.env);
