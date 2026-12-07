#!/usr/bin/env node
/**
 * Unit & integration test suite for:
 *  1. Shared 5-dimension rubric (src/lib/rubric-core.ts <-> workers/daily-curator/src/scorer.ts)
 *  2. Tavily raw-material search (5 articles + 3 videos)
 *  3. Gemini + deterministic 5D (>9.0) research curator & structured Markdown draft composer
 *  4. Authenticated POST /api/research-draft endpoint + API gate middleware
 *  5. Private WeChat / WeCom Bot webhook (GET echostr, SHA-1, AES-256-CBC, whitelist, XML, images, KV buffer, /research)
 *  6. Telegram Bot /research & /搜 integration + Gemini 2.5 Flash thought-part handling
 */

import assert from 'node:assert/strict';
import {
  computeWeightedScore as coreComputeWeightedScore,
  STRICT_SCORE_THRESHOLD as CORE_THRESHOLD,
} from '../src/lib/rubric-core.ts';
import {
  computeWeightedScore as workerComputeWeightedScore,
  STRICT_SCORE_THRESHOLD as WORKER_THRESHOLD,
} from '../workers/daily-curator/src/scorer.ts';
import {
  canonicalizeMaterialUrl,
  isVideoUrl,
  searchResearchMaterials,
} from '../src/lib/tavily-research.ts';
import {
  curateResearchDeterministic,
  curateResearchMaterials,
  runResearchToDraft,
} from '../src/lib/research-curator.ts';
import { arrangeThoughtToArticle } from '../src/lib/telegram-editorial.ts';
import { createSessionToken } from '../src/lib/publish-core.ts';
import { handleApiGate } from '../functions/api/_middleware.ts';
import { handleResearchDraftPost } from '../functions/api/research-draft.ts';
import { handleTelegramWebhookPost } from '../functions/api/telegram/webhook.ts';
import {
  computeWechatSignature,
  decryptWechatPayload,
  encryptWechatPayload,
  handleWechatWebhookGet,
  handleWechatWebhookPost,
  parseWechatXml,
} from '../functions/api/wechat/webhook.ts';

let passed = 0;
function ok(label) {
  passed += 1;
  console.log(`  [PASS] ${label}`);
}

function createMemoryKv() {
  const store = new Map();
  return {
    store,
    async get(k) {
      return store.has(k) ? store.get(k).value : null;
    },
    async put(k, v, opts) {
      store.set(k, { value: v, opts });
    },
    async delete(k) {
      store.delete(k);
    },
    async list() {
      return { keys: Array.from(store.keys()).map((name) => ({ name })) };
    },
  };
}

function padLongBody(lead, extraTag) {
  const filler = ` Detailed empirical analysis (${extraTag}) covering archival primary sources, longitudinal benchmark measurements, structural mechanism trade-offs, and enduring institutional taxonomy across multiple engineering generations.`;
  let out = lead;
  while (out.length < 2300) out += filler;
  return out;
}

const MOCK_QUOTES = {
  art0: 'Empirical benchmark and archival review of distributed systems latency, failure bottlenecks, structural trade-offs, and formal proof mechanisms across six production databases.',
  art1: 'An original thesis examining the paradox of premature abstraction in software architecture, backed by longitudinal codebase metrics, incident archives, and counterintuitive taxonomy.',
  art3: '结合一手实证测量数据、硬件架构论文与跨学科热力学定理，讨论算力集群规模化后的结构性瓶颈与长期演化框架。',
  art4: 'A restrained monograph analyzing historical engineering archives and organizational design mechanisms that prevent institutional amnesia.',
  vid0: 'Full university lecture dissecting Raft and Paxos latency benchmarks, primary source protocol proofs, and real-world failure taxonomy.',
  vid1: '系统拆解 KV Cache 内存带宽、基准测试数据与架构演进假说，结合一手实验图表解释计算与访存的非对称瓶颈。',
};

function makeQuotedBreakdown(scores, quote) {
  return {
    originality: { score: scores.originality, quote },
    evidence: { score: scores.evidence, quote },
    precision: { score: scores.precision, quote },
    interdisciplinary: { score: scores.interdisciplinary, quote },
    longevity: { score: scores.longevity, quote },
  };
}

