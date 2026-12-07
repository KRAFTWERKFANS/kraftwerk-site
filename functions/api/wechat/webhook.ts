/**
 * Private WeChat Official Account (公众号) & WeCom (企业微信) Bot Webhook
 * (`GET` & `POST` /api/wechat/webhook).
 *
 * Security gates:
 *  1) Constant-time SHA-1 signature verification (`signature` or WeCom `msg_signature`)
 *     using `WECHAT_TOKEN` (min 8 chars). Missing/invalid signature -> HTTP 401 no-store.
 *  2) Optional AES-256-CBC Safe Mode / WeCom decryption & encrypted XML reply via
 *     `WECHAT_ENCODING_AES_KEY` (and optional `WECHAT_APP_ID` / `WECHAT_CORP_ID` check).
 *  3) Strict `WECHAT_ALLOWED_OPENIDS` whitelist:
 *     - Unconfigured whitelist: ONLY `/id`, `/start`, or `subscribe` replies the sender's
 *       OpenID / UserID in read-only bootstrap mode (ZERO LLM/Tavily/GitHub calls).
 *     - Non-whitelisted users: silent HTTP 200 `success` (ZERO LLM/Tavily/GitHub calls).
 *
 * Capabilities:
 *  - Direct text or image messages -> dual-engine editorial formatting (Gemini + deterministic
 *    fallback with `<u class="kw-key">...</u>` & `**bold key paragraphs**`) -> `src/content/writing/<slug>.md`.
 *  - `/draft` (`/草稿`), `/start_essay` (`/长文`), `/publish` (`/发布`), `/publish_draft` (`/存草稿`), `/cancel` (`/取消`).
 *  - `/research <一句话>` (`/搜 <一句话>`) -> Tavily (5 articles + 3 videos) + Gemini 5D (>9.0) draft.
 */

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
  SITE_ORIGIN,
  type KVNamespaceLike,
} from '../../../src/lib/community-core.ts';
import {
  arrangeThoughtToArticle,
  type EditorialImageAttachment,
} from '../../../src/lib/telegram-editorial.ts';
import { runResearchToDraft } from '../../../src/lib/research-curator.ts';

export interface WechatWebhookEnv {
  WECHAT_TOKEN?: string;
  WECHAT_ALLOWED_OPENIDS?: string;
  WECHAT_ENCODING_AES_KEY?: string;
  WECHAT_APP_ID?: string;
  WECHAT_CORP_ID?: string;
  COMMUNITY_KV?: KVNamespaceLike;
  GITHUB_TOKEN?: string;
  GITHUB_REPO?: string;
  GITHUB_BRANCH?: string;
  PUBLISH_MODE?: 'direct' | 'pr';
  LLM_API_KEY?: string;
  LLM_MODEL?: string;
  TAVILY_API_KEY?: string;
}

