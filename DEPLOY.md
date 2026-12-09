# 智站-Be wise up (kraftwerk.site) 部署与上线操作手册 (DEPLOY.md)

本手册提供将 **智站-Be wise up**（`kraftwerk.site`）静态博客、私密写作门禁 Cloudflare Pages Functions 以及 `workers/daily-curator` 每日北京时间 20:00 准时发刊 Worker 部署到生产环境的精确步骤。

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

5. **绑定 `COMMUNITY_KV` 命名空间（留言墙、反馈与 `/studio` 队列必需）**：
   - 在 Pages 项目 → **Settings** → **Functions** → **KV namespace bindings** 中添加绑定：
     - Variable name: `COMMUNITY_KV`
     - KV namespace: 选择与 `workers/daily-curator/wrangler.toml` 相同的命名空间（ID: `949daac7fab049159fdc8377d6157984`）。
   - 部署后访问 `GET https://kraftwerk.site/api/guestbook/notes`，确认返回中 `"kvBound": true`（若为 `false`，说明 Pages 尚未绑定 `COMMUNITY_KV`，留言墙将仅展示 2026-12-05 冷启动种子便签）。
6. 保存后进入 **Deployments** 执行一次 `Retry deployment`，确保 Pages Functions（`functions/studio/_middleware.ts`、`functions/api/_middleware.ts`、`functions/api/auth.ts`、`functions/api/feedback.ts`、`functions/api/guestbook/*`、`functions/api/publish.ts`、`functions/api/upload-image.ts`、`functions/api/telegram/webhook.ts`、`functions/api/wechat/webhook.ts`）加载生效。

7. **私密 Telegram Bot 自动编排发布（可选，强烈推荐）**：详见 [TELEGRAM.md](./TELEGRAM.md) 4 步启用流程（通过 `@BotFather` 建 Bot → `wrangler pages secret put` 写入 `TELEGRAM_BOT_TOKEN` / `TELEGRAM_WEBHOOK_SECRET` / `TELEGRAM_ALLOWED_USER_ID` → 运行 `node scripts/setup-telegram-webhook.mjs` 注册 `https://kraftwerk.site/api/telegram/webhook`）。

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

## 五、部署每日北京时间 20:00 定时发刊 Worker (`workers/daily-curator`) 与自动重建闭环

1. `workers/daily-curator/wrangler.toml` 已配置为 V12 两阶段流水线（**每日北京时间 20:00 / UTC 12:00 唯一准时发刊**）：
   - **阶段 A · 静默分片采集缓冲**：`0 0,2,4,6,8,10,14,16,18,20,22 * * *`（UTC，每天 11 轮，避开 UTC 12:00；滚动覆盖 159 个主流深度媒体与独立博客信源，经规则过滤与 Gemini 5 维加权评分，仅将 `> 9.0` 达标候选暂存至 `COMMUNITY_KV` 的 `curator:staging:<nextEditionDate>`，**绝不提前提交 GitHub 或触发 Pages 重建**）。
   - **阶段 B · 每日主发刊（北京时间 20:00）**：`0 12 * * *`（UTC 12:00 = 北京时间 20:00；执行终轮分片扫描并与 KV 暂存池合并去重，生成当期完整 `src/data/picks/<todayCST>.json`、12 节 `historyRail`、轮换 4K 封面并原子提交至 `KRAFTWERKFANS/kraftwerk-site` 的 `main` 分支，清理已消费暂存池）。
   - **每日兜底巡检（北京时间 20:15）**：`15 12 * * *`（UTC 12:15 = 北京时间 20:15；核查当日刊期是否已发布，已发布则静默跳过零重复提交，若 20:00 因瞬时故障未发布则立即补发并在失败时发送告警邮件）。
   - **模型与密钥**：沿用远端 `LLM_PROVIDER = "gemini"` 与 `LLM_MODEL = "gemini-2.5-flash"`，并通过 `wrangler secret put` 维护 `GITHUB_TOKEN`、`LLM_API_KEY`、`CURATOR_TRIGGER_TOKEN`。
2. **Worker 提交 → Cloudflare Pages 自动重建闭环**：
   - `kraftwerk-site` Cloudflare Pages 项目已关联 GitHub（`Git Provider: Yes`），因此 Worker 于每日 20:00 直推 `main` 分支后会自动触发 Pages 构建并更新 `https://kraftwerk.site`（前端 4K 封面、主页剧照、黑胶推荐、历史长卷与「今日一期」标签同样遵循北京时间 20:00 刊期换日线同步切换）。
   - 个人写作通道（Telegram Bot `/api/telegram/webhook` 与 `/studio`）保持随时触发即刻发布，不受 20:00 定时发刊限制。
   - 此外 Worker 原生支持可选 `PAGES_DEPLOY_HOOK_URL` Secret：如需双保险，可在 Cloudflare Pages → **Settings → Builds & deployments → Deploy hooks** 创建 `main` 分支 Hook 并执行 `npx wrangler secret put PAGES_DEPLOY_HOOK_URL`，每次发刊 commit 成功后 Worker 将自动 POST 触发重建。