function buildMockTavilyResults(reqBody) {
  const isVideoCall = Array.isArray(reqBody.include_domains) && reqBody.include_domains.includes('youtube.com');
  if (isVideoCall) {
    return {
      results: [
        {
          title: 'MIT Lecture: Distributed Consensus & Structural Trade-offs',
          url: 'https://www.youtube.com/watch?v=abc123&utm_source=share',
          content: MOCK_QUOTES.vid0,
          raw_content: padLongBody(MOCK_QUOTES.vid0, 'mit-consensus-transcript'),
          score: 0.96,
          published_date: '2026-11-12',
        },
        {
          title: 'B站深度解析：从一线论文看大模型推理系统的内存墙瓶颈',
          url: 'https://www.bilibili.com/video/BV1xx411c7mD?spm_id_from=333.999',
          content: MOCK_QUOTES.vid1,
          raw_content: padLongBody(MOCK_QUOTES.vid1, 'bilibili-kvcache-transcript'),
          score: 0.93,
          published_date: '2026-11-28',
        },
        {
          title: '震惊！3分钟看懂AI暴富秘密，建议收藏',
          url: 'https://www.bilibili.com/video/BV1fluff0001',
          content: '家人们必看！太狠了，一文看懂全网最全干货满满，免费领取资料。',
          raw_content: '家人们必看！太狠了，一文看懂全网最全干货满满，免费领取资料。',
          score: 0.45,
        },
        {
          title: 'TED Talk: The Architecture of Human Memory Mechanisms',
          url: 'https://www.ted.com/talks/memory_architecture_deep_dive',
          content: 'Longitudinal cognitive science symposium examining empirical memory consolidation experiments.',
          raw_content: padLongBody(
            'Longitudinal cognitive science symposium examining empirical memory consolidation experiments.',
            'ted-memory'
          ),
          score: 0.88,
        },
      ],
    };
  }
  return {
    results: [
      {
        title: 'Primary-Source Benchmarks of Distributed State Machines',
        url: 'https://systems-journal.org/articles/state-machines/?utm_medium=rss',
        content: MOCK_QUOTES.art0,
        raw_content: padLongBody(MOCK_QUOTES.art0, 'state-machines'),
        score: 0.97,
        published_date: '2026-11-20',
      },
      {
        title: 'Why Software Abstraction Layers Accumulate Cognitive Tax',
        url: 'https://indie-arch.dev/essays/abstraction-tax',
        content: MOCK_QUOTES.art1,
        raw_content: padLongBody(MOCK_QUOTES.art1, 'abstraction-tax'),
        score: 0.95,
        published_date: '2026-12-01',
      },
      {
        title: 'Top 10 AI Tools You Won’t Believe (Ultimate Guide)',
        url: 'https://seo-farm.example/top-10-ai-tools',
        content: 'Shocking listicle! Click here and subscribe now to 10x your workflow with these secrets revealed.',
        raw_content: padLongBody(
          'Shocking listicle! Click here and subscribe now to 10x your workflow with these secrets revealed.',
          'seo-listicle'
        ),
        score: 0.51,
      },
      {
        title: '从热力学与信息论看计算基础设施的能耗边界',
        url: 'https://science-notes.org/energy-bounds',
        content: MOCK_QUOTES.art3,
        raw_content: padLongBody(MOCK_QUOTES.art3, 'thermodynamics-energy'),
        score: 0.92,
        published_date: '2026-11-18',
      },
      {
        title: 'Duplicate URL Test (should dedupe after canonicalization)',
        url: 'https://systems-journal.org/articles/state-machines#section-2',
        content: 'Duplicate entry with fragment should be deduplicated automatically.',
        raw_content: padLongBody('Duplicate entry with fragment should be deduplicated automatically.', 'dup'),
        score: 0.9,
      },
      {
        title: 'On Durable Engineering Documentation and Institutional Memory',
        url: 'https://craft.example/durable-docs',
        content: MOCK_QUOTES.art4,
        raw_content: padLongBody(MOCK_QUOTES.art4, 'durable-docs'),
        score: 0.89,
      },
      {
        title: 'Another Longform Essay on Compilers and Verification',
        url: 'https://compilers.example/formal-verification',
        content:
          'Primary source analysis of compiler verification theorems, benchmark suites, and practical proof engineering trade-offs in modern systems.',
        raw_content: padLongBody(
          'Primary source analysis of compiler verification theorems, benchmark suites, and practical proof engineering trade-offs in modern systems.',
          'compilers'
        ),
        score: 0.91,
      },
      {
        title: 'Extra 6th Article Beyond Limit 5',
        url: 'https://extra.example/sixth-article',
        content: 'This 6th article should be sliced off when articleLimit=5.',
        raw_content: padLongBody('This 6th article should be sliced off when articleLimit=5.', 'extra'),
        score: 0.85,
      },
    ],
  };
}

