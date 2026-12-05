# kraftwerk.site

个人原创写作博客与每日全网独立博客 `> 9.0/10` 精选雷达。

- **视觉与排版**：瑞士 1px 细线索引网格（首页 / 每日雷达）+ 暖白纸感长文阅读（680px 版心、`line-height: 1.82`、桌面端 `≥ 1180px` 右侧零 JS 旁注、Flexoki 纸墨体系 + 信号红强调色、亮/暗双模式 WCAG AAA `≥ 7:1`）。
- **个人发布**：Git / Markdown（`src/content/writing/*.md`）+ 轻量 `/studio` 双栏编辑器（本地开发直写文件系统；生产环境经 Cloudflare Pages Functions `/api/publish`、`/api/upload-image` 鉴权写回 GitHub）。
- **每日雷达**：Cloudflare Workers 每日 Cron（UTC 23:00 / 北京 07:00）扫描一手验证的独立博客 RSS 种子库，经反 SEO 过滤与 5 维加权 Rubric 打分，仅收录 `> 9.0/10` 且绝不搬运全文。

## 常用命令

```powershell
# 本地开发预览（/studio 自动启用安全本地直写模式）
npm run dev

# 生产静态构建
npm run build

# 全量自动化验收（WCAG 对比度、内链、RSS/JSON、外链 HTTP 200、种子源存活、单测与校准）
npm run verify

# 单独验证或刷新独立博客种子源
npm run verify:seeds

# 每日拉取 Worker 本地干跑
npm run curate:dry

# 运行 40 样本（20 高质独立 + 20 水文/SEO）评分校准基准
npm run calibrate
```

完整上线部署步骤请参阅 [DEPLOY.md](./DEPLOY.md)。
