/**
 * History Rail Data Resolver & Multi-Scroll Archive Registry (V11)
 *
 * - Each curated issue (`src/data/picks/YYYY-MM-DD.json`) carries its own dedicated
 *   12-era `historyRail` (austere museum-plate narration + absurdist pen-and-watercolor scene).
 * - Preserves NO. 001 (`2026-12-05`) founding WebP scroll (`/mural/era-01..12.webp`) while
 *   automatically rendering per-edition static 800x600 SVG illustrations (`/mural/editions/<date>-01..12.svg`)
 *   for NO. 002, NO. 003, and all future Worker-generated editions (`NO. 004`, `NO. 005`, ...).
 * - Also ships a curated rotating fallback pool so client-side Beijing date sync never stalls.
 */

import {
  getAllPickIssues,
  getLatestPickIssue,
  getPickIssueByDate,
  type DailyPickIssue,
  type HistoryRailEdition,
  type HistoryRailEra,
} from './picks';
import { resolveDailyMuralPanel } from './daily-art';

export interface ResolvedHistoryRailEra extends HistoryRailEra {
  image: string;
  fallbackImage: string;
  isDailyMoebius?: boolean;
}

export interface ResolvedHistoryRail extends HistoryRailEdition {
  eras: ResolvedHistoryRailEra[];
}

export interface StaticHistoryRailSvgSpec {
  slug: string;
  scene: string;
  seed: string;
  title: string;
}

const FOUNDING_NO001_ERAS: HistoryRailEra[] = [
  {
    id: 'era-01',
    year: '40,000 BC',
    title: '火与工具',
    description: '人类以打制石器与取火脱离自然节律，技术与叙事自此同行。',
    scene: 'alchemist:prism:stars',
    image: '/mural/era-01.webp',
    alt: '钢笔水彩插画：原始人敲石取火与史前工具的幽默素描',
    relatedDomain: 'history',
  },
  {
    id: 'era-02',
    year: '3200 BC',
    title: '泥板与书写',
    description: '美索不达米亚楔形文字将记忆刻于泥土，文明首次拥有可累积的外部存储。',
    scene: 'historian:typewriter:clouds',
    image: '/mural/era-02.webp',
    alt: '钢笔水彩插画：苏美尔泥板书写与阶梯神塔的无厘头素描',
    relatedDomain: 'history',
  },
  {
    id: 'era-03',
    year: '400 BC',
    title: '广场与辩证法',
    description: '雅典城邦把公共追问化作哲学传统，理性开始审视自身的边界。',
    scene: 'philosopher:pedestal:paper-planes',
    image: '/mural/era-03.webp',
    alt: '钢笔水彩插画：古典雅典广场哲人辩论与荒诞细节的素描',
    relatedDomain: 'consciousness',
  },
  {
    id: 'era-04',
    year: '100 AD',
    title: '工程与法权',
    description: '渡槽、道路与成文法构筑起跨地域的秩序与公共生活基础设施。',
    scene: 'bureaucrat:scales:curtain',
    image: '/mural/era-04.webp',
    alt: '钢笔水彩插画：罗马渡槽倾注茶水的幽默工程素描',
    relatedDomain: 'politics',
  },
  {
    id: 'era-05',
    year: '1250',
    title: '经院与手抄本',
    description: '修道院抄写室在封闭与辩难之间保存古典文献，等待下一次思想松动。',
    scene: 'scholar:arch-library:floating-hand',
    image: '/mural/era-05.webp',
    alt: '钢笔水彩插画：中世纪经院学者与手抄本抄写室的奇趣素描',
    relatedDomain: 'history',
  },
  {
    id: 'era-06',
    year: '1450',
    title: '活字印刷',
    description: '金属活字打破知识垄断，独立出版与公共舆论由此成为可能。',
    scene: 'goose:typewriter:birds',
    image: '/mural/era-06.webp',
    alt: '钢笔水彩插画：古腾堡活字印刷机喷涌书页的幽默素描',
    relatedDomain: 'art-music',
  },
  {
    id: 'era-07',
    year: '1609',
    title: '望远镜与观测',
    description: '经验观测取代权威臆断，人类第一次以精密仪器重绘宇宙尺度。',
    scene: 'physicist:telescope:orbit',
    image: '/mural/era-07.webp',
    alt: '钢笔水彩插画：天文望远镜观测奇异星空的无厘头素描',
    relatedDomain: 'science',
  },
  {
    id: 'era-08',
    year: '1687',
    title: '定律与现代金融',
    description: '万有引力与近代金融制度相继成形，世界开始被数学模型与预期定价。',
    scene: 'banker:scales:clockwork',
    image: '/mural/era-08.webp',
    alt: '钢笔水彩插画：万有引力苹果与近代金融曲线交织的幽默素描',
    relatedDomain: 'finance',
  },
  {
    id: 'era-09',
    year: '1927',
    title: '电影与现代主义',
    description: '胶片、包豪斯与工业美学重塑时空感知，艺术进入机械复制时代。',
    scene: 'director:miniature:spotlight',
    image: '/mural/era-09.webp',
    alt: '钢笔水彩插画：电影胶片与现代主义几何的荒诞素描',
    relatedDomain: 'film',
  },
  {
    id: 'era-10',
    year: '1974',
    title: '电子合成与信息论',
    description: '振荡器、晶体管与信息论改写了声音与符号的生成方式。',
    scene: 'musician:gramophone:bubbles',
    image: '/mural/era-10.webp',
    alt: '钢笔水彩插画：模拟电子合成器与示波器波形的奇趣素描',
    relatedDomain: 'tech',
  },
  {
    id: 'era-11',
    year: '1990s',
    title: '意识与认知前沿',
    description: '当计算逼近智能，哲学与神经科学重新追问主观体验的本质。',
    scene: 'philosopher:mirror:stairs',
    image: '/mural/era-11.webp',
    alt: '钢笔水彩插画：意识哲学与认知前沿意象的无厘头素描',
    relatedDomain: 'consciousness',
  },
  {
    id: 'era-12',
    year: 'NOW',
    title: '独立纸页与长久思考',
    description: '在算法喧嚣之外，以缓慢筛选与长文书写重建一座安静的思想档案馆。',
    scene: 'reader:arch-library:clouds',
    image: '/mural/era-12.webp',
    alt: '钢笔水彩插画：独立纸页、书籍与安静档案馆的幽默素描',
    relatedDomain: 'history',
  },
];

