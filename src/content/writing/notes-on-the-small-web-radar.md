---
title: "【示例文章】在算法噪音之外重建信号：每日小网雷达与 >9.0/10 评分尺的设计笔记"
date: 2026-12-05
category: "方法论"
tags: ["独立博客", "RSS", "信息筛选", "示例"]
summary: "一篇明确标注的示例原创文章：解释为什么我们宁愿每日只收录不超过 5 篇 >9.0/10 的独立博客文章，以及 5 维加权评分尺如何抵御 SEO 内容农场与标题党。"
draft: false
sample: true
---

> **示例说明**：本文为 `kraftwerk.site` 内置的第 2 篇示例原创文章，用于演示本站的表格排版、旁注机制、代码片段与中英混排长文节奏，同时作为每日雷达设计哲学的补充注脚。

当代互联网并不缺少“资讯”，缺少的是**经过时间与第一手思考淬炼的密度**。当搜索引擎的前两页被 SEO 内容农场、AI 洗稿清单体与联盟营销软文淹没时，真正值得阅读的文字正在退回到开放网络最安静的角落——由个人维护的独立域名、手工书写的 RSS/Atom Feed，以及不迎合信息流算法的小众出版物^[这也是为什么我们在 `data/seed-sources.json` 中整合了 Marginalia Search、Kagi Small Web、ooh.directory、feedle 与 Bear Blog 等“小网（Small Web）”发现入口，而不是去抓取社交媒体热榜。]。

## 一、为什么要死守“仅展示 > 9.0/10”的苛刻阈值

信息策展最容易滑向的陷阱是“为了日更而凑数”。一旦系统允许每天机械地塞进 20 篇“还不错”的 7.5 分文章，读者的注意力很快就会被稀释殆尽，雷达也就退化成了又一个平庸的聚合站。

因此，`kraftwerk.site` 的每日拉取流水线（`workers/daily-curator/`）确立了两条铁律：

1. **绝不搬运全文（Copyright & SEO Hygiene）**：站点只保留标题、作者、来源独立域名、发布时间、分项得分、中文策展导读与短句摘录，一切完整阅读均通过 `rel="noopener noreferrer"` 直链导回原作者的独立网站。
2. **宁缺毋滥的 5 维加权 Rubric**：所有候选文章先经过域名黑名单与反 SEO/水文规则筛除，再按 5 个正交维度打分，加权总分**严格大于 `9.00`** 方可入选，且每日硬上限为 5 篇^[如果某一天全网抓取的候选池里只有 2 篇超过 9.0 分，流水线就只输出 2 篇，绝不为了填满版面而降低门槛。]。

| 评分维度 | 权重 | 核心判据（拒绝什么 / 奖励什么） |
| :--- | :---: | :--- |
| 思想原创性 (Originality) | 25% | 拒绝二手新闻复述；奖励提出新框架或反直觉命题 |
| 一手论据密度 (Primary Evidence) | 25% | 拒绝空泛感想；奖励档案文献、实测数据、代码与田野一手记录 |
| 表达精确度 (Precision) | 20% | 拒绝 AI 模板腔与水词；奖励概念边界清晰、语言精准克制 |
| 跨学科洞察 (Cross-Disciplinary) | 15% | 奖励在历史、艺术、心理、金融、技术与政治间建立结构连接 |
| 时间穿透力 (Longevity) | 15% | 拒绝“仅今天有效”的快讯；奖励五年后重读依然锋利的论述 |

## 二、流水线如何用代码对抗 SEO 农场

在把文章交给模型做昂贵的五维打分之前，规则过滤器（`workers/daily-curator/src/filters.ts`）会先完成第一道高速清洗：规范化 URL（剥离 `utm_*`、`ref` 等追踪参数）、跨天去重、拦截低质内容农场域名，并识别典型的 SEO 模板特征（例如高频清单标题、过短文本、极端外链密度或关键词堆砌）。

```ts
// 5-dimension weighted rubric calculation (strictly > 9.00 passes)
export function computeWeightedScore(b: ScoreBreakdown): number {
  const weighted =
    b.originality * 0.25 +
    b.evidence * 0.25 +
    b.precision * 0.20 +
    b.interdisciplinary * 0.15 +
    b.longevity * 0.15;
  return Math.round(weighted * 100) / 100;
}
```

> 真正昂贵的不是算力，而是校准（Calibration）。我们特意维护了一份由 20 篇高水准独立长文样本与 20 篇典型水文/SEO 农场样本组成的外部校准集（`data/calibration-set.json`），任何规则或提示词改动，都必须先跑通校准脚本并汇报召回率与误报率。

你可以在 [每日雷达](/picks) 浏览创刊期的真实独立博客精选，或在 [关于页面](/about) 查看完整的 47 个一手验证种子源与评分细则。
