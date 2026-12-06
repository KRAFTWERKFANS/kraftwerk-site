export const SITE = {
  name: '智站-Be wise up',
  brandZh: '智站',
  brandEn: 'Be wise up',
  domain: 'kraftwerk.site',
  url: 'https://kraftwerk.site',
  title: '智站-Be wise up',
  description:
    '安静、克制、高信息密度的个人独立写作站与八大板块持续精选文库：横跨主流深度媒体与独立博客，全天候自动挖掘，仅收录 >9.0/10 一手洞察。',
  author: '智站-Be wise up',
  language: 'zh-CN',
  picksThreshold: 9.0,
  picksDailyLimit: 200,
  picksPerDomain: 10,
  picksPerDomainCap: 25,
} as const;

export const SIDEBAR_PRIMARY_ITEMS = [
  { href: '/', label: '首页', sub: 'Frontpage' },
  { href: '/writing/', label: '个人写作', sub: 'Essays' },
  { href: '/library/', label: '精选文库', sub: 'Library' },
] as const;

export const SIDEBAR_SECONDARY_ITEMS = [
  { href: '/about/', label: '关于', sub: 'About' },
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
