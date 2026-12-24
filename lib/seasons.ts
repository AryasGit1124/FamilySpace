/**
 * 季节划分：按开课 / 结课日期把课表归类到春夏秋冬，
 * 周课表据此切换查看对应季节区间内的课程。
 *
 * 月份约定（与国内季节习惯一致）：
 *   春：3 ~ 5 月
 *   夏：6 ~ 8 月
 *   秋：9 ~ 11 月
 *   冬：12 月 ~ 次年 2 月（跨年）
 *
 * 一门课的有效期只要与某季节区间有重叠，就会在该季节视图中出现；
 * 没有起止日期的「长期」课程在所有季节都可见。
 */

export type SeasonKey = 'spring' | 'summer' | 'autumn' | 'winter'

export type SeasonDef = { key: SeasonKey; label: string }

export const SEASONS: SeasonDef[] = [
  { key: 'spring', label: '春' },
  { key: 'summer', label: '夏' },
  { key: 'autumn', label: '秋' },
  { key: 'winter', label: '冬' },
]

export type SeasonRange = {
  /** 季节开始日期 YYYY-MM-DD */
  start: string
  /** 季节结束日期 YYYY-MM-DD */
  end: string
  /** 展示文案，如「2027 春季」 */
  label: string
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 某月的最后一天（month 为 1-based） */
function lastDayOfMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate()
}

/** 取某季节在某年份的起止区间；冬季跨年，end 落到下一年 2 月底 */
export function getSeasonRange(season: SeasonKey, year: number): SeasonRange {
  switch (season) {
    case 'spring':
      return { start: `${year}-03-01`, end: `${year}-05-31`, label: `${year} 春季` }
    case 'summer':
      return { start: `${year}-06-01`, end: `${year}-08-31`, label: `${year} 夏季` }
    case 'autumn':
      return { start: `${year}-09-01`, end: `${year}-11-30`, label: `${year} 秋季` }
    case 'winter': {
      const endYear = year + 1
      const lastFeb = lastDayOfMonth(endYear, 2)
      return {
        start: `${year}-12-01`,
        end: `${endYear}-02-${pad2(lastFeb)}`,
        label: `${year} 冬季`,
      }
    }
  }
}

/** 某日期属于哪个季节；1、2 月归到上一年的冬季 */
export function seasonOfDate(dateStr: string): { season: SeasonKey; year: number } {
  // 取正午解析，规避时区边界把日期推回前一天
  const d = new Date(`${dateStr}T12:00:00`)
  const year = d.getFullYear()
  const month = d.getMonth() + 1
  if (month >= 3 && month <= 5) return { season: 'spring', year }
  if (month >= 6 && month <= 8) return { season: 'summer', year }
  if (month >= 9 && month <= 11) return { season: 'autumn', year }
  return { season: 'winter', year: month === 12 ? year : year - 1 }
}

/** 课程有效期是否与季节区间重叠（空日期视为长期，永远重叠） */
export function scheduleOverlapsSeason(
  row: { start_date?: string | null; end_date?: string | null },
  range: { start: string; end: string },
): boolean {
  const start = row.start_date ? String(row.start_date).slice(0, 10) : null
  const end = row.end_date ? String(row.end_date).slice(0, 10) : null
  if (start && start > range.end) return false
  if (end && end < range.start) return false
  return true
}

/** 汇总所有课表涉及的年份（起止日期的年份 + 当前年份），用于年份导航 */
export function collectScheduleYears(
  rows: { start_date?: string | null; end_date?: string | null }[],
): number[] {
  const set = new Set<number>()
  set.add(new Date().getFullYear())
  for (const row of rows) {
    for (const value of [row.start_date, row.end_date]) {
      if (!value) continue
      const year = Number(String(value).slice(0, 4))
      if (!Number.isNaN(year)) set.add(year)
    }
  }
  return Array.from(set).sort((a, b) => a - b)
}
