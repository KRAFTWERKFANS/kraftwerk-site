# 智站-Be wise up (kraftwerk.site) 部署与上线操作手册 (DEPLOY.md)

本手册提供将 **智站-Be wise up**（`kraftwerk.site`）静态博客、私密写作门禁 Cloudflare Pages Functions 以及 `workers/daily-curator` 全时段持续精选 Worker 部署到生产环境的精确步骤。

> **上线前提醒**：本地仓库已完成全部构建、静态校验与单元测试，**尚未**推送到 GitHub、**尚未**改动 Spaceship DNS、**尚未**部署到 Cloudflare。请按以下步骤确认并执行。

---

## 一、GitHub 建仓与推送代码

1. 在 GitHub 创建一个私有或公开仓库（例如 `<your-github-username>/kraftwerk-site`），**不要**勾选初始化 README / `.gitignore`。
2. 在本地 `C:\Users\admin\kraftwerk-site` 目录绑定远端并推送：

```powershell
cd C:\Users\admin\kraftwerk-site
git branch -M main
git remote add origin https://github.com/<your-github-username>/kraftwerk-site.git
git push -u origin main
```

3. 创建一个 **Fine-grained Personal Access Token (PAT)**（供私密发布与每日拉取 Worker 自动写回仓库使用）：
   - GitHub → `Settings` → `Developer settings` → `Personal access tokens` → `Fine-grained tokens` → `Generate new token`
   - Repository access：仅选择 `kraftwerk-site`
   - Repository permissions：
     - `Contents`: **Read and write**
     - `Pull requests`: **Read and write**（使用 `pr` 模式时必需）
     - `Metadata`: **Read-only**

---

## 二、Cloudflare Pages 绑定与环境变量配置

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**。
2. 选择 `<your-github-username>/kraftwerk-site`，填写构建配置：
   - **Production branch**: `main`
   - **Framework preset**: `Astro`
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
   - **Node version**（环境变量）：`NODE_VERSION=22`（或更高）
3. 在 Pages 项目 → **Settings** → **Environment variables**（Production）配置以下变量（Sensitive 项请勾选 Encrypt）：

| 变量名 | 必填 | 示例值 / 说明 |
| :--- | :---: | :--- |
| `PUBLISH_TOKEN` | 是 | 强随机口令（建议 `openssl rand -hex 24`），同时用于 `/studio` 中间件门禁、`/api/auth` Cookie 签发及 `/api/*` Bearer 鉴权 |
| `GITHUB_TOKEN` | 是 | 上一步创建的 Fine-grained PAT |
| `GITHUB_REPO` | 是 | `<your-github-username>/kraftwerk-site` |
| `GITHUB_BRANCH` | 否 | 默认 `main` |
| `PUBLISH_MODE` | 否 | `direct`（直接提交触发构建，默认）或 `pr`（生成 PR 审阅后合并） |
| `RESEND_API_KEY` | 否 | 可选：配置后 `/api/feedback` 优先通过 Resend API 直发至 `zoggieliu@gmail.com`；未配置时自动走 FormSubmit AJAX 网关 |
| `FEEDBACK_FROM_EMAIL` | 否 | 可选：Resend 发件地址（默认 `onboarding@resend.dev`） |

4. **访客意见反馈邮件通道说明（`/feedback/` → `POST /api/feedback` → `zoggieliu@gmail.com`）**：
   - 访客反馈**绝不写入公开 GitHub 仓库或 Issue**，仅通过邮件转发至 `zoggieliu@gmail.com`。
   - **默认免密钥通道（FormSubmit）**：未配置 `RESEND_API_KEY` 时自动走 FormSubmit AJAX 网关。**首次有访客提交后，请前往 `zoggieliu@gmail.com` 点击一次 FormSubmit 发送的激活确认链接**，之后即可永久自动直达。
   - **可选直发通道（Resend）**：如需自定义发件域或更高投递配额，在 Cloudflare Pages 环境变量中配置 `RESEND_API_KEY`（及可选 `FEEDBACK_FROM_EMAIL`）即可无缝切换。