export const ROTATING_FALLBACK_SCROLLS: Array<{
  poolId: string;
  themeTitle: string;
  subtitle: string;
  eras: HistoryRailEra[];
}> = [
  {
    poolId: 'pool-01',
    themeTitle: '地图、度量衡与远行之眼',
    subtitle: '从星盘测绘、航海钟到卫星遥感与知识图谱',
    eras: [
      { id: 'era-01', year: '240 BC', title: '亚历山大测地球', description: '埃拉托色尼仅凭两地夏至日影角度与步距，便以几何推理测出了地球周长。', scene: 'physicist:globe:stars', alt: '钢笔水彩插画：学者以日影与地球仪测量世界的荒诞素描', relatedDomain: 'science' },
      { id: 'era-02', year: '1300', title: '波特兰海图', description: '地中海航海家在羊皮纸上交织罗盘方位线，令海岸线首次摆脱神话走向实测。', scene: 'captain:clipper:birds', alt: '钢笔水彩插画：船长手持罗盘与奇趣海船的幽默素描', relatedDomain: 'history' },
      { id: 'era-03', year: '1569', title: '墨卡托投影', description: '为使恒向线化作直线，地图学家以极地变形换取了跨洋航行的几何确定性。', scene: 'historian:globe:curtain', alt: '钢笔水彩插画：史学家与球形地图幕布的荒诞素描', relatedDomain: 'history' },
      { id: 'era-04', year: '1761', title: '航海天文钟', description: '约翰·哈里森历经数十年打磨精密摆轮，终结了大洋上无法测定经度的漫长焦虑。', scene: 'banker:hourglass:clockwork', alt: '钢笔水彩插画：精密齿轮与沙漏计时的奇趣素描', relatedDomain: 'tech' },
      { id: 'era-05', year: '1799', title: '铂铱米原器', description: '大革命后的法国将长度锚定于子午线，现代科学与贸易由此获得统一尺度。', scene: 'bureaucrat:scales:stairs', alt: '钢笔水彩插画：官员用天平与阶梯度量尺度的幽默素描', relatedDomain: 'politics' },
      { id: 'era-06', year: '1854', title: '宽街霍乱地图', description: '约翰·斯诺在伦敦街区标出病例黑点，以空间统计揪出了被忽视的水泵污染源。', scene: 'detective:labyrinth:rain-umbrella', alt: '钢笔水彩插画：侦探在迷宫街区与雨伞云下追索线索的素描', relatedDomain: 'science' },
      { id: 'era-07', year: '1895', title: '电影院与铁道时间', description: '标准时区与二十四格每秒胶片并肩到来，人类首次将时间切分为统一机械节拍。', scene: 'director:miniature:spotlight', alt: '钢笔水彩插画：导演在聚光灯下调试微缩景片的幽默素描', relatedDomain: 'film' },
      { id: 'era-08', year: '1936', title: '伦敦地铁拓扑图', description: '亨利·贝克放弃真实地理距离改用电路图逻辑，重塑了现代信息设计的视觉语法。', scene: 'scholar:prism:paper-planes', alt: '钢笔水彩插画：学者研究折射线路与纸飞机的奇趣素描', relatedDomain: 'art-music' },
      { id: 'era-09', year: '1968', title: '地出影像', description: '阿波罗八号镜头中悬于漆黑宇宙的蓝白球体，让生态共同体成为直观视觉事实。', scene: 'rover:telescope:orbit', alt: '钢笔水彩插画：探测车用望远镜凝视轨道行星的幽默素描', relatedDomain: 'science' },
      { id: 'era-10', year: '1977', title: '旅行者金唱片', description: '巴赫赋格、鲸歌与数学图示被刻入镀金铜盘，成为人类寄向星际的文明漂流瓶。', scene: 'musician:gramophone:stars', alt: '钢笔水彩插画：乐师与星际留声机铜喇叭的荒诞素描', relatedDomain: 'art-music' },
      { id: 'era-11', year: '2012', title: '神经连接组测绘', description: '高分辨显微切片与算法追踪交汇，科学家开始绘制意识栖居其中的微观通路。', scene: 'philosopher:mirror:bubbles', alt: '钢笔水彩插画：哲人在镜前观测漂浮思维气泡的素描', relatedDomain: 'consciousness' },
      { id: 'era-12', year: 'NOW', title: '慢读坐标与思想星图', description: '在即时信息流之外，按主题与时间重新标定高密度长文，为思考留出纵深坐标系。', scene: 'reader:arch-library:clouds', alt: '钢笔水彩插画：安静拱门图书馆中低头阅读的幽默素描', relatedDomain: 'psychology' },
    ],
  },
  {
    poolId: 'pool-02',
    themeTitle: '契约、声音与公共记忆',
    subtitle: '从城邦档案馆、复调记谱到加密协议与独立出版',
    eras: [
      { id: 'era-01', year: '1750 BC', title: '法典石碑', description: '刻于玄武岩柱的成文条款首次向公众亮明裁决依据，权力自此面临文本约束。', scene: 'bureaucrat:pedestal:curtain', alt: '钢笔水彩插画：石碑底座与幕布后严肃官员的荒诞素描', relatedDomain: 'politics' },
      { id: 'era-02', year: '1025', title: '四线记谱法', description: '圭多将游移的歌声固定在平行线谱之间，音乐从此可以跨越地域精确重演。', scene: 'musician:prism:birds', alt: '钢笔水彩插画：乐师与飞鸟谱写旋律的奇趣素描', relatedDomain: 'art-music' },
      { id: 'era-03', year: '1494', title: '复式记账法', description: '帕乔利在威尼斯刊印借贷平衡法则，近代商业信用与资产负债表由此诞生。', scene: 'banker:scales:paper-planes', alt: '钢笔水彩插画：银行家在账目纸飞机间称量借贷平衡的素描', relatedDomain: 'finance' },
      { id: 'era-04', year: '1665', title: '哲学汇刊', description: '英国皇家学会创立同行评议与科学期刊，把私人通信转化为可检验的公共知识。', scene: 'scholar:typewriter:clouds', alt: '钢笔水彩插画：学者在云朵悬垂下校对期刊手稿的素描', relatedDomain: 'science' },
      { id: 'era-05', year: '1776', title: '分工与公共市场', description: '制针工坊揭示协作效率的秘密，也迫使社会重新界定契约自由与公共责任的边界。', scene: 'goose:trolley:clockwork', alt: '钢笔水彩插画：礼帽鹅推着齿轮货车的荒诞讽刺素描', relatedDomain: 'finance' },
      { id: 'era-06', year: '1877', title: '留声机锡箔筒', description: '声波振动首次被机械针尖刻入金属表面，逝去的声音从此脱离当下得以保存。', scene: 'robot:gramophone:bubbles', alt: '钢笔水彩插画：复古机械人与铜喇叭声波气泡的奇趣素描', relatedDomain: 'tech' },
      { id: 'era-07', year: '1922', title: '纪录片与现实之窗', description: '摄影机走出摄影棚凝视日常劳作与远方风土，影像开始承担公共见证的职责。', scene: 'director:telescope:spotlight', alt: '钢笔水彩插画：导演借望远镜与聚光灯观察世界的素描', relatedDomain: 'film' },
      { id: 'era-08', year: '1948', title: '香农信息熵', description: '贝尔实验室的一纸论文将噪声、编码与信道容量数学化，奠定数字通信基石。', scene: 'physicist:labyrinth:orbit', alt: '钢笔水彩插画：物理学家破解信息迷宫与轨道信号的素描', relatedDomain: 'tech' },
      { id: 'era-09', year: '1961', title: '城市街道之眼', description: '简·雅各布斯以日常步行观察反驳宏大规划，指出真正安全的街区源自丰富互动。', scene: 'detective:miniature:rain-umbrella', alt: '钢笔水彩插画：侦探在雨伞云下细察微缩街区的幽默素描', relatedDomain: 'politics' },
      { id: 'era-10', year: '1976', title: '公钥密码学', description: '无需事先密会即可建立安全信道，数学难题化作保护数字时代私人通信的锁钥。', scene: 'alchemist:satellite:stars', alt: '钢笔水彩插画：炼金术士调试星际密匙卫星的荒诞素描', relatedDomain: 'tech' },
      { id: 'era-11', year: '2001', title: '开放协作百科', description: '千万匿名编者遵循中立与可查证原则，证明松散志愿网络亦能维护公共知识库。', scene: 'judge-cat:arch-library:stairs', alt: '钢笔水彩插画：法官猫在阶梯图书馆审定词条的幽默素描', relatedDomain: 'history' },
      { id: 'era-12', year: 'NOW', title: '公共阅览与长久档案', description: '在短促热搜退潮之后，唯有清晰出处、克制编选与公开链接让思想保持可追溯。', scene: 'reader:teapot:floating-hand', alt: '钢笔水彩插画：茶壶与安静读者对坐翻页的奇趣素描', relatedDomain: 'consciousness' },
    ],
  },
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function hashDate(date: string): number {
  let h = 2166136261;
  for (let i = 0; i < date.length; i += 1) {
    h ^= date.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function resolveHistoryRailForIssue(
  issue?: DailyPickIssue,
  options: { isLatest?: boolean } = {}
): ResolvedHistoryRail {
  const latestDate = getLatestPickIssue()?.date;
  const isLatest = options.isLatest ?? Boolean(issue && latestDate && issue.date === latestDate);

  const rawPanels =
    issue?.historyRail && Array.isArray(issue.historyRail.eras) && issue.historyRail.eras.length === 12
      ? issue.historyRail.eras
      : issue?.historyRail && Array.isArray(issue.historyRail.panels) && issue.historyRail.panels.length === 12
        ? issue.historyRail.panels
        : null;

  if (issue?.historyRail && rawPanels) {
    const hr = issue.historyRail;
    const issueDate = hr.date || issue.date;
    return {
      issueNumber: hr.issueNumber || issue.issueNumber,
      date: issueDate,
      themeTitle: hr.themeTitle,
      subtitle: hr.subtitle,
      generatedBy: hr.generatedBy,
      eras: rawPanels.map((era, idx) => {
        const fallbackImage = era.image || `/mural/editions/${issue.date}-${pad2(idx + 1)}.svg`;
        const dailyPanel = resolveDailyMuralPanel(era, idx, issueDate, isLatest);
        return {
          ...era,
          id: era.id || `era-${pad2(idx + 1)}`,
          image: dailyPanel?.src || fallbackImage,
          fallbackImage,
          isDailyMoebius: Boolean(dailyPanel?.isDailyMoebius),
        };
      }),
    };
  }

  // Fallback for legacy NO. 001 without inline historyRail, or deterministic pool selection
  const date = issue?.date || '2026-12-05';
  const issueNumber = issue?.issueNumber || 'NO. 001';
  if (date === '2026-12-05') {
    return {
      issueNumber,
      date,
      themeTitle: '人类思想进程：从取火到独立纸页',
      subtitle: '创刊卷 · 十二座跨越四万年的文明坐标',
      generatedBy: 'founding-classic',
      eras: FOUNDING_NO001_ERAS.map((e, idx) => {
        const fallbackImage = e.image || `/mural/era-${pad2(idx + 1)}.webp`;
        return {
          ...e,
          image: fallbackImage,
          fallbackImage,
          isDailyMoebius: false,
        };
      }),
    };
  }

  const pool = ROTATING_FALLBACK_SCROLLS[hashDate(date) % ROTATING_FALLBACK_SCROLLS.length];
  return {
    issueNumber,
    date,
    themeTitle: pool.themeTitle,
    subtitle: pool.subtitle,
    generatedBy: `fallback:${pool.poolId}`,
    eras: pool.eras.map((e, idx) => {
      const fallbackImage = `/mural/editions/${pool.poolId}-${pad2(idx + 1)}.svg`;
      const dailyPanel = resolveDailyMuralPanel(e, idx, date, isLatest);
      return {
        ...e,
        image: dailyPanel?.src || fallbackImage,
        fallbackImage,
        isDailyMoebius: Boolean(dailyPanel?.isDailyMoebius),
      };
    }),
  };
}

export function getResolvedHistoryRail(issueDate?: string): ResolvedHistoryRail {
  const latest = getLatestPickIssue();
  const issue = issueDate ? getPickIssueByDate(issueDate) : latest;
  const resolvedIssue = issue ?? latest;
  const isLatest = !issueDate || Boolean(resolvedIssue && latest && resolvedIssue.date === latest.date);
  return resolveHistoryRailForIssue(resolvedIssue, { isLatest });
}

export function getAllResolvedHistoryRails(): ResolvedHistoryRail[] {
  const issues = getAllPickIssues();
  return issues.map((issue, idx) => resolveHistoryRailForIssue(issue, { isLatest: idx === 0 }));
}

/**
 * Enumerates every static SVG illustration that Astro must emit under `/mural/editions/<slug>.svg`.
 */
export function getStaticHistoryRailSvgSpecs(): StaticHistoryRailSvgSpec[] {
  const specs = new Map<string, StaticHistoryRailSvgSpec>();

  for (const issue of getAllPickIssues()) {
    const resolved = resolveHistoryRailForIssue(issue);
    resolved.eras.forEach((era, idx) => {
      const svgTarget = era.fallbackImage || era.image;
      const m = svgTarget.match(/^\/mural\/editions\/([a-z0-9-]+)\.svg$/i);
      if (m) {
        const slug = m[1];
        specs.set(slug, {
          slug,
          scene: era.scene,
          seed: `${issue.date}-${pad2(idx + 1)}`,
          title: `${era.year} ${era.title} — ${era.alt}`,
        });
      }
    });
  }

  for (const pool of ROTATING_FALLBACK_SCROLLS) {
    pool.eras.forEach((era, idx) => {
      const slug = `${pool.poolId}-${pad2(idx + 1)}`;
      specs.set(slug, {
        slug,
        scene: era.scene,
        seed: slug,
        title: `${era.year} ${era.title} — ${era.alt}`,
      });
    });
  }

  return Array.from(specs.values());
}

export function buildHistoryRailsClientManifest() {
  const editions = getAllResolvedHistoryRails();
  const pool = ROTATING_FALLBACK_SCROLLS.map((p) => ({
    poolId: p.poolId,
    themeTitle: p.themeTitle,
    subtitle: p.subtitle,
    eras: p.eras.map((e, idx) => ({
      id: e.id,
      year: e.year,
      title: e.title,
      description: e.description,
      image: `/mural/editions/${p.poolId}-${pad2(idx + 1)}.svg`,
      alt: e.alt,
    })),
  }));
  return {
    latestDate: editions[0]?.date || '',
    editions: editions.map((ed) => ({
      issueNumber: ed.issueNumber,
      date: ed.date,
      themeTitle: ed.themeTitle,
      subtitle: ed.subtitle,
      eras: ed.eras.map((e) => ({
        id: e.id,
        year: e.year,
        title: e.title,
        description: e.description,
        image: e.image,
        alt: e.alt,
      })),
    })),
    pool,
  };
}
