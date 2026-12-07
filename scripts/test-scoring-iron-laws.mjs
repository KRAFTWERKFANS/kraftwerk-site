#!/usr/bin/env node
/**
 * Comprehensive unit & integration test suite for the 5 Gemini Scoring Iron Laws:
 *  1. Scoring temperature pinned strictly to 0.1 (daily-curator scorer + research-curator).
 *  2. All 5 dimensions carry explicit 9-point (>=9.0) and 7-point (~7.0) anchor criteria.
 *  3. Mandatory verbatim quote per dimension; missing/short/fabricated quotes hard-capped <= 8.9.
 *  4. Full text or >= 2000 body characters fed to Gemini (Tavily raw_content + HTML fallback,
 *     daily-curator >= 2000 HTML fetch & stub skip, short-body score inflation guard).
 *  5. 3-tier split: >9.2 auto-admit, 8.5–9.2 held in COMMUNITY_KV for /studio review (never
 *     auto-admitted), <8.5 rejected; plus /studio GET queue + POST approve_curation (picks &
 *     research-draft) + reject_curation end-to-end verification.
 */

import assert from 'node:assert/strict';
import {
  AUTO_ADMIT_SCORE_THRESHOLD,
  classifyScoreTier,
  DIMENSION_KEYS,
  enforceDimensionEvidence,
  MAX_UNVERIFIED_DIMENSION_SCORE,
  MIN_FULLTEXT_CHARS,
  REVIEW_BAND_MIN_SCORE,
  RUBRIC_DIMENSION_ANCHORS,
  RUBRIC_DIMENSIONS_PROMPT,
  SCORING_TEMPERATURE,
  STRICT_SCORE_THRESHOLD,
  verifyQuoteInSourceText,
} from '../src/lib/rubric-core.ts';
import { searchResearchMaterials } from '../src/lib/tavily-research.ts';
import {
  buildGeminiResearchPrompt,
  curateResearchMaterials,
} from '../src/lib/research-curator.ts';
import {
  buildBatchRubricPrompt,
  buildRubricPrompt,
  scoreArticle,
  scoreArticlesBatch,
} from '../workers/daily-curator/src/scorer.ts';
import {
  mergeAndUpgradeLibrary,
  runContinuousDiscoveryPipeline,
} from '../workers/daily-curator/src/pipeline.ts';
import { executeContinuousCuration } from '../workers/daily-curator/src/index.ts';
import {
  CURATION_REVIEW_PREFIX,
  enqueueCurationReviewItem,
  listPendingCurationReviews,
} from '../src/lib/community-core.ts';
import {
  handleStudioModerationGet,
  handleStudioModerationPost,
} from '../functions/api/studio/moderation.ts';
import { handleResearchDraftPost } from '../functions/api/research-draft.ts';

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
    async list(opts) {
      const prefix = opts?.prefix || '';
      const keys = Array.from(store.keys())
        .filter((name) => !prefix || name.startsWith(prefix))
        .map((name) => ({ name }));
      return { keys };
    },
  };
}

function makeLongBody(tag, sentences) {
  const paragraphs = [
    ...sentences,
    `Historical archives from municipal clearinghouses in Amsterdam and London reveal how institutional trust evolved alongside double-entry bookkeeping and verifiable settlement ledgers (${tag}).`,
    'When engineers construct fault-tolerant replication clusters across continental fiber links, speed-of-light propagation bounds impose irreducible coordination overhead during quorum elections.',
    'Empirical measurements from production telemetry traces demonstrate that tail latency spikes often originate from garbage collection pauses, queue amplification, and network congestion rather than average CPU saturation.',
    'Comparative case studies across aviation safety boards, central bank payment rails, and maritime navigation registries highlight why explicit failure taxonomies prevent cascading organizational breakdowns.',
    'Careful readers notice that disciplined prose strips away promotional hype, anchoring every causal claim in falsifiable experiments, reproducible source tables, and transparent boundary conditions.',
    'Across cognitive psychology and systems design, human operators struggle when opaque abstractions conceal underlying physical constraints until a rare correlated outage triggers sudden mode confusion.',
    'Longitudinal surveys spanning four decades of infrastructure modernization confirm that durable technical documents outlive individual frameworks precisely because they explain first-principles mechanisms.',
    'Thermodynamic limits on heat dissipation and memory bandwidth increasingly dictate modern silicon packaging, shifting architectural bottlenecks away from raw arithmetic throughput toward data movement.',
    'Legal statutes, regulatory filings, and courtroom transcripts provide primary documentary evidence that secondary media summaries routinely flatten into misleading binary narratives.',
    'By pairing rigorous quantitative benchmarks with crisp conceptual taxonomy, independent essays remain valuable reference works years after transient industry announcements fade.',
    'Experimental replications conducted independently in Zurich, Boston, and Kyoto confirmed the same nonlinear scaling curve once concurrency crossed sixty-four active writer nodes.',
    'Architectural postmortems further illustrate how subtle retry storms interact with rate limiters, turning localized packet loss into prolonged global degradation unless jitter and backoff are calibrated.',
    'Archival correspondence between twentieth-century cyberneticians and telecommunications engineers reveals early mathematical proofs connecting feedback loop stability with finite channel capacity.',
    'Field studies inside regional power grid dispatch centers underscore how operators combine formal automated telemetry with tacit institutional routines during cascading frequency excursions.',
    'Economic historians examining nineteenth-century railway clearinghouses demonstrate that standardized accounting ledgers reduced settlement disputes far more effectively than ad hoc bilateral bargaining.',
    'In neuroscience and behavioral experimentation, pre-registered longitudinal cohorts expose replication gaps that small convenience samples routinely obscure under publication selection pressures.',
    'Ultimately, rigorous interdisciplinary scholarship depends on verifying primary measurements directly against physical constraints, reproducible code artifacts, and transparent archival provenance.',
  ];
  return paragraphs.join(' ');
}