export interface WechatWebhookDeps {
  fetchImpl?: typeof fetch;
  nowMs?: number;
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
const MSG_DEDUP_TTL_SECONDS = 120; // 2m retry deduplication window
const MAX_WX_IMAGE_BYTES = 8 * 1024 * 1024; // 8MB

function textNoStore(body: string, status = 200, contentType = 'text/plain; charset=utf-8'): Response {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
}

function xmlNoStore(xml: string, status = 200): Response {
  return textNoStore(xml, status, 'application/xml; charset=utf-8');
}

function decodeBase64Bytes(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeAesKeyBytes(encodingAesKey: string): Uint8Array<ArrayBuffer> {
  const clean = encodingAesKey.trim();
  if (!/^[A-Za-z0-9+/]{43}$/.test(clean)) {
    throw new Error('WECHAT_ENCODING_AES_KEY must be a 43-character Base64 string.');
  }
  const keyBytes = decodeBase64Bytes(`${clean}=`);
  if (keyBytes.length !== 32) {
    throw new Error('Decoded WECHAT_ENCODING_AES_KEY must be 32 bytes.');
  }
  return keyBytes;
}

/**
 * Standard WeChat / WeCom SHA-1 signature calculation:
 * lexicographical sort of input strings -> join -> SHA-1 lowercase hex.
 */
export async function computeWechatSignature(parts: readonly string[]): Promise<string> {
  const joined = [...parts].map((p) => String(p ?? '')).sort().join('');
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(joined));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifyWechatSignature(params: {
  token: string;
  timestamp: string;
  nonce: string;
  signature: string;
  encryptOrEchostr?: string;
}): Promise<boolean> {
  const token = params.token.trim();
  const timestamp = params.timestamp.trim();
  const nonce = params.nonce.trim();
  const provided = params.signature.trim().toLowerCase();
  if (token.length < 8 || !timestamp || !nonce || !/^[a-f0-9]{40}$/.test(provided)) {
    return false;
  }
  const parts =
    params.encryptOrEchostr !== undefined
      ? [token, timestamp, nonce, params.encryptOrEchostr]
      : [token, timestamp, nonce];
  const expected = await computeWechatSignature(parts);
  return constantTimeEqual(provided, expected);
}

/**
 * Encrypts a plaintext payload using WeChat / WeCom AES-256-CBC + 32-byte PKCS#7 padding.
 */
export async function encryptWechatPayload(
  plaintext: string,
  encodingAesKey: string,
  receiveId = ''
): Promise<string> {
  const keyBytes = decodeAesKeyBytes(encodingAesKey);
  const iv = keyBytes.slice(0, 16);
  const enc = new TextEncoder();
  const msgBytes = enc.encode(plaintext);
  const idBytes = enc.encode(receiveId);

  const random16 = new Uint8Array(16);
  crypto.getRandomValues(random16);

  const len4 = new Uint8Array(4);
  new DataView(len4.buffer).setUint32(0, msgBytes.length, false);

  const rawLen = 16 + 4 + msgBytes.length + idBytes.length;
  const padLen = 32 - (rawLen % 32);
  const padded = new Uint8Array(rawLen + padLen);
  padded.set(random16, 0);
  padded.set(len4, 16);
  padded.set(msgBytes, 20);
  padded.set(idBytes, 20 + msgBytes.length);
  padded.fill(padLen, rawLen);

  const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, [
    'encrypt',
  ]);
  // Web Crypto AES-CBC appends one extra 16-byte PKCS#7 block; slice to exact padded.length.
  const encryptedAll = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, cryptoKey, padded)
  );
  return encodeBase64Bytes(encryptedAll.slice(0, padded.length));
}

/**
 * Decrypts a WeChat / WeCom AES-256-CBC Base64 payload (handling 32-byte PKCS#7 padding cleanly
 * under Web Crypto by appending a valid 16-byte PKCS#7 terminator block).
 */
export async function decryptWechatPayload(
  encryptedBase64: string,
  encodingAesKey: string,
  expectedReceiveId?: string
): Promise<{ message: string; receiveId: string }> {
  const keyBytes = decodeAesKeyBytes(encodingAesKey);
  const iv = keyBytes.slice(0, 16);
  const cipherBytes = decodeBase64Bytes(encryptedBase64);
  if (cipherBytes.length < 32 || cipherBytes.length % 16 !== 0) {
    throw new Error('Invalid encrypted WeChat ciphertext length.');
  }

  const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, [
    'encrypt',
    'decrypt',
  ]);
  const lastBlock = cipherBytes.slice(cipherBytes.length - 16);
  const padTerminator = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-CBC', iv: lastBlock }, cryptoKey, new Uint8Array(0))
  );
  const combined = new Uint8Array(cipherBytes.length + padTerminator.length);
  combined.set(cipherBytes, 0);
  combined.set(padTerminator, cipherBytes.length);

  const decrypted = new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, cryptoKey, combined)
  );
  if (decrypted.length < 21) {
    throw new Error('Decrypted WeChat payload too short.');
  }

  const pad = decrypted[decrypted.length - 1];
  if (pad < 1 || pad > 32 || pad > decrypted.length) {
    throw new Error('Invalid WeChat PKCS#7 padding.');
  }
  for (let i = decrypted.length - pad; i < decrypted.length; i += 1) {
    if (decrypted[i] !== pad) {
      throw new Error('Corrupted WeChat PKCS#7 padding bytes.');
    }
  }

  const unpadded = decrypted.slice(0, decrypted.length - pad);
  if (unpadded.length < 20) {
    throw new Error('Unpadded WeChat payload malformed.');
  }
  const msgLen = new DataView(unpadded.buffer, unpadded.byteOffset + 16, 4).getUint32(0, false);
  if (20 + msgLen > unpadded.length) {
    throw new Error('WeChat payload length header out of bounds.');
  }

  const dec = new TextDecoder();
  const message = dec.decode(unpadded.slice(20, 20 + msgLen));
  const receiveId = dec.decode(unpadded.slice(20 + msgLen));

  if (expectedReceiveId?.trim() && !constantTimeEqual(receiveId, expectedReceiveId.trim())) {
    throw new Error('WeChat receiveId mismatch.');
  }

  return { message, receiveId };
}