function buildMockGeminiResearchResponse() {
  const payload = {
    title: '分布式架构与认知负荷的深层张力',
    slugHint: 'distributed-architecture-cognitive-tax',
    domain: 'tech',
    tags: ['科技', '分布式系统', '软件架构'],
    summary: '基于 Tavily 全文检索的 5 篇文章与 3 个视频，按 5 维证据标尺（>9.2 自动精选 · 8.5–9.2 转 /studio 待审）提炼一手研究草稿。',
    evaluations: [
      {
        index: 0,
        domain: 'tech',
        breakdown: makeQuotedBreakdown(
          { originality: 9.4, evidence: 9.6, precision: 9.2, interdisciplinary: 8.6, longevity: 9.3 },
          MOCK_QUOTES.art0
        ),
        verdict: '一手基准测试与形式化证明扎实，直击分布式状态机延迟机制。',
        zhSummary: '通过六大生产数据库的延迟实证数据与故障档案，拆解分布式状态机的结构性权衡。',
      },
      {
        index: 1,
        domain: 'tech',
        breakdown: makeQuotedBreakdown(
          { originality: 9.5, evidence: 9.3, precision: 9.4, interdisciplinary: 8.9, longevity: 9.1 },
          MOCK_QUOTES.art1
        ),
        verdict: '原创命题清晰，以长期代码库度量论证过度抽象的认知税。',
        zhSummary: '基于长期事故档案与代码库指标，论证过早抽象为何拉高团队理解成本并拖慢演化。',
      },
      {
        index: 2,
        domain: 'tech',
        breakdown: makeQuotedBreakdown(
          { originality: 4.5, evidence: 4.0, precision: 5.0, interdisciplinary: 5.5, longevity: 4.0 },
          'Shocking listicle! Click here and subscribe now to 10x your workflow with these secrets revealed.'
        ),
        verdict: '典型 SEO 清单体与营销软文，零一手论据，直接筛除。',
        zhSummary: '浅层 AI 工具清单堆砌，无实证数据与独立判断。',
      },
      {
        index: 3,
        domain: 'science',
        breakdown: makeQuotedBreakdown(
          { originality: 9.2, evidence: 9.5, precision: 9.0, interdisciplinary: 9.1, longevity: 9.0 },
          MOCK_QUOTES.art3
        ),
        verdict: '跨学科连接热力学与算力基础设施，落入 8.5–9.2 边界待人工确认。',
        zhSummary: '从热力学定理与实测功耗出发，分析大规模算力集群面临的物理与架构边界。',
      },
      {
        index: 4,
        domain: 'tech',
        breakdown: makeQuotedBreakdown(
          { originality: 8.6, evidence: 8.8, precision: 8.9, interdisciplinary: 8.5, longevity: 8.8 },
          MOCK_QUOTES.art4
        ),
        verdict: '质量良好，落入 8.5–9.2 边界区间待 /studio 确认。',
        zhSummary: '讨论工程文档与组织记忆维护机制，偏向经验总结。',
      },
      {
        index: 5,
        domain: 'tech',
        breakdown: makeQuotedBreakdown(
          { originality: 9.3, evidence: 9.5, precision: 9.1, interdisciplinary: 8.8, longevity: 9.4 },
          MOCK_QUOTES.vid0
        ),
        verdict: 'MIT 公开课原片，从协议证明讲透 Raft/Paxos 权衡。',
        zhSummary: '系统讲解分布式一致性协议的延迟基准、形式化证明与真实故障分类。',
      },
      {
        index: 6,
        domain: 'tech',
        breakdown: makeQuotedBreakdown(
          { originality: 9.1, evidence: 9.4, precision: 9.0, interdisciplinary: 9.0, longevity: 9.2 },
          MOCK_QUOTES.vid1
        ),
        verdict: '紧扣论文与实验图表剖析推理内存墙，落入 8.5–9.2 边界待确认。',
        zhSummary: '围绕 KV Cache 带宽限制与实验基准，拆解大模型推理系统的访存瓶颈。',
      },
      {
        index: 7,
        domain: 'tech',
        breakdown: makeQuotedBreakdown(
          { originality: 3.5, evidence: 3.0, precision: 4.0, interdisciplinary: 5.0, longevity: 3.0 },
          '家人们必看！太狠了，一文看懂全网最全干货满满，免费领取资料。'
        ),
        verdict: '纯标题党引流视频，情绪化无实质内容，坚决筛除。',
        zhSummary: '营销暴富噱头短视频，缺乏任何技术或实证信息。',
      },
    ],
    body: [
      '围绕软件系统与 <u class="kw-key">分布式状态机</u> 的演进，真正决定上限的从来不是概念堆叠，而是对 <u class="kw-key">认知负荷</u> 与 <u class="kw-key">内存墙瓶颈</u> 的清醒量化。',
      '**本质上，优秀的架构设计不是提前为假设中的复杂性加层，而是用一手基准数据和清晰边界把系统演化成本压到最低。**',
      '## 精选文章导读（> 9.2）',
      '### [Primary-Source Benchmarks of Distributed State Machines](https://systems-journal.org/articles/state-machines)',
      '该文以六大生产数据库的实测延迟为基础，揭示了 <u class="kw-key">一致性协议</u> 在尾延迟与容错边界上的真实代价。',
      '## 精选视频导读（> 9.2）',
      '### [MIT Lecture: Distributed Consensus & Structural Trade-offs](https://www.youtube.com/watch?v=abc123)',
      '课程完整推导了协议故障模型，配合 <u class="kw-key">KV Cache</u> 推理访存分析视频形成底层工程对照。<script>alert("xss")</script>',
    ].join('\n\n'),
  };

  return {
    candidates: [
      {
        content: {
          parts: [
            { thought: true, text: 'Internal thinking text that must be ignored...' },
            { text: JSON.stringify(payload) },
          ],
        },
      },
    ],
  };
}

