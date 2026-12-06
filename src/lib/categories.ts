export type DomainId =
  | 'art-music'
  | 'film'
  | 'finance'
  | 'tech'
  | 'science'
  | 'psychology'
  | 'consciousness'
  | 'politics'
  | 'history';

export interface DomainMeta {
  id: DomainId;
  index: string;
  zh: string;
  en: string;
  description: string;
}

export const DOMAINS: readonly DomainMeta[] = [
  {
    id: 'art-music',
    index: '01',
    zh: '艺术音乐',
    en: 'Art & Music',
    description: '视觉文化、音乐理论、声音艺术、装帧工艺与独立美学批评。',
  },
  {
    id: 'film',
    index: '02',
    zh: '电影',
    en: 'Film',
    description: '场面调度、剪辑文法、作者电影与世界影史的细读与再发现。',
  },
  {
    id: 'finance',
    index: '03',
    zh: '金融',
    en: 'Finance',
    description: '商业模式、金融制度、经济史与产业结构，远离短期炒股行情噪音。',
  },
  {
    id: 'tech',
    index: '04',
    zh: '科技',
    en: 'Tech',
    description: 'AI 工程、软件架构、产品生态、计算基础设施与技术范式演进。',
  },
  {
    id: 'science',
    index: '05',
    zh: '科学',
    en: 'Science',
    description: '基础物理、生命科学、数学前沿、科研方法论与科学史深读。',
  },
  {
    id: 'psychology',
    index: '06',
    zh: '心理学',
    en: 'Psychology',
    description: '讲「机制」：认知偏差、行为机制、实验心理、记忆决策与神经行为学。',
  },
  {
    id: 'consciousness',
    index: '07',
    zh: '意识',
    en: 'Consciousness',
    description: '讲「是什么」：主观体验、感质（Qualia）、心身问题、意识本体论与现象学。',
  },
  {
    id: 'politics',
    index: '08',
    zh: '政治',
    en: 'Politics',
    description: '制度能力、战略文化、公共政策与技术地缘政治。',
  },
  {
    id: 'history',
    index: '09',
    zh: '历史',
    en: 'History',
    description: '一手档案、前现代物质条件、技术发明史与思想谱系。',
  },
] as const;

export const DOMAIN_MAP: ReadonlyMap<DomainId, DomainMeta> = new Map(
  DOMAINS.map((d) => [d.id, d])
);

export function normalizeDomainId(id: string): DomainId {
  if (id === 'emerging' || id === 'new-things') return 'tech';
  return DOMAIN_MAP.has(id as DomainId) ? (id as DomainId) : 'tech';
}

export function getDomainMeta(id: string): DomainMeta {
  const normalized = id === 'emerging' || id === 'new-things' ? 'tech' : id;
  return (
    DOMAIN_MAP.get(normalized as DomainId) ?? {
      id: 'tech',
      index: '00',
      zh: id,
      en: id,
      description: '',
    }
  );
}