function unescapeXmlEntities(str: string): string {
  return str
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function escapeCdata(str: string): string {
  return String(str || '').replace(/\]\]>/g, ']]]]><![CDATA[>');
}

/**
 * Parses flat WeChat XML payload (<xml>...</xml>) into a tag -> value map.
 */
export function parseWechatXml(xml: string): Record<string, string> {
  const out: Record<string, string> = {};
  const source = String(xml || '').trim();
  const rootMatch = source.match(/<xml\b[^>]*>([\s\S]*?)<\/xml>/i);
  const inner = rootMatch ? rootMatch[1] : source;

  const tagRe = /<([A-Za-z0-9_]+)(?:\s[^>]*)?>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([^<]*))<\/\1>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(inner)) !== null) {
    const tag = match[1];
    const value = match[2] !== undefined ? match[2] : unescapeXmlEntities((match[3] || '').trim());
    out[tag] = value;
  }
  return out;
}

export function buildWechatTextReplyXml(params: {
  toUser: string;
  fromUser: string;
  content: string;
  createTimeSec: number;
}): string {
  return [
    '<xml>',
    `<ToUserName><![CDATA[${escapeCdata(params.toUser)}]]></ToUserName>`,
    `<FromUserName><![CDATA[${escapeCdata(params.fromUser)}]]></FromUserName>`,
    `<CreateTime>${Math.floor(params.createTimeSec)}</CreateTime>`,
    '<MsgType><![CDATA[text]]></MsgType>',
    `<Content><![CDATA[${escapeCdata(params.content.slice(0, 2000))}]]></Content>`,
    '</xml>',
  ].join('\n');
}

async function wrapEncryptedWechatReplyXml(params: {
  plainXml: string;
  token: string;
  encodingAesKey: string;
  receiveId: string;
  timestamp: string;
  nonce: string;
}): Promise<string> {
  const encrypt = await encryptWechatPayload(params.plainXml, params.encodingAesKey, params.receiveId);
  const signature = await computeWechatSignature([
    params.token,
    params.timestamp,
    params.nonce,
    encrypt,
  ]);
  return [
    '<xml>',
    `<Encrypt><![CDATA[${escapeCdata(encrypt)}]]></Encrypt>`,
    `<MsgSignature><![CDATA[${signature}]]></MsgSignature>`,
    `<TimeStamp>${params.timestamp}</TimeStamp>`,
    `<Nonce><![CDATA[${escapeCdata(params.nonce)}]]></Nonce>`,
    '</xml>',
  ].join('\n');
}

export function parseAllowedWechatOpenIds(raw: string | undefined): Set<string> {
  const out = new Set<string>();
  if (!raw) return out;
  for (const part of raw.split(/[\s,，;]+/)) {
    const clean = part.trim();
    if (clean.length >= 2) out.add(clean);
  }
  return out;
}

function parseWechatCommand(rawText: string): { command: string | null; rest: string } {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('/')) {
    return { command: null, rest: trimmed };
  }
  const match = trimmed.match(/^(\/[a-zA-Z0-9_\u4e00-\u9fff]+)(?:\s+([\s\S]*))?$/);
  if (!match) {
    return { command: null, rest: trimmed };
  }
  const rawCmd = match[1].toLowerCase();
  const rest = (match[2] || '').trim();

  // Normalize Chinese command aliases to canonical command IDs
  const aliases: Record<string, string> = {
    '/草稿': '/draft',
    '/长文': '/start_essay',
    '/发布': '/publish',
    '/存草稿': '/publish_draft',
    '/取消': '/cancel',
    '/帮助': '/help',
    '/搜': '/research',
  };
  return {
    command: aliases[rawCmd] || rawCmd,
    rest,
  };
}

function bufferKeyForWechatUser(openId: string): string {
  return `wx:buffer:${openId}`;
}

function isSafeExternalImageUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '::1' ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function inferImageExt(contentType: string | null, url: string): string {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('png')) return 'png';
  if (ct.includes('webp')) return 'webp';
  if (ct.includes('gif')) return 'gif';
  if (/\.(png|webp|gif|jpeg|jpg)(?:$|\?)/i.test(url)) {
    const ext = url.match(/\.(png|webp|gif|jpeg|jpg)(?:$|\?)/i)?.[1]?.toLowerCase() || 'jpg';
    return ext === 'jpeg' ? 'jpg' : ext;
  }
  return 'jpg';
}