5. 保存后进入 **Deployments** 执行一次 `Retry deployment`，确保 Pages Functions（`functions/studio/_middleware.ts`、`functions/api/_middleware.ts`、`functions/api/auth.ts`、`functions/api/feedback.ts`、`functions/api/publish.ts`、`functions/api/upload-image.ts`、`functions/api/telegram/webhook.ts`）加载生效。

6. **私密 Telegram Bot 自动编排发布（可选，强烈推荐）**：详见 [TELEGRAM.md](./TELEGRAM.md) 4 步启用流程（通过 `@BotFather` 建 Bot → `wrangler pages secret put` 写入 `TELEGRAM_BOT_TOKEN` / `TELEGRAM_WEBHOOK_SECRET` / `TELEGRAM_ALLOWED_USER_ID` → 运行 `node scripts/setup-telegram-webhook.mjs` 注册 `https://kraftwerk.site/api/telegram/webhook`）。

---

## 三、私密发布双重保护：叠加 Cloudflare Zero Trust (Access)

本站已完成第一重隐匿与口令门禁：
- 全部公开页面、导航、页脚、RSS、`sitemap` 均**零入口、零文案**暴露 `/studio`；`robots.txt` 显式 `Disallow: /studio` 与 `/api/`；`/studio` 携带 `noindex, nofollow` 与 `Cache-Control: no-store`。
- 生产环境未登录访问 `/studio` 时，`functions/studio/_middleware.ts` 直接拦截并返回 `HTTP 401` 极简空白单输入框解锁页，**不输出编辑器 HTML 与管理结构**；通过 `POST /api/auth` 常量时间校验后才签发 `HttpOnly; Secure; SameSite=Strict` HMAC 会话 Cookie。

为进一步实现**边缘零信任双重保护**，强烈建议在上线后为 `/studio` 与 `/api/*` 叠加 **Cloudflare Zero Trust (Access)**（Free 套餐免费支持最多 50 名用户）：

