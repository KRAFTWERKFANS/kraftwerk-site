# 私密微信 Bot 自动编排与研究草稿指南 (`WECHAT.md`)

支持接入**微信公众号（订阅号 / 服务号，明文模式或兼容/安全模式）**以及**企业微信自建应用（WeCom 回调验签与 AES-256-CBC 加解密）**，将你的日常思绪、配图或一句话研究命题实时同步到 `kraftwerk.site` 个人写作专栏（`src/content/writing/<slug>.md`）。

> **三重安全门禁**：
> 1. `functions/api/_middleware.ts` 放行 `GET` / `POST /api/wechat/webhook`（用于微信服务器 URL 验签与消息推送），其余私密路由（含 `POST /api/research-draft`、`/api/publish`、`/studio`）维持 HTTP 401 `no-store`。
> 2. Webhook 入口严格执行常量时间 SHA-1 验签（公众号 `signature` / 企业微信 `msg_signature` + `WECHAT_TOKEN`），验签失败直接返回 HTTP 401 `no-store`；开启安全模式或企业微信时自动执行 `WECHAT_ENCODING_AES_KEY` AES-256-CBC 解密与回包加密。
> 3. 严格校验 `FromUserName`（OpenID / 企业微信 UserID）白名单 `WECHAT_ALLOWED_OPENIDS`：非白名单用户静默返回 `success`，**绝不调用 Gemini / Tavily 或写入仓库**。

---

## 配置步骤

### 第 1 步：写入 Cloudflare Pages Secrets

在项目根目录执行：

```powershell
# 1. 必填：微信服务器配置中的 Token（建议 >= 16 位随机字母数字）
npx wrangler pages secret put WECHAT_TOKEN --project-name kraftwerk-site

# 2. 必填：仅允许你本人的 OpenID 或企业微信 UserID（支持逗号分隔多 ID）
npx wrangler pages secret put WECHAT_ALLOWED_OPENIDS --project-name kraftwerk-site

# 3. 可选：公众号安全模式 / 企业微信回调加密密钥（43 位 Base64）与 AppID / CorpID
npx wrangler pages secret put WECHAT_ENCODING_AES_KEY --project-name kraftwerk-site
npx wrangler pages secret put WECHAT_APP_ID --project-name kraftwerk-site
# 企业微信可使用 WECHAT_CORP_ID 替代 WECHAT_APP_ID

# 4. 仓库写入凭证（若此前已为 /studio 或 Telegram Bot 配置可跳过）
npx wrangler pages secret put GITHUB_TOKEN --project-name kraftwerk-site
npx wrangler pages secret put GITHUB_REPO --project-name kraftwerk-site
# 值填：KRAFTWERKFANS/kraftwerk-site

# 5. 可选：启用 Gemini 2.5 Flash 编排/打分 与 Tavily 全网原材料检索
npx wrangler pages secret put LLM_API_KEY --project-name kraftwerk-site
npx wrangler pages secret put TAVILY_API_KEY --project-name kraftwerk-site
```

> **如何获取自己的 OpenID / UserID？**  
> 先只配置 `WECHAT_TOKEN`（及企业微信所需的 `WECHAT_ENCODING_AES_KEY`），不填 `WECHAT_ALLOWED_OPENIDS`。完成第 2 步回调绑定后，向公众号/企业微信应用发送 `/id` 或 `/start`——此时 Bot 处于只读初始化模式，**不会调用 LLM 或写入仓库**，只会回复你的 `FromUserName`。复制后写入 `WECHAT_ALLOWED_OPENIDS` 即可启用全部写作能力。

### 第 2 步：在微信后台绑定服务器 URL

- **服务器地址 (URL)**：`https://kraftwerk.site/api/wechat/webhook`
- **令牌 (Token)**：与第 1 步写入的 `WECHAT_TOKEN` 保持一致
- **消息加解密方式**：
  - 微信公众号可选「明文模式」「兼容模式」或「安全模式」（安全模式需同步配置 `WECHAT_ENCODING_AES_KEY` 与 `WECHAT_APP_ID`）
  - 企业微信自建应用「接收消息服务器配置」同步配置 `WECHAT_TOKEN`、`WECHAT_ENCODING_AES_KEY`、`WECHAT_CORP_ID`
- 点击「提交」后，微信会发送 `GET /api/wechat/webhook?signature=...&echostr=...`（或企业微信 `msg_signature`），验证通过即生效。

---

## 交互指令速查

| 指令 / 操作 | 效果 |
| :--- | :--- |
| **直接发送文字或图片** | 自动排版（关键字 `<u class="kw-key">...</u>`、重要段落 `**加粗**`、9 大板块分类），图片写入 `public/uploads/wx-*.jpg`，文章直发至 `src/content/writing/<slug>.md` |
| `/draft <内容>` · `/草稿 <内容>` | 自动编排并以 `draft: true` 保存草稿，不公开显示 |
| `/start_essay` · `/长文` | 开启 24 小时多条思绪缓冲区（`COMMUNITY_KV`），连发文字与图片自动累积 |
| `/publish` · `/发布` | 将缓冲区内所有文字与图片合并编排为一篇文章发布并清空缓冲 |
| `/publish_draft` · `/存草稿` | 将缓冲区合并编排为草稿（`draft: true`）并清空缓冲 |
| `/cancel` · `/取消` | 清空当前思绪缓冲区 |
| `/research <一句话>` · `/搜 <一句话>` | 触发 **Tavily（5 篇文章 + 3 个视频）+ Gemini 5 维 >9.0 打分筛水文**，生成结构化中文研究草稿并写入 `src/content/writing/<slug>.md`（`draft: true`） |
| `/id` · `/start` · `/help` · `/帮助` | 返回 OpenID / UserID、指令速查与引擎/KV/Tavily 状态 |

---

## 注意事项

- 微信被动回复有 **5 秒超时重试机制**（最多重试 3 次）。当绑定 `COMMUNITY_KV` 时，Webhook 会以 `MsgId` 自动去重（120 秒 TTL），防止因 Gemini / Tavily 处理超过 5 秒而产生重复提交。
- 若希望长耗时研究任务获得完整 JSON 响应与可控参数，也可直接调用受 `PUBLISH_TOKEN` / Studio Session 保护的 `POST /api/research-draft` 接口。
