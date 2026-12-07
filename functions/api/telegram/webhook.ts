import {
  buildMarkdownDocument,
  commitFileToGitHub,
  constantTimeEqual,
  encodeBase64Bytes,
  encodeBase64Utf8,
} from '../../../src/lib/publish-core.ts';
import {
  createShortUuid,
  enqueueCurationReviewItem,
  jsonNoStore,
  SITE_ORIGIN,
  type KVNamespaceLike,
} from '../../../src/lib/community-core.ts';
import {
  arrangeThoughtToArticle,
  type EditorialImageAttachment,
} from '../../../src/lib/telegram-editorial.ts';
import { runResearchToDraft } from '../../../src/lib/research-curator.ts';

export interface TelegramWebhookEnv {
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_ALLOWED_USER_ID?: string;
  COMMUNITY_KV?: KVNamespaceLike;
  GITHUB_TOKEN?: string;
  GITHUB_REPO?: string;
  GITHUB_BRANCH?: string;
  PUBLISH_MODE?: 'direct' | 'pr';
  LLM_API_KEY?: string;
  LLM_MODEL?: string;
  TAVILY_API_KEY?: string;
}

export interface TelegramWebhookDeps {
  fetchImpl?: typeof fetch;
  nowMs?: number;
}

interface TelegramPhotoSize {
  file_id: string;
  file_unique_id?: string;
  width?: number;
  height?: number;
  file_size?: number;
}

interface TelegramMessage {
  message_id?: number;
  date?: number;
  text?: string;
  caption?: string;
  from?: {
    id: number;
    is_bot?: boolean;
    first_name?: string;
    username?: string;
  };
  chat?: {
    id: number;
    type?: string;
  };
  photo?: TelegramPhotoSize[];
}

interface TelegramUpdate {
  update_id?: number;
  message?: TelegramMessage;
}

interface EssayBufferItem {
  text?: string;
  imageUrl?: string;
  caption?: string;
  createdAt: string;
}

interface EssayBufferState {
  active: true;
  startedAt: string;
  items: EssayBufferItem[];
}

const DEFAULT_GITHUB_REPO = 'KRAFTWERKFANS/kraftwerk-site';
const BUFFER_TTL_SECONDS = 60 * 60 * 24; // 24h
const MAX_TG_IMAGE_BYTES = 8 * 1024 * 1024; // 8MB

export function parseAllowedUserIds(raw: string | undefined): Set<string> {
  const out = new Set<string>();
  if (!raw) return out;
  for (const part of raw.split(/[\s,，;]+/)) {
    const clean = part.trim();
    if (/^-?\d+$/.test(clean)) out.add(clean);
  }
  return out;
}

function parseTelegramCommand(rawText: string): { command: string | null; rest: string } {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('/')) {
    return { command: null, rest: trimmed };
  }
  const match = trimmed.match(/^(\/[a-zA-Z0-9_\u4e00-\u9fff]+)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/);
  if (!match) {
    return { command: null, rest: trimmed };
  }
  const rawCmd = match[1].toLowerCase();
  const command = rawCmd === '/搜' ? '/research' : rawCmd;
  return {
    command,
    rest: (match[2] || '').trim(),
  };
}

function bufferKeyForUser(userId: string): string {
  return `tg:buffer:${userId}`;
}

