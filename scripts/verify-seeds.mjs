#!/usr/bin/env node
/**
 * verify-seeds.mjs
 * Live HTTP verification of candidate mainstream deep media & independent blog RSS/Atom feeds
 * across 8 domains plus Small Web discovery portals.
 * Writes verified data/seed-sources.json and data/seed-sources.opml when run with --write,
 * or verifies the existing data/seed-sources.json in check mode.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const JSON_PATH = path.join(ROOT, 'data', 'seed-sources.json');
const OPML_PATH = path.join(ROOT, 'data', 'seed-sources.opml');

const USER_AGENT =
  'Mozilla/5.0 (compatible; kraftwerk.site-curator/2.0; +https://kraftwerk.site/about)';
const TIMEOUT_MS = 14000;

export const DOMAINS = [
  { id: 'art-music', zh: '艺术音乐', en: 'Art & Music' },
  { id: 'film', zh: '电影', en: 'Film' },
  { id: 'finance', zh: '金融', en: 'Finance' },
  { id: 'emerging', zh: '新事物', en: 'Emerging & Ideas' },
  { id: 'psychology', zh: '心理学', en: 'Psychology' },
  { id: 'consciousness', zh: '意识', en: 'Consciousness' },
  { id: 'politics', zh: '政治', en: 'Politics' },
  { id: 'history', zh: '历史', en: 'History' },
];

const CANDIDATE_SOURCES = [
  // =========================================================================
  // 1. 艺术音乐 (art-music) — Mainstream Deep Media + Independent Blogs
  // =========================================================================
  {
    id: 'pitchfork-features',
    title: 'Pitchfork — Features',
    author: 'Pitchfork',
    domain: 'art-music',
    tier: 'mainstream',
    siteUrl: 'https://pitchfork.com/features/',
    feedUrl: 'https://pitchfork.com/feed/feed-features/rss',
    lang: 'en',
    description: 'Pitchfork 深度特写与音乐文化史论，聚焦电子、独立摇滚、爵士与实验声音。',
  },
  {
    id: 'pitchfork-reviews',
    title: 'Pitchfork — Album Reviews',
    author: 'Pitchfork',
    domain: 'art-music',
    tier: 'mainstream',
    siteUrl: 'https://pitchfork.com/reviews/albums/',
    feedUrl: 'https://pitchfork.com/feed/feed-album-reviews/rss',
    lang: 'en',
    description: '权威专辑乐评与再版档案细读。',
  },
  {
    id: 'npr-music',
    title: 'NPR Music',
    author: 'NPR Music',
    domain: 'art-music',
    tier: 'mainstream',
    siteUrl: 'https://www.npr.org/music/',
    feedUrl: 'https://feeds.npr.org/1039/rss.xml',
    lang: 'en',
    description: '美国公共广播电台音乐评论、民谣与当代声音档案。',
  },
  {
    id: 'the-paris-review',
    title: 'The Paris Review',
    author: 'The Paris Review',
    domain: 'art-music',
    tier: 'mainstream',
    siteUrl: 'https://www.theparisreview.org/blog/',
    feedUrl: 'https://www.theparisreview.org/blog/feed/',
    lang: 'en',
    description: '《巴黎评论》日常专栏，涵盖艺术史、文学工艺、音乐美学与深度对话。',
  },
  {
    id: 'artnews',
    title: 'ARTnews',
    author: 'ARTnews',
    domain: 'art-music',
    tier: 'mainstream',
    siteUrl: 'https://www.artnews.com/',
    feedUrl: 'https://www.artnews.com/feed/',
    lang: 'en',
    description: '创刊于 1902 年的国际艺术期刊，深度报道当代艺术、美术馆策展与艺术市场。',
  },
  {
    id: 'lithub',
    title: 'Literary Hub',
    author: 'Literary Hub',
    domain: 'art-music',
    tier: 'mainstream',
    siteUrl: 'https://lithub.com/',
    feedUrl: 'https://lithub.com/feed/',
    lang: 'en',
    description: '聚焦文学批评、出版工艺、视觉文化与艺术史随笔的深度文化刊物。',
  },
  {
    id: 'colossal',
    title: 'Colossal',
    author: 'Colossal',
    domain: 'art-music',
    tier: 'mainstream',
    siteUrl: 'https://www.thisiscolossal.com/',
    feedUrl: 'https://www.thisiscolossal.com/feed/',
    lang: 'en',
    description: '当代视觉艺术、手工工艺、摄影与空间装置的策展型艺术媒体。',
  },
  {
    id: 'stereogum',
    title: 'Stereogum',
    author: 'Stereogum',
    domain: 'art-music',
    tier: 'mainstream',
    siteUrl: 'https://www.stereogum.com/',
    feedUrl: 'https://stereogum.com/feed',
    lang: 'en',
    description: '独立摇滚、另类电子与流行音乐史专题深度乐评媒体。',
  },
  {
    id: 'rolling-stone-music',
    title: 'Rolling Stone — Music',
    author: 'Rolling Stone',
    domain: 'art-music',
    tier: 'mainstream',
    siteUrl: 'https://www.rollingstone.com/music/',
    feedUrl: 'https://www.rollingstone.com/music/feed/',
    lang: 'en',
    description: '《滚石》音乐特写、摇滚与民谣史档案及深度专访。',
  },
  {
    id: 'wallpaper-design',
    title: 'Wallpaper*',
    author: 'Wallpaper*',
    domain: 'art-music',
    tier: 'mainstream',
    siteUrl: 'https://www.wallpaper.com/',
    feedUrl: 'https://www.wallpaper.com/feeds.xml',
    lang: 'en',
    description: '建筑、工业设计、平面美学与当代视觉文化的权威国际刊物。',
  },
  {
    id: 'public-domain-review',
    title: 'The Public Domain Review',
    author: 'The Public Domain Review',
    domain: 'art-music',
    tier: 'indie',
    siteUrl: 'https://publicdomainreview.org/',
    feedUrl: 'https://publicdomainreview.org/rss.xml',
    lang: 'en',
    description: '专注公版艺术史、古籍插图、视觉文化与奇异档案的非营利独立刊物。',
  },
  {
    id: 'honest-broker',
    title: 'The Honest Broker',
    author: 'Ted Gioia',
    domain: 'art-music',
    tier: 'indie',
    siteUrl: 'https://www.honest-broker.com/',
    feedUrl: 'https://www.honest-broker.com/feed',
    lang: 'en',
    description: '音乐史学家 Ted Gioia 关于爵士、流行文化、AI 与独立艺术生态的深度评论。',
  },
  {
    id: 'ethan-hein',
    title: 'The Ethan Hein Blog',
    author: 'Ethan Hein',
    domain: 'art-music',
    tier: 'indie',
    siteUrl: 'https://www.ethanhein.com/wp/',
    feedUrl: 'https://www.ethanhein.com/wp/feed/',
    lang: 'en',
    description: '音乐理论、节奏学、采样文化与音乐教育的一手剖析。',
  },
  {
    id: 'craig-mod-essays',
    title: 'Craig Mod Essays',
    author: 'Craig Mod',
    domain: 'art-music',
    tier: 'indie',
    siteUrl: 'https://craigmod.com/',
    feedUrl: 'https://craigmod.com/essays/index.xml',
    lang: 'en',
    description: '关于书籍装帧、摄影、日本徒步纪行与慢出版工艺的独立长文。',
  },
  {
    id: 'aquarium-drunkard',
    title: 'Aquarium Drunkard',
    author: 'Aquarium Drunkard',
    domain: 'art-music',
    tier: 'indie',
    siteUrl: 'https://aquariumdrunkard.com/',
    feedUrl: 'https://aquariumdrunkard.com/feed/',
    lang: 'en',
    description: '跨越迷幻摇滚、民谣、实验电子与黑胶档案的独立音乐志。',
  },
  {
    id: 'austin-kleon',
    title: 'Austin Kleon',
    author: 'Austin Kleon',
    domain: 'art-music',
    tier: 'indie',
    siteUrl: 'https://austinkleon.com/',
    feedUrl: 'https://austinkleon.com/feed/',
    lang: 'en',
    description: '视觉艺术家与作家的创作笔记、剪贴簿美学与灵感策展。',
  },

  // =========================================================================
  // 2. 电影 (film) — Mainstream Deep Media + Independent Blogs
  // =========================================================================
  {
    id: 'film-comment',
    title: 'Film Comment',
    author: 'Film Comment',
    domain: 'film',
    tier: 'mainstream',
    siteUrl: 'https://www.filmcomment.com/',
    feedUrl: 'https://www.filmcomment.com/feed/',
    lang: 'en',
    description: '林肯中心电影学会旗舰刊物，聚焦艺术电影、国际电影节与作者电影长篇批评。',
  },
  {
    id: 'indiewire',
    title: 'IndieWire',
    author: 'IndieWire',
    domain: 'film',
    tier: 'mainstream',
    siteUrl: 'https://www.indiewire.com/',
    feedUrl: 'https://www.indiewire.com/feed/',
    lang: 'en',
    description: '独立电影、摄影技艺、国际电影节与影坛深度批评媒体。',
  },
  {
    id: 'variety-film',
    title: 'Variety — Film',
    author: 'Variety',
    domain: 'film',
    tier: 'mainstream',
    siteUrl: 'https://variety.com/v/film/',
    feedUrl: 'https://variety.com/v/film/feed/',
    lang: 'en',
    description: '《综艺》电影版，涵盖国际电影节首映影评、电影工业格局与导演专访。',
  },
  {
    id: 'hollywood-reporter-movies',
    title: 'The Hollywood Reporter — Movies',
    author: 'The Hollywood Reporter',
    domain: 'film',
    tier: 'mainstream',
    siteUrl: 'https://www.hollywoodreporter.com/c/movies/',
    feedUrl: 'https://www.hollywoodreporter.com/c/movies/feed/',
    lang: 'en',
    description: '《好莱坞报道者》电影评论、片场工艺与世界影坛深度报道。',
  },
  {
    id: 'the-playlist',
    title: 'The Playlist',
    author: 'The Playlist',
    domain: 'film',
    tier: 'mainstream',
    siteUrl: 'https://theplaylist.net/',
    feedUrl: 'https://theplaylist.net/feed/',
    lang: 'en',
    description: '聚焦作者电影、戛纳/威尼斯/多伦多电影节深度影评与导演专访。',
  },
  {
    id: 'film-inquiry',
    title: 'Film Inquiry',
    author: 'Film Inquiry',
    domain: 'film',
    tier: 'mainstream',
    siteUrl: 'https://www.filminquiry.com/',
    feedUrl: 'https://www.filminquiry.com/feed/',
    lang: 'en',
    description: '致力于世界电影史、女性导演专题与形式分析的深度影评刊物。',
  },
  {
    id: 'bright-wall-dark-room',
    title: 'Bright Wall/Dark Room',
    author: 'Bright Wall/Dark Room',
    domain: 'film',
    tier: 'indie',
    siteUrl: 'https://www.brightwalldarkroom.com/',
    feedUrl: 'https://www.brightwalldarkroom.com/feed/',
    lang: 'en',
    description: '月度文学性电影长文杂志，专注影像与人类情感结构的细读。',
  },
  {
    id: 'david-bordwell',
    title: 'Observations on Film Art',
    author: 'David Bordwell & Kristin Thompson',
    domain: 'film',
    tier: 'indie',
    siteUrl: 'https://www.davidbordwell.net/blog/',
    feedUrl: 'https://www.davidbordwell.net/blog/feed/',
    lang: 'en',
    description: '电影叙事学、场面调度、剪辑文法与影史研究的权威独立博客。',
  },
  {
    id: 'jonathan-rosenbaum',
    title: 'Jonathan Rosenbaum',
    author: 'Jonathan Rosenbaum',
    domain: 'film',
    tier: 'indie',
    siteUrl: 'https://jonathanrosenbaum.net/',
    feedUrl: 'https://jonathanrosenbaum.net/feed/',
    lang: 'en',
    description: '资深独立影评人关于世界电影、作者论与电影史再评估的完整档案。',
  },
  {
    id: 'bright-lights-film',
    title: 'Bright Lights Film Journal',
    author: 'Bright Lights Film Journal',
    domain: 'film',
    tier: 'indie',
    siteUrl: 'https://brightlightsfilm.com/',
    feedUrl: 'https://brightlightsfilm.com/feed/',
    lang: 'en',
    description: '创刊于 1974 年的独立电影评论期刊，兼顾类型片细读与文化批评。',
  },
  {
    id: 'letterboxd-journal',
    title: 'Letterboxd Journal',
    author: 'Letterboxd Editorial',
    domain: 'film',
    tier: 'indie',
    siteUrl: 'https://letterboxd.com/journal/',
    feedUrl: 'https://letterboxd.com/journal/rss/',
    lang: 'en',
    description: '独立影评人访谈、修复片目与全球影迷文化的策展专栏。',
  },
  {
    id: 'cinephilia-beyond',
    title: 'Cinephilia & Beyond',
    author: 'Sven Mikulec',
    domain: 'film',
    tier: 'indie',
    siteUrl: 'https://cinephiliabeyond.org/',
    feedUrl: 'https://cinephiliabeyond.org/feed/',
    lang: 'en',
    description: '以剧本、分镜、摄影机运动与幕后访谈为核心的影迷独立文献库。',
  },
  {
    id: 'crooked-marquee',
    title: 'Crooked Marquee',
    author: 'Crooked Marquee Critics',
    domain: 'film',
    tier: 'indie',
    siteUrl: 'https://crookedmarquee.com/',
    feedUrl: 'https://crookedmarquee.com/feed/',
    lang: 'en',
    description: '由多位独立影评人合办的院线与流媒体深度电影批评站点。',
  },
  {
    id: 'classic-film-hub',
    title: 'Classic Film & TV Cafe',
    author: 'Rick Brooks',
    domain: 'film',
    tier: 'indie',
    siteUrl: 'https://www.classicfilmtvcafe.com/',
    feedUrl: 'https://www.classicfilmtvcafe.com/feeds/posts/default',
    lang: 'en',
    description: '聚焦黄金时代好莱坞、黑色电影与经典胶片史料的独立影评博客。',
  },

  // =========================================================================
  // 3. 金融 (finance) — Mainstream Deep Media + Independent Blogs
  // =========================================================================
  {
    id: 'wsj-markets',
    title: 'The Wall Street Journal — Markets',
    author: 'The Wall Street Journal',
    domain: 'finance',
    tier: 'mainstream',
    siteUrl: 'https://www.wsj.com/finance',
    feedUrl: 'https://feeds.content.dowjones.io/public/rss/RSSMarketsMain',
    lang: 'en',
    description: '《华尔街日报》资本市场版，覆盖债市、央行政策与跨境金融结构。',
  },
  {
    id: 'nyfed-liberty-street',
    title: 'Liberty Street Economics (NY Fed)',
    author: 'Federal Reserve Bank of New York',
    domain: 'finance',
    tier: 'mainstream',
    siteUrl: 'https://libertystreeteconomics.newyorkfed.org/',
    feedUrl: 'https://libertystreeteconomics.newyorkfed.org/feed/',
    lang: 'en',
    description: '纽约联储研究经济学家发布的货币政策、银行体系与市场微结构实证报告。',
  },
  {
    id: 'federal-reserve',
    title: 'Federal Reserve — FEDS Notes',
    author: 'Board of Governors of the Federal Reserve',
    domain: 'finance',
    tier: 'mainstream',
    siteUrl: 'https://www.federalreserve.gov/econres/notes/feds-notes/default.htm',
    feedUrl: 'https://www.federalreserve.gov/feeds/feds_notes.xml',
    lang: 'en',
    description: '美联储理事会经济学家关于金融稳定、国债流动性与货币传导的一手研究笔记。',
  },
  {
    id: 'stlouisfed',
    title: 'On the Economy (St. Louis Fed)',
    author: 'Federal Reserve Bank of St. Louis',
    domain: 'finance',
    tier: 'mainstream',
    siteUrl: 'https://www.stlouisfed.org/on-the-economy',
    feedUrl: 'https://www.stlouisfed.org/rss/page%20resources/publications/blog-entries',
    lang: 'en',
    description: '圣路易斯联储基于 FRED 数据体系撰写的宏观经济与金融结构实证短评。',
  },
  {
    id: 'voxeu',
    title: 'CEPR VoxEU',
    author: 'Centre for Economic Policy Research',
    domain: 'finance',
    tier: 'mainstream',
    siteUrl: 'https://cepr.org/voxeu',
    feedUrl: 'https://cepr.org/rss/vox-content',
    lang: 'en',
    description: '欧洲经济政策研究中心旗舰研究专栏，汇聚全球顶级经济学家实证论文精华。',
  },
  {
    id: 'pro-market',
    title: 'ProMarket (Chicago Booth)',
    author: 'Stigler Center, University of Chicago',
    domain: 'finance',
    tier: 'mainstream',
    siteUrl: 'https://www.promarket.org/',
    feedUrl: 'https://www.promarket.org/feed/',
    lang: 'en',
    description: '芝加哥大学布斯商学院斯蒂格勒中心刊物，专注反垄断、金融监管与政治经济学。',
  },
  {
    id: 'naked-capitalism',
    title: 'Naked Capitalism',
    author: 'Yves Smith',
    domain: 'finance',
    tier: 'mainstream',
    siteUrl: 'https://www.nakedcapitalism.com/',
    feedUrl: 'https://www.nakedcapitalism.com/feed',
    lang: 'en',
    description: '长期独立审视华尔街监管、影子银行、私募股权与宏观金融风险的深度财经媒体。',
  },
  {
    id: 'cnbc-finance',
    title: 'CNBC — Finance',
    author: 'CNBC',
    domain: 'finance',
    tier: 'mainstream',
    siteUrl: 'https://www.cnbc.com/finance/',
    feedUrl: 'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664',
    lang: 'en',
    description: 'CNBC 金融频道，追踪华尔街机构动态、银行财报与资本市场结构变化。',
  },
  {
    id: 'bits-about-money',
    title: 'Bits about Money',
    author: 'Patrick McKenzie',
    domain: 'finance',
    tier: 'indie',
    siteUrl: 'https://www.bitsaboutmoney.com/',
    feedUrl: 'https://www.bitsaboutmoney.com/archive/rss/',
    lang: 'en',
    description: '深入支付清算、银行基础设施、合规与金融工程底层机制的一手长文。',
  },
  {
    id: 'net-interest',
    title: 'Net Interest',
    author: 'Marc Rubinstein',
    domain: 'finance',
    tier: 'indie',
    siteUrl: 'https://www.netinterest.co/',
    feedUrl: 'https://www.netinterest.co/feed',
    lang: 'en',
    description: '前资深金融行业分析师撰写关于银行、保险、市场结构与金融史的深度周报。',
  },
  {
    id: 'the-diff',
    title: 'The Diff',
    author: 'Byrne Hobart',
    domain: 'finance',
    tier: 'indie',
    siteUrl: 'https://www.thediff.co/',
    feedUrl: 'https://www.thediff.co/feed',
    lang: 'en',
    description: '连接科技、资本市场与宏观拐点的独立金融研究通讯。',
  },
  {
    id: 'marginal-revolution',
    title: 'Marginal Revolution',
    author: 'Tyler Cowen & Alex Tabarrok',
    domain: 'finance',
    tier: 'indie',
    siteUrl: 'https://marginalrevolution.com/',
    feedUrl: 'https://marginalrevolution.com/feed',
    lang: 'en',
    description: '经济学、金融市场、制度激励与冷门文献的每日高密度笔记。',
  },
  {
    id: 'of-dollars-and-data',
    title: 'Of Dollars And Data',
    author: 'Nick Maggiulli',
    domain: 'finance',
    tier: 'indie',
    siteUrl: 'https://ofdollarsanddata.com/',
    feedUrl: 'https://ofdollarsanddata.com/feed/',
    lang: 'en',
    description: '用实证历史数据与定量图表分析个人财富积累与资产配置规律。',
  },
  {
    id: 'wealth-of-common-sense',
    title: 'A Wealth of Common Sense',
    author: 'Ben Carlson',
    domain: 'finance',
    tier: 'indie',
    siteUrl: 'https://awealthofcommonsense.com/',
    feedUrl: 'https://awealthofcommonsense.com/feed/',
    lang: 'en',
    description: '以历史数据拆解投资心理、资产配置与市场周期的个人博客。',
  },
  {
    id: 'wolf-street',
    title: 'Wolf Street',
    author: 'Wolf Richter',
    domain: 'finance',
    tier: 'indie',
    siteUrl: 'https://wolfstreet.com/',
    feedUrl: 'https://wolfstreet.com/feed/',
    lang: 'en',
    description: '以一手信贷、房地产与美联储资产负债表数据见长的独立金融评论站。',
  },
  {
    id: 'matt-stoller',
    title: 'BIG by Matt Stoller',
    author: 'Matt Stoller',
    domain: 'finance',
    tier: 'indie',
    siteUrl: 'https://www.thebignewsletter.com/',
    feedUrl: 'https://www.thebignewsletter.com/feed',
    lang: 'en',
    description: '深入企业并购、金融垄断史、定价权与产业资本结构的独立调查通讯。',
  },

  // =========================================================================
  // 4. 新事物 (emerging) — Mainstream Deep Media + Independent Blogs
  // =========================================================================
  {
    id: 'quanta-magazine',
    title: 'Quanta Magazine',
    author: 'Quanta Magazine',
    domain: 'emerging',
    tier: 'mainstream',
    siteUrl: 'https://www.quantamagazine.org/',
    feedUrl: 'https://www.quantamagazine.org/feed/',
    lang: 'en',
    description: '西蒙斯基金会支持的顶尖科学刊物，深度报道数学、理论物理、计算机与生命科学前沿。',
  },
  {
    id: 'works-in-progress',
    title: 'Works in Progress',
    author: 'Works in Progress',
    domain: 'emerging',
    tier: 'mainstream',
    siteUrl: 'https://www.worksinprogress.news/',
    feedUrl: 'https://www.worksinprogress.news/feed',
    lang: 'en',
    description: '聚焦科学发现、工程基础设施与文明进步史的长篇图文刊物。',
  },
  {
    id: 'mit-tech-review',
    title: 'MIT Technology Review',
    author: 'MIT Technology Review',
    domain: 'emerging',
    tier: 'mainstream',
    siteUrl: 'https://www.technologyreview.com/',
    feedUrl: 'https://www.technologyreview.com/feed/',
    lang: 'en',
    description: '麻省理工科技评论，深度追踪人工智能、生物工程、气候科技与芯片产业前沿。',
  },
  {
    id: 'ars-technica',
    title: 'Ars Technica',
    author: 'Ars Technica',
    domain: 'emerging',
    tier: 'mainstream',
    siteUrl: 'https://arstechnica.com/',
    feedUrl: 'https://feeds.arstechnica.com/arstechnica/index',
    lang: 'en',
    description: '以硬核技术细节、芯片架构、航天工程与科学实证著称的老牌科技媒体。',
  },
  {
    id: 'asimov-press',
    title: 'Asimov Press',
    author: 'Asimov Press',
    domain: 'emerging',
    tier: 'mainstream',
    siteUrl: 'https://www.asimov.press/',
    feedUrl: 'https://www.asimov.press/feed',
    lang: 'en',
    description: '聚焦合成生物学、生物技术与科学基础设施的高密度深度刊物。',
  },
  {
    id: 'asterisk-magazine',
    title: 'Asterisk Magazine',
    author: 'Asterisk Magazine',
    domain: 'emerging',
    tier: 'mainstream',
    siteUrl: 'https://asteriskmag.com/',
    feedUrl: 'https://asteriskmag.com/feed',
    lang: 'en',
    description: '探讨人工智能治理、前沿科学与全球制度演进的季刊式深度杂志。',
  },
  {
    id: 'ieee-spectrum',
    title: 'IEEE Spectrum',
    author: 'IEEE Spectrum',
    domain: 'emerging',
    tier: 'mainstream',
    siteUrl: 'https://spectrum.ieee.org/',
    feedUrl: 'https://spectrum.ieee.org/feeds/feed.rss',
    lang: 'en',
    description: 'IEEE 旗舰工程期刊，覆盖机器人、半导体、能源电网与计算前沿。',
  },
  {
    id: 'the-new-atlantis',
    title: 'The New Atlantis',
    author: 'The New Atlantis',
    domain: 'emerging',
    tier: 'mainstream',
    siteUrl: 'https://www.thenewatlantis.com/',
    feedUrl: 'https://www.thenewatlantis.com/feed',
    lang: 'en',
    description: '技术哲学、科学政治学与数字社会伦理的深度思想季刊。',
  },
  {
    id: 'wired',
    title: 'WIRED',
    author: 'WIRED',
    domain: 'emerging',
    tier: 'mainstream',
    siteUrl: 'https://www.wired.com/',
    feedUrl: 'https://www.wired.com/feed/rss',
    lang: 'en',
    description: '《连线》杂志，聚焦硅谷新范式、网络安全、科学突破与技术文化变迁。',
  },
  {
    id: 'simon-willison',
    title: "Simon Willison's Weblog",
    author: 'Simon Willison',
    domain: 'emerging',
    tier: 'indie',
    siteUrl: 'https://simonwillison.net/',
    feedUrl: 'https://simonwillison.net/atom/everything/',
    lang: 'en',
    description: 'LLM 工程实践、开源工具、数据新闻与软件新范式的一线实证记录。',
  },
  {
    id: 'construction-physics',
    title: 'Construction Physics',
    author: 'Brian Potter',
    domain: 'emerging',
    tier: 'indie',
    siteUrl: 'https://www.construction-physics.com/',
    feedUrl: 'https://www.construction-physics.com/feed',
    lang: 'en',
    description: '从芯片制造、太阳能到建筑工业化的技术史与物理约束深潜。',
  },
  {
    id: 'henrik-karlsson',
    title: 'Escaping Flatland',
    author: 'Henrik Karlsson',
    domain: 'emerging',
    tier: 'indie',
    siteUrl: 'https://www.henrikkarlsson.xyz/',
    feedUrl: 'https://www.henrikkarlsson.xyz/feed',
    lang: 'en',
    description: '关于系统思考、人际网络、写作方法与创造力涌现的长篇独立随笔。',
  },
  {
    id: 'robin-sloan',
    title: 'Robin Sloan',
    author: 'Robin Sloan',
    domain: 'emerging',
    tier: 'indie',
    siteUrl: 'https://www.robinsloan.com/',
    feedUrl: 'https://www.robinsloan.com/feed.xml',
    lang: 'en',
    description: '小说家兼程序员关于小型软件、文学实验、媒介演进与独立出版的笔记。',
  },
  {
    id: 'one-useful-thing',
    title: 'One Useful Thing',
    author: 'Ethan Mollick',
    domain: 'emerging',
    tier: 'indie',
    siteUrl: 'https://www.oneusefulthing.org/',
    feedUrl: 'https://www.oneusefulthing.org/feed',
    lang: 'en',
    description: '沃顿商学院教授 Ethan Mollick 对前沿人工智能能力边界与组织变革的实证研究。',
  },

  // =========================================================================
  // 5. 心理学 (psychology) — Mainstream Deep Media + Independent Blogs
  // =========================================================================
  {
    id: 'psyche-aeon',
    title: 'Psyche (Aeon)',
    author: 'Psyche Editorial',
    domain: 'psychology',
    tier: 'mainstream',
    siteUrl: 'https://psyche.co/',
    feedUrl: 'https://psyche.co/feed',
    lang: 'en',
    description: 'Aeon 姊妹刊物，专注心理学、心理治疗、认知科学与人类情感机制的深度长文。',
  },
  {
    id: 'nautilus-mag',
    title: 'Nautilus',
    author: 'Nautilus Magazine',
    domain: 'psychology',
    tier: 'mainstream',
    siteUrl: 'https://nautil.us/',
    feedUrl: 'https://nautil.us/feed/',
    lang: 'en',
    description: '横跨认知神经科学、心理学、演化与文化叙事的获奖科学文化杂志。',
  },
  {
    id: 'knowable-magazine',
    title: 'Knowable Magazine',
    author: 'Annual Reviews',
    domain: 'psychology',
    tier: 'mainstream',
    siteUrl: 'https://knowablemagazine.org/',
    feedUrl: 'https://knowablemagazine.org/rss',
    lang: 'en',
    description: 'Annual Reviews 推出的高质量科学综述媒体，覆盖认知、心智发展与社会行为研究。',
  },
  {
    id: 'neuroscience-news',
    title: 'Neuroscience News',
    author: 'Neuroscience News',
    domain: 'psychology',
    tier: 'mainstream',
    siteUrl: 'https://neurosciencenews.com/',
    feedUrl: 'https://neurosciencenews.com/feed/',
    lang: 'en',
    description: '专注认知心理学、神经科学与行为实验前沿论文解读的开放科学媒体。',
  },
  {
    id: 'sciencedaily-mind',
    title: 'ScienceDaily — Mind & Brain',
    author: 'ScienceDaily',
    domain: 'psychology',
    tier: 'mainstream',
    siteUrl: 'https://www.sciencedaily.com/news/mind_brain/',
    feedUrl: 'https://www.sciencedaily.com/rss/mind_brain.xml',
    lang: 'en',
    description: '追踪全球高校实验室发布的心理学、记忆机制与脑科学最新同行评审成果。',
  },
  {
    id: 'hidden-brain',
    title: 'Hidden Brain',
    author: 'Shankar Vedantam',
    domain: 'psychology',
    tier: 'mainstream',
    siteUrl: 'https://hiddenbrain.org/',
    feedUrl: 'https://www.hiddenbrain.org/feed/',
    lang: 'en',
    description: '著名社会心理学叙事媒体，剖析潜意识偏见、人际动力与文化心理结构。',
  },
  {
    id: 'experimental-history',
    title: 'Experimental History',
    author: 'Adam Mastroianni',
    domain: 'psychology',
    tier: 'indie',
    siteUrl: 'https://www.experimental-history.com/',
    feedUrl: 'https://www.experimental-history.com/feed',
    lang: 'en',
    description: '实验心理学家对社会认知、同行评审制度与人类错觉的幽默且锋利的拆解。',
  },
  {
    id: 'astral-codex-ten',
    title: 'Astral Codex Ten',
    author: 'Scott Alexander',
    domain: 'psychology',
    tier: 'indie',
    siteUrl: 'https://www.astralcodexten.com/',
    feedUrl: 'https://www.astralcodexten.com/feed',
    lang: 'en',
    description: '精神科医生关于认知偏差、贝叶斯推理、精神药理与社会心理的超长篇书评与论述。',
  },
  {
    id: 'lesswrong-curated',
    title: 'LessWrong (Curated)',
    author: 'LessWrong Contributors',
    domain: 'psychology',
    tier: 'indie',
    siteUrl: 'https://www.lesswrong.com/',
    feedUrl: 'https://www.lesswrong.com/feed.xml?view=curated-rss',
    lang: 'en',
    description: '理性主义社区严选编选集，涵盖认知偏差、认识论、决策论与心智模型。',
  },
  {
    id: 'farnam-street',
    title: 'Farnam Street',
    author: 'Shane Parrish',
    domain: 'psychology',
    tier: 'indie',
    siteUrl: 'https://fs.blog/',
    feedUrl: 'https://fs.blog/feed/',
    lang: 'en',
    description: '思维模型、决策心理学、认知盲区与经典阅读方法论的独立专栏。',
  },
  {
    id: 'statmodeling',
    title: 'Statistical Modeling, Causal Inference, and Social Science',
    author: 'Andrew Gelman',
    domain: 'psychology',
    tier: 'indie',
    siteUrl: 'https://statmodeling.stat.columbia.edu/',
    feedUrl: 'https://statmodeling.stat.columbia.edu/feed/',
    lang: 'en',
    description: '哥伦比亚大学统计学家对心理学可重复性危机、因果推断与实验设计的每日审视。',
  },
  {
    id: 'rob-henderson',
    title: 'Rob Henderson Newsletter',
    author: 'Rob Henderson',
    domain: 'psychology',
    tier: 'indie',
    siteUrl: 'https://www.robkhenderson.com/',
    feedUrl: 'https://www.robkhenderson.com/feed',
    lang: 'en',
    description: '剑桥心理学博士关于“奢侈信念”、社会地位与人类行为动机的研究笔记。',
  },
  {
    id: 'mind-hacks',
    title: 'Mind Hacks',
    author: 'Vaughan Bell & Tom Stafford',
    domain: 'psychology',
    tier: 'indie',
    siteUrl: 'https://mindhacks.com/',
    feedUrl: 'https://mindhacks.com/feed/',
    lang: 'en',
    description: '聚焦临床神经科学、认知心理学与心智历史的老牌独立博客。',
  },

  // =========================================================================
  // 6. 意识 (consciousness) — Mainstream Deep Media + Independent Blogs
  // =========================================================================
  {
    id: 'aeon-essays',
    title: 'Aeon',
    author: 'Aeon Contributors',
    domain: 'consciousness',
    tier: 'mainstream',
    siteUrl: 'https://aeon.co/',
    feedUrl: 'https://aeon.co/feed.rss',
    lang: 'en',
    description: '汇聚全球哲学家、认知科学家与思想者的深度意识与哲学长文。',
  },
  {
    id: 'philosophy-now',
    title: 'Philosophy Now',
    author: 'Philosophy Now',
    domain: 'consciousness',
    tier: 'mainstream',
    siteUrl: 'https://philosophynow.org/',
    feedUrl: 'https://philosophynow.org/rss',
    lang: 'en',
    description: '英国知名公共哲学杂志，聚焦形而上学、心智哲学、自由意志与意识难题。',
  },
  {
    id: '3-quarks-daily',
    title: '3 Quarks Daily',
    author: '3 Quarks Daily',
    domain: 'consciousness',
    tier: 'mainstream',
    siteUrl: 'https://3quarksdaily.com/',
    feedUrl: 'https://3quarksdaily.com/feed',
    lang: 'en',
    description: '聚合科学、哲学、意识与人文长篇评论的经典思想策展刊物。',
  },
  {
    id: 'stanford-enc-phil',
    title: 'Stanford Encyclopedia of Philosophy',
    author: 'Stanford University',
    domain: 'consciousness',
    tier: 'mainstream',
    siteUrl: 'https://plato.stanford.edu/',
    feedUrl: 'https://plato.stanford.edu/rss/sep.xml',
    lang: 'en',
    description: '斯坦福哲学百科全书最新修订词条，代表当代心智哲学、现象学与认识论的最高学术基准。',
  },
  {
    id: 'edge-org',
    title: 'Edge.org',
    author: 'Edge Foundation',
    domain: 'consciousness',
    tier: 'mainstream',
    siteUrl: 'https://www.edge.org/',
    feedUrl: 'https://www.edge.org/feed',
    lang: 'en',
    description: '汇聚丹尼特、平克、查默斯等顶尖思想家探讨意识、智能与现实本质的论坛。',
  },
  {
    id: 'the-marginalian',
    title: 'The Marginalian',
    author: 'Maria Popova',
    domain: 'consciousness',
    tier: 'indie',
    siteUrl: 'https://www.themarginalian.org/',
    feedUrl: 'https://www.themarginalian.org/feed/',
    lang: 'en',
    description: 'Maria Popova 跨越科学诗学、哲学、艺术与人类内在体验的经典独立长文站。',
  },
  {
    id: 'intrinsic-perspective',
    title: 'The Intrinsic Perspective',
    author: 'Erik Hoel',
    domain: 'consciousness',
    tier: 'indie',
    siteUrl: 'https://www.theintrinsicperspective.com/',
    feedUrl: 'https://www.theintrinsicperspective.com/feed',
    lang: 'en',
    description: '神经科学家关于因果涌现、整合信息理论（IIT）、梦境与主体体验的深度长文。',
  },
  {
    id: 'qualia-computing',
    title: 'Qualia Computing',
    author: 'Andrés Gómez Emilsson',
    domain: 'consciousness',
    tier: 'indie',
    siteUrl: 'https://qualiacomputing.com/',
    feedUrl: 'https://qualiacomputing.com/feed/',
    lang: 'en',
    description: '从数学结构、对称性与神经共振角度研究感质（Qualia）与主观体验几何学。',
  },
  {
    id: 'thoughtforms-life',
    title: 'Thoughtforms',
    author: 'Michael Levin',
    domain: 'consciousness',
    tier: 'indie',
    siteUrl: 'https://thoughtforms.life/',
    feedUrl: 'https://thoughtforms.life/feed/',
    lang: 'en',
    description: '生物学家 Michael Levin 关于多元认知、形态发生智能与非神经系统心智的前沿思考。',
  },
  {
    id: 'daily-nous',
    title: 'Daily Nous',
    author: 'Justin Weinberg',
    domain: 'consciousness',
    tier: 'indie',
    siteUrl: 'https://dailynous.com/',
    feedUrl: 'https://dailynous.com/feed/',
    lang: 'en',
    description: '当代分析哲学、心智哲学与意识争论的专业学术社区独立资讯站。',
  },
  {
    id: 'conscience-and-consciousness',
    title: 'Conscience and Consciousness',
    author: 'Philip Goff',
    domain: 'consciousness',
    tier: 'indie',
    siteUrl: 'https://conscienceandconsciousness.com/',
    feedUrl: 'https://conscienceandconsciousness.com/feed/',
    lang: 'en',
    description: '哲学家 Philip Goff 关于泛心论、物理主义局限与意识难问题的公开辩论。',
  },
  {
    id: 'blog-apa',
    title: 'Blog of the APA',
    author: 'American Philosophical Association',
    domain: 'consciousness',
    tier: 'indie',
    siteUrl: 'https://blog.apaonline.org/',
    feedUrl: 'https://blog.apaonline.org/feed/',
    lang: 'en',
    description: '美国哲学学会公开思想博客，汇集心智哲学、AI 伦理与现象学学者长文。',
  },

  // =========================================================================
  // 7. 政治 (politics) — Mainstream Deep Media + Independent Blogs
  // =========================================================================
  {
    id: 'propublica',
    title: 'ProPublica',
    author: 'ProPublica',
    domain: 'politics',
    tier: 'mainstream',
    siteUrl: 'https://www.propublica.org/',
    feedUrl: 'https://www.propublica.org/feeds/propublica/main',
    lang: 'en',
    description: '普利策奖常客非营利深度调查新闻机构，专注公共权力监督、司法与制度问责。',
  },
  {
    id: 'rand-commentary',
    title: 'RAND Corporation — Commentary',
    author: 'RAND Corporation',
    domain: 'politics',
    tier: 'mainstream',
    siteUrl: 'https://www.rand.org/pubs/commentary.html',
    feedUrl: 'https://www.rand.org/pubs/commentary.xml',
    lang: 'en',
    description: '兰德公司政策与战略研究者关于国际安全、科技地缘政治与公共治理的深度专论。',
  },
  {
    id: 'american-affairs',
    title: 'American Affairs',
    author: 'American Affairs',
    domain: 'politics',
    tier: 'mainstream',
    siteUrl: 'https://americanaffairsjournal.org/',
    feedUrl: 'https://americanaffairsjournal.org/feed/',
    lang: 'en',
    description: '聚焦产业政策、国家能力、政治经济学与当代西方制度重构的季度思想刊物。',
  },
  {
    id: 'npr-politics',
    title: 'NPR — Politics',
    author: 'NPR',
    domain: 'politics',
    tier: 'mainstream',
    siteUrl: 'https://www.npr.org/sections/politics/',
    feedUrl: 'https://feeds.npr.org/1014/rss.xml',
    lang: 'en',
    description: '美国公共广播电台政治政策深度报道与宪政议程分析。',
  },
  {
    id: 'washington-monthly',
    title: 'Washington Monthly',
    author: 'Washington Monthly',
    domain: 'politics',
    tier: 'mainstream',
    siteUrl: 'https://washingtonmonthly.com/',
    feedUrl: 'https://washingtonmonthly.com/feed/',
    lang: 'en',
    description: '老牌华盛顿公共政策月刊，以制度改革、反垄断与行政治理长文著称。',
  },
  {
    id: 'niskanen-center',
    title: 'Niskanen Center',
    author: 'Niskanen Center',
    domain: 'politics',
    tier: 'mainstream',
    siteUrl: 'https://www.niskanencenter.org/',
    feedUrl: 'https://www.niskanencenter.org/feed/',
    lang: 'en',
    description: '专注“国家能力自由主义”、住房改革、能源审批与气候政策的智库长文平台。',
  },
  {
    id: 'responsible-statecraft',
    title: 'Responsible Statecraft',
    author: 'Quincy Institute',
    domain: 'politics',
    tier: 'mainstream',
    siteUrl: 'https://responsiblestatecraft.org/',
    feedUrl: 'https://responsiblestatecraft.org/feeds/feed.rss',
    lang: 'en',
    description: '昆西研究所旗下外交政策深度评论媒体，以现实主义视角审视国际关系与大战略。',
  },
  {
    id: 'slow-boring',
    title: 'Slow Boring',
    author: 'Matthew Yglesias',
    domain: 'politics',
    tier: 'indie',
    siteUrl: 'https://www.slowboring.com/',
    feedUrl: 'https://www.slowboring.com/feed',
    lang: 'en',
    description: '聚焦公共政策、住房交通、能源立法与制度设计的独立政治评论通讯。',
  },
  {
    id: 'scholars-stage',
    title: "The Scholar's Stage",
    author: 'Tanner Greer',
    domain: 'politics',
    tier: 'indie',
    siteUrl: 'https://scholars-stage.org/',
    feedUrl: 'https://scholars-stage.org/feed/',
    lang: 'en',
    description: '历史社会学、战略文化、东西方政治制度比较的独立研究型博客。',
  },
  {
    id: 'programmable-mutter',
    title: 'Programmable Mutter',
    author: 'Henry Farrell',
    domain: 'politics',
    tier: 'indie',
    siteUrl: 'https://www.programmablemutter.com/',
    feedUrl: 'https://www.programmablemutter.com/feed',
    lang: 'en',
    description: '政治学者 Henry Farrell 关于武器化相互依赖、治理制度与 AI 政治经济学的深度论述。',
  },
  {
    id: 'crooked-timber',
    title: 'Crooked Timber',
    author: 'Crooked Timber Collective',
    domain: 'politics',
    tier: 'indie',
    siteUrl: 'https://crookedtimber.org/',
    feedUrl: 'https://crookedtimber.org/feed/',
    lang: 'en',
    description: '跨国政治哲学、社会理论与公共政策学者运营二十余年的独立合著博客。',
  },
  {
    id: 'overcoming-bias',
    title: 'Overcoming Bias',
    author: 'Robin Hanson',
    domain: 'politics',
    tier: 'indie',
    siteUrl: 'https://www.overcomingbias.com/',
    feedUrl: 'https://www.overcomingbias.com/feed',
    lang: 'en',
    description: '经济学家 Robin Hanson 关于预测市场、制度激励与社会协调机制的独立博客。',
  },
  {
    id: 'duck-of-minerva',
    title: 'Duck of Minerva',
    author: 'Duck of Minerva Collective',
    domain: 'politics',
    tier: 'indie',
    siteUrl: 'https://www.duckofminerva.com/',
    feedUrl: 'https://www.duckofminerva.com/feed',
    lang: 'en',
    description: '国际关系与世界政治学者合著的独立学术公共讨论平台。',
  },
  {
    id: 'persuasion',
    title: 'Persuasion',
    author: 'Yascha Mounk & Contributors',
    domain: 'politics',
    tier: 'indie',
    siteUrl: 'https://www.persuasion.community/',
    feedUrl: 'https://www.persuasion.community/feed',
    lang: 'en',
    description: '探讨自由民主制度韧性、言论空间与全球政治思潮的独立思想通讯。',
  },
  {
    id: 'the-unpopulist',
    title: 'The UnPopulist',
    author: 'Shikha Dalmia & Contributors',
    domain: 'politics',
    tier: 'indie',
    siteUrl: 'https://www.theunpopulist.net/',
    feedUrl: 'https://www.theunpopulist.net/feed',
    lang: 'en',
    description: '聚焦宪政秩序、反民粹制度分析与国际比较政治的独立深度刊物。',
  },
  {
    id: 'peoples-policy-project',
    title: "People's Policy Project",
    author: 'Matt Bruenig',
    domain: 'politics',
    tier: 'indie',
    siteUrl: 'https://www.peoplespolicyproject.org/',
    feedUrl: 'https://www.peoplespolicyproject.org/feed/',
    lang: 'en',
    description: '以福利国家数据、主权财富基金与财政制度建模著称的独立政策智库博客。',
  },

  // =========================================================================
  // 8. 历史 (history) — Mainstream Deep Media + Independent Blogs
  // =========================================================================
  {
    id: 'history-today',
    title: 'History Today',
    author: 'History Today',
    domain: 'history',
    tier: 'mainstream',
    siteUrl: 'https://www.historytoday.com/',
    feedUrl: 'https://www.historytoday.com/feed/rss.xml',
    lang: 'en',
    description: '创刊于 1951 年的英国老牌世界史杂志，由专业史学家撰写面向公共读者的深度文章。',
  },
  {
    id: 'smithsonian-history',
    title: 'Smithsonian Magazine — History',
    author: 'Smithsonian Magazine',
    domain: 'history',
    tier: 'mainstream',
    siteUrl: 'https://www.smithsonianmag.com/history/',
    feedUrl: 'https://www.smithsonianmag.com/rss/history/',
    lang: 'en',
    description: '史密森尼学会历史频道，结合馆藏文物与考古研究还原鲜活历史细节。',
  },
  {
    id: 'history-workshop',
    title: 'History Workshop',
    author: 'History Workshop',
    domain: 'history',
    tier: 'mainstream',
    siteUrl: 'https://www.historyworkshop.org.uk/',
    feedUrl: 'https://www.historyworkshop.org.uk/feed/',
    lang: 'en',
    description: '英国历史工坊（History Workshop Journal）数字平台，专注社会史、微观史与口述档案。',
  },
  {
    id: 'laphams-quarterly',
    title: "Lapham's Quarterly",
    author: "Lapham's Quarterly",
    domain: 'history',
    tier: 'mainstream',
    siteUrl: 'https://www.laphamsquarterly.org/',
    feedUrl: 'https://www.laphamsquarterly.org/rss.xml',
    lang: 'en',
    description: '以一手历史文献选编与长篇史论闻名的美国历史思想季刊。',
  },
  {
    id: 'medievalists-net',
    title: 'Medievalists.net',
    author: 'Medievalists.net',
    domain: 'history',
    tier: 'mainstream',
    siteUrl: 'https://www.medievalists.net/',
    feedUrl: 'https://www.medievalists.net/feed/',
    lang: 'en',
    description: '中世纪历史、手稿文献与欧洲欧亚交流史专题媒体。',
  },
  {
    id: 'world-history-enc',
    title: 'World History Encyclopedia',
    author: 'World History Encyclopedia',
    domain: 'history',
    tier: 'mainstream',
    siteUrl: 'https://www.worldhistory.org/',
    feedUrl: 'https://www.worldhistory.org/rss/',
    lang: 'en',
    description: '同行评审的非营利世界通史百科，覆盖古代文明、物质文化与文献考证。',
  },
  {
    id: 'atlas-obscura',
    title: 'Atlas Obscura',
    author: 'Atlas Obscura',
    domain: 'history',
    tier: 'mainstream',
    siteUrl: 'https://www.atlasobscura.com/',
    feedUrl: 'https://www.atlasobscura.com/feeds/latest',
    lang: 'en',
    description: '挖掘世界各地冷门历史遗迹、档案奇闻与微缩文化地理的叙事媒体。',
  },
  {
    id: 'archaeology-mag',
    title: 'Archaeology Magazine',
    author: 'Archaeological Institute of America',
    domain: 'history',
    tier: 'mainstream',
    siteUrl: 'https://archaeology.org/',
    feedUrl: 'https://archaeology.org/feed/',
    lang: 'en',
    description: '美国考古学会旗舰刊物，一手报道全球田野考古发掘与古代物质文明研究。',
  },
  {
    id: 'acoup',
    title: 'A Collection of Unmitigated Pedantry',
    author: 'Bret Devereaux',
    domain: 'history',
    tier: 'indie',
    siteUrl: 'https://acoup.blog/',
    feedUrl: 'https://acoup.blog/feed/',
    lang: 'en',
    description: '古代史与军事史学者 Bret Devereaux 关于前现代物流、农业、战争与罗马制度的硬核系列长文。',
  },
  {
    id: 'age-of-invention',
    title: 'Age of Invention',
    author: 'Anton Howes',
    domain: 'history',
    tier: 'indie',
    siteUrl: 'https://www.ageofinvention.xyz/',
    feedUrl: 'https://www.ageofinvention.xyz/feed',
    lang: 'en',
    description: '工业革命史专家 Anton Howes 以一手档案还原发明家网络与近代创新起源。',
  },
  {
    id: 'ex-urbe',
    title: 'Ex Urbe',
    author: 'Ada Palmer',
    domain: 'history',
    tier: 'indie',
    siteUrl: 'https://www.exurbe.com/',
    feedUrl: 'https://www.exurbe.com/feed/',
    lang: 'en',
    description: '芝加哥大学历史学家 Ada Palmer 关于文艺复兴、审查制度史与思想史的长文博客。',
  },
  {
    id: 'sententiae-antiquae',
    title: 'Sententiae Antiquae',
    author: 'Joel Christensen',
    domain: 'history',
    tier: 'indie',
    siteUrl: 'https://sententiaeantiquae.com/',
    feedUrl: 'https://sententiaeantiquae.com/feed/',
    lang: 'en',
    description: '古典学与希腊罗马文献的一手译注、语文学细读与古代思想史笔记。',
  },
  {
    id: 'the-psmiths',
    title: "Mr. and Mrs. Psmith's Bookshelf",
    author: 'Jane & John Psmith',
    domain: 'history',
    tier: 'indie',
    siteUrl: 'https://www.thepsmiths.com/',
    feedUrl: 'https://www.thepsmiths.com/feed',
    lang: 'en',
    description: '以极具机智与文献密度的长篇历史传记书评闻名的独立阅读博客。',
  },
  {
    id: 'the-junto',
    title: 'The Junto',
    author: 'The Junto Collective',
    domain: 'history',
    tier: 'indie',
    siteUrl: 'https://earlyamericanists.com/',
    feedUrl: 'https://earlyamericanists.com/feed/',
    lang: 'en',
    description: '由青年历史学者合著的早期美洲史、大西洋世界与史学方法论独立博客。',
  },
  {
    id: 'the-ruffian',
    title: 'The Ruffian',
    author: 'Ian Leslie',
    domain: 'history',
    tier: 'indie',
    siteUrl: 'https://www.ian-leslie.com/',
    feedUrl: 'https://www.ian-leslie.com/feed',
    lang: 'en',
    description: '融合文化史、政治人物传记与创造力研究的英国独立作者长文通讯。',
  },
];

const SMALL_WEB_INDEXES = [
  {
    id: 'marginalia-search',
    name: 'Marginalia Search',
    url: 'https://marginalia-search.com/',
    discoveryEndpoint: 'https://marginalia-search.com/',
    kind: 'search-engine',
    description: '专为非商业、文本优先、低广告密度独立网站设计的开源小网搜索引擎。',
  },
  {
    id: 'ooh-directory',
    name: 'ooh.directory',
    url: 'https://ooh.directory/',
    discoveryEndpoint: 'https://ooh.directory/',
    kind: 'human-directory',
    description: '人工策展的独立博客分类目录，涵盖艺术、人文、历史、技术与个人随笔。',
  },
  {
    id: 'feedle',
    name: 'feedle',
    url: 'https://feedle.world/',
    discoveryEndpoint: 'https://feedle.world/',
    kind: 'rss-search',
    description: '基于 RSS/Atom 源构建的独立博客与播客全文检索网络。',
  },
];

function isLikelyFeedXml(body, contentType = '') {
  const head = body.slice(0, 4000).trimStart();
  const hasXmlMarkers =
    /<rss[\s>]/i.test(head) ||
    /<feed[\s>]/i.test(head) ||
    /<rdf:RDF[\s>]/i.test(head) ||
    /<channel[\s>]/i.test(head) ||
    (head.startsWith('<?xml') && /<(item|entry)[\s>]/i.test(body.slice(0, 24000)));
  const isHtmlOnly = /^<!doctype\s+html/i.test(head) || /^<html[\s>]/i.test(head);
  if (isHtmlOnly && !hasXmlMarkers) return false;
  if (hasXmlMarkers) return true;
  return /xml|rss|atom/i.test(contentType) && /<(item|entry|channel|feed)/i.test(body.slice(0, 24000));
}

async function probeUrlOnce(url, expectFeed = true) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: expectFeed
          ? 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5'
          : 'text/html, application/xml, */*;q=0.8',
      },
    });
    const text = await res.text();
    const contentType = res.headers.get('content-type') || '';
    const validFeed = expectFeed ? isLikelyFeedXml(text, contentType) : text.length > 100;
    const itemCount = expectFeed
      ? (text.match(/<(item|entry)[\s>]/gi) || []).length
      : 0;
    return {
      ok: res.status === 200 && validFeed && (!expectFeed || itemCount >= 1),
      status: res.status,
      finalUrl: res.url,
      contentType,
      validFeed,
      itemCount,
      bytes: text.length,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err?.name === 'AbortError' ? 'timeout' : String(err?.message || err),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function probeUrl(url, expectFeed = true) {
  const first = await probeUrlOnce(url, expectFeed);
  if (first.ok) return first;
  // Retry once on transient network hiccup
  return probeUrlOnce(url, expectFeed);
}

async function mapConcurrent(items, limit, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const current = idx++;
      results[current] = await fn(items[current], current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildOpml(sources, verifiedAt) {
  const grouped = new Map(DOMAINS.map((d) => [d.id, []]));
  for (const s of sources) {
    if (grouped.has(s.domain)) grouped.get(s.domain).push(s);
  }
  const outlines = DOMAINS.map((d) => {
    const items = grouped.get(d.id) || [];
    const children = items
      .map(
        (s) =>
          `      <outline type="rss" text="${escapeXml(s.title)}" title="${escapeXml(s.title)}" category="${escapeXml(s.tier)}" xmlUrl="${escapeXml(s.feedUrl)}" htmlUrl="${escapeXml(s.siteUrl)}" description="${escapeXml(s.description)}" />`
      )
      .join('\n');
    return `    <outline text="${escapeXml(`${d.zh} (${d.en})`)}" title="${escapeXml(`${d.zh} (${d.en})`)}">\n${children}\n    </outline>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head>
    <title>kraftwerk.site — Verified Mainstream &amp; Independent Seed Sources</title>
    <dateCreated>${verifiedAt}</dateCreated>
    <ownerName>kraftwerk.site</ownerName>
  </head>
  <body>
${outlines}
  </body>
</opml>
`;
}

async function main() {
  const writeMode = process.argv.includes('--write');
  const verifiedAt = new Date().toISOString();

  if (writeMode) {
    console.log(
      `Probing ${CANDIDATE_SOURCES.length} candidate RSS/Atom sources + ${SMALL_WEB_INDEXES.length} Small Web indexes...`
    );
    const probedSources = await mapConcurrent(CANDIDATE_SOURCES, 12, async (src) => {
      const probe = await probeUrl(src.feedUrl, true);
      return { ...src, probe };
    });

    const verifiedSources = [];
    const droppedSources = [];
    const seenFeedUrls = new Set();

    for (const item of probedSources) {
      if (item.probe.ok) {
        const finalFeedUrl = item.probe.finalUrl || item.feedUrl;
        if (seenFeedUrls.has(finalFeedUrl)) continue;
        seenFeedUrls.add(finalFeedUrl);
        verifiedSources.push({
          id: item.id,
          title: item.title,
          author: item.author,
          domain: item.domain,
          tier: item.tier,
          siteUrl: item.siteUrl,
          feedUrl: finalFeedUrl,
          lang: item.lang,
          description: item.description,
          verifiedHttpStatus: item.probe.status,
          verifiedItemCount: item.probe.itemCount,
          lastVerifiedAt: verifiedAt,
        });
      } else {
        droppedSources.push({
          id: item.id,
          domain: item.domain,
          tier: item.tier,
          feedUrl: item.feedUrl,
          status: item.probe.status,
          error: item.probe.error || (item.probe.validFeed ? 'non-200-or-empty' : 'invalid-feed-xml'),
        });
      }
    }

    const perDomainCount = new Map(DOMAINS.map((d) => [d.id, 0]));
    const tierDist = { mainstream: 0, indie: 0 };
    const perDomainTier = Object.fromEntries(
      DOMAINS.map((d) => [d.id, { mainstream: 0, indie: 0 }])
    );

    for (const s of verifiedSources) {
      perDomainCount.set(s.domain, (perDomainCount.get(s.domain) || 0) + 1);
      tierDist[s.tier] = (tierDist[s.tier] || 0) + 1;
      perDomainTier[s.domain][s.tier] += 1;
    }

    const probedIndexes = await mapConcurrent(SMALL_WEB_INDEXES, 5, async (idxItem) => {
      const expectFeed = /\.(xml|opml)$|\/feed\/?$/i.test(idxItem.discoveryEndpoint);
      const probe = await probeUrl(idxItem.discoveryEndpoint, expectFeed);
      return {
        ...idxItem,
        verifiedHttpStatus: probe.status,
        verifiedOk: probe.ok,
        lastVerifiedAt: verifiedAt,
      };
    });

    fs.mkdirSync(path.dirname(JSON_PATH), { recursive: true });
    const payload = {
      schemaVersion: '2.0',
      generatedAt: verifiedAt,
      totalSources: verifiedSources.length,
      tierDistribution: tierDist,
      domains: DOMAINS,
      domainDistribution: Object.fromEntries(perDomainCount),
      domainTierDistribution: perDomainTier,
      smallWebIndexes: probedIndexes,
      sources: verifiedSources,
    };
    fs.writeFileSync(JSON_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    fs.writeFileSync(OPML_PATH, buildOpml(verifiedSources, verifiedAt), 'utf8');

    console.log(
      `\nVerified & wrote ${verifiedSources.length} live RSS/Atom sources (mainstream=${tierDist.mainstream}, indie=${tierDist.indie}; dropped ${droppedSources.length}):`
    );
    for (const d of DOMAINS) {
      const dt = perDomainTier[d.id];
      console.log(
        `  - ${d.zh} (${d.id}): ${perDomainCount.get(d.id)} [mainstream=${dt.mainstream}, indie=${dt.indie}]`
      );
    }
    if (droppedSources.length > 0) {
      console.log('\nDropped candidates:');
      for (const dr of droppedSources) {
        console.log(
          `  x [${dr.domain}/${dr.tier}] ${dr.id} (${dr.status} ${dr.error}) -> ${dr.feedUrl}`
        );
      }
    }
    console.log('\nSmall Web indexes:');
    for (const idxItem of probedIndexes) {
      console.log(
        `  ${idxItem.verifiedOk ? '✓' : '!'} ${idxItem.name} (${idxItem.verifiedHttpStatus}) -> ${idxItem.discoveryEndpoint}`
      );
    }
    return;
  }

  // Check mode: verify existing data/seed-sources.json
  const raw = JSON.parse(fs.readFileSync(JSON_PATH, 'utf8'));
  const results = await mapConcurrent(raw.sources, 12, async (src) => {
    const probe = await probeUrl(src.feedUrl, true);
    return { src, probe };
  });
  const alive = results.filter((r) => r.probe.ok);
  const dead = results.filter((r) => !r.probe.ok);
  console.log(
    `Seed verification: ${alive.length}/${results.length} live HTTP 200 valid RSS/Atom feeds.`
  );
  for (const d of dead) {
    console.log(
      `  FAIL [${d.src.domain}/${d.src.tier}] ${d.src.id}: status=${d.probe.status} err=${d.probe.error || 'invalid-xml'} (${d.src.feedUrl})`
    );
  }
  if (dead.length > 0) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
