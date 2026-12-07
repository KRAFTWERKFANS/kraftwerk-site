/**
 * Shared Beijing 20:00 (UTC 12:00, Asia/Shanghai UTC+8) Editorial Day-Rollover Utilities.
 *
 * Single source of truth used by Astro SSR pages/components, Cloudflare Worker
 * (workers/daily-curator), and automated verification tests.
 *
 * Editorial Day Rule (Asia/Shanghai, fixed UTC+8, no DST):
 *  - Every daily curated edition is published at 20:00 Beijing Time (12:00 UTC).
 *  - Active Editorial Date (frontend display, Cover / Hero / Vinyl / HistoryRail / Today label):
 *      * Beijing time >= 20:00 -> today's Beijing calendar date (YYYY-MM-DD)
 *      * Beijing time <  20:00 -> yesterday's Beijing calendar date (YYYY-MM-DD)
 *    Mathematically: (UTC + 8h) - 20h === UTC - 12h.
 *  - Staging Target Edition Date (Worker silent shard buffering):
 *      * Beijing time <  20:00 -> today's Beijing calendar date (tonight's 20:00 edition)
 *      * Beijing time >= 20:00 -> tomorrow's Beijing calendar date (tomorrow's 20:00 edition)
 *    Mathematically: (UTC + 8h) + 4h === UTC + 12h.
 *  - Real Live Clock: NEVER shifted — always uses pure Beijing time (UTC + 8h).
 */

export const BEIJING_UTC_OFFSET_HOURS = 8;
export const BEIJING_UTC_OFFSET_MS = BEIJING_UTC_OFFSET_HOURS * 3_600_000;
export const EDITORIAL_PUBLISH_HOUR_CST = 20;
export const EDITORIAL_PUBLISH_HOUR_UTC = 12;

export const EDITORIAL_SCHEDULE_SHORT_ZH = '每日 20:00（北京时间）更新';
export const EDITORIAL_SCHEDULE_FULL_ZH = '每日北京时间 20:00 更新';

export interface BeijingClockParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
  isoDate: string;
}

export interface EditionFreshnessLabel {
  zh: string;
  en: string;
  diffDays: number;
}

/**
 * Returns the real calendar date (YYYY-MM-DD) in Asia/Shanghai (UTC+8).
 */
export function getBeijingCalendarDate(nowMs = Date.now()): string {
  return new Date(nowMs + BEIJING_UTC_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Returns real (unshifted) Asia/Shanghai wall-clock parts for live clock & calendar display.
 */
export function getBeijingClockParts(nowMs = Date.now()): BeijingClockParts {
  const bj = new Date(nowMs + BEIJING_UTC_OFFSET_MS);
  const year = bj.getUTCFullYear();
  const month = bj.getUTCMonth() + 1;
  const day = bj.getUTCDate();
  return {
    year,
    month,
    day,
    hour: bj.getUTCHours(),
    minute: bj.getUTCMinutes(),
    second: bj.getUTCSeconds(),
    weekday: bj.getUTCDay(),
    isoDate: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

/**
 * Active editorial date using the 20:00 Asia/Shanghai day-rollover line:
 *  - Beijing <  20:00 -> yesterday YYYY-MM-DD
 *  - Beijing >= 20:00 -> today YYYY-MM-DD
 */
export function getActiveEditorialDate(nowMs = Date.now()): string {
  const shiftMs = (BEIJING_UTC_OFFSET_HOURS - EDITORIAL_PUBLISH_HOUR_CST) * 3_600_000; // -12h
  return new Date(nowMs + shiftMs).toISOString().slice(0, 10);
}

/**
 * Target edition date for Worker silent shard staging:
 *  - Beijing <  20:00 -> today YYYY-MM-DD (tonight's 20:00 issue)
 *  - Beijing >= 20:00 -> tomorrow YYYY-MM-DD (tomorrow's 20:00 issue)
 */
export function getStagingTargetEditionDate(nowMs = Date.now()): string {
  const shiftMs = (BEIJING_UTC_OFFSET_HOURS + (24 - EDITORIAL_PUBLISH_HOUR_CST)) * 3_600_000; // +12h
  return new Date(nowMs + shiftMs).toISOString().slice(0, 10);
}

/**
 * Target edition date for the 20:00 CST publish cron (`0 12 * * *`)
 * and 20:15 CST watchdog cron (`15 12 * * *`): always Beijing today YYYY-MM-DD.
 */
export function getPublishTargetEditionDate(nowMs = Date.now()): string {
  return getBeijingCalendarDate(nowMs);
}

/**
 * Converts a YYYY-MM-DD string into a deterministic UTC day serial integer.
 */
export function getEditorialDaySerial(isoDate: string): number {
  return Math.floor(Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`) / 86_400_000);
}

/**
 * Honest freshness label comparing an edition's date against the active 20:00 CST editorial date.
 */
export function getEditionFreshnessLabel(
  editionDate: string,
  activeEditorialDate: string
): EditionFreshnessLabel {
  const edMs = Date.parse(`${String(editionDate || '').slice(0, 10)}T00:00:00Z`);
  const activeMs = Date.parse(`${String(activeEditorialDate || '').slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(edMs) || Number.isNaN(activeMs)) {
    return { zh: '最新一期', en: 'LATEST EDITION', diffDays: 999 };
  }
  const diffDays = Math.round((activeMs - edMs) / 86_400_000);
  if (diffDays === 0) return { zh: '今日一期', en: 'TODAY’S EDITION', diffDays: 0 };
  if (diffDays === 1) return { zh: '昨日一期', en: 'YESTERDAY’S EDITION', diffDays: 1 };
  return { zh: '最新一期', en: 'LATEST EDITION', diffDays };
}
