import {
  getCuratorTelemetry,
  jsonNoStore,
  listApprovedGuestbookNotes,
  listPendingGuestbookNotes,
  listPickFeedbacks,
  listRecentFeedbacks,
  moderateGuestbookNote,
  PICK_FEEDBACK_PREFIX,
  removeApprovedGuestbookNote,
  type CommunityEnv,
} from '../../../src/lib/community-core.ts';
import { verifyRequestAuth } from '../../../src/lib/publish-core.ts';

/**
 * Private Studio Moderation & Feedback Inbox API (`/api/studio/moderation`).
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

  const [pendingNotes, approvedNotes, feedbacks, pickFeedbacks, curatorTelemetry] = await Promise.all([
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
  env: CommunityEnv = {}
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
  };
  const action = String(body.action || '').trim();
  const id = String(body.id || '').trim();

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
