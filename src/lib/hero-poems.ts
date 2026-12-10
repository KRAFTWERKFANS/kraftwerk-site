/**
 * Pure, zero-dependency Hero poem pool & caption formatter for kraftwerk.site.
 *
 * Strictly formats Hero captions as:
 *   `NO. xxx · YYYY-MM-DD — <一句对应 Hero 画面的诗句>`
 *
 * Every per-date pool is written directly from the actual rendered Hero plate
 * (2026-12-05 .. 2026-12-09), paired with a restrained universal fallback pool
 * for future editions (2026-12-10+).
 */

export const HERO_POEM_CAPTION_RE = /^NO\.\s*\d+\s*·\s*\d{4}-\d{2}-\d{2}\s*—\s*.+/;

const FOUNDING_ISSUE_DATE_MS = Date.parse('2026-12-05T00:00:00Z');
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MECHANICAL_CAPTION_RE = /(?:墨比斯清线|全景横幅|Ligne Claire|Panorama)/i;

export const HERO_POEMS_BY_DATE: Readonly<Record<string, readonly string[]>> = Object.freeze({
  '2026-12-05': Object.freeze([
    '卫城风歇处，一朵孤云只为石盆落雨。',
    '斜阳拉长排队者的影，古碑默记人间守望。',
    '旱坡尽头白帐成行，细水一缕安顿整座城邦。',
    '暮色漫过石阶与长队，沉默比喧哗更接近答案。',
  ]),
  '2026-12-06': Object.freeze([
    '四枚几何悬于荒原，水渠在尘土里画下圆。',
    '苍白低日照见孤影，一道细光立在形骸之外。',
    '砖城静卧沙海，宇宙的尺规无声掠过天际。',
    '万物各有边角，唯有静默与光柱同高。',
  ]),
  '2026-12-07': Object.freeze([
    '三桅船驶离落日，天际金环在暗海投下回声。',
    '礁岸孤客久立暮色，看旧帆穿过星轨的微光。',
    '海面平静如未写之页，一轮金环倾斜过黄昏。',
    '长风送孤帆入深蓝，远方比日落更亮一寸。',
  ]),
  '2026-12-08': Object.freeze([
    '竹简上字块微浮，雾谷银线正穿过旧山河。',
    '晨雾漫过城垣与线杆，古墨在苔石上尚有余温。',
    '十二字悬于笔砚之间，远峰在金雾里缓缓苏醒。',
    '一端是竹简清墨，一端是纵横云雾的电波。',
  ]),
  '2026-12-09': Object.freeze([
    '盐碱裂土引来一渠清泉，苍穹八角星映出同一座石屋。',
    '木栅守着低日长影，沙丘深处有细水穿过荒原。',
    '抬头是八角星窗，低头仍是盐原与一脉活水。',
    '风止于裂土与茅檐，远山把斜阳折进浅渠。',
  ]),
});

export const DEFAULT_HERO_POEMS: readonly string[] = Object.freeze([
  '纸面微明，风过沙原留下一线远景。',
  '斜阳沉入地平线，世界在静默处显出轮廓。',
  '一脉清水穿过荒原，群山与长影各自安放。',
  '在喧嚣退潮之后，目光才真正抵达远方。',
]);

export function normalizeHeroDate(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  const clean = raw.trim().slice(0, 10);
  return ISO_DATE_RE.test(clean) ? clean : '';
}

export function deriveIssueNumberFromDate(date?: string | null): string {
  const clean = normalizeHeroDate(date);
  if (!clean) return 'NO. 001';
  const ms = Date.parse(`${clean}T00:00:00Z`);
  if (!Number.isFinite(ms)) return 'NO. 001';
  const num = Math.max(1, Math.round((ms - FOUNDING_ISSUE_DATE_MS) / 86_400_000) + 1);
  return `NO. ${String(num).padStart(3, '0')}`;
}

export function normalizeHeroIssueNumber(
  rawIssue?: string | null,
  date?: string | null
): string {
  const trimmed = typeof rawIssue === 'string' ? rawIssue.trim() : '';
  if (trimmed) {
    const match = trimmed.match(/^(?:NO\.?\s*)?0*(\d+)$/i);
    if (match) {
      return `NO. ${String(Number(match[1])).padStart(3, '0')}`;
    }
    return trimmed;
  }
  return deriveIssueNumberFromDate(date);
}

export function isMechanicalHeroCaption(raw?: string | null): boolean {
  if (typeof raw !== 'string') return true;
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (MECHANICAL_CAPTION_RE.test(trimmed)) return true;
  return !HERO_POEM_CAPTION_RE.test(trimmed);
}

export function getHeroPoemPool(date?: string | null): readonly string[] {
  const clean = normalizeHeroDate(date);
  if (clean && HERO_POEMS_BY_DATE[clean]?.length) {
    return HERO_POEMS_BY_DATE[clean];
  }
  return DEFAULT_HERO_POEMS;
}

export function pickHeroPoem(
  date?: string | null,
  randomFn?: () => number
): string {
  const pool = getHeroPoemPool(date);
  if (!randomFn || pool.length <= 1) {
    return pool[0];
  }
  const r = randomFn();
  const clamped = Number.isFinite(r) ? Math.min(0.9999999999, Math.max(0, r)) : 0;
  return pool[Math.floor(clamped * pool.length)] ?? pool[0];
}

export function formatHeroCaption(options: {
  issueNumber?: string | null;
  date?: string | null;
  poem?: string | null;
}): string {
  const date = normalizeHeroDate(options.date) || '2026-12-09';
  const issue = normalizeHeroIssueNumber(options.issueNumber, date);
  const poem =
    typeof options.poem === 'string' && options.poem.trim()
      ? options.poem.trim()
      : pickHeroPoem(date);
  return `${issue} · ${date} — ${poem}`;
}

export function resolveHeroCaption(options: {
  issueNumber?: string | null;
  date?: string | null;
  explicitCaption?: string | null;
  randomFn?: () => number;
}): string {
  const cleanDate = normalizeHeroDate(options.date);
  const hasCuratedPool = Boolean(cleanDate && HERO_POEMS_BY_DATE[cleanDate]?.length);
  const explicit =
    typeof options.explicitCaption === 'string' ? options.explicitCaption.trim() : '';

  if (explicit && !hasCuratedPool && !isMechanicalHeroCaption(explicit)) {
    return explicit;
  }

  return formatHeroCaption({
    issueNumber: options.issueNumber,
    date: cleanDate,
    poem: pickHeroPoem(cleanDate, options.randomFn),
  });
}