async function sendTelegramReply(
  botToken: string | undefined,
  chatId: number,
  text: string,
  fetchImpl: typeof fetch
): Promise<boolean> {
  const token = botToken?.trim();
  if (!token) return false;
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: text.slice(0, 4000),
        disable_web_page_preview: true,
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function uploadTelegramPhotoToGitHub(opts: {
  photos: TelegramPhotoSize[];
  caption?: string;
  botToken: string;
  githubToken: string;
  repo: string;
  branch: string;
  mode: 'direct' | 'pr';
  nowMs: number;
  fetchImpl: typeof fetch;
}): Promise<EditorialImageAttachment> {
  // Choose highest-resolution photo variant
  const best = [...opts.photos].sort(
    (a, b) => (b.file_size || (b.width || 0) * (b.height || 0)) - (a.file_size || (a.width || 0) * (a.height || 0))
  )[0];
  if (!best?.file_id) {
    throw new Error('Telegram photo missing file_id.');
  }

  const getFileRes = await opts.fetchImpl(
    `https://api.telegram.org/bot${opts.botToken}/getFile?file_id=${encodeURIComponent(best.file_id)}`
  );
  if (!getFileRes.ok) {
    throw new Error(`Telegram getFile failed (${getFileRes.status}).`);
  }
  const fileMeta = (await getFileRes.json()) as {
    ok?: boolean;
    result?: { file_path?: string; file_size?: number };
  };
  const tgFilePath = fileMeta?.result?.file_path?.trim();
  if (!fileMeta?.ok || !tgFilePath) {
    throw new Error('Telegram getFile returned empty file_path.');
  }

  const downloadRes = await opts.fetchImpl(
    `https://api.telegram.org/file/bot${opts.botToken}/${tgFilePath.replace(/^\/+/, '')}`
  );
  if (!downloadRes.ok) {
    throw new Error(`Telegram photo download failed (${downloadRes.status}).`);
  }
  const bytes = new Uint8Array(await downloadRes.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_TG_IMAGE_BYTES) {
    throw new Error('Telegram photo size must be between 1 byte and 8 MB.');
  }

  const timestamp = Math.floor(opts.nowMs / 1000);
  const shortId = createShortUuid().slice(0, 8);
  const filename = `tg-${timestamp}-${shortId}.jpg`;
  const repoPath = `public/uploads/${filename}`;
  const publicUrl = `/uploads/${filename}`;

  await commitFileToGitHub({
    repo: opts.repo,
    baseBranch: opts.branch,
    token: opts.githubToken,
    mode: opts.mode,
    filePath: repoPath,
    contentBase64: encodeBase64Bytes(bytes),
    commitMessage: `upload(telegram): ${filename}`,
    prTitle: `Telegram image upload: ${filename}`,
    branchPrefix: 'tg-img',
    fetchImpl: opts.fetchImpl,
  });

  return {
    url: publicUrl,
    alt: opts.caption?.trim().slice(0, 60) || '思绪配图',
    caption: opts.caption?.trim() || undefined,
  };
}

function buildHelpMessage(userId: string, env: TelegramWebhookEnv): string {
  const kvReady = Boolean(env.COMMUNITY_KV);
  const llmReady = Boolean(env.LLM_API_KEY?.trim());
  const tavilyReady = Boolean(env.TAVILY_API_KEY?.trim());
  return [
    '智站 · 个人写作私人机器人 (kraftwerk.site)',
    `你的数字 User ID：${userId}`,
    '',
    '可用方式：',
    '1. 直接发文字（或带配文的图片）→ 自动排版、标划关键字、加粗核心段并发布到「个人写作」',
    '2. /draft <内容> → 编排并以草稿（draft: true）保存，不公开显示',
    '3. /research <一句话> 或 /搜 <一句话> → Tavily 全文检索 5 文 + 3 视频，Gemini (T=0.1) 按 5 维证据标尺分流：>9.2 高分精选 · 8.5–9.2 入 /studio 待确认 · <8.5 筛除',
    '4. 多条思绪合并模式（24h 缓冲）：',
    '   • /start_essay 开启草稿缓冲',
    '   • 连续发送多条想法或图片',
    '   • /publish 合并成一篇完整文章发布（或 /publish_draft 存草稿）',
    '   • /cancel 清空缓冲',
    '5. /id 或 /help → 查看数字 ID 与指南',
    '',
    `当前状态：编排引擎=${llmReady ? 'Gemini 2.5 Flash + 规则兜底' : '确定性规则编排'} · 多条缓冲=${kvReady ? '已就绪' : '未绑定 COMMUNITY_KV'} · 研究检索=${tavilyReady ? 'Tavily 已就绪' : '未配置 TAVILY_API_KEY'}`,
  ].join('\n');
}

function buildReceiptMessage(opts: {
  title: string;
  category: string;
  slug: string;
  draft: boolean;
  keywordCount: number;
  boldParagraphCount: number;
  engine: 'gemini' | 'deterministic';
  commitUrl?: string;
  prUrl?: string;
  imageCount: number;
}): string {
  const articleUrl = `${SITE_ORIGIN}/writing/${opts.slug}/`;
  const lines = [
    opts.draft ? '📝 已编排并保存为草稿（draft: true，不公开展示）' : '✅ 已自动编排并发布到「个人写作」',
    '',
    `标题：${opts.title}`,
    `板块：${opts.category}`,
    `排版标注：关键字下划线 ${opts.keywordCount} 处 · 加粗重点段 ${opts.boldParagraphCount} 段${opts.imageCount > 0 ? ` · 配图 ${opts.imageCount} 张` : ''}`,
    `编排引擎：${opts.engine === 'gemini' ? 'Gemini 2.5 Flash' : '内置规则编排器'}`,
    opts.draft
      ? `草稿路径：src/content/writing/${opts.slug}.md`
      : `文章直链：${articleUrl}（约 45 秒构建生效）`,
  ];
  if (opts.commitUrl) lines.push(`GitHub Commit：${opts.commitUrl}`);
  if (opts.prUrl) lines.push(`GitHub PR：${opts.prUrl}`);
  return lines.join('\n');
}

/**
 * Core handler for POST /api/telegram/webhook.
 * Protected by:
 *  1) Constant-time X-Telegram-Bot-Api-Secret-Token verification (else HTTP 401 no-store)
 *  2) Strict TELEGRAM_ALLOWED_USER_ID whitelist (non-whitelisted silently ignored with HTTP 200)
 */
export async function handleTelegramWebhookPost(
  request: Request,
  env: TelegramWebhookEnv = {},
  deps: TelegramWebhookDeps = {}
): Promise<Response> {
  if (request.method.toUpperCase() !== 'POST') {
    return jsonNoStore({ ok: false, error: 'Method not allowed.' }, 405);
  }

  // Gate 1: Constant-time Webhook Secret Token check
  const expectedSecret = env.TELEGRAM_WEBHOOK_SECRET?.trim() || '';
  const providedSecret = request.headers.get('X-Telegram-Bot-Api-Secret-Token')?.trim() || '';
  if (expectedSecret.length < 8 || !providedSecret || !constantTimeEqual(providedSecret, expectedSecret)) {
    return jsonNoStore({ ok: false, error: 'Unauthorized' }, 401);
  }

  let update: TelegramUpdate;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonNoStore({ ok: false, error: 'Invalid Telegram update payload.' }, 400);
    }
    update = parsed as TelegramUpdate;
  } catch {
    return jsonNoStore({ ok: false, error: 'Invalid JSON payload.' }, 400);
  }

  const message = update.message;
  if (!message || !message.from || typeof message.from.id !== 'number' || !message.chat) {
    return jsonNoStore({ ok: true, ignored: true, reason: 'no_message' }, 200);
  }
  if (message.from.is_bot) {
    return jsonNoStore({ ok: true, ignored: true, reason: 'bot_sender' }, 200);
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const nowMs = deps.nowMs ?? Date.now();
  const userId = String(message.from.id);
  const chatId = message.chat.id;
  const rawInput = (message.text ?? message.caption ?? '').trim();
  const { command, rest } = parseTelegramCommand(rawInput);

  // Gate 2: Strict TELEGRAM_ALLOWED_USER_ID whitelist
  const allowedIds = parseAllowedUserIds(env.TELEGRAM_ALLOWED_USER_ID);
  if (allowedIds.size === 0) {
    // Bootstrap mode ONLY for /id or /start — NEVER writes to repo or calls LLM
    if (command === '/id' || command === '/start') {
      const bootstrapText = [
        '智站 Telegram Bot 首次绑定提示',
        `你的数字 User ID：${userId}`,
        '',
        '当前尚未配置白名单 TELEGRAM_ALLOWED_USER_ID，因此本机器人处于只读初始化状态，绝不会写入仓库。',
        '请在本机执行：',
        'npx wrangler pages secret put TELEGRAM_ALLOWED_USER_ID --project-name kraftwerk-site',
        `填入 ${userId} 后即可开始直接发思绪自动排版发布。`,
      ].join('\n');
      await sendTelegramReply(env.TELEGRAM_BOT_TOKEN, chatId, bootstrapText, fetchImpl);
      return jsonNoStore({ ok: true, action: 'bootstrap_id', userId }, 200);
    }
    return jsonNoStore({ ok: true, ignored: true, reason: 'whitelist_unconfigured' }, 200);
  }

  if (!allowedIds.has(userId)) {
    // Strictly silent ignore — zero LLM calls, zero GitHub writes, zero replies
    return jsonNoStore({ ok: true, ignored: true, reason: 'unauthorized_user' }, 200);
  }

  // Whitelisted owner commands
  if (command === '/id' || command === '/start' || command === '/help') {
    await sendTelegramReply(env.TELEGRAM_BOT_TOKEN, chatId, buildHelpMessage(userId, env), fetchImpl);
    return jsonNoStore({ ok: true, action: 'help', userId }, 200);
  }

  const kv = env.COMMUNITY_KV;
  const bufKey = bufferKeyForUser(userId);
  const repo = env.GITHUB_REPO?.trim() || DEFAULT_GITHUB_REPO;
  const branch = env.GITHUB_BRANCH?.trim() || 'main';
  const mode = env.PUBLISH_MODE === 'pr' ? 'pr' : 'direct';
  const ghToken = env.GITHUB_TOKEN?.trim() || '';
  const botToken = env.TELEGRAM_BOT_TOKEN?.trim() || '';

  if (command === '/cancel') {
    if (kv) await kv.delete(bufKey);
    await sendTelegramReply(botToken, chatId, '🗑 已清空当前多条思绪草稿缓冲区。', fetchImpl);
    return jsonNoStore({ ok: true, action: 'buffer_cancelled' }, 200);
  }

  // Helper to optionally upload an attached Telegram photo
  const maybeUploadPhoto = async (caption?: string): Promise<EditorialImageAttachment | null> => {
    if (!message.photo || message.photo.length === 0) return null;
    if (!botToken || !ghToken) {
      throw new Error('Missing TELEGRAM_BOT_TOKEN or GITHUB_TOKEN for image upload.');
    }
    return uploadTelegramPhotoToGitHub({
      photos: message.photo,
      caption,
      botToken,
      githubToken: ghToken,
      repo,
      branch,
      mode,
      nowMs,
      fetchImpl,
    });
  };

  // Helper to arrange & publish a compiled thought into src/content/writing/<slug>.md
  const arrangeAndPublish = async (
    compiledText: string,
    images: EditorialImageAttachment[],
    draft: boolean
  ) => {
    if (!ghToken) {
      await sendTelegramReply(
        botToken,
        chatId,
        '⚠️ 尚未在 Cloudflare Pages 配置 GITHUB_TOKEN，无法写入仓库。',
        fetchImpl
      );
      return jsonNoStore({ ok: false, error: 'Missing GITHUB_TOKEN environment variable.' }, 200);
    }

    const arranged = await arrangeThoughtToArticle({
      rawText: compiledText,
      images,
      draft,
      nowMs,
      llmApiKey: env.LLM_API_KEY,
      llmModel: env.LLM_MODEL,
      fetchImpl,
    });

    const doc = buildMarkdownDocument({
      title: arranged.title,
      slug: arranged.slug,
      date: arranged.date,
      category: arranged.category,
      tags: arranged.tags,
      summary: arranged.summary,
      body: arranged.body,
      draft: arranged.draft,
    });

    if (!doc.ok) {
      await sendTelegramReply(botToken, chatId, `⚠️ 文章校验失败：${doc.error}`, fetchImpl);
      return jsonNoStore({ ok: false, error: doc.error }, 200);
    }

    const commitRes = await commitFileToGitHub({
      repo,
      baseBranch: branch,
      token: ghToken,
      mode,
      filePath: doc.repoPath,
      contentBase64: encodeBase64Utf8(doc.markdown),
      commitMessage: `${draft ? 'draft' : 'publish'}(telegram): ${doc.slug}`,
      prTitle: `${draft ? '[Draft] ' : ''}${arranged.title}`,
      prBody: `Auto-arranged from private Telegram Bot.\n\n- Slug: \`${doc.slug}\`\n- Domain: ${arranged.category} (\`${arranged.domainId}\`)\n- Keywords underlined: ${arranged.keywordCount}\n- Bold key paragraphs: ${arranged.boldParagraphCount}`,
      branchPrefix: `tg/${doc.slug}`,
      fetchImpl,
    });

    const receipt = buildReceiptMessage({
      title: arranged.title,
      category: arranged.category,
      slug: doc.slug,
      draft,
      keywordCount: arranged.keywordCount,
      boldParagraphCount: arranged.boldParagraphCount,
      engine: arranged.engine,
      commitUrl: commitRes.commitUrl,
      prUrl: commitRes.prUrl,
      imageCount: images.length,
    });
    await sendTelegramReply(botToken, chatId, receipt, fetchImpl);

    return jsonNoStore(
      {
        ok: true,
        action: draft ? 'published_draft' : 'published',
        slug: doc.slug,
        path: doc.repoPath,
        title: arranged.title,
        domainId: arranged.domainId,
        category: arranged.category,
        keywordCount: arranged.keywordCount,
        boldParagraphCount: arranged.boldParagraphCount,
        engine: arranged.engine,
        commitUrl: commitRes.commitUrl,
        prUrl: commitRes.prUrl,
        url: `${SITE_ORIGIN}/writing/${doc.slug}/`,
      },
      200
    );
  };

  try {
    // Research pipeline: /research <query> or /搜 <query>
    if (command === '/research') {
      if (!rest) {
        await sendTelegramReply(
          botToken,
          chatId,
          '用法：发送 `/research 一句话主题` 或 `/搜 一句话主题`，自动调用 Tavily（5 文 + 3 视频全文）与 Gemini 5 维证据标尺分流（>9.2 自动精选 · 8.5–9.2 转 /studio 人工确认 · <8.5 筛除）。',
          fetchImpl
        );
        return jsonNoStore({ ok: true, action: 'research_empty' }, 200);
      }

      const tavilyKey = env.TAVILY_API_KEY?.trim();
      if (!tavilyKey) {
        await sendTelegramReply(
          botToken,
          chatId,
          '⚠️ 尚未在 Cloudflare Pages 配置 TAVILY_API_KEY，无法执行全网原材料检索。',
          fetchImpl
        );
        return jsonNoStore({ ok: false, error: 'Missing TAVILY_API_KEY environment variable.' }, 200);
      }

      const { search, curated } = await runResearchToDraft({
        query: rest,
        tavilyApiKey: tavilyKey,
        llmApiKey: env.LLM_API_KEY,
        llmModel: env.LLM_MODEL,
        draft: true,
        nowMs,
        fetchImpl,
      });

      const queuedReviewIds: string[] = [];
      if (kv && curated.reviewMaterials.length > 0) {
        for (const item of curated.reviewMaterials) {
          const enq = await enqueueCurationReviewItem(kv, {
            source: 'telegram-research',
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

      const doc = buildMarkdownDocument({
        title: curated.title,
        slug: curated.slug,
        date: curated.date,
        category: curated.category,
        tags: curated.tags,
        summary: curated.summary,
        body: curated.body,
        draft: true,
      });
      if (!doc.ok) {
        await sendTelegramReply(botToken, chatId, `⚠️ 研究草稿校验失败：${doc.error}`, fetchImpl);
        return jsonNoStore({ ok: false, error: doc.error }, 200);
      }

      let commitUrl: string | undefined;
      let prUrl: string | undefined;
      if (ghToken) {
        const commitRes = await commitFileToGitHub({
          repo,
          baseBranch: branch,
          token: ghToken,
          mode,
          filePath: doc.repoPath,
          contentBase64: encodeBase64Utf8(doc.markdown),
          commitMessage: `draft(telegram-research): ${doc.slug}`,
          prTitle: `[Research Draft] ${curated.title}`,
          prBody: `Generated via Telegram /research.\n\n- Query: ${curated.query}\n- Raw materials: ${search.articles.length} articles + ${search.videos.length} videos\n- Auto-selected (>${curated.threshold.toFixed(1)}): ${curated.selectedMaterials.length}\n- Borderline (${curated.reviewMinThreshold.toFixed(1)}–${curated.threshold.toFixed(1)} -> /studio): ${curated.reviewMaterials.length}\n- Filtered out (<${curated.reviewMinThreshold.toFixed(1)}): ${curated.filteredOutMaterials.length}`,
          branchPrefix: `tg-research/${doc.slug}`,
          fetchImpl,
        });
        commitUrl = commitRes.commitUrl;
        prUrl = commitRes.prUrl;
      }

      const topLines = curated.selectedMaterials
        .slice(0, 4)
        .map(
          (item, i) =>
            `${i + 1}. [${item.score.toFixed(2)}][${item.material.kind === 'video' ? '视频' : '文章'}] ${item.material.title}`
        );
      const studioReviewUrl = `${SITE_ORIGIN}/studio#curation-review-panel`;

      const receiptLines = [
        commitUrl
          ? '🔎 研究草稿已生成并保存至专栏（draft: true，不公开展示）'
          : '🔎 研究草稿预览已生成（未配置 GITHUB_TOKEN，暂未写入仓库）',
        '',
        `命题：${curated.query}`,
        `标题：${curated.title}`,
        `板块：${curated.category}`,
        `原材料：文章 ${search.articles.length} 篇 + 视频 ${search.videos.length} 个 → >${curated.threshold.toFixed(1)} 高分精选 ${curated.selectedMaterials.length} 条 · ${curated.reviewMinThreshold.toFixed(1)}–${curated.threshold.toFixed(1)} 边界待审 ${curated.reviewMaterials.length} 条 · <${curated.reviewMinThreshold.toFixed(1)} 筛除 ${curated.filteredOutMaterials.length} 条`,
        `排版标注：关键字下划线 ${curated.keywordCount} 处 · 加粗重点段 ${curated.boldParagraphCount} 段`,
        `评判引擎：${curated.engine === 'gemini' ? `Gemini 2.5 Flash (T=0.1 · 5维证据 >${curated.threshold.toFixed(1)})` : `内置 5维证据 >${curated.threshold.toFixed(1)} 规则引擎`}`,
        ...(topLines.length > 0 ? ['', '高分精选（>9.2）：', ...topLines] : ['', '高分精选：本轮候选未突破 9.2，草稿中已附筛除说明与延伸建议。']),
        ...(curated.reviewMaterials.length > 0
          ? [
              '',
              `边界待人工确认（8.5–9.2）：${curated.reviewMaterials.length} 条（已入队 ${queuedReviewIds.length} 条），请前往 ${studioReviewUrl} 逐条核验原文证据后一键确认收录或驳回。`,
            ]
          : []),
        '',
        `摘要：${curated.summary}`,
        ...(commitUrl ? [`草稿路径：${doc.repoPath}`, `GitHub Commit：${commitUrl}`] : []),
        ...(prUrl ? [`GitHub PR：${prUrl}`] : []),
      ];
      await sendTelegramReply(botToken, chatId, receiptLines.join('\n'), fetchImpl);

      return jsonNoStore(
        {
          ok: true,
          action: commitUrl ? 'research_draft_saved' : 'research_draft_preview',
          query: curated.query,
          slug: doc.slug,
          path: doc.repoPath,
          title: curated.title,
          domainId: curated.domainId,
          category: curated.category,
          rawArticles: search.articles.length,
          rawVideos: search.videos.length,
          passedCount: curated.selectedMaterials.length,
          pendingReviewCount: curated.reviewMaterials.length,
          queuedToStudioCount: queuedReviewIds.length,
          filteredCount: curated.filteredOutMaterials.length,
          studioReviewUrl,
          keywordCount: curated.keywordCount,
          boldParagraphCount: curated.boldParagraphCount,
          engine: curated.engine,
          commitUrl,
          prUrl,
        },
        200
      );
    }

    // Multi-message buffer mode: /start_essay
    if (command === '/start_essay') {
      if (!kv) {
        await sendTelegramReply(
          botToken,
          chatId,
          '⚠️ 当前未绑定 COMMUNITY_KV，暂无法使用多条思绪缓冲模式；你仍可直接发长文即时发布。',
          fetchImpl
        );
        return jsonNoStore({ ok: false, error: 'COMMUNITY_KV not configured.' }, 200);
      }
      const items: EssayBufferItem[] = [];
      const uploadedImg = await maybeUploadPhoto(rest);
      if (rest || uploadedImg) {
        items.push({
          text: rest || undefined,
          imageUrl: uploadedImg?.url,
          caption: uploadedImg?.caption,
          createdAt: new Date(nowMs).toISOString(),
        });
      }
      const state: EssayBufferState = {
        active: true,
        startedAt: new Date(nowMs).toISOString(),
        items,
      };
      await kv.put(bufKey, JSON.stringify(state), { expirationTtl: BUFFER_TTL_SECONDS });
      const msg =
        items.length > 0
          ? `🗂 已开启多条思绪合并模式并收入第 1 条（24 小时有效）。继续发送想法或图片，完成后发 /publish 合并发布、/publish_draft 存草稿，或 /cancel 清空。`
          : `🗂 已开启多条思绪合并模式（24 小时有效）。接下来连发多条零碎想法或图片都会自动累积，完成后发 /publish 一次性编排发布、/publish_draft 存草稿，或 /cancel 清空。`;
      await sendTelegramReply(botToken, chatId, msg, fetchImpl);
      return jsonNoStore({ ok: true, action: 'buffer_started', count: items.length }, 200);
    }

    // Multi-message buffer publish: /publish or /publish_draft
    if (command === '/publish' || command === '/publish_draft') {
      const isDraft = command === '/publish_draft';
      const rawBuf = kv ? await kv.get(bufKey) : null;
      let buf: EssayBufferState | null = null;
      if (rawBuf) {
        try {
          const parsed = JSON.parse(rawBuf) as EssayBufferState;
          if (parsed && parsed.active && Array.isArray(parsed.items)) {
            buf = parsed;
          }
        } catch {
          buf = null;
        }
      }

      const items: EssayBufferItem[] = buf ? [...buf.items] : [];
      const uploadedImg = await maybeUploadPhoto(rest);
      if (rest || uploadedImg) {
        items.push({
          text: rest || undefined,
          imageUrl: uploadedImg?.url,
          caption: uploadedImg?.caption,
          createdAt: new Date(nowMs).toISOString(),
        });
      }

      if (items.length === 0) {
        await sendTelegramReply(
          botToken,
          chatId,
          '草稿缓冲区目前为空。请先发送 /start_essay 并连发思绪，或直接发一段文字自动发布。',
          fetchImpl
        );
        return jsonNoStore({ ok: true, action: 'buffer_empty' }, 200);
      }

      const textParts: string[] = [];
      const images: EditorialImageAttachment[] = [];
      for (const item of items) {
        if (item.text) textParts.push(item.text);
        if (item.imageUrl) {
          images.push({
            url: item.imageUrl,
            alt: item.caption || '思绪配图',
            caption: item.caption,
          });
        }
      }

      const response = await arrangeAndPublish(textParts.join('\n\n'), images, isDraft);
      if (kv) await kv.delete(bufKey);
      return response;
    }

    // Single-message draft: /draft <content>
    if (command === '/draft') {
      const uploadedImg = await maybeUploadPhoto(rest);
      if (!rest && !uploadedImg) {
        await sendTelegramReply(
          botToken,
          chatId,
          '用法：发送 `/draft 你的思绪内容`（也可附带图片并在配文前加 /draft）。',
          fetchImpl
        );
        return jsonNoStore({ ok: true, action: 'draft_empty' }, 200);
      }
      return await arrangeAndPublish(rest, uploadedImg ? [uploadedImg] : [], true);
    }

    // Normal text or photo message: append to active buffer if active, else publish immediately
    if (kv) {
      const existingRaw = await kv.get(bufKey);
      if (existingRaw) {
        let buf: EssayBufferState | null = null;
        try {
          const parsed = JSON.parse(existingRaw) as EssayBufferState;
          if (parsed && parsed.active && Array.isArray(parsed.items)) {
            buf = parsed;
          }
        } catch {
          buf = null;
        }
        if (buf) {
          const uploadedImg = await maybeUploadPhoto(rawInput);
          if (!rawInput && !uploadedImg) {
            return jsonNoStore({ ok: true, ignored: true, reason: 'empty_message' }, 200);
          }
          buf.items.push({
            text: rawInput || undefined,
            imageUrl: uploadedImg?.url,
            caption: uploadedImg?.caption,
            createdAt: new Date(nowMs).toISOString(),
          });
          await kv.put(bufKey, JSON.stringify(buf), { expirationTtl: BUFFER_TTL_SECONDS });
          await sendTelegramReply(
            botToken,
            chatId,
            `📥 已收入草稿缓冲（共 ${buf.items.length} 条）。继续发送想法，或发 /publish 合并发布、/publish_draft 存草稿、/cancel 清空。`,
            fetchImpl
          );
          return jsonNoStore({ ok: true, action: 'buffer_appended', count: buf.items.length }, 200);
        }
      }
    }

    const uploadedImg = await maybeUploadPhoto(rawInput);
    if (!rawInput && !uploadedImg) {
      return jsonNoStore({ ok: true, ignored: true, reason: 'empty_message' }, 200);
    }

    return await arrangeAndPublish(rawInput, uploadedImg ? [uploadedImg] : [], false);
  } catch (err) {
    const safeMsg = err instanceof Error ? err.message : 'Unexpected Telegram webhook error.';
    await sendTelegramReply(botToken, chatId, `⚠️ 发布失败：${safeMsg.slice(0, 220)}`, fetchImpl);
    return jsonNoStore({ ok: false, error: safeMsg }, 200);
  }
}

export const onRequestPost: PagesFunction<TelegramWebhookEnv> = (context) =>
  handleTelegramWebhookPost(context.request, context.env);
