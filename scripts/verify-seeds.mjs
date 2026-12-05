#!/usr/bin/env node
/**
 * verify-seeds.mjs
 * Live HTTP verification of candidate independent blog RSS/Atom feeds across 8 domains
 * plus Small Web discovery portals. Writes verified data/seed-sources.json and data/seed-sources.opml
 * when run with --write, or verifies the existing data/seed-sources.json in check mode.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const JSON_PATH = path.join(ROOT, 'data', 'seed-sources.json');
const OPML_PATH = path.join(ROOT, 'data', 'seed-sources.opml');

const USER_AGENT = 'kraftwerk.site-curator/1.0 (+https://kraftwerk.site/about; RSS validator)';
const TIMEOUT_MS = 12000;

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
  // 1. 艺术音乐 (art-music)
  {
    id: 'honest-broker',
    title: 'The Honest Broker',
    author: 'Ted Gioia',
    domain: 'art-music',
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
    siteUrl: 'https://www.ethanhein.com/wp/',
    feedUrl: 'https://www.ethanhein.com/wp/feed/',
    lang: 'en',
    description: '音乐理论、节奏学、采样文化与音乐教育的一手剖析。',
  },
  {
    id: 'public-domain-review',
    title: 'The Public Domain Review',
    author: 'The Public Domain Review',
    domain: 'art-music',
    siteUrl: 'https://publicdomainreview.org/',
    feedUrl: 'https://publicdomainreview.org/rss.xml',
    lang: 'en',
    description: '专注公版艺术史、古籍插图、视觉文化与奇异档案的非营利独立刊物。',
  },
  {
    id: 'frank-chimero',
    title: 'Frank Chimero',
    author: 'Frank Chimero',
    domain: 'art-music',
    siteUrl: 'https://frankchimero.com/',
    feedUrl: 'https://frankchimero.com/feed.xml',
    lang: 'en',
    description: '平面设计、视觉美学、互联网工艺与创作方法论的长期思考。',
  },
  {
    id: 'austin-kleon',
    title: 'Austin Kleon',
    author: 'Austin Kleon',
    domain: 'art-music',
    siteUrl: 'https://austinkleon.com/',
    feedUrl: 'https://austinkleon.com/feed/',
    lang: 'en',
    description: '视觉艺术家与作家的创作笔记、剪贴簿美学与灵感策展。',
  },
  {
    id: 'cdm-link',
    title: 'CDM (Create Digital Music)',
    author: 'Peter Kirn',
    domain: 'art-music',
    siteUrl: 'https://cdm.link/',
    feedUrl: 'https://cdm.link/feed/',
    lang: 'en',
    description: '合成器、声音设计、电子音乐工具与独立声音艺术的长期一线观察。',
  },
  {
    id: 'craig-mod-essays',
    title: 'Craig Mod Essays',
    author: 'Craig Mod',
    domain: 'art-music',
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
    siteUrl: 'https://aquariumdrunkard.com/',
    feedUrl: 'https://aquariumdrunkard.com/feed/',
    lang: 'en',
    description: '跨越迷幻摇滚、民谣、实验电子与黑胶档案的独立音乐志。',
  },

  // 2. 电影 (film)
  {
    id: 'david-bordwell',
    title: 'Observations on Film Art',
    author: 'David Bordwell & Kristin Thompson',
    domain: 'film',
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
    siteUrl: 'https://brightlightsfilm.com/',
    feedUrl: 'https://brightlightsfilm.com/feed/',
    lang: 'en',
    description: '创刊于 1974 年的独立电影评论期刊，兼顾类型片细读与文化批评。',
  },
  {
    id: 'senses-of-cinema',
    title: 'Senses of Cinema',
    author: 'Senses of Cinema',
    domain: 'film',
    siteUrl: 'https://www.sensesofcinema.com/',
    feedUrl: 'https://www.sensesofcinema.com/feed/',
    lang: 'en',
    description: '墨尔本独立电影季刊，以“伟大导演词条”与深度影评闻名全球。',
  },
  {
    id: 'cinephilia-beyond',
    title: 'Cinephilia & Beyond',
    author: 'Sven Mikulec',
    domain: 'film',
    siteUrl: 'https://cinephiliabeyond.org/',
    feedUrl: 'https://cinephiliabeyond.org/feed/',
    lang: 'en',
    description: '以剧本、分镜、摄影机运动与幕后访谈为核心的影迷独立文献库。',
  },
  {
    id: 'film-comment',
    title: 'Film Comment',
    author: 'Film Comment',
    domain: 'film',
    siteUrl: 'https://www.filmcomment.com/',
    feedUrl: 'https://www.filmcomment.com/feed/',
    lang: 'en',
    description: '聚焦艺术电影、国际电影节与作者电影长篇批评的经典刊物。',
  },
  {
    id: 'letterboxd-journal',
    title: 'Letterboxd Journal',
    author: 'Letterboxd Editorial',
    domain: 'film',
    siteUrl: 'https://letterboxd.com/journal/',
    feedUrl: 'https://letterboxd.com/journal/rss/',
    lang: 'en',
    description: '独立影评人访谈、修复片目与全球影迷文化的策展专栏。',
  },
  {
    id: 'lwlies',
    title: 'Little White Lies',
    author: 'Little White Lies',
    domain: 'film',
    siteUrl: 'https://lwlies.com/',
    feedUrl: 'https://lwlies.com/feed/',
    lang: 'en',
    description: '英国独立电影杂志，以视觉美学与独到长评见长。',
  },

  // 3. 金融 (finance)
  {
    id: 'bits-about-money',
    title: 'Bits about Money',
    author: 'Patrick McKenzie',
    domain: 'finance',
    siteUrl: 'https://www.bitsaboutmoney.com/',
    feedUrl: 'https://www.bitsaboutmoney.com/archive/rss/',
    lang: 'en',
    description: '深入支付清算、银行基础设施、合规与金融工程底层机制的一手长文。',
  },
  {
    id: 'aswath-damodaran',
    title: 'Musings on Markets',
    author: 'Aswath Damodaran',
    domain: 'finance',
    siteUrl: 'https://aswathdamodaran.blogspot.com/',
    feedUrl: 'https://aswathdamodaran.blogspot.com/feeds/posts/default',
    lang: 'en',
    description: 'NYU 估值教授关于企业估值、资本结构、叙事与数字的公开独立博客。',
  },
  {
    id: 'collabfund',
    title: 'Collaborative Fund Blog',
    author: 'Morgan Housel',
    domain: 'finance',
    siteUrl: 'https://collabfund.com/blog/',
    feedUrl: 'https://collabfund.com/blog/feed/',
    lang: 'en',
    description: '金融史、行为金融学与长期复利思维的凝练随笔。',
  },
  {
    id: 'net-interest',
    title: 'Net Interest',
    author: 'Marc Rubinstein',
    domain: 'finance',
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
    siteUrl: 'https://www.thediff.co/',
    feedUrl: 'https://www.thediff.co/feed',
    lang: 'en',
    description: '连接科技、资本市场与宏观拐点的独立金融研究通讯。',
  },
  {
    id: 'grumpy-economist',
    title: 'The Grumpy Economist',
    author: 'John H. Cochrane',
    domain: 'finance',
    siteUrl: 'https://johnhcochrane.blogspot.com/',
    feedUrl: 'https://johnhcochrane.blogspot.com/feeds/posts/default',
    lang: 'en',
    description: '货币理论、财政通胀、资产定价与金融监管的学术级独立博客。',
  },
  {
    id: 'wealth-of-common-sense',
    title: 'A Wealth of Common Sense',
    author: 'Ben Carlson',
    domain: 'finance',
    siteUrl: 'https://awealthofcommonsense.com/',
    feedUrl: 'https://awealthofcommonsense.com/feed/',
    lang: 'en',
    description: '以历史数据拆解投资心理、资产配置与市场周期的个人博客。',
  },
  {
    id: 'marginal-revolution',
    title: 'Marginal Revolution',
    author: 'Tyler Cowen & Alex Tabarrok',
    domain: 'finance',
    siteUrl: 'https://marginalrevolution.com/',
    feedUrl: 'https://marginalrevolution.com/feed',
    lang: 'en',
    description: '经济学、金融市场、制度激励与冷门文献的每日高密度笔记。',
  },
  {
    id: 'ritholtz',
    title: 'The Big Picture',
    author: 'Barry Ritholtz',
    domain: 'finance',
    siteUrl: 'https://ritholtz.com/',
    feedUrl: 'https://ritholtz.com/feed/',
    lang: 'en',
    description: '宏观市场、资产管理与金融媒体生态的长期独立观察站。',
  },
  {
    id: 'of-dollars-and-data',
    title: 'Of Dollars And Data',
    author: 'Nick Maggiulli',
    domain: 'finance',
    siteUrl: 'https://ofdollarsanddata.com/',
    feedUrl: 'https://ofdollarsanddata.com/feed/',
    lang: 'en',
    description: '用实证历史数据与定量图表分析个人财富积累与资产配置规律。',
  },
  {
    id: 'klement-on-investing',
    title: 'Klement on Investing',
    author: 'Joachim Klement',
    domain: 'finance',
    siteUrl: 'https://klementoninvesting.com/',
    feedUrl: 'https://klementoninvesting.com/feed/',
    lang: 'en',
    description: '宏观策略师 Joachim Klement 对金融学术论文、市场微观结构与欧洲资本市场的每日拆解。',
  },
  {
    id: 'abnormal-returns',
    title: 'Abnormal Returns',
    author: 'Tadas Viskanta',
    domain: 'finance',
    siteUrl: 'https://abnormalreturns.com/',
    feedUrl: 'https://abnormalreturns.com/feed/',
    lang: 'en',
    description: '运营近二十年的独立金融与投资文献精选索引站。',
  },

  // 4. 新事物 (emerging)
  {
    id: 'simon-willison',
    title: "Simon Willison's Weblog",
    author: 'Simon Willison',
    domain: 'emerging',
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
    siteUrl: 'https://www.henrikkarlsson.xyz/',
    feedUrl: 'https://www.henrikkarlsson.xyz/feed',
    lang: 'en',
    description: '关于系统思考、人际网络、写作方法与创造力涌现的长篇独立随笔。',
  },
  {
    id: 'dan-luu',
    title: 'Dan Luu',
    author: 'Dan Luu',
    domain: 'emerging',
    siteUrl: 'https://danluu.com/',
    feedUrl: 'https://danluu.com/atom.xml',
    lang: 'en',
    description: '计算机硬件、延迟实测、组织工程与反直觉实证数据的极简个人站。',
  },
  {
    id: 'maggie-appleton',
    title: 'Maggie Appleton',
    author: 'Maggie Appleton',
    domain: 'emerging',
    siteUrl: 'https://maggieappleton.com/',
    feedUrl: 'https://maggieappleton.com/rss.xml',
    lang: 'en',
    description: '数字花园、人机交互隐喻、AI 界面设计与人类学视角的视觉化论文。',
  },
  {
    id: 'idle-words',
    title: 'Idle Words',
    author: 'Maciej Cegłowski',
    domain: 'emerging',
    siteUrl: 'https://idlewords.com/',
    feedUrl: 'https://idlewords.com/index.xml',
    lang: 'en',
    description: '互联网文化批评、技术史与极具文学性的独立长文与演讲稿。',
  },
  {
    id: 'roots-of-progress',
    title: 'The Roots of Progress',
    author: 'Jason Crawford',
    domain: 'emerging',
    siteUrl: 'https://blog.rootsofprogress.org/',
    feedUrl: 'https://blog.rootsofprogress.org/feed',
    lang: 'en',
    description: '聚焦技术进步史、能源、材料与文明基础设施的进步研究独立博客。',
  },
  {
    id: 'robin-sloan',
    title: 'Robin Sloan',
    author: 'Robin Sloan',
    domain: 'emerging',
    siteUrl: 'https://www.robinsloan.com/',
    feedUrl: 'https://www.robinsloan.com/feed.xml',
    lang: 'en',
    description: '小说家兼程序员关于小型软件、文学实验、媒介演进与独立出版的笔记。',
  },

  // 5. 心理学 (psychology)
  {
    id: 'experimental-history',
    title: 'Experimental History',
    author: 'Adam Mastroianni',
    domain: 'psychology',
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
    siteUrl: 'https://www.astralcodexten.com/',
    feedUrl: 'https://www.astralcodexten.com/feed',
    lang: 'en',
    description: '精神科医生关于认知偏差、贝叶斯推理、精神药理与社会心理的超长篇书评与论述。',
  },
  {
    id: 'statmodeling',
    title: 'Statistical Modeling, Causal Inference, and Social Science',
    author: 'Andrew Gelman',
    domain: 'psychology',
    siteUrl: 'https://statmodeling.stat.columbia.edu/',
    feedUrl: 'https://statmodeling.stat.columbia.edu/feed/',
    lang: 'en',
    description: '哥伦比亚大学统计学家对心理学可重复性危机、因果推断与实验设计的每日审视。',
  },
  {
    id: 'dynomight',
    title: 'Dynomight',
    author: 'Dynomight',
    domain: 'psychology',
    siteUrl: 'https://dynomight.net/',
    feedUrl: 'https://dynomight.net/feed.xml',
    lang: 'en',
    description: '以第一性原理与定量直觉探讨人类决策、心理习惯与日常科学现象的独立博客。',
  },
  {
    id: 'melting-asphalt',
    title: 'Melting Asphalt',
    author: 'Kevin Simler',
    domain: 'psychology',
    siteUrl: 'https://meltingasphalt.com/',
    feedUrl: 'https://meltingasphalt.com/feed/',
    lang: 'en',
    description: '关于信号理论、潜意识动机、社会仪式与进化心理的经典长文库。',
  },
  {
    id: 'rob-henderson',
    title: 'Rob Henderson Newsletter',
    author: 'Rob Henderson',
    domain: 'psychology',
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
    siteUrl: 'https://mindhacks.com/',
    feedUrl: 'https://mindhacks.com/feed/',
    lang: 'en',
    description: '聚焦临床神经科学、认知心理学与心智历史的老牌独立博客。',
  },

  // 6. 意识 (consciousness)
  {
    id: 'splintered-mind',
    title: 'The Splintered Mind',
    author: 'Eric Schwitzgebel',
    domain: 'consciousness',
    siteUrl: 'https://schwitzsplinters.blogspot.com/',
    feedUrl: 'https://schwitzsplinters.blogspot.com/feeds/posts/default',
    lang: 'en',
    description: '心智哲学家 Eric Schwitzgebel 关于内省可靠性、AI 意识与现象学边界的独立博客。',
  },
  {
    id: 'intrinsic-perspective',
    title: 'The Intrinsic Perspective',
    author: 'Erik Hoel',
    domain: 'consciousness',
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
    siteUrl: 'https://thoughtforms.life/',
    feedUrl: 'https://thoughtforms.life/feed/',
    lang: 'en',
    description: '生物学家 Michael Levin 关于多元认知、形态发生智能与非神经系统心智的前沿思考。',
  },
  {
    id: 'aeon-essays',
    title: 'Aeon',
    author: 'Aeon Contributors',
    domain: 'consciousness',
    siteUrl: 'https://aeon.co/',
    feedUrl: 'https://aeon.co/feed.rss',
    lang: 'en',
    description: '汇聚全球哲学家、认知科学家与思想者的深度意识与哲学长文。',
  },
  {
    id: 'daily-nous',
    title: 'Daily Nous',
    author: 'Justin Weinberg',
    domain: 'consciousness',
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
    siteUrl: 'https://conscienceandconsciousness.com/',
    feedUrl: 'https://conscienceandconsciousness.com/feed/',
    lang: 'en',
    description: '哲学家 Philip Goff 关于泛心论、物理主义局限与意识难问题的公开辩论。',
  },

  // 7. 政治 (politics)
  {
    id: 'scholars-stage',
    title: "The Scholar's Stage",
    author: 'Tanner Greer',
    domain: 'politics',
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
    siteUrl: 'https://crookedtimber.org/',
    feedUrl: 'https://crookedtimber.org/feed/',
    lang: 'en',
    description: '跨国政治哲学、社会理论与公共政策学者运营二十余年的独立合著博客。',
  },
  {
    id: 'chartbook',
    title: 'Chartbook',
    author: 'Adam Tooze',
    domain: 'politics',
    siteUrl: 'https://adamtooze.substack.com/',
    feedUrl: 'https://adamtooze.substack.com/feed',
    lang: 'en',
    description: '哥伦比亚大学历史学家 Adam Tooze 关于地缘政治、能源转型与全球宏观政治经济的深度通讯。',
  },
  {
    id: 'noahpinion',
    title: 'Noahpinion',
    author: 'Noah Smith',
    domain: 'politics',
    siteUrl: 'https://www.noahpinion.blog/',
    feedUrl: 'https://www.noahpinion.blog/feed',
    lang: 'en',
    description: '产业政策、贸易格局、宏观政治经济学与东亚现代化的高频实证专栏。',
  },
  {
    id: 'dan-wang',
    title: 'Dan Wang',
    author: 'Dan Wang',
    domain: 'politics',
    siteUrl: 'https://danwang.co/',
    feedUrl: 'https://danwang.co/feed/',
    lang: 'en',
    description: '技术制造、国家能力、工业文化与年度观察长信的极简个人网站。',
  },
  {
    id: 'palladium-mag',
    title: 'Palladium Magazine',
    author: 'Palladium Contributors',
    domain: 'politics',
    siteUrl: 'https://www.palladiummag.com/',
    feedUrl: 'https://www.palladiummag.com/feed/',
    lang: 'en',
    description: '探讨国家治理结构、技术主权与长期制度演化的独立思想刊物。',
  },
  {
    id: 'slow-boring',
    title: 'Slow Boring',
    author: 'Matthew Yglesias',
    domain: 'politics',
    siteUrl: 'https://www.slowboring.com/',
    feedUrl: 'https://www.slowboring.com/feed',
    lang: 'en',
    description: '聚焦公共政策、住房交通、能源立法与制度设计的独立政治评论通讯。',
  },
  {
    id: 'duck-of-minerva',
    title: 'Duck of Minerva',
    author: 'Duck of Minerva Collective',
    domain: 'politics',
    siteUrl: 'https://www.duckofminerva.com/',
    feedUrl: 'https://www.duckofminerva.com/feed/',
    lang: 'en',
    description: '国际关系与世界政治学者合著的独立学术公共讨论平台。',
  },
  {
    id: 'war-on-the-rocks',
    title: 'War on the Rocks',
    author: 'War on the Rocks Contributors',
    domain: 'politics',
    siteUrl: 'https://warontherocks.com/',
    feedUrl: 'https://warontherocks.com/feed/',
    lang: 'en',
    description: '国家安全、外交政策与地缘战略一线研究者撰写的深度分析平台。',
  },
  {
    id: 'overcoming-bias',
    title: 'Overcoming Bias',
    author: 'Robin Hanson',
    domain: 'politics',
    siteUrl: 'https://www.overcomingbias.com/',
    feedUrl: 'https://www.overcomingbias.com/feed',
    lang: 'en',
    description: '经济学家 Robin Hanson 关于预测市场、制度激励与社会协调机制的独立博客。',
  },
  {
    id: 'chinatalk',
    title: 'ChinaTalk',
    author: 'Jordan Schneider',
    domain: 'politics',
    siteUrl: 'https://www.chinatalk.media/',
    feedUrl: 'https://www.chinatalk.media/feed',
    lang: 'en',
    description: '聚焦技术地缘政治、半导体产业链与跨国政策文献翻译分析的独立媒体。',
  },

  // 8. 历史 (history)
  {
    id: 'acoup',
    title: 'A Collection of Unmitigated Pedantry',
    author: 'Bret Devereaux',
    domain: 'history',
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
    siteUrl: 'https://www.exurbe.com/',
    feedUrl: 'https://www.exurbe.com/feed/',
    lang: 'en',
    description: '芝加哥大学历史学家 Ada Palmer 关于文艺复兴、审查制度史与思想史的长文博客。',
  },
  {
    id: 'res-obscura',
    title: 'Res Obscura',
    author: 'Benjamin Breen',
    domain: 'history',
    siteUrl: 'https://resobscura.substack.com/',
    feedUrl: 'https://resobscura.substack.com/feed',
    lang: 'en',
    description: '历史学家 Benjamin Breen 挖掘近代早期科学史、药物史与被遗忘档案的独立专栏。',
  },
  {
    id: 'sententiae-antiquae',
    title: 'Sententiae Antiquae',
    author: 'Joel Christensen',
    domain: 'history',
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
    siteUrl: 'https://earlyamericanists.com/',
    feedUrl: 'https://earlyamericanists.com/feed/',
    lang: 'en',
    description: '由青年历史学者合著的早期美洲史、大西洋世界与史学方法论独立博客。',
  },
  {
    id: 'the-history-blog',
    title: 'The History Blog',
    author: 'Livius Drusus',
    domain: 'history',
    siteUrl: 'https://www.thehistoryblog.com/',
    feedUrl: 'https://www.thehistoryblog.com/feed',
    lang: 'en',
    description: '持续追踪考古新发现、古文物修复与一手历史档案的经典独立博客。',
  },
  {
    id: 'the-ruffian',
    title: 'The Ruffian',
    author: 'Ian Leslie',
    domain: 'history',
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
    id: 'kagi-small-web',
    name: 'Kagi Small Web',
    url: 'https://kagi.com/smallweb/',
    discoveryEndpoint: 'https://raw.githubusercontent.com/kagisearch/smallweb/main/smallweb.txt',
    kind: 'rss-directory',
    description: 'Kagi 维护的全球纯个人独立博客 RSS 池（公开 GitHub Feed 列表与随机探索流）。',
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
  {
    id: 'bear-blog',
    name: 'Bear Blog Discover',
    url: 'https://bearblog.dev/discover/',
    discoveryEndpoint: 'https://bearblog.dev/',
    kind: 'indie-platform',
    description: '极简无追踪独立博客平台 Bear Blog 的实时发现流与社区索引。',
  },
];

function isLikelyFeedXml(body, contentType = '') {
  const head = body.slice(0, 4000).trimStart();
  const hasXmlMarkers =
    /<rss[\s>]/i.test(head) ||
    /<feed[\s>]/i.test(head) ||
    /<rdf:RDF[\s>]/i.test(head) ||
    /<channel[\s>]/i.test(head) ||
    (head.startsWith('<?xml') && /<(item|entry)[\s>]/i.test(body.slice(0, 20000)));
  const isHtmlOnly = /^<!doctype\s+html/i.test(head) || /^<html[\s>]/i.test(head);
  if (isHtmlOnly && !hasXmlMarkers) return false;
  if (hasXmlMarkers) return true;
  return /xml|rss|atom/i.test(contentType) && /<(item|entry|channel|feed)/i.test(body.slice(0, 20000));
}

async function probeUrl(url, expectFeed = true) {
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
      ok: res.status === 200 && validFeed,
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
          `      <outline type="rss" text="${escapeXml(s.title)}" title="${escapeXml(s.title)}" xmlUrl="${escapeXml(s.feedUrl)}" htmlUrl="${escapeXml(s.siteUrl)}" description="${escapeXml(s.description)}" />`
      )
      .join('\n');
    return `    <outline text="${escapeXml(`${d.zh} (${d.en})`)}" title="${escapeXml(`${d.zh} (${d.en})`)}">\n${children}\n    </outline>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head>
    <title>kraftwerk.site — Verified Independent Blog Seed Sources</title>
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
    console.log(`Probing ${CANDIDATE_SOURCES.length} candidate RSS/Atom sources + ${SMALL_WEB_INDEXES.length} Small Web indexes...`);
    const probedSources = await mapConcurrent(CANDIDATE_SOURCES, 8, async (src) => {
      const probe = await probeUrl(src.feedUrl, true);
      return { ...src, probe };
    });

    const verifiedSources = [];
    const droppedSources = [];
    for (const item of probedSources) {
      if (item.probe.ok) {
        verifiedSources.push({
          id: item.id,
          title: item.title,
          author: item.author,
          domain: item.domain,
          siteUrl: item.siteUrl,
          feedUrl: item.probe.finalUrl || item.feedUrl,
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
          feedUrl: item.feedUrl,
          status: item.probe.status,
          error: item.probe.error || (item.probe.validFeed ? 'non-200' : 'invalid-feed-xml'),
        });
      }
    }

    // Balance: keep up to 6 per domain (aiming for 40-48 verified total)
    const perDomainCount = new Map(DOMAINS.map((d) => [d.id, 0]));
    const balanced = [];
    for (const s of verifiedSources) {
      const c = perDomainCount.get(s.domain) || 0;
      if (c < 6) {
        balanced.push(s);
        perDomainCount.set(s.domain, c + 1);
      }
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
      schemaVersion: '1.0',
      generatedAt: verifiedAt,
      totalSources: balanced.length,
      domains: DOMAINS,
      domainDistribution: Object.fromEntries(perDomainCount),
      smallWebIndexes: probedIndexes,
      sources: balanced,
    };
    fs.writeFileSync(JSON_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    fs.writeFileSync(OPML_PATH, buildOpml(balanced, verifiedAt), 'utf8');

    console.log(`\nVerified & wrote ${balanced.length} live RSS/Atom sources (dropped ${droppedSources.length} candidates):`);
    for (const d of DOMAINS) {
      console.log(`  - ${d.zh} (${d.id}): ${perDomainCount.get(d.id)}`);
    }
    if (droppedSources.length > 0) {
      console.log('\nDropped candidates:');
      for (const dr of droppedSources) {
        console.log(`  x [${dr.domain}] ${dr.id} (${dr.status} ${dr.error}) -> ${dr.feedUrl}`);
      }
    }
    console.log('\nSmall Web indexes:');
    for (const idxItem of probedIndexes) {
      console.log(`  ${idxItem.verifiedOk ? '✓' : '!'} ${idxItem.name} (${idxItem.verifiedHttpStatus}) -> ${idxItem.discoveryEndpoint}`);
    }
    return;
  }

  // Check mode: verify existing data/seed-sources.json
  const raw = JSON.parse(fs.readFileSync(JSON_PATH, 'utf8'));
  const results = await mapConcurrent(raw.sources, 8, async (src) => {
    const probe = await probeUrl(src.feedUrl, true);
    return { src, probe };
  });
  const alive = results.filter((r) => r.probe.ok);
  const dead = results.filter((r) => !r.probe.ok);
  console.log(`Seed verification: ${alive.length}/${results.length} live HTTP 200 valid RSS/Atom feeds.`);
  for (const d of dead) {
    console.log(`  FAIL [${d.src.domain}] ${d.src.id}: status=${d.probe.status} err=${d.probe.error || 'invalid-xml'} (${d.src.feedUrl})`);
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