async function runTests() {
  console.log('Running WeChat Bot + Tavily/Gemini Research Curator tests...\n');

  // 1. Single Source of Truth 5D Rubric Parity
  assert.equal(CORE_THRESHOLD, 9.2);
  assert.equal(WORKER_THRESHOLD, 9.2);
  const sampleBreakdown = {
    originality: 9.4,
    evidence: 9.6,
    precision: 9.2,
    interdisciplinary: 8.6,
    longevity: 9.3,
  };
  const expectedScore = Math.round((9.4 * 0.25 + 9.6 * 0.25 + 9.2 * 0.2 + 8.6 * 0.15 + 9.3 * 0.15) * 100) / 100;
  assert.equal(coreComputeWeightedScore(sampleBreakdown), expectedScore);
  assert.equal(workerComputeWeightedScore(sampleBreakdown), expectedScore);
  ok('5D weighted rubric (25/25/20/15/15, >9.2 auto / 8.5-9.2 review) matches identically between rubric-core and daily-curator scorer');

  // 2. Tavily raw-material search (5 articles + 3 videos with include_raw_content: true)
  assert.equal(
    canonicalizeMaterialUrl('https://www.youtube.com/watch?v=abc123&utm_source=x#t=10'),
    'https://www.youtube.com/watch?v=abc123'
  );
  assert.equal(isVideoUrl('https://www.bilibili.com/video/BV1xx411c7mD'), true);
  assert.equal(isVideoUrl('https://www.ted.com/talks/demo'), true);
  assert.equal(isVideoUrl('https://indie-arch.dev/essays/abstraction-tax'), false);

  const tavilyCalls = [];
  const tavilyResult = await searchResearchMaterials({
    query: '分布式系统架构与推理性能',
    apiKey: 'tvly-mock-key',
    fetchImpl: async (url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      tavilyCalls.push({ url: String(url), body });
      return new Response(JSON.stringify(buildMockTavilyResults(body)), { status: 200 });
    },
  });
  assert.equal(tavilyCalls.length, 2, 'Should issue 2 parallel Tavily searches (articles + videos)');
  assert.ok(tavilyCalls.every((c) => c.body.include_raw_content === true), 'Tavily must request include_raw_content: true');
  assert.equal(tavilyResult.articles.length, 5, 'Should return exact cap of 5 deduplicated articles');
  assert.equal(tavilyResult.videos.length, 3, 'Should return exact cap of 3 videos');
  assert.equal(tavilyResult.materials.length, 8);
  assert.ok(tavilyResult.articles.every((a) => (a.contentCharCount || 0) >= 2000), 'Articles should carry >=2000 full-text chars');
  assert.equal(tavilyResult.videos[0].source, 'YouTube');
  assert.equal(tavilyResult.videos[1].source, 'Bilibili');
  assert.ok(!tavilyResult.articles[0].url.includes('utm_medium'), 'Tracking params stripped');
  ok('Tavily search requests include_raw_content:true & returns 5 full-text articles + 3 videos across YouTube/Bilibili');

  // 3. Gemini 5D (>9.2 auto / 8.5-9.2 /studio review / <8.5 reject) Research Curator
  let observedResearchTemp = null;
  const geminiDraft = await curateResearchMaterials({
    query: '分布式系统架构与推理性能',
    materials: tavilyResult.materials,
    llmApiKey: 'mock-gemini-key',
    nowMs: Date.parse('2026-12-07T04:00:00Z'),
    fetchImpl: async (_url, init) => {
      const req = JSON.parse(String(init?.body || '{}'));
      observedResearchTemp = req.generationConfig?.temperature;
      return new Response(JSON.stringify(buildMockGeminiResearchResponse()), { status: 200 });
    },
  });
  assert.equal(observedResearchTemp, 0.1, 'Gemini research scoring temperature must be 0.1');
  assert.equal(geminiDraft.engine, 'gemini');
  assert.equal(geminiDraft.domainId, 'tech');
  assert.equal(geminiDraft.selectedMaterials.length, 3, 'Exactly 3 materials > 9.2 should auto-pass');
  assert.equal(geminiDraft.reviewMaterials.length, 3, 'Exactly 3 materials in 8.5–9.2 should enter /studio review');
  assert.equal(geminiDraft.filteredOutMaterials.length, 2, '2 low-score/fluff materials < 8.5 should be rejected');
  assert.ok(geminiDraft.selectedMaterials.every((m) => m.score > 9.2));
  assert.ok(geminiDraft.reviewMaterials.every((m) => m.score >= 8.5 && m.score <= 9.2));
  assert.ok(geminiDraft.filteredOutMaterials.every((m) => m.score < 8.5));
  assert.ok(geminiDraft.keywordCount >= 3, `Expected >= 3 keyword underlines, got ${geminiDraft.keywordCount}`);
  assert.ok(geminiDraft.boldParagraphCount >= 1, 'Expected >= 1 bold key paragraph');
  assert.ok(!/<script/i.test(geminiDraft.body), 'Must strip <script> from LLM body');
  ok('Gemini 5D (T=0.1, quotes, >9.2 / 8.5-9.2 / <8.5) curator splits tiers, ignores thought parts & sanitizes XSS');

  // 3b. Deterministic fallback research curator
  const detDraft = curateResearchDeterministic({
    query: '分布式系统架构与推理性能',
    materials: tavilyResult.materials,
    nowMs: Date.parse('2026-12-07T04:00:00Z'),
  });
  assert.equal(detDraft.engine, 'deterministic');
  assert.ok(detDraft.filteredOutMaterials.some((m) => m.material.url.includes('seo-farm')));
  assert.ok(detDraft.filteredOutMaterials.some((m) => m.material.url.includes('BV1fluff0001')));
  assert.ok(detDraft.selectedMaterials.length + detDraft.reviewMaterials.length >= 2, 'High-depth materials should pass or enter review');
  assert.ok(detDraft.keywordCount >= 2);
  assert.ok(detDraft.boldParagraphCount >= 1);
  ok('Deterministic research curator filters SEO/clickbait fluff & emits structured editorial Markdown');

  // 3c. Telegram editorial Gemini 2.5 Flash thought-part fix
  const tgEditorialThoughtRes = await arrangeThoughtToArticle({
    rawText: '思考软件工程中的边界设计与可验证性。',
    llmApiKey: 'mock-gemini-key',
    fetchImpl: async (_url, init) => {
      const req = JSON.parse(String(init?.body || '{}'));
      assert.equal(req.generationConfig?.thinkingConfig?.thinkingBudget, 0);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { thought: true, text: 'Let me think about formatting...' },
                  {
                    text: JSON.stringify({
                      title: '边界设计与可验证性',
                      slugHint: 'boundary-verifiability',
                      domain: 'tech',
                      tags: ['科技', '架构'],
                      summary: '讨论清晰的模块边界如何提升软件系统的可验证性。',
                      body: '清晰的 <u class="kw-key">模块边界</u> 让系统更容易进行 <u class="kw-key">可验证性</u> 回归。\n\n**本质上，没有边界的抽象只是把复杂度藏进暗箱。**',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    },
  });
  assert.equal(tgEditorialThoughtRes.engine, 'gemini');
  assert.equal(tgEditorialThoughtRes.title, '边界设计与可验证性');
  ok('telegram-editorial sets thinkingBudget=0 for gemini-2.5-flash and ignores thought parts');

  // 4. POST /api/research-draft auth gate + preview + save to GitHub
  const publishToken = 'test-publish-secret-token-9999';
  const gateEnv = { PUBLISH_TOKEN: publishToken };
  const unauthGate = await handleApiGate(
    new Request('https://kraftwerk.site/api/research-draft', { method: 'POST' }),
    gateEnv,
    async () => new Response('should-not-run')
  );
  assert.equal(unauthGate.status, 401);
  assert.equal(unauthGate.headers.get('Cache-Control'), 'no-store');

  const apiCommits = [];
  const mockResearchApiFetch = async (url, init) => {
    const u = String(url);
    if (u.includes('api.tavily.com/search')) {
      const body = JSON.parse(String(init?.body || '{}'));
      return new Response(JSON.stringify(buildMockTavilyResults(body)), { status: 200 });
    }
    if (u.includes('generativelanguage.googleapis.com')) {
      return new Response(JSON.stringify(buildMockGeminiResearchResponse()), { status: 200 });
    }
    if (u.includes('api.github.com/repos/') && u.includes('/contents/') && (!init?.method || init.method === 'GET')) {
      return new Response('Not Found', { status: 404 });
    }
    if (u.includes('api.github.com/repos/') && u.includes('/contents/') && init?.method === 'PUT') {
      const parsed = JSON.parse(String(init.body || '{}'));
      const filePath = u.split('/contents/')[1];
      apiCommits.push({
        filePath,
        message: parsed.message,
        content: Buffer.from(parsed.content, 'base64').toString('utf8'),
      });
      return new Response(
        JSON.stringify({ commit: { html_url: `https://github.com/KRAFTWERKFANS/kraftwerk-site/commit/res${apiCommits.length}` } }),
        { status: 201 }
      );
    }
    return new Response('{}', { status: 200 });
  };

  const sessionCookie = await createSessionToken(publishToken);
  const researchKv = createMemoryKv();
  const researchPreviewRes = await handleResearchDraftPost(
    new Request('https://kraftwerk.site/api/research-draft', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${publishToken}`,
      },
      body: JSON.stringify({ query: '分布式系统架构与推理性能', save: false }),
    }),
    {
      COMMUNITY_KV: researchKv,
      PUBLISH_TOKEN: publishToken,
      TAVILY_API_KEY: 'tvly-mock',
      LLM_API_KEY: 'gemini-mock',
    },
    { fetchImpl: mockResearchApiFetch, nowMs: Date.parse('2026-12-07T04:10:00Z') }
  );
  assert.equal(researchPreviewRes.status, 200);
  const previewJson = await researchPreviewRes.json();
  assert.equal(previewJson.ok, true);
  assert.equal(previewJson.saved, false);
  assert.equal(previewJson.stats.rawArticles, 5);
  assert.equal(previewJson.stats.rawVideos, 3);
  assert.equal(previewJson.stats.passedCount, 3);
  assert.equal(previewJson.stats.pendingReviewCount, 3);
  assert.equal(previewJson.stats.queuedToStudioCount, 3);
  assert.equal(previewJson.stats.filteredCount, 2);
  assert.equal(apiCommits.length, 0);

  const researchSaveRes = await handleResearchDraftPost(
    new Request('https://kraftwerk.site/api/research-draft', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `kw_studio_session=${encodeURIComponent(sessionCookie)}`,
      },
      body: JSON.stringify({ query: '分布式系统架构与推理性能', save: true }),
    }),
    {
      PUBLISH_TOKEN: publishToken,
      TAVILY_API_KEY: 'tvly-mock',
      LLM_API_KEY: 'gemini-mock',
      GITHUB_TOKEN: 'ghp_mock',
      GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
    },
    { fetchImpl: mockResearchApiFetch, nowMs: Date.parse('2026-12-07T04:15:00Z') }
  );
  assert.equal(researchSaveRes.status, 200);
  const saveJson = await researchSaveRes.json();
  assert.equal(saveJson.ok, true);
  assert.equal(saveJson.saved, true);
  assert.equal(apiCommits.length, 1);
  assert.ok(apiCommits[0].filePath.startsWith('src/content/writing/') && apiCommits[0].filePath.endsWith('.md'));
  assert.ok(apiCommits[0].content.includes('draft: true'));
  assert.ok(apiCommits[0].content.includes('<u class="kw-key">'));
  ok('POST /api/research-draft enforces auth, runs Tavily+Gemini, supports preview & GitHub draft commit');

  // 5. WeChat / WeCom Bot Webhook (middleware, GET echostr, AES-256-CBC, whitelist, XML, images, KV buffer, /research)
  const wxGetGate = await handleApiGate(
    new Request('https://kraftwerk.site/api/wechat/webhook', { method: 'GET' }),
    gateEnv,
    async () => new Response('passed-get', { status: 401 })
  );
  assert.equal(wxGetGate.status, 401);
  assert.equal(await wxGetGate.text(), 'passed-get');

  const wxDelGate = await handleApiGate(
    new Request('https://kraftwerk.site/api/wechat/webhook', { method: 'DELETE' }),
    gateEnv,
    async () => new Response('should-not-pass')
  );
  assert.equal(wxDelGate.status, 401);

  const wxToken = 'kraftwerkWechatToken2026';
  const wxAesKey = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64').replace(/=+$/, '');
  const wxCorpId = 'ww_kraftwerk_corp_01';
  const wxOwnerOpenId = 'oKraftwerkOwnerOpenId_001';
  const wxStrangerOpenId = 'oStrangerOpenId_999';
  const wxOfficialId = 'gh_kraftwerk_official';
  const wxKv = createMemoryKv();
  const wxEnv = {
    WECHAT_TOKEN: wxToken,
    WECHAT_ALLOWED_OPENIDS: wxOwnerOpenId,
    WECHAT_ENCODING_AES_KEY: wxAesKey,
    WECHAT_CORP_ID: wxCorpId,
    COMMUNITY_KV: wxKv,
    GITHUB_TOKEN: 'ghp_mock',
    GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
    LLM_API_KEY: 'gemini-mock',
    TAVILY_API_KEY: 'tvly-mock',
  };

  // GET plaintext verification
  const ts = '1765080000';
  const nonce = 'nonce8842';
  const echostr = 'echo_verified_9988';
  const validSig = await computeWechatSignature([wxToken, ts, nonce]);
  const badGetRes = await handleWechatWebhookGet(
    new Request(`https://kraftwerk.site/api/wechat/webhook?signature=deadbeef&timestamp=${ts}&nonce=${nonce}&echostr=${echostr}`),
    wxEnv
  );
  assert.equal(badGetRes.status, 401);

  const okGetRes = await handleWechatWebhookGet(
    new Request(`https://kraftwerk.site/api/wechat/webhook?signature=${validSig}&timestamp=${ts}&nonce=${nonce}&echostr=${echostr}`),
    wxEnv
  );
  assert.equal(okGetRes.status, 200);
  assert.equal(await okGetRes.text(), echostr);

  // GET WeCom encrypted echostr verification + AES roundtrip
  const encEcho = await encryptWechatPayload('wecom_plain_echo_42', wxAesKey, wxCorpId);
  const decRoundtrip = await decryptWechatPayload(encEcho, wxAesKey, wxCorpId);
  assert.equal(decRoundtrip.message, 'wecom_plain_echo_42');
  assert.equal(decRoundtrip.receiveId, wxCorpId);
  await assert.rejects(() => decryptWechatPayload(encEcho, wxAesKey, 'wrong_corp_id'));

  const wecomMsgSig = await computeWechatSignature([wxToken, ts, nonce, encEcho]);
  const okWecomGet = await handleWechatWebhookGet(
    new Request(
      `https://kraftwerk.site/api/wechat/webhook?msg_signature=${wecomMsgSig}&timestamp=${ts}&nonce=${nonce}&echostr=${encodeURIComponent(encEcho)}`
    ),
    wxEnv
  );
  assert.equal(okWecomGet.status, 200);
  assert.equal(await okWecomGet.text(), 'wecom_plain_echo_42');
  ok('WeChat Official Account SHA-1 echostr & WeCom AES-256-CBC msg_signature verification pass');

  // Helper to build signed WeChat POST request
  const makeWxPost = async (xmlBody, opts = {}) => {
    const t = opts.ts || ts;
    const n = opts.nonce || nonce;
    if (opts.encrypted) {
      const enc = await encryptWechatPayload(xmlBody, wxAesKey, wxCorpId);
      const ms = await computeWechatSignature([wxToken, t, n, enc]);
      const outer = `<xml><ToUserName><![CDATA[${wxOfficialId}]]></ToUserName><Encrypt><![CDATA[${enc}]]></Encrypt></xml>`;
      return new Request(
        `https://kraftwerk.site/api/wechat/webhook?msg_signature=${ms}&timestamp=${t}&nonce=${n}&encrypt_type=aes`,
        { method: 'POST', headers: { 'Content-Type': 'application/xml' }, body: outer }
      );
    }
    const sig = opts.badSig ? '0'.repeat(40) : await computeWechatSignature([wxToken, t, n]);
    return new Request(
      `https://kraftwerk.site/api/wechat/webhook?signature=${sig}&timestamp=${t}&nonce=${n}`,
      { method: 'POST', headers: { 'Content-Type': 'application/xml' }, body: xmlBody }
    );
  };

  // POST bad signature -> 401
  const wxBadPost = await handleWechatWebhookPost(
    await makeWxPost(
      `<xml><ToUserName><![CDATA[${wxOfficialId}]]></ToUserName><FromUserName><![CDATA[${wxOwnerOpenId}]]></FromUserName><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[hi]]></Content></xml>`,
      { badSig: true }
    ),
    wxEnv
  );
  assert.equal(wxBadPost.status, 401);

  // POST stranger OpenID -> silent 200 success, 0 external calls
  let wxStrangerCalls = 0;
  const wxStrangerRes = await handleWechatWebhookPost(
    await makeWxPost(
      `<xml><ToUserName><![CDATA[${wxOfficialId}]]></ToUserName><FromUserName><![CDATA[${wxStrangerOpenId}]]></FromUserName><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[恶意投稿]]></Content><MsgId>9001</MsgId></xml>`
    ),
    wxEnv,
    {
      fetchImpl: async () => {
        wxStrangerCalls += 1;
        return new Response('{}', { status: 200 });
      },
    }
  );
  assert.equal(wxStrangerRes.status, 200);
  assert.equal(await wxStrangerRes.text(), 'success');
  assert.equal(wxStrangerCalls, 0);

  // POST bootstrap /id when whitelist empty -> replies OpenID, 0 external calls
  const wxBootstrapRes = await handleWechatWebhookPost(
    await makeWxPost(
      `<xml><ToUserName><![CDATA[${wxOfficialId}]]></ToUserName><FromUserName><![CDATA[${wxOwnerOpenId}]]></FromUserName><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[/id]]></Content><MsgId>9002</MsgId></xml>`
    ),
    { ...wxEnv, WECHAT_ALLOWED_OPENIDS: '' }
  );
  assert.equal(wxBootstrapRes.status, 200);
  const bootstrapXml = parseWechatXml(await wxBootstrapRes.text());
  assert.ok(bootstrapXml.Content.includes(wxOwnerOpenId));

  // Shared mock fetch for WeChat owner flows (text, draft, image+buffer, encrypted, /搜)
  const wxCommits = [];
  const mockWxFetch = async (url, init) => {
    const u = String(url);
    if (u.includes('mmbiz.qpic.cn/demo-photo.png')) {
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    }
    if (u.includes('api.tavily.com/search')) {
      const body = JSON.parse(String(init?.body || '{}'));
      return new Response(JSON.stringify(buildMockTavilyResults(body)), { status: 200 });
    }
    if (u.includes('generativelanguage.googleapis.com')) {
      const req = JSON.parse(String(init?.body || '{}'));
      const promptText = req.contents?.[0]?.parts?.[0]?.text || '';
      if (promptText.includes('Tavily') && promptText.includes('evaluations')) {
        return new Response(JSON.stringify(buildMockGeminiResearchResponse()), { status: 200 });
      }
      // Editorial thought arrangement response
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title: '极简排版与长期写作节律',
                      slugHint: 'minimal-typography-rhythm',
                      domain: 'art-music',
                      tags: ['艺术音乐', '排版'],
                      summary: '探讨瑞士网格与留白节律如何让日常思绪具备出版质感。',
                      body: '好的 <u class="kw-key">瑞士网格</u> 排版不是装饰，而是让思绪呼吸的 <u class="kw-key">视觉节律</u>。\n\n**本质上，克制的留白与精准的层级比任何花哨特效都更能托住文字的重量。**',
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (u.includes('api.github.com/repos/') && u.includes('/contents/') && (!init?.method || init.method === 'GET')) {
      return new Response('Not Found', { status: 404 });
    }
    if (u.includes('api.github.com/repos/') && u.includes('/contents/') && init?.method === 'PUT') {
      const parsed = JSON.parse(String(init.body || '{}'));
      const filePath = u.split('/contents/')[1];
      wxCommits.push({
        filePath,
        message: parsed.message,
        content: Buffer.from(parsed.content, 'base64').toString('utf8'),
      });
      return new Response(
        JSON.stringify({ commit: { html_url: `https://github.com/KRAFTWERKFANS/kraftwerk-site/commit/wx${wxCommits.length}` } }),
        { status: 201 }
      );
    }
    return new Response('{}', { status: 200 });
  };

  // Direct text publish (encrypted WeCom mode!) + MsgId dedup
  const encTextXml = `<xml><ToUserName><![CDATA[${wxOfficialId}]]></ToUserName><FromUserName><![CDATA[${wxOwnerOpenId}]]></FromUserName><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[瑞士网格排版和留白节奏让日常思考更耐读。]]></Content><MsgId>9101</MsgId></xml>`;
  const wxPubRes = await handleWechatWebhookPost(
    await makeWxPost(encTextXml, { encrypted: true }),
    wxEnv,
    { fetchImpl: mockWxFetch, nowMs: Date.parse('2026-12-07T05:00:00Z') }
  );
  assert.equal(wxPubRes.status, 200);
  const outerReply = parseWechatXml(await wxPubRes.text());
  assert.ok(outerReply.Encrypt && outerReply.MsgSignature, 'Encrypted request must get encrypted XML reply');
  const decReply = await decryptWechatPayload(outerReply.Encrypt, wxAesKey, wxCorpId);
  const replyInner = parseWechatXml(decReply.message);
  assert.ok(replyInner.Content.includes('极简排版与长期写作节律'));
  assert.equal(wxCommits.length, 1);
  assert.ok(wxCommits[0].filePath.startsWith('src/content/writing/'));
  assert.ok(wxCommits[0].content.includes('<u class="kw-key">'));
  assert.ok(wxCommits[0].content.includes('draft: false'));

  // Duplicate MsgId 9101 must be ignored (no 2nd commit)
  const wxDupRes = await handleWechatWebhookPost(
    await makeWxPost(encTextXml, { encrypted: true }),
    wxEnv,
    { fetchImpl: mockWxFetch, nowMs: Date.parse('2026-12-07T05:00:03Z') }
  );
  assert.equal(await wxDupRes.text(), 'success');
  assert.equal(wxCommits.length, 1);

  // Buffer mode: /长文 -> text -> image -> /存草稿
  await handleWechatWebhookPost(
    await makeWxPost(
      `<xml><ToUserName><![CDATA[${wxOfficialId}]]></ToUserName><FromUserName><![CDATA[${wxOwnerOpenId}]]></FromUserName><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[/长文 第一段关于建筑声学的观察。]]></Content><MsgId>9102</MsgId></xml>`
    ),
    wxEnv,
    { fetchImpl: mockWxFetch, nowMs: Date.parse('2026-12-07T05:05:00Z') }
  );
  const wxImgRes = await handleWechatWebhookPost(
    await makeWxPost(
      `<xml><ToUserName><![CDATA[${wxOfficialId}]]></ToUserName><FromUserName><![CDATA[${wxOwnerOpenId}]]></FromUserName><MsgType><![CDATA[image]]></MsgType><PicUrl><![CDATA[https://mmbiz.qpic.cn/demo-photo.png]]></PicUrl><MsgId>9103</MsgId></xml>`
    ),
    wxEnv,
    { fetchImpl: mockWxFetch, nowMs: Date.parse('2026-12-07T05:06:00Z') }
  );
  assert.ok(parseWechatXml(await wxImgRes.text()).Content.includes('共 2 条'));
  assert.equal(wxCommits.length, 2); // image uploaded to public/uploads/wx-*.png
  assert.match(wxCommits[1].filePath, /^public\/uploads\/wx-\d+-[a-z0-9]+\.png$/);

  const wxFlushRes = await handleWechatWebhookPost(
    await makeWxPost(
      `<xml><ToUserName><![CDATA[${wxOfficialId}]]></ToUserName><FromUserName><![CDATA[${wxOwnerOpenId}]]></FromUserName><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[/存草稿]]></Content><MsgId>9104</MsgId></xml>`
    ),
    wxEnv,
    { fetchImpl: mockWxFetch, nowMs: Date.parse('2026-12-07T05:07:00Z') }
  );
  assert.ok(parseWechatXml(await wxFlushRes.text()).Content.includes('draft: true'));
  assert.equal(wxCommits.length, 3);
  assert.ok(wxCommits[2].content.includes('draft: true'));
  assert.ok(wxCommits[2].content.includes(wxCommits[1].filePath.replace(/^public/, '')));
  assert.equal(await wxKv.get(`wx:buffer:${wxOwnerOpenId}`), null);

  // WeChat /搜 <一句话> research draft integration
  const wxResearchRes = await handleWechatWebhookPost(
    await makeWxPost(
      `<xml><ToUserName><![CDATA[${wxOfficialId}]]></ToUserName><FromUserName><![CDATA[${wxOwnerOpenId}]]></FromUserName><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[/搜 分布式系统架构与推理性能]]></Content><MsgId>9105</MsgId></xml>`
    ),
    wxEnv,
    { fetchImpl: mockWxFetch, nowMs: Date.parse('2026-12-07T05:10:00Z') }
  );
  const wxResearchReply = parseWechatXml(await wxResearchRes.text()).Content;
  assert.ok(wxResearchReply.includes('文章 5 篇 + 视频 3 个'));
  assert.ok(wxResearchReply.includes('>9.2 精选 3 条'));
  assert.ok(wxResearchReply.includes('边界待审 3 条'));
  assert.ok(wxResearchReply.includes('/studio'));
  assert.equal(wxCommits.length, 4);
  assert.ok(wxCommits[3].filePath.startsWith('src/content/writing/'));
  assert.ok(wxCommits[3].content.includes('draft: true'));
  ok('WeChat Bot webhook (encrypted XML, dedup, /长文+image+/存草稿 buffer, /搜 Tavily+Gemini draft + /studio queue) passes');

  // 6. Telegram Bot /搜 & /research integration
  const tgSecret = 'tg-test-secret-0001';
  const tgOwnerId = 77889900;
  const tgKv = createMemoryKv();
  const tgReplies = [];
  const tgCommits = [];
  const tgRes = await handleTelegramWebhookPost(
    new Request('https://kraftwerk.site/api/telegram/webhook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': tgSecret,
      },
      body: JSON.stringify({
        message: {
          from: { id: tgOwnerId },
          chat: { id: tgOwnerId },
          text: '/搜 分布式系统架构与推理性能',
        },
      }),
    }),
    {
      COMMUNITY_KV: tgKv,
      TELEGRAM_BOT_TOKEN: '123456:MOCK_TG_TOKEN',
      TELEGRAM_WEBHOOK_SECRET: tgSecret,
      TELEGRAM_ALLOWED_USER_ID: String(tgOwnerId),
      GITHUB_TOKEN: 'ghp_mock',
      GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
      LLM_API_KEY: 'gemini-mock',
      TAVILY_API_KEY: 'tvly-mock',
    },
    {
      nowMs: Date.parse('2026-12-07T05:20:00Z'),
      fetchImpl: async (url, init) => {
        const u = String(url);
        if (u.includes('api.telegram.org/bot') && u.includes('/sendMessage')) {
          tgReplies.push(JSON.parse(String(init?.body || '{}')));
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (u.includes('api.tavily.com/search')) {
          const body = JSON.parse(String(init?.body || '{}'));
          return new Response(JSON.stringify(buildMockTavilyResults(body)), { status: 200 });
        }
        if (u.includes('generativelanguage.googleapis.com')) {
          return new Response(JSON.stringify(buildMockGeminiResearchResponse()), { status: 200 });
        }
        if (u.includes('api.github.com/repos/') && u.includes('/contents/') && (!init?.method || init.method === 'GET')) {
          return new Response('Not Found', { status: 404 });
        }
        if (u.includes('api.github.com/repos/') && u.includes('/contents/') && init?.method === 'PUT') {
          const parsed = JSON.parse(String(init.body || '{}'));
          const filePath = u.split('/contents/')[1];
          tgCommits.push({
            filePath,
            content: Buffer.from(parsed.content, 'base64').toString('utf8'),
          });
          return new Response(
            JSON.stringify({ commit: { html_url: 'https://github.com/KRAFTWERKFANS/kraftwerk-site/commit/tgres1' } }),
            { status: 201 }
          );
        }
        return new Response('{}', { status: 200 });
      },
    }
  );
  assert.equal(tgRes.status, 200);
  const tgData = await tgRes.json();
  assert.equal(tgData.ok, true);
  assert.equal(tgData.action, 'research_draft_saved');
  assert.equal(tgData.rawArticles, 5);
  assert.equal(tgData.rawVideos, 3);
  assert.equal(tgData.passedCount, 3);
  assert.equal(tgData.pendingReviewCount, 3);
  assert.equal(tgData.queuedToStudioCount, 3);
  assert.equal(tgData.filteredCount, 2);
  assert.equal(tgCommits.length, 1);
  assert.ok(tgCommits[0].content.includes('draft: true'));
  assert.ok(tgCommits[0].content.includes('<u class="kw-key">'));
  assert.equal(tgReplies.length, 1);
  assert.ok(tgReplies[0].text.includes('文章 5 篇 + 视频 3 个'));
  assert.ok(tgReplies[0].text.includes('/studio'));
  assert.ok(tgReplies[0].text.includes('tgres1'));
  ok('Telegram Bot /搜 & /research command runs Tavily+Gemini, queues 8.5–9.2 to /studio, commits draft & sends rich receipt');

  // 7. End-to-end runResearchToDraft helper smoke test
  const e2e = await runResearchToDraft({
    query: '分布式系统架构与推理性能',
    tavilyApiKey: 'tvly-mock',
    llmApiKey: '', // deterministic path
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      return new Response(JSON.stringify(buildMockTavilyResults(body)), { status: 200 });
    },
  });
  assert.equal(e2e.search.articles.length, 5);
  assert.equal(e2e.search.videos.length, 3);
  assert.equal(e2e.curated.engine, 'deterministic');
  ok('runResearchToDraft end-to-end helper verified');

  console.log(`\nAll ${passed} WeChat Bot + Tavily/Gemini Research tests passed!`);
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
