export const SITE = {
  name: 'KRAFTWERK.SITE',
  domain: 'kraftwerk.site',
  url: 'https://kraftwerk.site',
  title: 'kraftwerk.site — 独立写作与每日小网雷达',
  description:
    '瑞士网格索引与暖白纸感长文阅读的个人博客，以及每日自动扫描全网独立博客、仅收录 >9.0/10 思想与一手洞察的精选雷达。',
  author: 'Kraftwerk',
  language: 'zh-CN',
  picksThreshold: 9.0,
  picksDailyLimit: 5,
} as const;

export const NAV_ITEMS = [
  { href: '/writing', label: '写作', en: 'Writing' },
  { href: '/picks', label: '每日雷达', en: 'Daily Radar' },
  { href: '/studio', label: '发布', en: 'Studio' },
  { href: '/about', label: '关于', en: 'About' },
  { href: '/rss.xml', label: 'RSS', en: 'RSS' },
] as const;

export interface RubricDimension {
  key: 'originality' | 'evidence' | 'precision' | 'interdisciplinary' | 'longevity';
  zh: string;
  en: string;
  weight: number;
  weightLabel: string;
  criteria: string;
}

export const RUBRIC_DIMENSIONS: readonly RubricDimension[] = [
  {
    key: 'originality',
    zh: '思想原创性',
    en: 'Originality',
    weight: 0.25,
    weightLabel: '25%',
    criteria: '提出非显而易见的独立框架、反直觉假设或鲜明问题意识，拒绝二手汇总与新闻复述。',
  },
  {
    key: 'evidence',
    zh: '一手论据密度',
    en: 'Primary Evidence',
    weight: 0.25,
    weightLabel: '25%',
    criteria: '扎根档案文献、实证数据、一线实验、代码/田野记录或严谨推演，而非空洞观点堆砌。',
  },
  {
    key: 'precision',
    zh: '表达精确度',
    en: 'Precision',
    weight: 0.2,
    weightLabel: '20%',
    criteria: '概念边界清晰、语言克制且具辨识度，结构紧凑无水词与 SEO 模板腔。',
  },
  {
    key: 'interdisciplinary',
    zh: '跨学科洞察',
    en: 'Cross-Disciplinary',
    weight: 0.15,
    weightLabel: '15%',
    criteria: '能在历史、技术、艺术、心理、金融或政治之间建立有解释力的结构性连接。',
  },
  {
    key: 'longevity',
    zh: '时间穿透力',
    en: 'Longevity',
    weight: 0.15,
    weightLabel: '15%',
    criteria: '五年后重读依然保有启发与文献价值，独立于当日热搜与短期情绪周期。',
  },
] as const;