async function uploadWechatPicToGitHub(opts: {
  picUrl: string;
  githubToken: string;
  repo: string;
  branch: string;
  mode: 'direct' | 'pr';
  nowMs: number;
  fetchImpl: typeof fetch;
}): Promise<EditorialImageAttachment> {
  if (!isSafeExternalImageUrl(opts.picUrl)) {
    throw new Error('Unsafe or unsupported WeChat PicUrl.');
  }
  const downloadRes = await opts.fetchImpl(opts.picUrl);
  if (!downloadRes.ok) {
    throw new Error(`WeChat image download failed (${downloadRes.status}).`);
  }
  const bytes = new Uint8Array(await downloadRes.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_WX_IMAGE_BYTES) {
    throw new Error('WeChat image size must be between 1 byte and 8 MB.');
  }

  const ext = inferImageExt(downloadRes.headers.get('content-type'), opts.picUrl);
  const timestamp = Math.floor(opts.nowMs / 1000);
  const shortId = createShortUuid().slice(0, 8);
  const filename = `wx-${timestamp}-${shortId}.${ext}`;
  const repoPath = `public/uploads/${filename}`;
  const publicUrl = `/uploads/${filename}`;

  await commitFileToGitHub({
    repo: opts.repo,
    baseBranch: opts.branch,
    token: opts.githubToken,
    mode: opts.mode,
    filePath: repoPath,
    contentBase64: encodeBase64Bytes(bytes),
    commitMessage: `upload(wechat): ${filename}`,
    prTitle: `WeChat image upload: ${filename}`,
    branchPrefix: 'wx-img',
    fetchImpl: opts.fetchImpl,
  });

  return {
    url: publicUrl,
    alt: '微信思绪配图',
  };
}

function buildWechatHelpMessage(openId: string, env: WechatWebhookEnv): string {
  const kvReady = Boolean(env.COMMUNITY_KV);
  const llmReady = Boolean(env.LLM_API_KEY?.trim());
  const tavilyReady = Boolean(env.TAVILY_API_KEY?.trim());
  return [
    '智站 · 微信个人写作机器人 (kraftwerk.site)',
    `你的 OpenID / UserID：${openId}`,
    '',
    '可用指令：',
    '1. 直接发文字或图片 → 自动排版、标划关键字与核心段并直发至「个人写作」',
    '2. /draft <内容> 或 /草稿 <内容> → 编排并保存为草稿（draft: true）',
    '3. 多条思绪合并模式（24h 缓冲）：',
    '   · /start_essay 或 /长文 开启缓冲',
    '   · 连发多条文字与图片',
    '   · /publish（/发布）合并直发，或 /publish_draft（/存草稿）存草稿',
    '   · /cancel（/取消）清空缓冲',
    '4. /research <一句话> 或 /搜 <一句话> → Tavily 全文检索 5 文 + 3 视频，Gemini (T=0.1) 按 5 维证据分流（>9.2 精选 · 8.5–9.2 入 /studio 待审 · <8.5 筛除）',
    '5. /id 或 /help → 查看身份标识与状态',
    '',
    `状态：编排=${llmReady ? 'Gemini + 规则兜底' : '规则编排'} · 缓冲=${kvReady ? '已就绪' : '未绑定KV'} · 研究=${tavilyReady ? 'Tavily已就绪' : '未配置TAVILY_API_KEY'}`,
  ].join('\n');
}

function buildWechatReceipt(opts: {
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
    opts.draft ? '📝 已编排并保存为草稿（draft: true）' : '✅ 已自动编排并发布到「个人写作」',
    `标题：${opts.title}`,
    `板块：${opts.category}`,
    `标注：关键字下划线 ${opts.keywordCount} 处 · 加粗重点段 ${opts.boldParagraphCount} 段${opts.imageCount > 0 ? ` · 配图 ${opts.imageCount} 张` : ''}`,
    `引擎：${opts.engine === 'gemini' ? 'Gemini 2.5 Flash' : '内置规则编排器'}`,
    opts.draft
      ? `路径：src/content/writing/${opts.slug}.md`
      : `直链：${articleUrl}`,
  ];
  if (opts.commitUrl) lines.push(`Commit：${opts.commitUrl}`);
  if (opts.prUrl) lines.push(`PR：${opts.prUrl}`);
  return lines.join('\n');
}

/**
 * GET /api/wechat/webhook — Official Account (`signature`) & WeCom (`msg_signature` + AES) echostr verification.
 */