async function runTests() {
  console.log('Running 5 Gemini Scoring Iron Laws unit & integration tests...\n');

  // -------------------------------------------------------------------------
  // Rule 1 & Rule 2: Temperature=0.1 constants + explicit 9/7 anchors for all 5 dims
  // -------------------------------------------------------------------------
  assert.equal(SCORING_TEMPERATURE, 0.1);
  assert.equal(STRICT_SCORE_THRESHOLD, 9.2);
  assert.equal(AUTO_ADMIT_SCORE_THRESHOLD, 9.2);
  assert.equal(REVIEW_BAND_MIN_SCORE, 8.5);
  assert.equal(MAX_UNVERIFIED_DIMENSION_SCORE, 8.9);
  assert.equal(MIN_FULLTEXT_CHARS, 2000);

  assert.equal(RUBRIC_DIMENSION_ANCHORS.length, 5);
  for (const dim of DIMENSION_KEYS) {
    const anchor = RUBRIC_DIMENSION_ANCHORS.find((a) => a.key === dim);
    assert.ok(anchor, `Missing anchor for dimension ${dim}`);
    assert.ok(anchor.anchor9.includes('9分基准'), `${dim} must define explicit 9-point anchor`);
    assert.ok(anchor.anchor7.includes('7分基准'), `${dim} must define explicit 7-point anchor`);
    assert.ok(RUBRIC_DIMENSIONS_PROMPT.includes(anchor.anchor9));
    assert.ok(RUBRIC_DIMENSIONS_PROMPT.includes(anchor.anchor7));
  }

  const sampleBody = makeLongBody('consensus', [
    'Our central paradox shows why consensus protocols trade tail latency for linearizable safety under asymmetric partitions.',
    'Primary benchmark datasets collected from six production clusters reveal a 3.8x variance spike during leader failover.',
    'Precisely defining the distinction between liveness stalls and split-brain hazards removes all ambiguous intuition.',
    'Bridging distributed systems engineering with institutional economics explains how clearinghouses price settlement finality.',
    'Because physical propagation delays are bounded by thermodynamics, this architectural trade-off remains enduring for decades.',
  ]);
  const sampleCandidate = {
    url: 'https://systems-journal.org/consensus-paradox',
    title: 'The Latency Paradox of Distributed Consensus',
    author: 'A. Researcher',
    sourceName: 'Systems Journal',
    domain: 'tech',
    tier: 'indie',
    publishedAt: '2026-12-06',
    text: sampleBody,
  };

  const singlePrompt = buildRubricPrompt(sampleCandidate);
  const batchPrompt = buildBatchRubricPrompt([sampleCandidate]);
  const researchPrompt = buildGeminiResearchPrompt('分布式共识', [
    {
      kind: 'article',
      title: sampleCandidate.title,
      url: sampleCandidate.url,
      snippet: sampleBody.slice(0, 200),
      rawContent: sampleBody,
      contentCharCount: sampleBody.length,
      contentSource: 'tavily_raw',
      source: 'systems-journal.org',
    },
  ]);

  for (const [label, prompt] of [
    ['daily-curator single prompt', singlePrompt],
    ['daily-curator batch prompt', batchPrompt],
    ['research-curator prompt', researchPrompt],
  ]) {
    for (const anchor of RUBRIC_DIMENSION_ANCHORS) {
      assert.ok(prompt.includes(anchor.anchor9), `${label} missing 9-point anchor for ${anchor.key}`);
      assert.ok(prompt.includes(anchor.anchor7), `${label} missing 7-point anchor for ${anchor.key}`);
    }
    assert.ok(prompt.includes('"quote"'), `${label} must require per-dimension verbatim quote`);
    assert.ok(prompt.includes('8.9'), `${label} must state <= 8.9 cap without verified quote`);
    assert.ok(
      prompt.includes('Because physical propagation delays are bounded by thermodynamics'),
      `${label} must feed full body (>=2000 chars), not only short snippet`
    );
  }
  ok('Rule 2: All 5 dimensions carry explicit 9-point & 7-point anchors across rubric-core, daily-curator & research-curator');

  // -------------------------------------------------------------------------
  // Rule 1: Verify temperature: 0.1 in actual Gemini HTTP payloads
  // -------------------------------------------------------------------------
  const observedTemps = [];
  const validQuotes = {
    originality: 'Our central paradox shows why consensus protocols trade tail latency for linearizable safety under asymmetric partitions.',
    evidence: 'Primary benchmark datasets collected from six production clusters reveal a 3.8x variance spike during leader failover.',
    precision: 'Precisely defining the distinction between liveness stalls and split-brain hazards removes all ambiguous intuition.',
    interdisciplinary: 'Bridging distributed systems engineering with institutional economics explains how clearinghouses price settlement finality.',
    longevity: 'Because physical propagation delays are bounded by thermodynamics, this architectural trade-off remains enduring for decades.',
  };

  const singleScored = await scoreArticle(
    sampleCandidate,
    { provider: 'gemini', apiKey: 'mock-key', model: 'gemini-2.5-flash' },
    {
      fetchImpl: async (_url, init) => {
        const req = JSON.parse(String(init?.body || '{}'));
        observedTemps.push(['scoreArticle', req.generationConfig?.temperature]);
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        domain: 'tech',
                        breakdown: {
                          originality: { score: 9.5, quote: validQuotes.originality },
                          evidence: { score: 9.6, quote: validQuotes.evidence },
                          precision: { score: 9.3, quote: validQuotes.precision },
                          interdisciplinary: { score: 9.1, quote: validQuotes.interdisciplinary },
                          longevity: { score: 9.4, quote: validQuotes.longevity },
                        },
                        curatorNote: '扎实的分布式共识实证长文。',
                        excerpt: validQuotes.originality,
                        satireScene: 'robot:blueprint:orbit',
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
    }
  );
  assert.equal(singleScored.passedThreshold, true);
  assert.equal(singleScored.decisionTier, 'auto_admit');
  assert.ok(singleScored.score > 9.2);
  assert.equal(singleScored.cappedDimensions?.length, 0);

  const researchScored = await curateResearchMaterials({
    query: '分布式共识延迟',
    materials: [
      {
        kind: 'article',
        title: sampleCandidate.title,
        url: sampleCandidate.url,
        snippet: sampleBody.slice(0, 180),
        rawContent: sampleBody,
        contentCharCount: sampleBody.length,
        contentSource: 'tavily_raw',
        source: 'systems-journal.org',
      },
    ],
    llmApiKey: 'mock-key',
    fetchImpl: async (_url, init) => {
      const req = JSON.parse(String(init?.body || '{}'));
      observedTemps.push(['curateResearchMaterials', req.generationConfig?.temperature]);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      title: '分布式共识的延迟悖论',
                      slugHint: 'consensus-latency-paradox',
                      domain: 'tech',
                      tags: ['科技', '分布式系统'],
                      summary: '基于一手实证数据拆解分布式共识协议的尾延迟代价。',
                      evaluations: [
                        {
                          index: 0,
                          domain: 'tech',
                          breakdown: {
                            originality: { score: 9.5, quote: validQuotes.originality },
                            evidence: { score: 9.6, quote: validQuotes.evidence },
                            precision: { score: 9.3, quote: validQuotes.precision },
                            interdisciplinary: { score: 9.1, quote: validQuotes.interdisciplinary },
                            longevity: { score: 9.4, quote: validQuotes.longevity },
                          },
                          verdict: '高信噪比一手实证研究。',
                          zhSummary: '结合六组集群实测基准剖析分布式共识的尾延迟与结算终局权衡。',
                        },
                      ],
                      body: '围绕 <u class="kw-key">分布式共识</u> 与 <u class="kw-key">尾延迟</u> 展开实证分析。\n\n**本质上，物理传播延迟决定了线性一致性的结构代价。**',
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
  assert.equal(researchScored.selectedMaterials.length, 1);
  assert.ok(observedTemps.length === 2 && observedTemps.every(([, t]) => t === 0.1));
  ok('Rule 1: Gemini generationConfig.temperature is strictly 0.1 in both daily-curator & research-curator');

  // -------------------------------------------------------------------------
  // Rule 3: Mandatory verbatim quote enforcement & hard cap <= 8.9
  // -------------------------------------------------------------------------
  assert.equal(verifyQuoteInSourceText(validQuotes.originality, sampleBody).valid, true);
  assert.equal(
    verifyQuoteInSourceText(
      `“${validQuotes.evidence.toUpperCase()}”`,
      sampleBody
    ).valid,
    true,
    'Light punctuation/case normalization should match verbatim quote'
  );
  assert.equal(verifyQuoteInSourceText('', sampleBody).valid, false);
  assert.equal(verifyQuoteInSourceText('N/A', sampleBody).valid, false);
  assert.equal(verifyQuoteInSourceText('empirical benchmark', sampleBody).valid, false, 'Too-short phrase rejected');
  assert.equal(
    verifyQuoteInSourceText('This completely fabricated sentence never appeared anywhere in the article.', sampleBody).valid,
    false
  );

  // Missing / hallucinated quotes must hard-cap >=9.0 dimensions to <=8.9
  const enforcedMissing = enforceDimensionEvidence(
    { originality: 9.6, evidence: 9.7, precision: 9.4, interdisciplinary: 9.2, longevity: 9.5 },
    {
      originality: validQuotes.originality, // valid -> keeps 9.6
      evidence: '',                         // missing -> capped to 8.9
      precision: 'Fabricated quote that does not exist in source text at all.', // hallucinated -> capped to 8.9
      interdisciplinary: 'N/A',             // placeholder -> capped to 8.9
      longevity: validQuotes.longevity,     // valid -> keeps 9.5
    },
    sampleBody
  );
  assert.equal(enforcedMissing.breakdown.originality, 9.6);
  assert.equal(enforcedMissing.breakdown.evidence, 8.9);
  assert.equal(enforcedMissing.breakdown.precision, 8.9);
  assert.equal(enforcedMissing.breakdown.interdisciplinary, 8.9);
  assert.equal(enforcedMissing.breakdown.longevity, 9.5);
  assert.deepEqual(enforcedMissing.cappedDimensions, ['evidence', 'precision', 'interdisciplinary']);
  assert.equal(enforcedMissing.capReasons.length, 3);
  assert.ok(enforcedMissing.weightedScore <= 9.2, `Capped weighted score (${enforcedMissing.weightedScore}) must drop into <=9.2`);

  // End-to-end daily-curator batch scorer with ALL missing quotes -> every dim capped to 8.9 -> score 8.90 -> manual_review (NOT auto_admit!)
  const unquotedBatch = await scoreArticlesBatch(
    [sampleCandidate],
    { provider: 'gemini', apiKey: 'mock-key', model: 'gemini-2.5-flash' },
    {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify([
                        {
                          index: 0,
                          domain: 'tech',
                          breakdown: {
                            originality: { score: 9.7, quote: '' },
                            evidence: { score: 9.8, quote: 'Completely hallucinated study quote from nowhere.' },
                            precision: { score: 9.5, quote: '无' },
                            interdisciplinary: { score: 9.4, quote: 'short' },
                            longevity: { score: 9.6, quote: '' },
                          },
                          curatorNote: '测试无证据高分拦截。',
                          excerpt: 'Test',
                          satireScene: 'robot:blueprint:orbit',
                        },
                      ]),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        ),
    }
  );
  assert.equal(unquotedBatch.scored.length, 1);
  const cappedItem = unquotedBatch.scored[0];
  for (const dim of DIMENSION_KEYS) {
    assert.ok(cappedItem.breakdown[dim] <= 8.9, `${dim} must be capped <= 8.9 without verified quote`);
  }
  assert.equal(cappedItem.score, 8.9);
  assert.equal(cappedItem.passedThreshold, false);
  assert.equal(cappedItem.decisionTier, 'manual_review');
  assert.equal(cappedItem.cappedDimensions?.length, 5);
  assert.ok(cappedItem.curatorNote.includes('证据硬校验降档'));
  ok('Rule 3: Missing/hallucinated dimension quotes are deterministically capped to <= 8.9 with explicit downgrade reasons');

  // -------------------------------------------------------------------------
  // Rule 4: Full-text (>=2000 chars) ingestion in Tavily + daily-curator pipeline
  // -------------------------------------------------------------------------
  const tavilyBodies = [];
  let htmlFallbackFetched = 0;
  const fallbackHtmlArticleBody = makeLongBody('html-fallback', [
    'This full article body was extracted directly from HTML when Tavily returned only a brief snippet.',
    'Longitudinal measurements across twelve data centers demonstrate why memory bandwidth dominates inference latency.',
  ]);
  const tavilySearchRes = await searchResearchMaterials({
    query: '推理系统内存墙',
    apiKey: 'tvly-mock',
    articleLimit: 2,
    videoLimit: 1,
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.includes('api.tavily.com/search')) {
        const body = JSON.parse(String(init?.body || '{}'));
        tavilyBodies.push(body);
        const isVideo = Array.isArray(body.include_domains);
        if (isVideo) {
          return new Response(
            JSON.stringify({
              results: [
                {
                  title: 'Stanford Lecture on Inference Memory Walls',
                  url: 'https://www.youtube.com/watch?v=memwall1',
                  content: 'Lecture overview covering KV cache bandwidth limits.',
                  raw_content: 'Full lecture transcript: ' + fallbackHtmlArticleBody.slice(0, 1200),
                  score: 0.92,
                },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            results: [
              {
                title: 'Full Raw Content Article',
                url: 'https://journal.example/raw-ok',
                content: 'Short snippet only.',
                raw_content: sampleBody,
                score: 0.96,
              },
              {
                title: 'Snippet-Only Article Needing HTML Fallback',
                url: 'https://journal.example/needs-html',
                content: 'Very brief 40-char teaser snippet from search.',
                raw_content: null,
                score: 0.94,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (u === 'https://journal.example/needs-html') {
        htmlFallbackFetched += 1;
        return new Response(
          `<html><body><nav>Menu</nav><article><p>${fallbackHtmlArticleBody}</p></article><footer>Foot</footer></body></html>`,
          { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
      }
      return new Response('Not Found', { status: 404 });
    },
  });
  assert.equal(tavilyBodies.length, 2);
  assert.ok(tavilyBodies.every((b) => b.include_raw_content === true), 'Tavily must enable include_raw_content: true');
  assert.equal(htmlFallbackFetched, 1, 'Should fallback-fetch HTML only for article under 2000 chars');
  assert.ok(tavilySearchRes.articles[0].contentCharCount >= 2000);
  assert.equal(tavilySearchRes.articles[0].contentSource, 'tavily_raw');
  assert.ok(tavilySearchRes.articles[1].contentCharCount >= 2000);
  assert.equal(tavilySearchRes.articles[1].contentSource, 'html_fetch');
  assert.ok(tavilySearchRes.videos[0].contentCharCount >= 1200);

  // Daily-curator pipeline triggers HTML fetch when RSS summary < 2000 chars, and skips stubs still < 2000 chars
  let workerHtmlFetches = 0;
  const miniSources = [
    {
      id: 'src-short-recoverable',
      title: 'Recoverable Blog',
      author: 'Alice',
      domain: 'tech',
      tier: 'indie',
      siteUrl: 'https://recoverable.example',
      feedUrl: 'https://recoverable.example/rss.xml',
    },
    {
      id: 'src-stub-only',
      title: 'Paywall Stub Blog',
      author: 'Bob',
      domain: 'tech',
      tier: 'indie',
      siteUrl: 'https://stubonly.example',
      feedUrl: 'https://stubonly.example/rss.xml',
    },
  ];
  const pipelineOut = await runContinuousDiscoveryPipeline({
    sources: miniSources,
    existingPicks: [],
    shardIndex: 0,
    shardCount: 1,
    maxHtmlFetches: 6,
    llm: { provider: 'heuristic' },
    fetchImpl: async (url) => {
      const u = String(url);
      if (u === 'https://recoverable.example/rss.xml') {
        return new Response(
          `<rss><channel><item><title>Deep Systems Study</title><link>https://recoverable.example/post-1</link><pubDate>Sat, 06 Dec 2026 02:00:00 GMT</pubDate><description>Short 120-char RSS teaser only.</description></item></channel></rss>`,
          { status: 200 }
        );
      }
      if (u === 'https://stubonly.example/rss.xml') {
        return new Response(
          `<rss><channel><item><title>Paywalled Teaser</title><link>https://stubonly.example/post-2</link><pubDate>Sat, 06 Dec 2026 02:00:00 GMT</pubDate><description>Short paywall teaser under 200 chars.</description></item></channel></rss>`,
          { status: 200 }
        );
      }
      if (u === 'https://recoverable.example/post-1') {
        workerHtmlFetches += 1;
        return new Response(`<html><body><article><p>${sampleBody}</p></article></body></html>`, { status: 200 });
      }
      if (u === 'https://stubonly.example/post-2') {
        workerHtmlFetches += 1;
        return new Response(`<html><body><article><p>Subscribe to read more.</p></article></body></html>`, { status: 200 });
      }
      return new Response('', { status: 404 });
    },
  });
  assert.equal(workerHtmlFetches, 2, 'Daily curator must fetch HTML for RSS summaries under 2000 chars');
  assert.equal(pipelineOut.skippedInsufficientBody, 1, 'Paywall stub under 2000 chars must be skipped before Gemini');
  assert.equal(pipelineOut.evaluatedCandidates, 1, 'Full-body article >= 2000 chars proceeds to evaluation');

  // Direct call with short <2000-char article text is hard-capped <= 8.9 even if quotes match
  const shortText = 'Short summary sentence with empirical data and strong thesis for testing length guard.';
  const shortScored = await scoreArticle(
    { ...sampleCandidate, text: shortText },
    { provider: 'gemini', apiKey: 'mock-key', model: 'gemini-2.5-flash' },
    {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        domain: 'tech',
                        breakdown: {
                          originality: { score: 9.6, quote: shortText },
                          evidence: { score: 9.6, quote: shortText },
                          precision: { score: 9.5, quote: shortText },
                          interdisciplinary: { score: 9.4, quote: shortText },
                          longevity: { score: 9.5, quote: shortText },
                        },
                        curatorNote: '短摘要尝试冲高分。',
                        excerpt: shortText,
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        ),
    }
  );
  assert.equal(shortScored.score, 8.9);
  assert.equal(shortScored.passedThreshold, false);
  assert.ok(shortScored.capReasons.some((r) => r.includes('2000')));
  ok('Rule 4: Full-text (>=2000 chars) ingestion, HTML fallback, stub filtering & short-body inflation guard verified');

  // -------------------------------------------------------------------------
  // Rule 5: 3-tier boundaries (>9.2 auto, 8.5-9.2 /studio queue, <8.5 reject) + /studio actions
  // -------------------------------------------------------------------------
  assert.equal(classifyScoreTier(9.21), 'auto_admit');
  assert.equal(classifyScoreTier(9.2), 'manual_review');
  assert.equal(classifyScoreTier(8.85), 'manual_review');
  assert.equal(classifyScoreTier(8.5), 'manual_review');
  assert.equal(classifyScoreTier(8.49), 'reject');
  assert.equal(classifyScoreTier(7.0), 'reject');

  const mkScored = (url, title, score) => ({
    candidate: {
      url,
      title,
      author: 'Author',
      sourceName: 'Indie Journal',
      domain: 'tech',
      tier: 'indie',
      publishedAt: '2026-12-06',
      text: sampleBody,
    },
    score,
    breakdown: { originality: score, evidence: score, precision: score, interdisciplinary: score, longevity: score },
    quotes: validQuotes,
    decisionTier: classifyScoreTier(score),
    needsManualReview: classifyScoreTier(score) === 'manual_review',
    passedThreshold: classifyScoreTier(score) === 'auto_admit',
    curatorNote: `评分 ${score} 的测试导读。`,
    excerpt: validQuotes.originality,
    readingMinutes: 8,
    providerUsed: 'gemini:gemini-2.5-flash',
  });

  const mergeRes = mergeAndUpgradeLibrary({
    existingPicks: [],
    candidates: [
      mkScored('https://a.example/high', 'High Confidence 9.35', 9.35),
      mkScored('https://b.example/border-top', 'Borderline Top 9.20', 9.2),
      mkScored('https://c.example/border-mid', 'Borderline Mid 8.85', 8.85),
      mkScored('https://d.example/border-low', 'Borderline Low 8.50', 8.5),
      mkScored('https://e.example/reject', 'Sub-Threshold 8.49', 8.49),
    ],
    date: '2026-12-07',
  });
  assert.equal(mergeRes.added.length, 1, 'ONLY > 9.2 should auto-admit');
  assert.equal(mergeRes.added[0].score, 9.35);
  assert.equal(mergeRes.pendingManualReview.length, 3, '9.20, 8.85, 8.50 must all go to manual review');
  assert.equal(mergeRes.rejectedBelowReviewFloor, 1, '8.49 must be rejected');

  // End-to-end daily-curator Worker run: borderline 8.95 -> NOT committed to GitHub, queued into COMMUNITY_KV!
  const workerKv = createMemoryKv();
  let workerGithubWrites = 0;
  const workerBorderlineRun = await executeContinuousCuration(
    {
      COMMUNITY_KV: workerKv,
      GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
      GITHUB_TOKEN: 'ghp_mock',
      LLM_PROVIDER: 'gemini',
      LLM_API_KEY: 'gemini-mock',
      SCORE_THRESHOLD: '9.2',
      SHARD_COUNT: '12',
      MAX_HTML_FETCHES: '6',
      MAX_SUBREQUESTS_PER_CYCLE: '30',
    },
    {
      dryRun: false,
      overrideShardIndex: 1, // odd shard -> skips vinyl
      nowMs: Date.parse('2026-12-07T02:00:00Z'), // same date as bundledDailyEdition so no cover rotation
      fetchImpl: async (url, init) => {
        const u = String(url);
        if (u.includes('api.github.com/repos/') && u.includes('latest-index.json')) {
          const mockIndex = {
            schemaVersion: '9.0',
            latestDate: '2026-12-07',
            latestCoverDate: '2026-12-07',
            latestEditionNumber: 'NO. 003',
            updatedAt: '2026-12-07T00:00:00Z',
            editions: ['2026-12-07'],
            totalPicks: 0,
            historicalUrls: [],
            picks: [],
          };
          return new Response(
            JSON.stringify({ content: Buffer.from(JSON.stringify(mockIndex)).toString('base64'), encoding: 'base64' }),
            { status: 200 }
          );
        }
        if (u.includes('api.github.com/repos/') && init?.method && init.method !== 'GET') {
          workerGithubWrites += 1;
          return new Response('{}', { status: 201 });
        }
        if (u.includes('generativelanguage.googleapis.com')) {
          const req = JSON.parse(String(init?.body || '{}'));
          assert.equal(req.generationConfig?.temperature, 0.1);
          const promptText = req.contents?.[0]?.parts?.[0]?.text || '';
          const matchCount = (promptText.match(/=== ARTICLE \[\d+\] ===/g) || []).length;
          const items = Array.from({ length: matchCount }, (_, idx) => ({
            index: idx,
            domain: 'tech',
            breakdown: {
              originality: { score: 8.9, quote: validQuotes.originality },
              evidence: { score: 9.0, quote: validQuotes.evidence },
              precision: { score: 8.8, quote: validQuotes.precision },
              interdisciplinary: { score: 8.7, quote: validQuotes.interdisciplinary },
              longevity: { score: 8.9, quote: validQuotes.longevity },
            },
            curatorNote: `第 ${idx + 1} 篇落在 8.5–9.2 边界区间，等待 /studio 人工复核。`,
            excerpt: validQuotes.originality,
            satireScene: 'robot:blueprint:orbit',
          }));
          return new Response(
            JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(items) }] } }] }),
            { status: 200 }
          );
        }
        // Feed XML response with >=2000-char body
        return new Response(
          `<rss><channel><title>Feed</title><item><title>Borderline Monograph ${u.slice(-8)}</title><link>${u.replace(/\/?$/, '/essay-2026')}</link><pubDate>Sun, 07 Dec 2026 01:00:00 GMT</pubDate><description>${sampleBody}</description></item></channel></rss>`,
          { status: 200 }
        );
      },
    }
  );
  assert.equal(workerBorderlineRun.ok, true);
  assert.equal(workerBorderlineRun.committed, false, '8.5–9.2 borderline items MUST NOT auto-commit to GitHub');
  assert.equal(workerGithubWrites, 0, 'Zero GitHub write calls when only 8.5–9.2 items exist');
  assert.equal(workerBorderlineRun.reason, 'queued-for-studio-review');
  assert.ok(workerBorderlineRun.queuedForReviewCount >= 1);

  const queuedItems = await listPendingCurationReviews(workerKv, 50);
  assert.equal(queuedItems.length, workerBorderlineRun.queuedForReviewCount);
  assert.ok(queuedItems[0].kvKey.startsWith(CURATION_REVIEW_PREFIX));
  assert.ok(queuedItems[0].score >= 8.5 && queuedItems[0].score <= 9.2);
  assert.equal(queuedItems[0].quotes.originality, validQuotes.originality);

  // Also enqueue a research-draft borderline item to test both approve targets + reject
  const draftQueued = await enqueueCurationReviewItem(workerKv, {
    source: 'research-draft',
    target: 'research-draft',
    kind: 'article',
    title: 'Borderline Research Essay for Studio Confirmation',
    url: 'https://research.example/borderline-essay',
    sourceName: 'research.example',
    domain: 'science',
    score: 8.88,
    breakdown: { originality: 8.9, evidence: 9.0, precision: 8.8, interdisciplinary: 8.7, longevity: 8.9 },
    quotes: validQuotes,
    curatorNote: '中文研究导读摘要。',
    excerpt: validQuotes.originality,
    contentCharCount: 2800,
    researchQuery: '分布式共识',
  });
  assert.equal(draftQueued.saved, true);

  // /api/studio/moderation GET surfaces all queued 8.5–9.2 items with 5D quotes
  const studioToken = 'studio-secret-token-iron-laws';
  const studioEnv = {
    COMMUNITY_KV: workerKv,
    PUBLISH_TOKEN: studioToken,
    GITHUB_TOKEN: 'ghp_studio_mock',
    GITHUB_REPO: 'KRAFTWERKFANS/kraftwerk-site',
    GITHUB_BRANCH: 'main',
    PUBLISH_MODE: 'direct',
  };

  const modGetRes = await handleStudioModerationGet(
    new Request('https://kraftwerk.site/api/studio/moderation', {
      headers: { Authorization: `Bearer ${studioToken}` },
    }),
    studioEnv
  );
  assert.equal(modGetRes.status, 200);
  const modGetJson = await modGetRes.json();
  assert.ok(modGetJson.pendingCurationReviews.length >= 2);
  const firstPickReview = modGetJson.pendingCurationReviews.find((x) => x.target === 'picks');
  const firstDraftReview = modGetJson.pendingCurationReviews.find((x) => x.target === 'research-draft');
  assert.ok(firstPickReview && firstDraftReview);
  assert.equal(firstPickReview.quotes.evidence, validQuotes.evidence);

  // /api/studio/moderation POST approve_curation for 'picks' -> updates latest-index.json & removes from KV
  const studioCommits = [];
  const mockStudioGitHubFetch = async (url, init) => {
    const u = String(url);
    if (u.includes('/contents/src/data/picks/latest-index.json') && (!init?.method || init.method === 'GET')) {
      const idx = {
        schemaVersion: '9.0',
        latestDate: '2026-12-07',
        latestEditionNumber: 'NO. 003',
        updatedAt: '2026-12-07T00:00:00Z',
        editions: ['2026-12-07'],
        totalPicks: 0,
        historicalUrls: [],
        picks: [],
      };
      return new Response(
        JSON.stringify({ sha: 'sha-index-1', content: Buffer.from(JSON.stringify(idx)).toString('base64'), encoding: 'base64' }),
        { status: 200 }
      );
    }
    if (u.includes('/contents/') && (!init?.method || init.method === 'GET')) {
      return new Response('Not Found', { status: 404 });
    }
    if (u.includes('/contents/') && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body || '{}'));
      const path = u.split('/contents/')[1];
      studioCommits.push({
        path,
        message: body.message,
        content: Buffer.from(body.content, 'base64').toString('utf8'),
      });
      return new Response(
        JSON.stringify({ commit: { html_url: `https://github.com/KRAFTWERKFANS/kraftwerk-site/commit/studio${studioCommits.length}` } }),
        { status: 200 }
      );
    }
    return new Response('{}', { status: 200 });
  };

  const approvePickRes = await handleStudioModerationPost(
    new Request('https://kraftwerk.site/api/studio/moderation', {
      method: 'POST',
      headers: { Authorization: `Bearer ${studioToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve_curation', id: firstPickReview.id }),
    }),
    studioEnv,
    { fetchImpl: mockStudioGitHubFetch, nowMs: Date.parse('2026-12-07T06:00:00Z') }
  );
  assert.equal(approvePickRes.status, 200);
  const approvePickJson = await approvePickRes.json();
  assert.equal(approvePickJson.ok, true);
  assert.equal(approvePickJson.target, 'picks');
  assert.equal(approvePickJson.path, 'src/data/picks/latest-index.json');
  assert.equal(studioCommits.length, 1);
  const committedIndex = JSON.parse(studioCommits[0].content);
  assert.equal(committedIndex.totalPicks, 1);
  assert.equal(committedIndex.picks[0].manuallyApproved, true);
  assert.equal(committedIndex.picks[0].url, firstPickReview.url);
  assert.equal(await workerKv.get(firstPickReview.kvKey), null, 'Approved pick must be removed from pending KV queue');

  // /api/studio/moderation POST approve_curation for 'research-draft' -> commits src/content/writing/*.md & removes from KV
  const approveDraftRes = await handleStudioModerationPost(
    new Request('https://kraftwerk.site/api/studio/moderation', {
      method: 'POST',
      headers: { Authorization: `Bearer ${studioToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'approve_curation', id: firstDraftReview.id }),
    }),
    studioEnv,
    { fetchImpl: mockStudioGitHubFetch, nowMs: Date.parse('2026-12-07T06:05:00Z') }
  );
  assert.equal(approveDraftRes.status, 200);
  const approveDraftJson = await approveDraftRes.json();
  assert.equal(approveDraftJson.ok, true);
  assert.equal(approveDraftJson.target, 'research-draft');
  assert.ok(approveDraftJson.path.startsWith('src/content/writing/') && approveDraftJson.path.endsWith('.md'));
  assert.equal(studioCommits.length, 2);
  assert.ok(studioCommits[1].content.includes(validQuotes.originality));
  assert.equal(await workerKv.get(firstDraftReview.kvKey), null, 'Approved draft must be removed from pending KV queue');

  // /api/studio/moderation POST reject_curation -> deletes from KV without touching GitHub
  const remainingReviews = await listPendingCurationReviews(workerKv, 50);
  assert.ok(remainingReviews.length >= 1);
  const toReject = remainingReviews[0];
  const rejectRes = await handleStudioModerationPost(
    new Request('https://kraftwerk.site/api/studio/moderation', {
      method: 'POST',
      headers: { Authorization: `Bearer ${studioToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'reject_curation', id: toReject.id }),
    }),
    studioEnv,
    { fetchImpl: mockStudioGitHubFetch }
  );
  assert.equal(rejectRes.status, 200);
  assert.equal(studioCommits.length, 2, 'Rejecting must NOT commit anything to GitHub');
  assert.equal(await workerKv.get(toReject.kvKey), null, 'Rejected item must be deleted from pending KV queue');

  // /api/research-draft also queues 8.5–9.2 borderline items into COMMUNITY_KV & returns studioReviewUrl
  const rdKv = createMemoryKv();
  const rdRes = await handleResearchDraftPost(
    new Request('https://kraftwerk.site/api/research-draft', {
      method: 'POST',
      headers: { Authorization: `Bearer ${studioToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '分布式共识边界测试', save: false }),
    }),
    {
      COMMUNITY_KV: rdKv,
      PUBLISH_TOKEN: studioToken,
      TAVILY_API_KEY: 'tvly-mock',
      LLM_API_KEY: 'gemini-mock',
    },
    {
      fetchImpl: async (url, init) => {
        const u = String(url);
        if (u.includes('api.tavily.com/search')) {
          const b = JSON.parse(String(init?.body || '{}'));
          if (Array.isArray(b.include_domains)) return new Response(JSON.stringify({ results: [] }), { status: 200 });
          return new Response(
            JSON.stringify({
              results: [
                {
                  title: 'Borderline Research Candidate',
                  url: 'https://rd-border.example/article',
                  content: sampleBody.slice(0, 200),
                  raw_content: sampleBody,
                  score: 0.91,
                },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        title: '分布式共识边界研究',
                        slugHint: 'consensus-borderline',
                        domain: 'tech',
                        tags: ['科技'],
                        summary: '存在一条边界待审候选，已转入 /studio。',
                        evaluations: [
                          {
                            index: 0,
                            domain: 'tech',
                            breakdown: {
                              originality: { score: 8.9, quote: validQuotes.originality },
                              evidence: { score: 9.0, quote: validQuotes.evidence },
                              precision: { score: 8.8, quote: validQuotes.precision },
                              interdisciplinary: { score: 8.7, quote: validQuotes.interdisciplinary },
                              longevity: { score: 8.9, quote: validQuotes.longevity },
                            },
                            verdict: '落在 8.5–9.2 边界。',
                            zhSummary: '有一定深度但需人工确认。',
                          },
                        ],
                        body: '本轮候选落在 <u class="kw-key">边界区间</u>，已转入 <u class="kw-key">人工复核</u>。\n\n**请前往 /studio 核验原文证据后决定是否收录。**',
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
    }
  );
  assert.equal(rdRes.status, 200);
  const rdJson = await rdRes.json();
  assert.equal(rdJson.stats.passedCount, 0);
  assert.equal(rdJson.stats.pendingReviewCount, 1);
  assert.equal(rdJson.stats.queuedToStudioCount, 1);
  assert.ok(rdJson.studioReviewUrl.includes('/studio'));
  const rdQueued = await listPendingCurationReviews(rdKv, 20);
  assert.equal(rdQueued.length, 1);
  ok('Rule 5: 8.5–9.2 borderline queueing (Worker + /api/research-draft) & /studio approve/reject actions verified');

  console.log(`\nAll ${passed} Gemini Scoring Iron Laws tests passed!`);
}

runTests().catch((err) => {
  console.error('\n[FAIL]', err);
  process.exit(1);
});
