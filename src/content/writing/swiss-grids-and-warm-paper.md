---
title: "【示例文章】纸面、高密度单行与三栏长文：一种面向深度思考的排版系统"
date: 2026-12-04
category: "设计系统"
tags: ["排版", "信息密度", "中英混排", "示例"]
summary: "一篇明确标注的示例原创长文：拆解 kraftwerk.site 如何结合 LessWrong 式高密度单行索引与三栏书籍感长文阅读（左侧粘性目录 + 700px 正文 + 宽屏右侧旁注），并现场演示中英混排、旁注、引用块、图表与代码块。"
draft: false
sample: true
---

> **示例说明**：本文为 `kraftwerk.site` 内置的第 1 篇示例原创文章，用于完整演示本站的左侧粘性章节目录、中英混排度量、宽屏右侧旁注（Sidenotes）、中窄屏内联折叠注释、引用块、图文排版与代码高亮。你可以在 `src/content/writing/` 中随时替换或删除本文。

在绝大多数现代博客模板里，索引页与阅读页往往共享同一套松散的卡片美学：厚重的阴影、夸张的留白、以及每屏只能容纳三行标题的巨幅封面图。然而，**快速扫视信息**与**沉浸阅读长文**本质上是两种截然不同的认知动作^[经典学术社区如 LessWrong 长期坚持单行高扫描密度的 Frontpage 列表，而在进入文章后立刻切换为左侧粘性目录 + 居中书籍衬线正文的沉静版式，让注意力免受多余视觉控件的干扰。]。

因此，`kraftwerk.site` 刻意将界面拆分为两种专注状态：首页与精选文库采用冷静的 `#F8F8F8` 纸底、`#FFFFFF` 白卡与 `#E6E6E6` 极细分隔线，以单行紧凑条目呈现评分、标题、作者与来源域名；一旦点进长文，页面便切换为三栏经典书页结构。

## 一、为什么中英混排的版心锁定在 700px

中文字体是等宽方块（Em-square），而拉丁字母具有显著的升部（ascender）、降部（descender）与字宽差异。当正文栏宽超过 `760px` 时，眼球从行末折返下一行行首的跳视误差（return-sweep error）会迅速上升；而若窄于 `560px`，英文长词与行内代码又会频繁触发折行断层^[根据 Robert Bringhurst 在 *The Elements of Typographic Style* 中的经验，英文单栏最适行长约为 45–75 个字符；对应 17px–18px 中英混排正文字号，700px 栏宽恰好容纳 34–40 个汉字，同时让英文段落稳定落在 68 个字符左右。]。

在本站的 CSS 设计令牌（`src/styles/tokens.css`）中，我们将阅读舒适度写成了明确约束：

1. **书籍版心**：`--measure: 700px`，搭配经典书籍衬线栈（ETBook / Newsreader / Georgia / Songti SC / Noto Serif SC）。
2. **行高呼吸**：`--line-height-reading: 1.82`，为汉字上下留出均匀空气感，同时不让英文行间显得松垮。
3. **纸墨对比度与鼠尾草绿**：亮色模式采用 `#F8F8F8` / `#FFFFFF` 纸面与深墨 `#1F1F1F`（对比度高达 **15.4:1–16.4:1**）；暗色模式采用 `#141413` / `#1B1B19` 深墨与暖白 `#EBEAE4`（对比度 **13.4:1–14.5:1**），双模式正文与次级文本全部远超 **WCAG AAA（7:1）**，克制的鼠尾草学术绿（`#426C46` / `#5F9B65`）仅用于精选强调与评分标记。

<figure>
  <img src="/uploads/swiss-reading-grid.svg" alt="三栏学术阅读结构图：左侧 210px 粘性目录、居中 700px 书籍正文栏、宽屏 236px 右侧旁注" width="960" height="540" loading="lazy" decoding="async" />
  <figcaption>图 01：文章页采用经典三栏结构——左侧 210px 粘性目录轨实时追踪阅读章节与进度；居中 700px 书籍正文栏；当视口 ≥ 1320px 时，236px 右侧旁注自动展开且与左侧目录互不冲突。</figcaption>
</figure>

## 二、零 JavaScript 的响应式旁注（Sidenotes）

传统网页脚注最打断心流的地方在于“跳至文末再滚回原文”。Edward Tufte 在信息设计著作中强调，旁注应当与正文处在同一视平线^[本站通过自定义的 `remarkSidenotes` 插件，在静态构建期将 Markdown 内联旁注语法编译为语义化 `<input type="checkbox">` + `<label>` + `<span role="note">`，因此在移动端与平板端展开注释也无需任何前端运行时脚本。]。

> Good typography is invisible until you try to read for forty minutes without fatigue. 好的排版在第一眼并不喧哗，它只在你连续阅读四十分钟却毫不疲惫时显露身手。

下面的代码块展示了本站亮色模式的核心设计令牌：

```css
/* src/styles/tokens.css — Academic Paper + Calm Sage Green */
:root {
  --bg: #F8F8F8;            /* Soft Paper Backdrop */
  --bg-surface: #FFFFFF;    /* Clean Book Sheet */
  --ink: #1F1F1F;           /* Contrast > 15.4:1 (WCAG AAA) */
  --ink-secondary: #484846; /* Contrast >  8.7:1 (WCAG AAA) */
  --accent: #426C46;        /* Calm Sage Green > 5.7:1 (AA+) */
  --measure: 700px;
  --line-height-reading: 1.82;
}
```

## 三、写给未来五年的纯文本资产

在框架更迭速度以季度计算的今天，把个人思考锁死在专有数据库或封闭编辑器里是一笔昂贵的负债。因此 `kraftwerk.site` 的全部文章均以纯粹的 <u class="kw-key">Markdown 纯文本</u> 存储在 `src/content/writing/` 中，并通过克制的 <u class="kw-key">鼠尾草绿关键字下划线</u> 与重点段落眉批竖线突出核心命题，每一次修订都是干净的 Git commit，可审计、可回滚、可脱离任何平台永久保存。

**好的个人写作基础设施应当退居幕后：让你在灵感闪现的三十秒内完成记录、自动排版并沉淀为可长期重读的纯文本档案。**