export async function handleWechatWebhookGet(
  request: Request,
  env: WechatWebhookEnv = {}
): Promise<Response> {
  if (request.method.toUpperCase() !== 'GET') {
    return textNoStore('Method not allowed', 405);
  }

  const token = env.WECHAT_TOKEN?.trim() || '';
  if (token.length < 8) {
    return textNoStore('Unauthorized', 401);
  }

  const url = new URL(request.url);
  const timestamp = url.searchParams.get('timestamp') || '';
  const nonce = url.searchParams.get('nonce') || '';
  const echostr = url.searchParams.get('echostr') || '';
  const msgSignature = url.searchParams.get('msg_signature') || '';
  const signature = url.searchParams.get('signature') || '';

  if (!echostr) {
    return textNoStore('Unauthorized', 401);
  }

  // WeCom / Safe-Mode encrypted echostr verification
  if (msgSignature) {
    const valid = await verifyWechatSignature({
      token,
      timestamp,
      nonce,
      signature: msgSignature,
      encryptOrEchostr: echostr,
    });
    if (!valid) {
      return textNoStore('Unauthorized', 401);
    }
    const aesKey = env.WECHAT_ENCODING_AES_KEY?.trim();
    if (!aesKey) {
      return textNoStore('Missing WECHAT_ENCODING_AES_KEY', 500);
    }
    try {
      const expectedId = env.WECHAT_CORP_ID?.trim() || env.WECHAT_APP_ID?.trim();
      const { message } = await decryptWechatPayload(echostr, aesKey, expectedId);
      return textNoStore(message, 200);
    } catch {
      return textNoStore('Unauthorized', 401);
    }
  }

  // Standard Official Account plaintext signature verification
  const valid = await verifyWechatSignature({
    token,
    timestamp,
    nonce,
    signature,
  });
  if (!valid) {
    return textNoStore('Unauthorized', 401);
  }

  return textNoStore(echostr, 200);
}

/**
 * POST /api/wechat/webhook — receives WeChat Official Account / WeCom XML messages.
 */
