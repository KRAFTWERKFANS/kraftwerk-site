---
title: "【示例文章】瑞士网格与暖白纸感：一种为长文阅读而生的双态排版系统"
date: 2026-12-04
category: "设计系统"
tags: ["排版", "瑞士现代主义", "中英混排", "示例"]
summary: "一篇明确标注的示例原创长文：拆解 kraftwerk.site 如何在首页的 1px 瑞士理性索引网格与正文页的暖白纸感阅读容器之间建立张力，并现场演示中英混排、响应式旁注、引用块、图表与代码块。"
draft: false
sample: true
---

> **示例说明**：本文为 `kraftwerk.site` 内置的第 1 篇示例原创文章，用于完整演示本站的中英混排度量、桌面端右侧旁注（Sidenotes）、移动端内联折叠注释、引用块、图文排版与代码高亮。你可以在 `/studio` 或 `src/content/writing/` 中随时替换或删除本文。

在绝大多数现代博客模板里，索引页与阅读页往往共享同一套松散的卡片美学：厚重的阴影、浮夸的圆角、以及每屏只能容纳三行文字的超大标题。然而，**检索信息**与**沉浸阅读**本质上是两种截然不同的认知动作^[Josef Müller-Brockmann 在 *Grid Systems in Graphic Design*（1981）中将网格定义为“秩序与清晰的建构工具”，而非装饰性的牢笼；网格服务于结构扫视，而长文版心服务于持续视线回行。]。

因此，我们在构建 `kraftwerk.site` 时采用了刻意的双态分裂（Dual-Mode Architecture）：首页与每日雷达页严格遵循瑞士国际主义排版的 `1px` 细线索引结构，用等宽数字序号与克制的信号红（Signal Red）建立高信息密度的导航秩序；一旦点开具体文章，视觉重心便退让给一张 `680px` 宽的暖白纸面。

## 一、为什么中英混排的版心必须锁定在 660px–700px

中文字体是等宽方块（Em-square），而拉丁字母具有显著的升部（ascender）、降部（descender）与字宽差异。当页面栏宽超过 `760px` 时，眼球从行末折返下一行行首的跳视误差（return-sweep error）会迅速上升；而若窄于 `560px`，英文长词与行内代码又会频繁触发难看的折行断层^[根据 Robert Bringhurst 在 *The Elements of Typographic Style* 中的经典经验，英文单栏最适行长约为 45–75 个字符；对应中文 17px–18px 正文字号，680px 栏宽恰好容纳 34–38 个汉字，同时让英文段落稳定落在 68 个字符左右。]。

在本站的 CSS 设计令牌（`src/styles/tokens.css`）中，我们将阅读舒适度写成了不可妥协的硬约束：

1. **版心宽度**：`--measure: 680px`（严格落在 `660px–700px` 区间）。
2. **行高呼吸**：`--line-height-reading: 1.82`，为汉字上下留出均匀的空气感，同时不至于让英文行间显得疏离。
3. **纸墨对比度**：亮色模式采用暖白纸基 `#FAF8F5` 与深墨 `#141413`（对比度高达 **17.3:1**）；暗色模式采用深炭 `#121211` 与暖白 `#EAE6DF`（对比度 **15.0:1**），双模式正文与次级文本全部远超 **WCAG AAA（7:1）** 标准。

<figure>
  <img src="/uploads/swiss-reading-grid.svg" alt="瑞士网格索引与 680px 暖白纸感阅读栏及 264px 桌面端旁注结构比例图" loading="lazy" />
  <figcaption>图 01：当视口宽度 ≥ 1180px 时，264px 宽的旁注栏自动对齐于 680px 正文右侧，留出 44px 视觉呼吸槽；视口窄于 1180px 时，点击序号即可在行内零 JS 展开注释。</figcaption>
</figure>

## 二、零 JavaScript 的响应式旁注（Sidenotes）

传统网页脚注最大的反人性之处在于“页面底端跳转”：读者点击一个小小的 `[3]`，视线被粗暴地抛到文章末尾，读完注释后再费力找回原先的段落。Edward Tufte 在其信息设计著作中反复强调，注释应当与正文位于同一视平线^[本站通过自定义的 `remarkSidenotes` 插件，在静态构建期把 Markdown 中的内联语法直接编译为语义化 `<input type="checkbox">` + `<label>` + `<span role="note">`，因此在移动端展开注释也无需加载任何前端运行时脚本。]。

> Good typography is invisible until you try to read for forty minutes without fatigue. 好的排版在第一眼并不喧哗，它只在你连续阅读四十分钟却毫不疲惫时显露身手。

下面的代码块展示了本站颜色令牌如何同时维护亮/暗两套 Flexoki 纸墨体系与信号红强调色：

```css
/* src/styles/tokens.css — Flexoki Paper-Ink + Kraftwerk Signal Red */
:root {
  --bg: #FAF8F5;            /* Warm Paper */
  --ink: #141413;           /* Contrast 17.3:1 (WCAG AAA) */
  --ink-secondary: #45433E; /* Contrast  9.3:1 (WCAG AAA) */
  --accent: #B01A12;        /* Signal Red 6.4:1 (AA+ small text) */
  --measure: 680px;
  --line-height-reading: 1.82;
}
```

## 三、写给未来五年的纯文本资产

在框架更迭速度以季度计算的今天，把个人思考锁死在专有数据库或封闭编辑器里是一笔昂贵的负债。因此 `kraftwerk.site` 的全部文章均以纯粹的 Markdown 文件存储在 `src/content/writing/` 中，并通过 `/studio` 的轻量编辑界面直连 GitHub Contents API：你在浏览器里按下发布，底层依然是一次干净的 Git commit，可审计、可回滚、可脱离任何平台永久保存。
