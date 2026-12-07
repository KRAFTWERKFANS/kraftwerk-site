/**
 * Editorial auto-formatting & publishing engine for the private Telegram Bot.
 *
 * Design principles:
 * - Faithfully preserves the owner's voice, phrasing, and meaning (zero AI clichés).
 * - Automatic structure & metadata: title, summary, ASCII slug, Beijing date,
 *   9-domain classification (strictly enforcing tech vs science & psychology
 *   mechanism vs consciousness what-it-is boundaries), and concise tags.
 * - Editorial typography: breathing paragraphs, optional ## subheadings and > quotes,
 *   bilingual CJK-Latin spacing, restrained <u class="kw-key">keyword</u> underlines
 *   (4–10 per essay), and 1–3 standalone **key insight paragraphs**.
 * - Dual-engine reliability: uses Gemini (gemini-2.5-flash) when LLM_API_KEY is
 *   configured, with seamless fallback to a deterministic editorial formatter.
 * - Strict HTML sanitization: strips dangerous tags/attributes/URIs while
 *   preserving only safe <u class="kw-key">...</u> inline annotations.
 */

import { DOMAINS, getDomainMeta, type DomainId } from './categories.ts';

export interface EditorialImageAttachment {
  url: string;
  alt?: string;
  caption?: string;
}

export interface EditorialInput {
  rawText: string;
  images?: EditorialImageAttachment[];
  draft?: boolean;
  nowMs?: number;
  llmApiKey?: string;
  llmModel?: string;
  fetchImpl?: typeof fetch;
}

export interface EditorialResult {
  title: string;
  slug: string;
  date: string;
  domainId: DomainId;
  category: string;
  tags: string[];
  summary: string;
  body: string;
  draft: boolean;
  keywordCount: number;
  boldParagraphCount: number;
  engine: 'gemini' | 'deterministic';
}

const VALID_DOMAIN_IDS = new Set<DomainId>(DOMAINS.map((d) => d.id));

const KEYWORD_U_RE = /<u\s+class=["']kw-key["']>([^<>]{1,40})<\/u>/gi;

const DOMAIN_SIGNAL_RULES: ReadonlyArray<{
  id: DomainId;
  strong: RegExp[];
  normal: RegExp[];
}> = [
  {
    id: 'consciousness',
    strong: [
      /感质|qualia|心身问题|mind-body|现象学|phenomenolog|主观体验|第一人称体验|意识本体|意识的硬问题|hard problem|泛心论|panpsychism|自我意识到底是什么|意识是什么/i,
    ],
    normal: [
      /意识|觉知|本体论|存在感|内观|冥想|主体性|体验本身|心智哲学|consciousness|sentience|awareness|subjectivity/i,
    ],
  },
  {
    id: 'psychology',
    strong: [
      /认知偏差|行为机制|实验心理|记忆提取|决策机制|情绪调节|依恋模式|条件反射|习惯回路|神经行为|多巴胺回路|心理学实验|认知负荷/i,
    ],
    normal: [
      /心理|偏差|焦虑|拖延|成瘾|注意力|记忆|动机|反馈循环|行为|人格|潜意识机制|共情|psychology|cognitive|behavioral|habit|bias/i,
    ],
  },
  {
    id: 'science',
    strong: [
      /量子力学|相对论|热力学|熵增|分子生物|基因编辑|神经科学|基础物理|宇宙学|数学证明|科研方法论|科学史|可证伪性|演化论/i,
    ],
    normal: [
      /物理|化学|生物|数学|天文|实验数据|假说|定理|定律|粒子|细胞|进化|科研|论文|science|physics|biology|mathematics|evolution|thermodynamic/i,
    ],
  },
  {
    id: 'tech',
    strong: [
      /软件架构|分布式系统|大语言模型|LLM|AI\s*工程|编译器|操作系统|数据库|前端|后端|Cloudflare|GitHub|芯片制程|算力基础设施|开源生态|产品架构/i,
    ],
    normal: [
      /代码|编程|算法|工程|软件|硬件|芯片|模型|提示词|接口|协议|服务器|网络|自动化|互联网|技术|AI|API|TypeScript|Python|Rust|software|system/i,
    ],
  },
  {
    id: 'finance',
    strong: [
      /商业模式|金融制度|经济史|货币政策|资本配置|产业结构|定价权|清算体系|宏观经济|利率周期|现金流|复利/i,
    ],
    normal: [
      /金融|经济|资本|市场|通胀|通缩|债务|银行|估值|投资|资产|商业|成本|供给|需求|套利|finance|economics|capital|market/i,
    ],
  },
  {
    id: 'film',
    strong: [
      /场面调度|蒙太奇|长镜头|作者电影|影史|剪辑文法|摄影指导|电影美学|双峰|大卫·林奇|王家卫|伯格曼|黑泽明|塔可夫斯基/i,
    ],
    normal: [
      /电影|影片|导演|镜头|剪辑|剧本|银幕|放映|配乐|影评|纪录片|cinema|film|montage|director/i,
    ],
  },
  {
    id: 'art-music',
    strong: [
      /音乐理论|声音艺术|装帧工艺|极简主义|合成器|黑胶|爵士|后摇|电子乐|平面设计|排版美学|瑞士网格|当代艺术|美术史/i,
    ],
    normal: [
      /音乐|专辑|旋律|和声|节奏|绘画|雕塑|建筑|审美|美学|设计|排版|字体|诗歌|文学|艺术|Kraftwerk|ambient|vinyl|music|typography|aesthetic/i,
    ],
  },
  {
    id: 'politics',
    strong: [
      /制度能力|战略文化|公共政策|地缘政治|主权|国家机器|治理结构|民主制度|官僚体系|外交博弈|国际秩序/i,
    ],
    normal: [
      /政治|制度|国家|权力|政策|法律|监管|选举|公民|公共空间|秩序|联盟|冲突|politics|governance|policy|institution|geopolitics/i,
    ],
  },
  {
    id: 'history',
    strong: [
      /一手档案|物质条件|技术发明史|思想谱系|史学|中世纪|帝国兴衰|文明史|工业革命|印刷术|冷战史|古代史/i,
    ],
    normal: [
      /历史|档案|王朝|世纪|古代|近代|现代史|文献|编年|传统|遗产|考古|history|archive|empire|century|civilization/i,
    ],
  },
];

const STOP_WORDS_ZH = new Set([
  '我们', '你们', '他们', '自己', '其实', '如果', '因为', '所以', '但是', '而且', '虽然', '还是',
  '就是', '不是', '这个', '那个', '这些', '那些', '一个', '一种', '一些', '已经', '可以', '可能',
  '需要', '应该', '必须', '时候', '事情', '东西', '非常', '比较', '很多', '所有', '一切', '真正',
  '觉得', '认为', '发现', '看到', '想到', '今天', '最近', '突然', '慢慢', '开始', '继续', '一直',
  '往往', '总是', '从来', '只要', '只有', '或者', '以及', '关于', '对于', '通过', '如何', '为什么',
  '什么', '这样', '那样', '这么', '那么', '有点', '一点', '很多时候', '某种程度上',
]);

const STOP_WORDS_EN = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'have', 'were', 'been', 'will', 'would',
  'could', 'should', 'about', 'into', 'than', 'then', 'them', 'they', 'their', 'there', 'here',
  'what', 'when', 'where', 'which', 'while', 'your', 'just', 'like', 'more', 'most', 'very',
  'some', 'such', 'only', 'also', 'even', 'much', 'many', 'make', 'made', 'does', 'doing',
]);