export async function handleWechatWebhookPost(
  request: Request,
  env: WechatWebhookEnv = {},
  deps: WechatWebhookDeps = {}
): Promise<Response> {
  if (request.method.toUpperCase() !== 'POST') {
    return textNoStore('Method not allowed', 405);
  }

  const token = env.WECHAT_TOKEN?.trim() || '';
  if (token.length < 8) {
    return textNoStore('Unauthorized', 401);
  }

  const url = new URL(request.url);
  const timestamp = url.searchParams.get('timestamp') || '';
  const nonce = url.searchParams.get('nonce') || '';
  const signature = url.searchParams.get('signature') || '';
  const msgSignature = url.searchParams.get('msg_signature') || '';
  const encryptType = (url.searchParams.get('encrypt_type') || '').toLowerCase();

  let rawXml: string;
  try {
    rawXml = await request.text();
  } catch {
    return textNoStore('Invalid XML body', 400);
  }
  if (!rawXml.trim()) {
    return textNoStore('Empty XML body', 400);
  }

  const outerMap = parseWechatXml(rawXml);
  const hasEncryptedNode = Boolean(outerMap.Encrypt);
  const isEncryptedMode = hasEncryptedNode || encryptType === 'aes' || Boolean(msgSignature);

  let payloadMap = outerMap;
  let replyReceiveId = env.WECHAT_CORP_ID?.trim() || env.WECHAT_APP_ID?.trim() || '';

  if (isEncryptedMode) {
    const encrypted = outerMap.Encrypt || '';
    const valid = await verifyWechatSignature({
      token,
      timestamp,
      nonce,
      signature: msgSignature,
      encryptOrEchostr: encrypted,
    });
    if (!valid) {
      return textNoStore('Unauthorized', 401);
    }
    const aesKey = env.WECHAT_ENCODING_AES_KEY?.trim();
    if (!aesKey) {
      return textNoStore('Missing WECHAT_ENCODING_AES_KEY', 500);
    }
    try {
      const decrypted = await decryptWechatPayload(encrypted, aesKey, replyReceiveId || undefined);
      replyReceiveId = decrypted.receiveId;
      payloadMap = parseWechatXml(decrypted.message);
    } catch {
      return textNoStore('Unauthorized', 401);
    }
  } else {
    const valid = await verifyWechatSignature({
      token,
      timestamp,
      nonce,
      signature,
    });
    if (!valid) {
      return textNoStore('Unauthorized', 401);
    }
  }

  const fromUser = (payloadMap.FromUserName || '').trim();
  const toUser = (payloadMap.ToUserName || '').trim();
  const msgType = (payloadMap.MsgType || '').trim().toLowerCase();
  const eventType = (payloadMap.Event || '').trim().toLowerCase();
  const msgId = (payloadMap.MsgId || '').trim();
  const content = (payloadMap.Content || '').trim();
  const picUrl = (payloadMap.PicUrl || '').trim();

  if (!fromUser || !toUser) {
    return textNoStore('success', 200);
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const nowMs = deps.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const kv = env.COMMUNITY_KV;

  const replyText = async (text: string): Promise<Response> => {
    const plainXml = buildWechatTextReplyXml({
      toUser: fromUser,
      fromUser: toUser,
      content: text,
      createTimeSec: nowSec,
    });
    if (isEncryptedMode && env.WECHAT_ENCODING_AES_KEY?.trim()) {
      const encryptedXml = await wrapEncryptedWechatReplyXml({
        plainXml,
        token,
        encodingAesKey: env.WECHAT_ENCODING_AES_KEY.trim(),
        receiveId: replyReceiveId,
        timestamp: String(nowSec),
        nonce: createShortUuid().slice(0, 10),
      });
      return xmlNoStore(encryptedXml, 200);
    }
    return xmlNoStore(plainXml, 200);
  };

  // Optional MsgId deduplication against WeChat 5s timeout retries
  if (kv && msgId) {
    const dedupKey = `wx:msgid:${msgId}`;
    const seen = await kv.get(dedupKey);
    if (seen) {
      return textNoStore('success', 200);
    }
    await kv.put(dedupKey, '1', { expirationTtl: MSG_DEDUP_TTL_SECONDS });
  }

  const { command, rest } = msgType === 'text' ? parseWechatCommand(content) : { command: null, rest: '' };

  // Gate 2: Strict WECHAT_ALLOWED_OPENIDS whitelist
  const allowedOpenIds = parseAllowedWechatOpenIds(env.WECHAT_ALLOWED_OPENIDS);
  if (allowedOpenIds.size === 0) {
    if (
      command === '/id' ||
      command === '/start' ||
      (msgType === 'event' && eventType === 'subscribe')
    ) {
      return replyText(
        [
          '智站微信 Bot 首次绑定提示',
          `你的 OpenID / UserID：${fromUser}`,
          '',
          '当前尚未配置 WECHAT_ALLOWED_OPENIDS 白名单，处于只读初始化模式，绝不会写入仓库或调用模型。',
          '请在 Cloudflare Pages Secrets 配置 WECHAT_ALLOWED_OPENIDS 后再开始使用。',
        ].join('\n')
      );
    }
    return textNoStore('success', 200);
  }

  if (!allowedOpenIds.has(fromUser)) {
    // Strictly silent — ZERO LLM calls, ZERO Tavily calls, ZERO GitHub writes
    return textNoStore('success', 200);
  }

  // Subscribe event or help commands
  if (
    (msgType === 'event' && eventType === 'subscribe') ||
    command === '/id' ||
    command === '/start' ||
    command === '/help'
  ) {
    return replyText(buildWechatHelpMessage(fromUser, env));
  }

  if (msgType !== 'text' && msgType !== 'image') {
    return replyText('暂仅支持文字与图片消息，发送 /help 查看可用指令。');
  }

  const bufKey = bufferKeyForWechatUser(fromUser);
  const repo = env.GITHUB_REPO?.trim() || DEFAULT_GITHUB_REPO;
  const branch = env.GITHUB_BRANCH?.trim() || 'main';
  const mode = env.PUBLISH_MODE === 'pr' ? 'pr' : 'direct';
  const ghToken = env.GITHUB_TOKEN?.trim() || '';

  if (command === '/cancel') {
    if (kv) await kv.delete(bufKey);
    return replyText('🗑 已清空当前微信多条思绪缓冲区。');
  }

  const arrangeAndPublish = async (
    compiledText: string,
    images: EditorialImageAttachment[],
    draft: boolean
  ): Promise<Response> => {
    if (!ghToken) {
      return replyText('⚠️ 尚未配置 GITHUB_TOKEN，无法写入仓库 src/content/writing/。');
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
      return replyText(`⚠️ 文章校验失败：${doc.error}`);
    }

    const commitRes = await commitFileToGitHub({
      repo,
      baseBranch: branch,
      token: ghToken,
      mode,
      filePath: doc.repoPath,
      contentBase64: encodeBase64Utf8(doc.markdown),
      commitMessage: `${draft ? 'draft' : 'publish'}(wechat): ${doc.slug}`,
      prTitle: `${draft ? '[Draft] ' : ''}${arranged.title}`,
      prBody: `Auto-arranged from private WeChat Bot.\n\n- Slug: \`${doc.slug}\`\n- Domain: ${arranged.category} (\`${arranged.domainId}\`)\n- Keywords underlined: ${arranged.keywordCount}\n- Bold key paragraphs: ${arranged.boldParagraphCount}`,
      branchPrefix: `wx/${doc.slug}`,
      fetchImpl,
    });

    return replyText(
      buildWechatReceipt({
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
      })
    );
  };

  try {
    // Research pipeline: /research <query> or /搜 <query>
    if (command === '/research') {
      if (!rest) {
        return replyText('用法：发送 /research <一句话主题> 或 /搜 <一句话主题>');
      }
      const tavilyKey = env.TAVILY_API_KEY?.trim();
      if (!tavilyKey) {
        return replyText('⚠️ 尚未配置 TAVILY_API_KEY，暂无法执行全网检索。');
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
            source: 'wechat-research',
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

      let commitUrl: string | undefined;
      if (doc.ok && ghToken) {
        const commitRes = await commitFileToGitHub({
          repo,
          baseBranch: branch,
          token: ghToken,
          mode,
          filePath: doc.repoPath,
          contentBase64: encodeBase64Utf8(doc.markdown),
          commitMessage: `draft(wechat-research): ${doc.slug}`,
          prTitle: `[Research Draft] ${curated.title}`,
          prBody: `WeChat /research draft for query: ${curated.query}`,
          branchPrefix: `wx-research/${doc.slug}`,
          fetchImpl,
        });
        commitUrl = commitRes.commitUrl;
      }

      const topLines = curated.selectedMaterials
        .slice(0, 3)
        .map(
          (item, idx) =>
            `${idx + 1}. [${item.score.toFixed(2)}][${item.material.kind === 'video' ? '视频' : '文章'}] ${item.material.title}`
        );
      const studioReviewUrl = `${SITE_ORIGIN}/studio#curation-review-panel`;

      const lines = [
        commitUrl ? '🔎 已生成研究草稿并写入专栏（draft: true）' : '🔎 已生成研究草稿预览（未配置 GITHUB_TOKEN）',
        `命题：${curated.query}`,
        `标题：${curated.title}（${curated.category}）`,
        `检索：文章 ${search.articles.length} 篇 + 视频 ${search.videos.length} 个 → >${curated.threshold.toFixed(1)} 精选 ${curated.selectedMaterials.length} 条 · ${curated.reviewMinThreshold.toFixed(1)}–${curated.threshold.toFixed(1)} 边界待审 ${curated.reviewMaterials.length} 条 · <${curated.reviewMinThreshold.toFixed(1)} 筛除 ${curated.filteredOutMaterials.length} 条`,
        `标注：关键字下划线 ${curated.keywordCount} 处 · 加粗段 ${curated.boldParagraphCount} 段 · 引擎 ${curated.engine}`,
        ...(topLines.length > 0 ? ['精选速览（>9.2）：', ...topLines] : ['精选速览：暂无超过 9.2 的候选，草稿已记录筛除原因。']),
        ...(curated.reviewMaterials.length > 0
          ? [`边界待审（8.5–9.2）：${curated.reviewMaterials.length} 条（已入队 ${queuedReviewIds.length} 条），请去 ${studioReviewUrl} 人工确认。`]
          : []),
        ...(doc.ok && commitUrl ? [`草稿路径：${doc.repoPath}`, `Commit：${commitUrl}`] : [`摘要：${curated.summary}`]),
      ];
      return replyText(lines.join('\n'));
    }

    // Multi-message buffer mode: /start_essay (/长文)
    if (command === '/start_essay') {
      if (!kv) {
        return replyText('⚠️ 当前未绑定 COMMUNITY_KV，暂无法使用多条思绪缓冲模式；你仍可直接发文字发布。');
      }
      const items: EssayBufferItem[] = [];
      if (rest) {
        items.push({ text: rest, createdAt: new Date(nowMs).toISOString() });
      }
      const state: EssayBufferState = {
        active: true,
        startedAt: new Date(nowMs).toISOString(),
        items,
      };
      await kv.put(bufKey, JSON.stringify(state), { expirationTtl: BUFFER_TTL_SECONDS });
      return replyText(
        items.length > 0
          ? '🗂 已开启微信多条思绪缓冲并收入第 1 条（24h 有效）。继续发送文字或图片，完成后发 /publish（/发布）或 /publish_draft（/存草稿）。'
          : '🗂 已开启微信多条思绪缓冲（24h 有效）。继续发送文字或图片，完成后发 /publish（/发布）合并发布、/publish_draft（/存草稿）存草稿，或 /cancel 清空。'
      );
    }

    // Multi-message buffer publish: /publish (/发布) or /publish_draft (/存草稿)
    if (command === '/publish' || command === '/publish_draft') {
      const isDraft = command === '/publish_draft';
      const rawBuf = kv ? await kv.get(bufKey) : null;
      let buf: EssayBufferState | null = null;
      if (rawBuf) {
        try {
          const parsed = JSON.parse(rawBuf) as EssayBufferState;
          if (parsed && parsed.active && Array.isArray(parsed.items)) buf = parsed;
        } catch {
          buf = null;
        }
      }

      const items: EssayBufferItem[] = buf ? [...buf.items] : [];
      if (rest) {
        items.push({ text: rest, createdAt: new Date(nowMs).toISOString() });
      }
      if (items.length === 0) {
        return replyText('草稿缓冲区为空。请先发 /start_essay（/长文）再连发内容，或直接发送文字自动发布。');
      }

      const textParts: string[] = [];
      const images: EditorialImageAttachment[] = [];
      for (const item of items) {
        if (item.text) textParts.push(item.text);
        if (item.imageUrl) {
          images.push({ url: item.imageUrl, alt: item.caption || '微信思绪配图', caption: item.caption });
        }
      }
      const res = await arrangeAndPublish(textParts.join('\n\n'), images, isDraft);
      if (kv) await kv.delete(bufKey);
      return res;
    }

    // Single-message draft: /draft <content> (/草稿 <content>)
    if (command === '/draft') {
      if (!rest) {
        return replyText('用法：发送 /draft 你的思绪内容（或 /草稿 你的思绪内容）。');
      }
      return await arrangeAndPublish(rest, [], true);
    }

    // Image message handling
    if (msgType === 'image') {
      if (!picUrl) {
        return replyText('⚠️ 未在微信图片消息中获取到 PicUrl。');
      }
      if (!ghToken) {
        return replyText('⚠️ 尚未配置 GITHUB_TOKEN，无法上传图片。');
      }
      const uploaded = await uploadWechatPicToGitHub({
        picUrl,
        githubToken: ghToken,
        repo,
        branch,
        mode,
        nowMs,
        fetchImpl,
      });

      if (kv) {
        const existingRaw = await kv.get(bufKey);
        if (existingRaw) {
          try {
            const buf = JSON.parse(existingRaw) as EssayBufferState;
            if (buf && buf.active && Array.isArray(buf.items)) {
              buf.items.push({
                imageUrl: uploaded.url,
                createdAt: new Date(nowMs).toISOString(),
              });
              await kv.put(bufKey, JSON.stringify(buf), { expirationTtl: BUFFER_TTL_SECONDS });
              return replyText(
                `📥 图片已上传并收入缓冲（共 ${buf.items.length} 条）。继续发送文字或图片，完成后发 /publish 合并发布。`
              );
            }
          } catch {
            // ignore corrupted buffer
          }
        }
      }

      return await arrangeAndPublish('', [uploaded], false);
    }

    // Normal text message: append to active buffer if present, else publish immediately
    if (kv) {
      const existingRaw = await kv.get(bufKey);
      if (existingRaw) {
        let buf: EssayBufferState | null = null;
        try {
          const parsed = JSON.parse(existingRaw) as EssayBufferState;
          if (parsed && parsed.active && Array.isArray(parsed.items)) buf = parsed;
        } catch {
          buf = null;
        }
        if (buf && content) {
          buf.items.push({
            text: content,
            createdAt: new Date(nowMs).toISOString(),
          });
          await kv.put(bufKey, JSON.stringify(buf), { expirationTtl: BUFFER_TTL_SECONDS });
          return replyText(
            `📥 已收入微信草稿缓冲（共 ${buf.items.length} 条）。继续发送，或发 /publish（/发布）合并发布、/publish_draft（/存草稿）存草稿。`
          );
        }
      }
    }

    if (!content) {
      return textNoStore('success', 200);
    }

    return await arrangeAndPublish(content, [], false);
  } catch (err) {
    const safeMsg = err instanceof Error ? err.message : 'Unexpected WeChat webhook error.';
    return replyText(`⚠️ 处理失败：${safeMsg.slice(0, 220)}`);
  }
}

export const onRequestGet: PagesFunction<WechatWebhookEnv> = (context) =>
  handleWechatWebhookGet(context.request, context.env);

export const onRequestPost: PagesFunction<WechatWebhookEnv> = (context) =>
  handleWechatWebhookPost(context.request, context.env);