3. 部署与手动演练：

```powershell
cd C:\Users\admin\kraftwerk-site\workers\daily-curator
npx wrangler deploy
# 安全干跑（不写 GitHub、不改 KV 暂存池）
curl.exe -X POST "https://kraftwerk-daily-curator.<your-subdomain>.workers.dev/run?dry=1" `
  -H "Authorization: Bearer <YOUR_CURATOR_TRIGGER_TOKEN>"
# 手动触发单轮分片缓冲（仅写 KV 暂存池）
curl.exe -X POST "https://kraftwerk-daily-curator.<your-subdomain>.workers.dev/run?mode=stage" `
  -H "Authorization: Bearer <YOUR_CURATOR_TRIGGER_TOKEN>"
# 手动触发 20:00 发刊合并提交（若当日已发布将安全跳过）
curl.exe -X POST "https://kraftwerk-daily-curator.<your-subdomain>.workers.dev/run?mode=publish" `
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
5. **Worker Cron 巡检**：每日北京时间 20:00（UTC 12:00）发刊与 20:15（UTC 12:15）兜底巡检后查看 Cloudflare Worker Logs、`/health` 与 `/studio` 实时遥测面板。

---

## 七、Cloudflare R2 每日原图拉取流程（`scripts/download-from-r2.py`）

当每日画图任务将高分辨率原图及清单发布至公开 R2 桶（默认自定义域名 `https://images.kraftwerk.site`）后，可使用仓库自带的纯 Python 3 标准库脚本 `scripts/download-from-r2.py`（零第三方 `pip` 依赖，兼容 Windows / macOS / Linux）安全拉取至本地 `assets/daily/<YYYY-MM-DD>/`：

1. **基础 URL 解析优先级**（无需配置任何私钥，仅使用公开读域名）：
   - 命令行参数 `--base-url <url>`
   - 环境变量 `R2_PUBLIC_BASE`
   - 本地 `.env` 中的 `R2_PUBLIC_BASE`（模板见 `.env.example`：`R2_PUBLIC_BASE=https://images.kraftwerk.site`）
   - 默认值：`https://images.kraftwerk.site`

2. **常用执行命令**：

```powershell
# 拉取指定日期的 R2 清单与原图（默认写入 assets/daily/2026-12-09/）
python scripts/download-from-r2.py --date 2026-12-09

# 输出结构化 JSON 报告，便于自动化流水线解析
python scripts/download-from-r2.py --date 2026-12-09 --json

# 显式指定基础域名、清单 URL 或输出目录
python scripts/download-from-r2.py --date 2026-12-09 `
  --base-url https://images.kraftwerk.site `
  --out-dir assets/daily/2026-12-09
python scripts/download-from-r2.py --manifest-url https://images.kraftwerk.site/daily/2026-12-09/manifest.json --json
```

3. **顺序下载、格式兼容与安全校验保证**：
   - **严格下载顺序**：先拉取 `<R2_PUBLIC_BASE>/daily/<date>/manifest.json`，再按 **Hero 横幅 → 文章配图（兼容 `picks` / `articles` 字典或数组）→ 历史长卷（兼容 `mural.panels` / `panels` 字典或数组）** 严格顺序逐一下载，并在全部校验通过后原子写出规范化 `assets/daily/<date>/manifest.json`。
   - **魔数校验防污染**：每张图落盘前均在内存中严格校验非空及文件魔数（PNG `89 50 4E 47 0D 0A 1A 0A`、WebP `RIFF....WEBP`、JPEG `FF D8 FF`），直接拦截 Cloudflare/网关返回的 HTTP 200 HTML 错误页，绝不将 HTML 或空文件写入磁盘。
   - **明确退出码契约**：
     - `0`：全部原图校验通过并写入目标目录及规范化 `manifest.json`。
     - `2`：远端 `manifest.json` 返回 **HTTP 404**，明确提示「等待清单就绪」，不创建目录、不写入任何伪造占位文件。
     - `1`：参数非法、网络/HTTP 错误、清单非合法 JSON 或魔数/空文件校验失败。

4. **本地单元测试验证**：

```powershell
npm run test:r2
```
