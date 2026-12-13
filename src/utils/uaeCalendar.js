/**
 * UAE (Gulf, UTC+4, no daylight saving) calendar days, whatever the browser's own time zone.
 * Pure; every function takes the clock as an argument (a Date or ms) so it can be tested.
 * `new Date().toISOString().slice(0, 10)` is the UTC day, which is a day behind in UAE
 * from 00:00 to 04:00; use these instead for "today" and the quick ranges.
 */

export const UAE_OFFSET_MS = 4 * 3600_000
export const DAY_MS = 86_400_000

const ms = now => (now instanceof Date ? now.getTime() : Number(now))

/** "YYYY-MM-DD" of the UAE day that the instant `now` falls in. */
export const uaeDayOf = (now = new Date()) => new Date(ms(now) + UAE_OFFSET_MS).toISOString().slice(0, 10)

/** Unix seconds at 00:00 UAE of the UAE day `now` falls in: the start of "Today", whatever the browser's zone. */
export const uaeMidnightSec = (now = new Date()) => (Date.parse(`${uaeDayOf(now)}T00:00:00Z`) - UAE_OFFSET_MS) / 1000

/** A "YYYY-MM-DD" key moved by `n` calendar days (pure calendar maths, no time zone). */
export const shiftDay = (key, n) => new Date(Date.parse(`${key}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)

/** The UAE day `n` days before today (n = 0: today). */
export const uaeDaysAgo = (n, now = new Date()) => shiftDay(uaeDayOf(now), -n)

/** The UAE day `n` calendar months before today, clamped to that month's length. */
export function uaeMonthsAgo(n, now = new Date()) {
  const [y, m, d] = uaeDayOf(now).split('-').map(Number)
  const first = new Date(Date.UTC(y, m - 1 - n, 1))
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10)
}

/** { from, to } UAE days for the quick buttons, or null for 'custom'. Weeks start on Monday. */
export function uaeQuickRange(key, now = new Date()) {
  const today = uaeDayOf(now)
  const [y, m] = today.split('-')
  switch (key) {
    case 'today': return { from: today, to: today }
    case 'yesterday': return { from: shiftDay(today, -1), to: shiftDay(today, -1) }
    case 'thisWeek': {
      const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7
      return { from: shiftDay(today, -dow), to: today }
    }
    case 'lastWeek': {
      const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7
      return { from: shiftDay(today, -dow - 7), to: shiftDay(today, -dow - 1) }
    }
    case 'd7': return { from: shiftDay(today, -6), to: today }
    case 'd30': return { from: shiftDay(today, -29), to: today }
    case 'thisMonth': return { from: `${y}-${m}-01`, to: today }
    case 'lastMonth': {
      const first = new Date(Date.UTC(Number(y), Number(m) - 2, 1))
      const last = new Date(Date.UTC(Number(y), Number(m) - 1, 0))
      return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) }
    }
    default: return null
  }
}
