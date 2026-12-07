# 私密 Telegram Bot 自动编排与发布指南 (`TELEGRAM.md`)

通过专属私密 Telegram Bot，你可以随时把零碎思绪、长段想法或配图直接发给机器人——后台自动完成**格式字体编排、9 大板块归属、核心关键字鼠尾草绿下划线（`<u class="kw-key">`）与重要段落加粗眉批**，原子提交至 `KRAFTWERKFANS/kraftwerk-site` 的 `src/content/writing/*.md`，约 45 秒后自动上线到 `https://kraftwerk.site/writing/`。

> **三重安全门禁**：
> 1. `functions/api/_middleware.ts` 仅放行 `POST /api/telegram/webhook`，`/studio` 与其他私密 `/api/*` 维持 HTTP 401 `no-store`。
> 2. Webhook 入口执行常量时间校验 `X-Telegram-Bot-Api-Secret-Token` 与 `TELEGRAM_WEBHOOK_SECRET`（不匹配直接 HTTP 401 `no-store`）。
> 3. 严格校验 `message.from.id` 白名单 `TELEGRAM_ALLOWED_USER_ID`：非白名单陌生人静默忽略，**绝不调用 LLM 或写入仓库**。

---

## 4 步极简启用流程

### 第 1 步：在 Telegram 创建专属 Bot 获取 Token

1. 在 Telegram 中搜索 **`@BotFather`**，发送 `/newbot`。
2. 按提示设置名称（如 `Kraftwerk 思绪编辑部`）与用户名（以 `bot` 结尾）。
3. 复制 `@BotFather` 返回的 **`TELEGRAM_BOT_TOKEN`**（形如 `123456789:AAH...`）。

### 第 2 步：本机写入 Cloudflare Pages Secrets

在 `C:\Users\admin\kraftwerk-site` 目录依次执行（按提示粘贴对应值）：

```powershell
cd C:\Users\admin\kraftwerk-site

# 1. 必填：Bot Token 与 Webhook 强随机密钥
npx wrangler pages secret put TELEGRAM_BOT_TOKEN --project-name kraftwerk-site
npx wrangler pages secret put TELEGRAM_WEBHOOK_SECRET --project-name kraftwerk-site

# 2. 必填：仅允许你本人的 Telegram 数字 User ID（支持逗号分隔多 ID）
npx wrangler pages secret put TELEGRAM_ALLOWED_USER_ID --project-name kraftwerk-site

# 3. 确认已配置仓库与写入令牌（若此前已为 /studio 配置过可跳过）
npx wrangler pages secret put GITHUB_TOKEN --project-name kraftwerk-site
npx wrangler pages secret put GITHUB_REPO --project-name kraftwerk-site
# 值填：KRAFTWERKFANS/kraftwerk-site

# 4. 可选：启用 Gemini 2.5 Flash 智能编排（未配置时自动降级为内置确定性规则编排器，100% 可用）
npx wrangler pages secret put LLM_API_KEY --project-name kraftwerk-site

# 5. 可选：启用 /research 或 /搜 指令（Tavily 全网检索 5 篇文章 + 3 个视频 -> Gemini 5 维 >9.0 筛水文生成草稿）
npx wrangler pages secret put TAVILY_API_KEY --project-name kraftwerk-site
```

> **不知道自己的数字 User ID？**  
> 先只配置 `TELEGRAM_BOT_TOKEN` 和 `TELEGRAM_WEBHOOK_SECRET`，完成第 3 步绑定后，在 Telegram 中给机器人发送 `/id` 或 `/start`——机器人在未配置白名单时处于只读初始化模式，**绝不写入仓库**，只会回传你的纯数字 `user_id`。拿到数字后再补跑 `wrangler pages secret put TELEGRAM_ALLOWED_USER_ID --project-name kraftwerk-site` 即可。

### 第 3 步：一键注册并核验 Webhook

```powershell
cd C:\Users\admin\kraftwerk-site
$env:TELEGRAM_BOT_TOKEN="<你的 Bot Token>"
$env:TELEGRAM_WEBHOOK_SECRET="<第 2 步填入的同一段 Secret>"   # 若未传将自动生成并提示写入 Pages Secret
node scripts/setup-telegram-webhook.mjs
```

脚本会自动调用 Telegram `setWebhook` 绑定 `https://kraftwerk.site/api/telegram/webhook`，并立刻调用 `getWebhookInfo` 打印核验结果。

### 第 4 步：发一段思绪验证自动发布

打开 Telegram 与你的机器人对话，直接发送一段思考（或附带配文的图片）。几秒后你会收到即时回执：

- 凝练标题与归属的 9 大板块（严格区分 `科技`/`科学` 与 `心理学（机制）`/`意识（是什么）`）
- 自动标注的关键字下划线数量与加粗重点段落数
- 文章直链 `https://kraftwerk.site/writing/<slug>/`（Cloudflare Pages 约 45 秒构建生效）
- 对应的 GitHub Commit 链接

---

## 交互指令速查

| 指令 / 操作 | 效果 |
| :--- | :--- |
| **直接发送文字**（或带配文图片） | 自动分段、标划关键字 `<u class="kw-key">`、加粗核心论点段并直发至「个人写作」 |
| `/draft <内容>` | 自动编排并以 `draft: true` 保存草稿，不公开显示 |
| `/research <一句话>` · `/搜 <一句话>` | 触发 Tavily（5 篇文章 + 3 个视频）+ Gemini 5 维 >9.0 打分筛水文，生成结构化中文研究草稿（`draft: true`） |
| `/start_essay` | 开启 24 小时多条思绪缓冲区（存于 `COMMUNITY_KV`），期间连发文字与图片自动累积 |
| `/publish` | 将缓冲区内所有思绪与配图合并编排为一篇完整文章发布并清空缓冲 |
| `/publish_draft` | 将缓冲区合并编排为草稿（`draft: true`）并清空缓冲 |
| `/cancel` | 清空当前思绪缓冲区 |
| `/id` · `/start` · `/help` | 返回你的数字 User ID、中文操作指南与当前引擎/KV/Tavily 状态 |