const KEY_PARAGRAPH_SIGNALS = [
  /本质上|核心在于|真正重要的是|真正的问题|归根结底|换句话说|关键在于|问题不在于|并不是.+而是|与其说.+不如说/,
  /其实|意味着|代价是|悖论在于|分水岭|护城河|底层逻辑|边界在于|最值得警惕|长期来看|到最后|说到底/,
  /所以|因此|于是|恰恰相反|反过来说|正因为如此|这才是/,
];

export function getBeijingDateString(nowMs: number = Date.now()): string {
  const shifted = new Date(nowMs + 8 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

/**
 * Strips dangerous HTML/XSS constructs from raw user text before processing.
 */
export function sanitizeEditorialInput(raw: string): string {
  let text = String(raw || '').replace(/\r\n?/g, '\n');

  // Remove dangerous HTML container elements completely
  text = text.replace(
    /<(script|iframe|style|object|embed|svg|math|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi,
    ''
  );
  // Remove any unclosed dangerous tags
  text = text.replace(
    /<\/?(?:script|iframe|style|object|embed|svg|math|form|input|button|textarea|select|meta|link|base|frame|frameset|applet)\b[^>]*>/gi,
    ''
  );

  // Neutralize javascript:/vbscript:/data:text/html schemes
  text = text.replace(/\b(?:javascript|vbscript)\s*:/gi, '');
  text = text.replace(/\bdata\s*:\s*text\/html/gi, '');

  // Escape remaining raw HTML tags (keeping plain angle brackets harmless)
  text = text.replace(/<([/?!]?[a-zA-Z][^>\n]*)>/g, (_m, inner: string) => {
    const kwMatch = inner.match(/^u\s+class=["']kw-key["']$/i);
    if (kwMatch) return '<u class="kw-key">';
    if (/^\/u$/i.test(inner.trim())) return '</u>';
    return `&lt;${inner.replace(/\bon[a-z]+\s*=/gi, 'data-stripped=')}&gt;`;
  });

  // Remove stray inline event handler fragments
  text = text.replace(/\bon(?:error|load|click|mouseover|focus|blur|submit|input)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  return text.trim();
}

/**
 * Post-sanitizes generated Markdown so ONLY safe Markdown syntax and
 * `<u class="kw-key">plain text</u>` survive.
 */
export function sanitizeEditorialMarkdown(markdown: string): string {
  let text = String(markdown || '').replace(/\r\n?/g, '\n');

  // 1. Strip dangerous block tags unconditionally
  text = text.replace(
    /<(script|iframe|style|object|embed|svg|math|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi,
    ''
  );
  text = text.replace(
    /<\/?(?:script|iframe|style|object|embed|svg|math|form|input|button|textarea|select|meta|link|base|frame|frameset|applet)\b[^>]*>/gi,
    ''
  );

  // 2. Protect fenced code blocks from HTML tag escaping while still disallowing scripts above
  const codeBlocks: string[] = [];
  text = text.replace(/```[\s\S]*?```/g, (block) => {
    const idx = codeBlocks.length;
    codeBlocks.push(block);
    return `\uE000CODEBLOCK${idx}\uE001`;
  });

  // 3. Protect valid `<u class="kw-key">...</u>` spans (clean inner text only, no nested tags/attrs)
  const kwSpans: string[] = [];
  text = text.replace(KEYWORD_U_RE, (_m, inner: string) => {
    const cleanInner = inner.replace(/[<>]/g, '').trim();
    if (!cleanInner) return '';
    const idx = kwSpans.length;
    kwSpans.push(`<u class="kw-key">${cleanInner}</u>`);
    return `\uE000KWKEY${idx}\uE001`;
  });

  // 4. Neutralize dangerous Markdown link protocols
  text = text.replace(
    /(\[[^\]]*\]\()\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^)]*(\))/gi,
    '$1#$2'
  );

  // 5. Escape ANY remaining raw HTML tags
  text = text.replace(/<([/?!]?[a-zA-Z][^>\n]*)>/g, (_m, inner: string) => {
    return `&lt;${inner.replace(/\bon[a-z]+\s*=/gi, '')}&gt;`;
  });

  // 6. Strip stray event handler patterns
  text = text.replace(/\bon(?:error|load|click|mouseover|focus|blur|submit|input)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // 7. Restore protected `<u class="kw-key">` spans and fenced code blocks
  text = text.replace(/\uE000KWKEY(\d+)\uE001/g, (_m, idxStr: string) => kwSpans[Number(idxStr)] || '');
  text = text.replace(/\uE000CODEBLOCK(\d+)\uE001/g, (_m, idxStr: string) => codeBlocks[Number(idxStr)] || '');

  // 8. Normalize excessive blank lines
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  return text;
}

/**
 * Formats bilingual CJK-Latin spacing without disturbing URLs, inline code,
 * Markdown links/images, or `<u class="kw-key">` tags.
 */
export function formatBilingualTypography(text: string): string {
  const placeholders: string[] = [];
  const protect = (pattern: RegExp, input: string): string =>
    input.replace(pattern, (match) => {
      const idx = placeholders.length;
      placeholders.push(match);
      return `\uE010P${idx}\uE011`;
    });

  let working = text;
  working = protect(/```[\s\S]*?```/g, working);
  working = protect(/`[^`\n]+`/g, working);
  working = protect(/!\[[^\]]*\]\([^)]+\)/g, working);
  working = protect(/\]\([^)]+\)/g, working);
  working = protect(/https?:\/\/[^\s)）>]+/g, working);
  working = protect(/<u\s+class=["']kw-key["']>/gi, working);
  working = protect(/<\/u>/gi, working);

  // Add a single space between CJK ideographs and ASCII letters/digits
  working = working
    .replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, '$1 $2')
    .replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g, '$1 $2')
    // Clean redundant spaces next to full-width CJK punctuation
    .replace(/[ \t]+([，。；：！？、》）】」』])/g, '$1')
    .replace(/([《（【「『])[ \t]+/g, '$1')
    // Collapse multiple spaces inside a line (keep leading indentation intact)
    .replace(/([^\n \t])[ \t]{2,}/g, '$1 ');

  // Restore placeholders in reverse order so nested captures unwind cleanly
  for (let i = placeholders.length - 1; i >= 0; i -= 1) {
    working = working.replace(`\uE010P${i}\uE011`, () => placeholders[i]);
  }

  return working;
}

export function classifyThoughtDomain(text: string): { domainId: DomainId; category: string } {
  const scores = new Map<DomainId, number>();
  for (const d of DOMAINS) scores.set(d.id, 0);

  for (const rule of DOMAIN_SIGNAL_RULES) {
    let score = 0;
    for (const re of rule.strong) {
      const matches = text.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`));
      if (matches) score += matches.length * 4;
    }
    for (const re of rule.normal) {
      const matches = text.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`));
      if (matches) score += matches.length * 1.5;
    }
    scores.set(rule.id, score);
  }

  // Enforce psychology (mechanism) vs consciousness (what-it-is) hard boundary
  const psychScore = scores.get('psychology') || 0;
  const consScore = scores.get('consciousness') || 0;
  if (psychScore > 0 && consScore > 0) {
    const hasMechanismCue = /机制|偏差|行为|决策|记忆|实验|回路|习惯|调节/.test(text);
    const hasOntologyCue = /感质|qualia|主观体验|心身问题|现象学|意识是什么|第一人称|存在本身|硬问题/i.test(text);
    if (hasOntologyCue && !hasMechanismCue) scores.set('consciousness', consScore + 5);
    else if (hasMechanismCue && !hasOntologyCue) scores.set('psychology', psychScore + 5);
  }

  let bestId: DomainId = 'tech';
  let bestScore = 0;
  for (const [id, s] of scores.entries()) {
    if (s > bestScore) {
      bestScore = s;
      bestId = id;
    }
  }

  // If no domain signals matched strongly, pick a sensible intellectual default
  if (bestScore === 0) {
    bestId = /人|心|思|读|写|生活|世界|时间|意义/.test(text) ? 'consciousness' : 'tech';
  }

  const meta = getDomainMeta(bestId);
  return { domainId: bestId, category: meta.zh };
}

function shortStableHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).slice(0, 6).padStart(4, '0');
}

export function buildArticleSlug(
  date: string,
  title: string,
  slugHint: string | undefined,
  nowMs: number = Date.now()
): string {
  const source = `${slugHint || ''} ${title}`.toLowerCase();
  const latinWords = (source.match(/[a-z0-9]{2,}/g) || [])
    .filter((w) => !/^\d{4}$/.test(w))
    .slice(0, 4);

  const hashPart = shortStableHash(`${title}|${nowMs}`);
  const timeSuffix = Math.floor(nowMs / 1000).toString(36).slice(-4);
  const middle = latinWords.length > 0 ? latinWords.join('-') : 'thought';
  const rawSlug = `${date}-${middle}-${hashPart}${timeSuffix}`
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);

  return rawSlug.replace(/-+$/g, '') || `${date}-thought-${hashPart}`;
}

export function countEditorialHighlights(markdown: string): {
  keywordCount: number;
  boldParagraphCount: number;
} {
  const keywordMatches = markdown.match(/<u\s+class=["']kw-key["']>[^<>]+<\/u>/gi) || [];
  const blocks = markdown
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  let boldParagraphCount = 0;
  for (const block of blocks) {
    if (
      block.startsWith('**') &&
      block.endsWith('**') &&
      block.length > 6 &&
      !block.includes('\n') &&
      !block.slice(2, -2).includes('**')
    ) {
      boldParagraphCount += 1;
    }
  }

  return {
    keywordCount: keywordMatches.length,
    boldParagraphCount,
  };
}

/**
 * Ensures any editorial Markdown body has restrained <u class="kw-key"> keyword
 * underlines and 1–3 standalone **bold key paragraphs**, then sanitizes HTML.
 */
export function ensureEditorialHighlights(
  markdown: string,
  desiredKeywords?: number
): { body: string; keywordCount: number; boldParagraphCount: number } {
  let body = formatBilingualTypography(sanitizeEditorialMarkdown(markdown));
  let metrics = countEditorialHighlights(body);
  if (metrics.keywordCount === 0 || metrics.boldParagraphCount === 0) {
    let paras = body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    if (metrics.keywordCount === 0) {
      const targetKw = desiredKeywords ?? Math.min(10, Math.max(4, Math.round(body.length / 80)));
      const kws = extractCandidateKeywords(body, targetKw);
      paras = applyKeywordUnderlines(paras, kws, targetKw);
    }
    if (metrics.boldParagraphCount === 0) {
      paras = selectAndBoldKeyParagraphs(paras);
    }
    body = sanitizeEditorialMarkdown(paras.join('\n\n'));
    metrics = countEditorialHighlights(body);
  }
  return {
    body,
    keywordCount: metrics.keywordCount,
    boldParagraphCount: metrics.boldParagraphCount,
  };
}

export function stripInlineMarkup(text: string): string {
  return text
    .replace(/<u\s+class=["']kw-key["']>([^<>]+)<\/u>/gi, '$1')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitLongParagraph(paragraph: string): string[] {
  const trimmed = paragraph.trim();
  if (!trimmed) return [];
  if (
    trimmed.startsWith('#') ||
    trimmed.startsWith('>') ||
    trimmed.startsWith('![') ||
    trimmed.startsWith('```') ||
    /^[-*+]\s|^\d+\.\s/.test(trimmed)
  ) {
    return [trimmed];
  }
  if (trimmed.length <= 170) return [trimmed];

  // Split along Chinese/English sentence boundaries into 2-3 sentence breathing paragraphs
  const sentences = trimmed
    .split(/(?<=[。！？!?])(?=\s*[^”’"」』\s])|(?<=[。！？!?][”’"」』])(?=\s*\S)/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (sentences.length <= 2) return [trimmed];

  const out: string[] = [];
  let buf = '';
  let sentCount = 0;
  for (const sent of sentences) {
    if (buf && (buf.length + sent.length > 155 || sentCount >= 3)) {
      out.push(buf.trim());
      buf = sent;
      sentCount = 1;
    } else {
      buf = buf ? `${buf}${/^[A-Za-z0-9]/.test(sent) ? ' ' : ''}${sent}` : sent;
      sentCount += 1;
    }
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

function extractTitleAndBody(cleanedRaw: string): {
  title: string;
  paragraphs: string[];
  hadExplicitTitle: boolean;
} {
  const rawLines = cleanedRaw
    .split('\n')
    .map((l) => l.trim())
    .filter((l, idx, arr) => l.length > 0 || (idx > 0 && idx < arr.length - 1));

  // Group into raw blocks separated by blank lines
  const blocks: string[] = [];
  let current: string[] = [];
  for (const line of rawLines) {
    if (line === '') {
      if (current.length > 0) {
        blocks.push(current.join('\n'));
        current = [];
      }
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) blocks.push(current.join('\n'));

  // Detect explicit first-line title
  if (blocks.length >= 1) {
    const firstBlockLines = blocks[0].split('\n').map((l) => l.trim()).filter(Boolean);
    const firstLine = firstBlockLines[0] || '';
    const isMdHeading = /^#\s+/.test(firstLine);
    const strippedFirst = firstLine.replace(/^#+\s*/, '').trim();
    const looksLikeStandaloneTitle =
      strippedFirst.length >= 3 &&
      strippedFirst.length <= 42 &&
      !/[。！？.!?]$/.test(strippedFirst) &&
      !strippedFirst.startsWith('http') &&
      !strippedFirst.startsWith('![') &&
      (isMdHeading || blocks.length >= 2 || firstBlockLines.length >= 2);

    if (looksLikeStandaloneTitle) {
      const remainingBlocks: string[] = [];
      if (firstBlockLines.length > 1) {
        remainingBlocks.push(firstBlockLines.slice(1).join('\n'));
      }
      remainingBlocks.push(...blocks.slice(1));
      const paragraphs = remainingBlocks.flatMap((b) => {
        // Split single-newline separated lines that look like distinct thoughts
        const sublines = b.split('\n').map((x) => x.trim()).filter(Boolean);
        return sublines.flatMap(splitLongParagraph);
      });
      if (paragraphs.length > 0) {
        return { title: strippedFirst, paragraphs, hadExplicitTitle: true };
      }
    }
  }

  const allParagraphs = blocks.flatMap((b) => {
    const sublines = b.split('\n').map((x) => x.trim()).filter(Boolean);
    return sublines.flatMap(splitLongParagraph);
  });

  // Distill a concise, faithful title from the opening sentence
  const opening = stripInlineMarkup(allParagraphs[0] || cleanedRaw);
  const firstClause = opening
    .split(/[。！？!?；;\n]/)
    .map((s) => s.trim())
    .find((s) => s.length >= 4) || opening;

  let derivedTitle = firstClause.replace(/^["'“「『（(]+|["'”」』）)：:，,]+$/g, '').trim();
  if (derivedTitle.length > 28) {
    const commaCut = derivedTitle.split(/[，,：:——]/)[0]?.trim() || derivedTitle;
    derivedTitle = commaCut.length >= 6 && commaCut.length <= 28 ? commaCut : `${derivedTitle.slice(0, 26)}…`;
  }
  if (!derivedTitle) derivedTitle = '随想笔记';

  return {
    title: derivedTitle,
    paragraphs: allParagraphs.length > 0 ? allParagraphs : [cleanedRaw],
    hadExplicitTitle: false,
  };
}

function extractCandidateKeywords(text: string, maxCount = 8): string[] {
  const plain = stripInlineMarkup(text);
  const candidates = new Map<string, number>();

  const addCandidate = (term: string, weight: number) => {
    const clean = term.trim().replace(/^[「『“"（(【\[]+|[」』”"）)】\]，。；：、]+$/g, '').trim();
    if (clean.length < 2 || clean.length > 14) return;
    if (/^\d+$/.test(clean)) return;
    if (STOP_WORDS_ZH.has(clean) || STOP_WORDS_EN.has(clean.toLowerCase())) return;
    // Skip terms that look like full clauses with punctuation
    if (/[，。！？；：,.!?;:\n]/.test(clean)) return;
    candidates.set(clean, (candidates.get(clean) || 0) + weight);
  };

  // 1. Quoted terms («...», 「...」, “...”, 《...》) are high-signal author keywords
  const quotedRe = /[「『“《]([^「」『』“”《》\n，。！？；：]{2,12})[」』”》]/g;
  let m: RegExpExecArray | null;
  while ((m = quotedRe.exec(plain)) !== null) {
    addCandidate(m[1], 6);
  }

  // 2. Domain/intellectual terminology & technical English terms
  const latinRe = /\b([A-Z][A-Za-z0-9-]{2,15}|[a-z]{4,14})\b/g;
  while ((m = latinRe.exec(plain)) !== null) {
    const word = m[1];
    if (!STOP_WORDS_EN.has(word.toLowerCase())) {
      addCandidate(word, /^[A-Z]/.test(word) ? 4 : 2.5);
    }
  }

  // 3. Domain-specific Chinese conceptual bigrams/trigrams/quadrigrams
  const conceptRe =
    /(?:认知偏差|行为机制|主观体验|第一人称|心身问题|现象学|自我意识|注意力|反馈循环|信息密度|长期主义|复利效应|商业模式|金融制度|制度能力|地缘政治|软件架构|分布式|大语言模型|开源生态|算力|算法|编译器|基础物理|热力学|量子力学|演化论|可证伪性|场面调度|长镜头|蒙太奇|作者电影|音乐理论|声音艺术|极简主义|瑞士网格|平面设计|排版美学|思想谱系|一手档案|工业革命|护城河|底层逻辑|方法论|信息熵|正反馈|负反馈|边际成本|路径依赖|沉没成本|稀缺性|秩序感|不确定性|复杂系统|涌现|本体论|认识论|工具理性|价值理性|深度阅读|独立思考|结构性|非对称|临界点|信任成本|协同效应|公共空间|叙事结构|时间穿透力)/g;
  while ((m = conceptRe.exec(plain)) !== null) {
    addCandidate(m[0], 5.5);
  }

  // 4. General Chinese noun/concept chunks (2-4 chars) from frequency & position
  const zhChunks = plain.match(/[\u4e00-\u9fff]{2,10}/g) || [];
  const ngramCounts = new Map<string, number>();
  for (const chunk of zhChunks) {
    // Prefer whole 2-4 char chunks first
    if (chunk.length >= 2 && chunk.length <= 4 && !STOP_WORDS_ZH.has(chunk)) {
      ngramCounts.set(chunk, (ngramCounts.get(chunk) || 0) + 2);
    }
    for (const len of [4, 3, 2]) {
      if (chunk.length <= len) continue;
      for (let i = 0; i <= chunk.length - len; i += 1) {
        const sub = chunk.slice(i, i + len);
        if (STOP_WORDS_ZH.has(sub)) continue;
        // Skip leading/trailing weak function chars
        if (/^[的了在是和与对把被让给向从到就也都又很更最这那其之所]|[的了呢吧吗啊呀着过]$/.test(sub)) {
          continue;
        }
        ngramCounts.set(sub, (ngramCounts.get(sub) || 0) + 1);
      }
    }
  }

  for (const [term, freq] of ngramCounts.entries()) {
    if (freq >= 2 || (term.length >= 3 && term.length <= 4 && candidates.size < 12)) {
      addCandidate(term, freq * (term.length >= 3 ? 1.4 : 1.0));
    }
  }

  // Sort by score descending and avoid overlapping/substring duplicates
  const ranked = Array.from(candidates.entries()).sort((a, b) => b[1] - a[1]);
  const selected: string[] = [];
  for (const [term] of ranked) {
    if (selected.length >= maxCount) break;
    const overlaps = selected.some((s) => s.includes(term) || term.includes(s));
    if (!overlaps) selected.push(term);
  }

  // Guarantee at least a few concise keywords even for short thoughts
  if (selected.length < 4) {
    for (const chunk of zhChunks) {
      if (selected.length >= Math.min(4, maxCount)) break;
      const cand = chunk
        .replace(/^[的了在是和与对把被让给向从到就也都又很更最这那]+/, '')
        .replace(/[的了呢吧吗啊呀着过]+$/, '')
        .slice(0, 4);
      if (
        cand.length >= 2 &&
        !STOP_WORDS_ZH.has(cand) &&
        !selected.some((s) => s.includes(cand) || cand.includes(s))
      ) {
        selected.push(cand);
      }
    }
  }

  return selected.slice(0, maxCount);
}

function applyKeywordUnderlines(
  paragraphs: string[],
  keywords: string[],
  targetMax: number
): string[] {
  const remaining = [...keywords];
  let applied = 0;

  return paragraphs.map((p) => {
    const trimmed = p.trim();
    // Skip headings, blockquotes, images, code fences, list items
    if (
      !trimmed ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('>') ||
      trimmed.startsWith('![') ||
      trimmed.startsWith('```')
    ) {
      return p;
    }

    let next = p;
    let inParaCount = 0;

    for (let i = 0; i < remaining.length && applied < targetMax && inParaCount < 3; ) {
      const kw = remaining[i];
      if (next.includes(`<u class="kw-key">${kw}</u>`)) {
        remaining.splice(i, 1);
        continue;
      }
      // Protect existing <u class="kw-key">...</u>, markdown links, images, and inline code
      const shielded: string[] = [];
      const masked = next.replace(
        /<u\s+class=["']kw-key["']>[^<>]*<\/u>|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\)|`[^`]+`/gi,
        (m) => {
          const idx = shielded.length;
          shielded.push(m);
          return `\uE020S${idx}\uE021`;
        }
      );

      const escapedKw = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const isAscii = /^[A-Za-z0-9-]+$/.test(kw);
      const re = isAscii ? new RegExp(`\\b(${escapedKw})\\b`) : new RegExp(`(${escapedKw})`);
      if (re.test(masked)) {
        const replaced = masked.replace(re, '<u class="kw-key">$1</u>');
        next = replaced.replace(/\uE020S(\d+)\uE021/g, (_m, idxStr: string) => shielded[Number(idxStr)] || '');
        remaining.splice(i, 1);
        applied += 1;
        inParaCount += 1;
      } else {
        i += 1;
      }
    }
    return next;
  });
}

function selectAndBoldKeyParagraphs(paragraphs: string[]): string[] {
  const eligible: Array<{ idx: number; score: number }> = [];

  paragraphs.forEach((p, idx) => {
    const trimmed = p.trim();
    if (
      !trimmed ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('>') ||
      trimmed.startsWith('![') ||
      trimmed.startsWith('```') ||
      /^[-*+]\s|^\d+\.\s/.test(trimmed)
    ) {
      return;
    }
    if (trimmed.startsWith('**') && trimmed.endsWith('**')) return;

    const plainLen = stripInlineMarkup(trimmed).length;
    if (plainLen < 12) return;

    let score = 0;
    for (const re of KEY_PARAGRAPH_SIGNALS) {
      if (re.test(trimmed)) score += 3;
    }
    if (plainLen >= 22 && plainLen <= 140) score += 2;
    if (idx === paragraphs.length - 1) score += 1.8; // Closing insight
    if (idx > 0 && idx < paragraphs.length - 1) score += 0.6;
    if (trimmed.includes('<u class="kw-key">')) score += 1.2;

    eligible.push({ idx, score });
  });

  if (eligible.length === 0) return paragraphs;

  // Target 1 key bold paragraph for short pieces (<=3 prose paras), 2 for 4-7, up to 3 for >=8
  const targetBold =
    eligible.length <= 3 ? 1 : eligible.length <= 7 ? 2 : 3;

  const chosenIndices = new Set<number>();
  const ranked = [...eligible].sort((a, b) => b.score - a.score || b.idx - a.idx);
  for (const item of ranked) {
    if (chosenIndices.size >= targetBold) break;
    // Prefer non-adjacent bold paragraphs when there are enough paragraphs
    if (eligible.length >= 4 && (chosenIndices.has(item.idx - 1) || chosenIndices.has(item.idx + 1))) {
      continue;
    }
    chosenIndices.add(item.idx);
  }
  if (chosenIndices.size === 0) {
    chosenIndices.add(ranked[0].idx);
  }

  return paragraphs.map((p, idx) => {
    if (!chosenIndices.has(idx)) return p;
    // Strip any stray ** inside the paragraph so outer **...** forms one clean <strong>
    const cleanedInner = p.trim().replace(/\*\*/g, '');
    return `**${cleanedInner}**`;
  });
}

function buildSummary(paragraphs: string[], title: string): string {
  const proseTexts = paragraphs
    .filter((p) => {
      const t = p.trim();
      return t && !t.startsWith('#') && !t.startsWith('![') && !t.startsWith('```');
    })
    .map(stripInlineMarkup)
    .filter((s) => s.length >= 6);

  const combined = proseTexts.join(' ').trim() || title;
  if (combined.length <= 120) return combined;
  const sentences = combined.split(/(?<=[。！？!?])/).map((s) => s.trim()).filter(Boolean);
  let out = '';
  for (const s of sentences) {
    if (out.length + s.length > 130) break;
    out += s;
    if (out.length >= 48) break;
  }
  if (!out) out = `${combined.slice(0, 118).trim()}…`;
  return out;
}

function ensureImagesInBody(body: string, images: EditorialImageAttachment[] | undefined): string {
  if (!images || images.length === 0) return body;
  const missing: string[] = [];
  for (const img of images) {
    if (!img.url || body.includes(img.url)) continue;
    const alt = (img.alt || img.caption || '随想配图').replace(/[\[\]\r\n]/g, '').trim() || '随想配图';
    missing.push(`![${alt}](${img.url})`);
  }
  if (missing.length === 0) return body;
  return `${body}\n\n${missing.join('\n\n')}`;
}

/**
 * Deterministic fallback editorial formatter — 100% available offline or without LLM_API_KEY.
 */
export function arrangeThoughtDeterministic(input: EditorialInput): EditorialResult {
  const nowMs = input.nowMs ?? Date.now();
  const date = getBeijingDateString(nowMs);
  const cleanedRaw = sanitizeEditorialInput(input.rawText);
  const effectiveRaw = cleanedRaw || (input.images?.[0]?.caption ? sanitizeEditorialInput(input.images[0].caption) : '记录一张现场画面与片刻思考。');

  const { title: rawTitle, paragraphs: rawParagraphs } = extractTitleAndBody(effectiveRaw);
  const title = formatBilingualTypography(rawTitle);

  // Format each paragraph with bilingual typography
  let paragraphs = rawParagraphs.map((p) => formatBilingualTypography(p.trim())).filter(Boolean);

  // If the piece is multi-part (>= 5 prose paragraphs) and has no ## subheadings yet, insert crisp section breaks
  const hasHeading = paragraphs.some((p) => /^#{2,3}\s+/.test(p));
  if (!hasHeading && paragraphs.length >= 5) {
    const mid = Math.ceil(paragraphs.length / 2);
    paragraphs = [
      ...paragraphs.slice(0, mid),
      '## 延伸思考',
      ...paragraphs.slice(mid),
    ];
  }

  // Determine 9-domain classification
  const fullPlain = `${title}\n${paragraphs.join('\n')}`;
  const { domainId, category } = classifyThoughtDomain(fullPlain);

  // Extract 4–10 concise keywords and apply <u class="kw-key">...</u>
  const desiredKeywords = Math.min(10, Math.max(4, Math.round(fullPlain.length / 65)));
  const keywords = extractCandidateKeywords(paragraphs.join('\n'), desiredKeywords);
  paragraphs = applyKeywordUnderlines(paragraphs, keywords, desiredKeywords);

  // Bold 1–3 core insight paragraphs
  paragraphs = selectAndBoldKeyParagraphs(paragraphs);

  // Append images cleanly if not already embedded
  let body = paragraphs.join('\n\n');
  body = ensureImagesInBody(body, input.images);
  body = sanitizeEditorialMarkdown(body);

  const summary = formatBilingualTypography(buildSummary(paragraphs, title));
  const tags = Array.from(
    new Set([category, ...keywords.slice(0, 4).map((k) => k.slice(0, 14))])
  ).slice(0, 5);
  const slug = buildArticleSlug(date, title, keywords.find((k) => /^[A-Za-z0-9-]+$/.test(k)), nowMs);
  const metrics = countEditorialHighlights(body);

  return {
    title,
    slug,
    date,
    domainId,
    category,
    tags,
    summary,
    body,
    draft: Boolean(input.draft),
    keywordCount: metrics.keywordCount,
    boldParagraphCount: metrics.boldParagraphCount,
    engine: 'deterministic',
  };
}

function buildGeminiEditorialPrompt(cleanedRaw: string, images: EditorialImageAttachment[] | undefined): string {
  const imageHint =
    images && images.length > 0
      ? `\n附带图片（必须在合适段落间原样保留 Markdown 图片语法）：\n${images
          .map((img, i) => `- ![${img.alt || img.caption || `配图 ${i + 1}`}](${img.url})`)
          .join('\n')}\n`
      : '';

  return [
    '你是 kraftwerk.site（智站-Be wise up）的私人文字编辑。请将主人的原始思绪整理为适合个人专栏出版的 Markdown 文章，输出严格 JSON。',
    '',
    '【铁律：忠实原意，杜绝 AI 模板腔】',
    '1. 忠实保留主人的原意、语气、判断与个人表达习惯；可以顺畅断句、分自然段、补中英混排空格与标点规范，但绝不凭空编造论据，绝不使用“总而言之/在这个信息爆炸的时代/综上所述/不言而喻/值得深思的是”等 AI 套话。',
    '2. 标题：若第一行本身就是独立标题则直接沿用，否则凝练一个简短克制的中文标题（<= 28 字）。',
    '3. 9 大板块归属（domain 字段必须严格从以下 9 个英文 ID 中选 1 个）：',
    '   - art-music（艺术音乐）',
    '   - film（电影）',
    '   - finance（金融）',
    '   - tech（科技：AI 工程、软件架构、产品生态、计算基础设施）',
    '   - science（科学：基础物理、生命科学、数学、科研方法论、科学史）',
    '   - psychology（心理学：讲「机制」——认知偏差、行为机制、实验心理、记忆决策与神经行为学）',
    '   - consciousness（意识：讲「是什么」——主观体验、感质 Qualia、心身问题、意识本体论与现象学）',
    '   - politics（政治）',
    '   - history（历史）',
    '4. 格式与字体编排（body 字段，纯 Markdown + 语义化 <u class="kw-key">）：',
    '   - 拆分为呼吸感良好的自然段；篇幅较长时可酌情加入简洁的 `##` 小节标题与 `>` 引语块；中英文/数字之间自动留单个空格。',
    '   - 关键字加下划线：提炼 4–10 个核心概念、专有术语或论点关键词（每词 2–12 字，绝不整句乱划），用 `<u class="kw-key">关键字</u>` 标注。',
    '   - 重要段落加粗：挑出全篇最核心的 1–3 个中心论点/洞察段落，将该整段用 `**重要段落正文**` 包裹为独立加粗段落（段内不要再嵌套多余的 `**`）。',
    '   - 严禁输出 `<script>`、`<iframe>` 或除 `<u class="kw-key">...</u>` 之外的任何原始 HTML 标签。',
    imageHint,
    '返回严格 JSON 对象（不要包裹 markdown 代码块）：',
    '{',
    '  "title": "文章标题",',
    '  "slugHint": "2-4 english lowercase words separated by hyphens",',
    '  "domain": "tech",',
    '  "tags": ["标签1", "标签2", "标签3"],',
    '  "summary": "60-120字忠实摘要，不含HTML或Markdown符号",',
    '  "body": "编排好的完整 Markdown 正文（不含一级标题和 frontmatter）"',
    '}',
    '',
    '【主人原始思绪】',
    cleanedRaw,
  ].join('\n');
}

export function parseJsonObjectFromLlm(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Dual-engine editorial arranger: Gemini 2.5 Flash primary, deterministic fallback.
 */
export async function arrangeThoughtToArticle(input: EditorialInput): Promise<EditorialResult> {
  const apiKey = input.llmApiKey?.trim();
  if (!apiKey) {
    return arrangeThoughtDeterministic(input);
  }

  const nowMs = input.nowMs ?? Date.now();
  const date = getBeijingDateString(nowMs);
  const cleanedRaw = sanitizeEditorialInput(input.rawText);
  const effectiveRaw =
    cleanedRaw ||
    (input.images?.[0]?.caption
      ? sanitizeEditorialInput(input.images[0].caption)
      : '记录一张现场画面与片刻思考。');

  const model = input.llmModel?.trim() || 'gemini-2.5-flash';
  const fetchImpl = input.fetchImpl ?? fetch;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18_000);

  const generationConfig: Record<string, unknown> = {
    temperature: 0.25,
    responseMimeType: 'application/json',
  };
  if (/2\.5-flash/i.test(model)) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ parts: [{ text: buildGeminiEditorialPrompt(effectiveRaw, input.images) }] }],
        generationConfig,
      }),
    });

    if (!res.ok) {
      return arrangeThoughtDeterministic(input);
    }

    const data = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      }>;
    };
    const parts = data.candidates?.[0]?.content?.parts || [];
    const nonThought = parts
      .filter((p) => !p.thought && typeof p.text === 'string')
      .map((p) => p.text || '')
      .join('');
    const rawOut = nonThought || parts[0]?.text || '';
    const parsed = parseJsonObjectFromLlm(rawOut);
    if (!parsed || typeof parsed.body !== 'string' || parsed.body.trim().length < 10) {
      return arrangeThoughtDeterministic(input);
    }

    const rawDomain = typeof parsed.domain === 'string' ? parsed.domain.trim().toLowerCase() : '';
    const fallbackDomain = classifyThoughtDomain(effectiveRaw);
    const domainId: DomainId = VALID_DOMAIN_IDS.has(rawDomain as DomainId)
      ? (rawDomain as DomainId)
      : fallbackDomain.domainId;
    const category = getDomainMeta(domainId).zh;

    const rawTitle =
      typeof parsed.title === 'string' && parsed.title.trim().length >= 2
        ? parsed.title.trim().slice(0, 64)
        : extractTitleAndBody(effectiveRaw).title;
    const title = formatBilingualTypography(sanitizeEditorialInput(rawTitle));

    let body = formatBilingualTypography(sanitizeEditorialMarkdown(parsed.body));
    body = ensureImagesInBody(body, input.images);

    // Guarantee <u class="kw-key"> and bold key paragraphs even if LLM omitted one
    const highlighted = ensureEditorialHighlights(body, 6);
    body = highlighted.body;
    const metrics = {
      keywordCount: highlighted.keywordCount,
      boldParagraphCount: highlighted.boldParagraphCount,
    };

    const rawSummary =
      typeof parsed.summary === 'string' && parsed.summary.trim().length >= 6
        ? stripInlineMarkup(sanitizeEditorialInput(parsed.summary.trim()))
        : buildSummary(body.split(/\n{2,}/), title);
    const summary = formatBilingualTypography(rawSummary).slice(0, 150);

    const rawTags = Array.isArray(parsed.tags)
      ? parsed.tags.map((t) => stripInlineMarkup(String(t || '')).trim()).filter(Boolean)
      : [];
    const tags = Array.from(new Set(rawTags.length > 0 ? rawTags : [category])).slice(0, 6);

    const slugHint = typeof parsed.slugHint === 'string' ? parsed.slugHint : undefined;
    const slug = buildArticleSlug(date, title, slugHint, nowMs);

    return {
      title,
      slug,
      date,
      domainId,
      category,
      tags,
      summary,
      body,
      draft: Boolean(input.draft),
      keywordCount: metrics.keywordCount,
      boldParagraphCount: metrics.boldParagraphCount,
      engine: 'gemini',
    };
  } catch {
    return arrangeThoughtDeterministic(input);
  } finally {
    clearTimeout(timer);
  }
}