1. 进入 [Cloudflare Zero Trust Dashboard](https://one.dash.cloudflare.com/) → **Access** → **Applications** → **Add an application** → 选择 **Self-hosted**。
2. 配置应用基本信息：
   - **Application name**: `Kraftwerk Private Studio`
   - **Session Duration**: `12 hours`（或按需选择 `24 hours`）
   - **Application domain**:
     - Subdomain: 留空（根域）
     - Domain: `kraftwerk.site`
     - Path: `studio`（再分别添加 `api/auth`、`api/publish`、`api/upload-image`，保留 `api/feedback` 对公开访客开放）
3. 配置 **Policies**（访问策略）：
   - Policy name: `Owner Only`
   - Action: `Allow`
   - Include rule: 选择 **Emails** → 仅填写你自己的邮箱地址（例如 `you@example.com`）。
4. 配置 **Authentication**（登录方式）：
   - 保持启用 **One-time PIN**（一次性邮箱验证码，零外部 IdP 依赖；也可以额外绑定 GitHub OAuth）。
5. 保存后验证效果：
   - 任何陌生人访问 `https://kraftwerk.site/studio` 或 `https://kraftwerk.site/api/*` 都会在 Cloudflare 边缘层直接被拦在邮箱一次性验证码门禁之前；
   - 只有通过你的邮箱一次性验证码后，才会进入第二重 `PUBLISH_TOKEN` 常量时间口令解锁与 `HttpOnly` Cookie 会话校验。

---

## 四、Spaceship 域名与 DNS 绑定 (`kraftwerk.site`)

### 方案 A（推荐）：将 Spaceship Nameservers 迁至 Cloudflare

1. 在 Cloudflare Dashboard → **Add a site** → 输入 `kraftwerk.site` → 选择 **Free**。
2. 复制 Cloudflare 分配的两条 Nameservers（例如 `alice.ns.cloudflare.com`、`bob.ns.cloudflare.com`）。
3. 登录 **Spaceship** → **Domain Manager** → `kraftwerk.site` → **Nameservers** → 切换为 **Custom Nameservers** 并保存。
4. NS 生效后，在 Cloudflare Pages → **Custom domains** 添加 `kraftwerk.site`（可选添加 `www.kraftwerk.site` 并 301 重定向至根域）。
5. 在 Cloudflare **SSL/TLS** 设为 **Full (strict)**，开启 **Always Use HTTPS**。

### 方案 B：保留 Spaceship DNS，使用 ALIAS / CNAME 指向

1. 在 Cloudflare Pages → **Custom domains** 添加 `kraftwerk.site`，获取 `<project>.pages.dev`。
2. 在 Spaceship → **Advanced DNS** 添加：
   - `ALIAS`（或 `ANAME`），主机 `@` → `<project>.pages.dev`
   - `CNAME`，主机 `www` → `<project>.pages.dev`
   - 按提示补充域名所有权校验 TXT 记录。

---

## 五、部署全时段持续精选 Worker (`workers/daily-curator`) 与自动重建闭环

1. `workers/daily-curator/wrangler.toml` 已配置为 V5 全时段持续挖掘模式：
   - **Cron 轮巡**：`crons = ["0 */2 * * *"]`（每 2 小时滚动分片扫描 116 个主流深度媒体与独立博客种子源，一天 12 轮持续巡检）。
   - **直推上线**：`CURATOR_MODE = "direct"`，仅当发现库中尚不存在、且 5 维 Rubric 严格 `> 9.0` 并优于该板块当前门槛的更佳文章（或跨自然日轮换今日唯一 4K 封面）时，原子提交到 `KRAFTWERKFANS/kraftwerk-site` 的 `main` 分支；无更佳文章时静默结束、零无效 commit。
   - **模型与密钥**：沿用远端 `LLM_PROVIDER = "gemini"` 与 `LLM_MODEL = "gemini-2.5-flash"`，并通过 `wrangler secret put` 维护 `GITHUB_TOKEN`、`LLM_API_KEY`、`CURATOR_TRIGGER_TOKEN`。
2. **Worker 提交 → Cloudflare Pages 自动重建闭环**：
   - `kraftwerk-site` Cloudflare Pages 项目已关联 GitHub（`Git Provider: Yes`），因此 Worker 直推 `main` 分支后会自动触发 Pages 构建并更新 `https://kraftwerk.site`。
   - 此外 Worker 原生支持可选 `PAGES_DEPLOY_HOOK_URL` Secret：如需双保险或后续切回 Direct Upload，可在 Cloudflare Pages → **Settings → Builds & deployments → Deploy hooks** 创建 `main` 分支 Hook 并执行 `npx wrangler secret put PAGES_DEPLOY_HOOK_URL`，每次 commit 成功后 Worker 将自动 POST 触发重建。
3. 部署与手动演练：

```powershell
cd C:\Users\admin\kraftwerk-site\workers\daily-curator
npx wrangler deploy
curl.exe -X POST "https://kraftwerk-daily-curator.<your-subdomain>.workers.dev/run?dry=1" `
  -H "Authorization: Bearer <YOUR_CURATOR_TRIGGER_TOKEN>"
```

---

## 六、上线后外部独立验证清单

1. **公开路由与私密隔离检查**：
   - 访问 `https://kraftwerk.site/`、`/writing`、`/picks`、`/about`、`/colophon`，确认页面零 `/studio` 入口。
   - 隐私窗口访问 `https://kraftwerk.site/studio`，确认被 Cloudflare Access 或 `HTTP 401` 极简口令页拦截，响应头含 `Cache-Control: no-store` 与 `X-Robots-Tag: noindex, nofollow`。
   - 未认证请求 `GET https://kraftwerk.site/api/auth` 与 `POST https://kraftwerk.site/api/publish`，确认均返回 `HTTP 401`。
2. **Lighthouse 审计**：目标 Performance `>= 98`、Accessibility `>= 98`、Best Practices `100`、SEO `100`。
3. **W3C HTML & Feed 校验**：校验首页 HTML、`/rss.xml`、`/picks/rss.xml` 与 `/feed.json`。
4. **SSL Labs 评级**：访问 `https://www.ssllabs.com/ssltest/analyze.html?d=kraftwerk.site`，确认 **A / A+**。
5. **Worker Cron 巡检**：次日 UTC 23:00（北京时间 07:00）后查看 Cloudflare Worker Logs 与 GitHub 自动生成的 PR。
