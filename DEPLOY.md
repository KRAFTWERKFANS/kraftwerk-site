# kraftwerk.site 部署与上线操作手册 (DEPLOY.md)

本手册提供将 `kraftwerk.site` 静态博客、`/studio` Cloudflare Pages Functions 以及 `workers/daily-curator` 每日精选 Worker 部署到生产环境的精确步骤。

> **上线前提醒**：本地仓库已完成全部构建、静态校验与单元测试，**尚未**推送到 GitHub、**尚未**改动 Spaceship DNS、**尚未**部署到 Cloudflare。请按以下步骤确认并执行。

---

## 一、GitHub 建仓与推送代码

1. 在 GitHub 创建一个私有或公开仓库（推荐私有或公开均可，例如 `<your-github-username>/kraftwerk-site`），**不要**勾选初始化 README / `.gitignore`（本地仓库已有完整 commit）。
2. 在本地 `C:\Users\admin\kraftwerk-site` 目录绑定远端并推送：

```powershell
cd C:\Users\admin\kraftwerk-site
git branch -M main
git remote add origin https://github.com/<your-github-username>/kraftwerk-site.git
git push -u origin main
```

3. 创建一个 **Fine-grained Personal Access Token (PAT)**（供 `/studio` 与每日拉取 Worker 自动写回仓库使用）：
   - GitHub → `Settings` → `Developer settings` → `Personal access tokens` → `Fine-grained tokens` → `Generate new token`
   - Repository access：仅勾选 `Only select repositories` → 选择 `kraftwerk-site`
   - Repository permissions：
     - `Contents`: **Read and write**
     - `Pull requests`: **Read and write**（当 `PUBLISH_MODE=pr` 或 `CURATOR_MODE=pr` 时必需）
     - `Metadata`: **Read-only**（默认勾选）
   - 妥善保存生成的 `github_pat_...`。

---

## 二、Cloudflare Pages 绑定与构建配置

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**。
2. 选择仓库 `<your-github-username>/kraftwerk-site`，填写构建参数：
   - **Production branch**: `main`
   - **Framework preset**: `Astro`
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
   - **Node version**（环境变量）：`NODE_VERSION=22`（或更高版本）
3. 首次部署完成后，进入 Pages 项目 → **Settings** → **Environment variables**（Production），配置以下环境变量（Sensitive 项请勾选 Encrypt）：

| 变量名 | 必填 | 示例值 / 说明 |
| :--- | :---: | :--- |
| `PUBLISH_TOKEN` | 是 | 强随机发布口令（建议 `openssl rand -hex 24`），`/studio` 生产发布与图片上传强制校验 |
| `GITHUB_TOKEN` | 是 | 上一步创建的 Fine-grained PAT |
| `GITHUB_REPO` | 是 | `<your-github-username>/kraftwerk-site` |
| `GITHUB_BRANCH` | 否 | 默认 `main` |
| `PUBLISH_MODE` | 否 | `direct`（直接提交触发构建，默认）或 `pr`（生成 PR 审阅后合并） |

4. 保存环境变量后，进入 **Deployments** 触发一次 `Retry deployment`，使 Pages Functions（`functions/api/publish.ts`、`functions/api/upload-image.ts`）加载新变量。

---

## 三、Spaceship 域名与 DNS 绑定 (`kraftwerk.site`)

推荐采用 **方案 A（将 NS 托管至 Cloudflare）**，可获得根域名 CNAME 展平、免费 Universal SSL、全链路 HTTPS 与零配置边缘缓存；若希望继续保留 Spaceship 解析，可使用 **方案 B**。

### 方案 A（推荐）：将 Spaceship Nameservers 迁至 Cloudflare

1. 在 Cloudflare Dashboard → **Add a site** → 输入 `kraftwerk.site` → 选择 **Free** 套餐。
2. Cloudflare 会分配一对 Nameservers（例如 `alice.ns.cloudflare.com` 与 `bob.ns.cloudflare.com`）。
3. 登录 **Spaceship** → **Domain Manager** → 点击 `kraftwerk.site` → **Nameservers** → 切换为 **Custom Nameservers**，填入 Cloudflare 提供的两条 NS 记录并保存。
4. 等待 NS 生效（通常 5–30 分钟）后，进入 Cloudflare Pages 项目 → **Custom domains** → **Set up a custom domain**：
   - 添加 `kraftwerk.site`（Cloudflare 自动写入根域名 CNAME 并签发 TLS 证书）
   - 可选添加 `www.kraftwerk.site` 并配置 Bulk Redirect / Page Rule 将 `www.kraftwerk.site/*` 301 重定向至 `https://kraftwerk.site/$1`。
