#!/usr/bin/env node
/**
 * One-command Telegram Bot Webhook binder for kraftwerk.site.
 *
 * Usage (PowerShell):
 *   $env:TELEGRAM_BOT_TOKEN="123456:ABC..."
 *   $env:TELEGRAM_WEBHOOK_SECRET="your-secret"   # optional; auto-generated if omitted
 *   node scripts/setup-telegram-webhook.mjs
 */

import crypto from 'node:crypto';

const WEBHOOK_URL =
  process.env.TELEGRAM_WEBHOOK_URL?.trim() || 'https://kraftwerk.site/api/telegram/webhook';
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
const PROVIDED_SECRET = process.env.TELEGRAM_WEBHOOK_SECRET?.trim() || '';
const DRY_RUN = process.argv.includes('--dry-run');

function generateStrongSecret() {
  return crypto.randomBytes(24).toString('hex');
}

function validateSecretToken(secret) {
  return /^[A-Za-z0-9_-]{8,256}$/.test(secret);
}

async function main() {
  const generated = !PROVIDED_SECRET;
  const secret = PROVIDED_SECRET || generateStrongSecret();

  if (!validateSecretToken(secret)) {
    console.error(
      '[ERROR] TELEGRAM_WEBHOOK_SECRET must be 8-256 characters using only [A-Za-z0-9_-].'
    );
    process.exit(1);
  }

  if (generated) {
    console.log('[INFO] 未检测到环境变量 TELEGRAM_WEBHOOK_SECRET，已自动生成高强度随机 Secret：');
    console.log('');
    console.log(`  ${secret}`);
    console.log('');
    console.log('[NEXT] 请务必将该值写入 Cloudflare Pages Secret：');
    console.log(
      '  npx wrangler pages secret put TELEGRAM_WEBHOOK_SECRET --project-name kraftwerk-site'
    );
    console.log('');
  }

  if (!BOT_TOKEN) {
    console.error('[ERROR] 缺少环境变量 TELEGRAM_BOT_TOKEN。');
    console.error('请先在 PowerShell 中设置后重新运行：');
    console.error('  $env:TELEGRAM_BOT_TOKEN="<从 @BotFather 获取的 Token>"');
    console.error(`  $env:TELEGRAM_WEBHOOK_SECRET="${secret}"`);
    console.error('  node scripts/setup-telegram-webhook.mjs');
    process.exit(1);
  }

  if (DRY_RUN) {
    console.log(`[DRY-RUN] 将绑定 Webhook URL: ${WEBHOOK_URL}`);
    console.log(`[DRY-RUN] Secret 长度: ${secret.length} chars (已隐藏)`);
    return;
  }

  console.log(`[1/2] 正在注册 Telegram Webhook -> ${WEBHOOK_URL} ...`);
  const setRes = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/setWebhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: WEBHOOK_URL,
      secret_token: secret,
      allowed_updates: ['message'],
      drop_pending_updates: false,
    }),
  });

  const setData = await setRes.json().catch(() => ({}));
  if (!setRes.ok || !setData?.ok) {
    console.error(
      `[ERROR] setWebhook 失败 (HTTP ${setRes.status}): ${setData?.description || 'Unknown error'}`
    );
    process.exit(1);
  }
  console.log(`[PASS] setWebhook 成功：${setData.description || 'Webhook was set'}`);

  console.log('[2/2] 正在调用 getWebhookInfo 核验绑定状态 ...');
  const infoRes = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getWebhookInfo`);
  const infoData = await infoRes.json().catch(() => ({}));
  if (!infoRes.ok || !infoData?.ok) {
    console.error(
      `[ERROR] getWebhookInfo 失败 (HTTP ${infoRes.status}): ${infoData?.description || 'Unknown error'}`
    );
    process.exit(1);
  }

  const info = infoData.result || {};
  console.log('');
  console.log('=== Telegram Webhook Info ===');
  console.log(`  URL:                 ${info.url || '(empty)'}`);
  console.log(`  Pending updates:     ${info.pending_update_count ?? 0}`);
  console.log(`  Max connections:     ${info.max_connections ?? 'default'}`);
  console.log(`  Allowed updates:     ${JSON.stringify(info.allowed_updates || ['message'])}`);
  if (info.last_error_message) {
    console.log(`  Last error:          ${info.last_error_message}`);
  } else {
    console.log('  Last error:          none');
  }
  console.log('');

  if (info.url !== WEBHOOK_URL) {
    console.error(`[ERROR] 核验 URL 不匹配，期望 ${WEBHOOK_URL}，实际 ${info.url}`);
    process.exit(1);
  }

  console.log('[DONE] Telegram Webhook 已绑定并核验完成。现在可以直接在 Telegram 中给机器人发送 /id 或一段思绪！');
}

main().catch((err) => {
  console.error('[ERROR]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
