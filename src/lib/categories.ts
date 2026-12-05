export type DomainId =
  | 'art-music'
  | 'film'
  | 'finance'
  | 'emerging'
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
    description: '清算基础设施、估值框架、行为金融与长期资本史。',
  },
  {
    id: 'emerging',
    index: '04',
    zh: '新事物',
    en: 'Emerging',
    description: '工程实证、新媒介界面、技术进步史与未命名的新范式。',
  },
  {
    id: 'psychology',
    index: '05',
    zh: '心理学',
    en: 'Psychology',
    description: '社会认知、实验方法论、决策偏差与人类动机解剖。',
  },
  {
    id: 'consciousness',
    index: '06',
    zh: '意识',
    en: 'Consciousness',
    description: '心智哲学、感质几何、因果涌现与非神经系统的认知边界。',
  },
  {
    id: 'politics',
    index: '07',
    zh: '政治',
    en: 'Politics',
    description: '制度能力、战略文化、公共政策与技术地缘政治。',
  },
  {
    id: 'history',
    index: '08',
    zh: '历史',
    en: 'History',
    description: '一手档案、前现代物质条件、技术发明史与思想谱系。',
  },
] as const;

export const DOMAIN_MAP: ReadonlyMap<DomainId, DomainMeta> = new Map(
  DOMAINS.map((d) => [d.id, d])
);

export function getDomainMeta(id: string): DomainMeta {
  return (
    DOMAIN_MAP.get(id as DomainId) ?? {
      id: 'emerging',
      index: '00',
      zh: id,
      en: id,
      description: '',
    }
  );
}