5. 在 Cloudflare **SSL/TLS** → **Overview** 设为 **Full (strict)**，并在 **Edge Certificates** 开启 **Always Use HTTPS** 与 **Automatic HTTPS Rewrites**。

### 方案 B：保留 Spaceship DNS，使用 ALIAS / CNAME 指向

1. 在 Cloudflare Pages → **Custom domains** 添加 `kraftwerk.site`（记下分配的 `<project>.pages.dev` 目标域名）。
2. 在 Spaceship → **Advanced DNS** 添加记录：
   - 类型 `ALIAS`（或 `ANAME`），主机 `@`，目标 `<project>.pages.dev`
   - 类型 `CNAME`，主机 `www`，目标 `<project>.pages.dev`
   - 若 Cloudflare 要求域名所有权校验 TXT 记录，按页面提示添加 `_cf-custom-hostname` / 校验 TXT。

---

## 四、部署每日精选 Worker (`workers/daily-curator`)

1. 编辑 `workers/daily-curator/wrangler.toml`，将 `GITHUB_REPO` 替换为你的真实仓库 `<your-github-username>/kraftwerk-site`，并按需调整：
   - `CURATOR_MODE`: 默认 `"pr"`（每日自动提 PR 供人工复核，最安全），可改为 `"direct"` 自动合入触发重建。
   - `LLM_PROVIDER`: 支持 `"openai"`（兼容 OpenAI / DeepSeek / OpenRouter 等，通过 `LLM_BASE_URL` 配置）、`"gemini"`、`"anthropic"`。
   - `LLM_MODEL`: 例如 `gpt-4.1-mini` / `gemini-2.5-flash` / `claude-3-7-sonnet-latest`。
   - Cron 触发器已预设为 `0 23 * * *`（UTC 23:00 = 北京时间每日 07:00）。

2. 在本地安装 Wrangler（或使用 `npx wrangler`）登录并写入 Worker Secrets：

```powershell
cd C:\Users\admin\kraftwerk-site\workers\daily-curator
npx wrangler login
npx wrangler secret put GITHUB_TOKEN
npx wrangler secret put LLM_API_KEY
npx wrangler secret put CURATOR_TRIGGER_TOKEN
npx wrangler deploy
```

3. 手动演练一次 Dry-Run（不写入 GitHub）：

```powershell
curl.exe -X POST "https://kraftwerk-daily-curator.<your-subdomain>.workers.dev/run?dry=1" `
  -H "Authorization: Bearer <YOUR_CURATOR_TRIGGER_TOKEN>"
```

---

## 五、上线后外部独立验证清单

部署完成后，建议按顺序逐项验收：

1. **核心路由与订阅源可用性**：
   - 浏览器打开 `https://kraftwerk.site/`、`/writing`、`/picks`、`/about`、`/colophon`、`/studio`。
   - 确认亮/暗主题手动切换与系统偏好自动跟随正常，宽屏（`≥ 1180px`）文章页右侧旁注对齐，移动端点击序号可折叠展开。
2. **Lighthouse 审计**（Chrome DevTools 或 PageSpeed Insights）：
   - 目标：Performance `>= 98`、Accessibility `>= 98`、Best Practices `100`、SEO `100`。
3. **W3C HTML & Feed 校验**：
   - HTML 校验：`https://validator.w3.org/nu/?doc=https://kraftwerk.site/`
   - RSS 2.0 校验：`https://validator.w3.org/feed/` 分别校验 `https://kraftwerk.site/rss.xml` 与 `https://kraftwerk.site/picks/rss.xml`
   - JSON Feed 校验：`https://kraftwerk.site/feed.json` 返回合法 JSON 且 `Content-Type` 为 `application/feed+json`
4. **SSL Labs 证书评级**：
   - 访问 `https://www.ssllabs.com/ssltest/analyze.html?d=kraftwerk.site`，确认达到 **A / A+** 评级。
5. **安全回归测试（`/api/publish`）**：
   - 不带 Token 发送 `POST https://kraftwerk.site/api/publish`，确认返回 `HTTP 401 Unauthorized`。
   - 带正确 `PUBLISH_TOKEN` 从 `/studio` 发布一篇 `draft: true` 测试文章，确认 GitHub 仓库收到对应 commit / PR。
6. **Worker Cron 运行观察**：
   - 在 Cloudflare Dashboard → **Workers & Pages** → `kraftwerk-daily-curator` → **Logs / Triggers** 确认次日 UTC 23:00 Cron 执行成功，且生成的 PR 仅含 `> 9.0/10` 策展导读与外链（不含原文全文）。
