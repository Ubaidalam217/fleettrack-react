import { describe, it, expect } from 'vitest'
import { uaeDayOf, shiftDay, uaeDaysAgo, uaeMonthsAgo, uaeQuickRange, uaeMidnightSec } from './uaeCalendar'
import { presetDays } from './fuelReportKit'

// Instants written as UAE wall-clock time (UTC+4).
const uae = (y, mo, d, h = 0, mi = 0) => new Date(Date.UTC(y, mo - 1, d, h - 4, mi))

describe('uaeDayOf', () => {
  it('00:30 UAE is still the previous day in UTC but is the new UAE day', () => {
    const t = uae(2026, 12, 1, 0, 30)
    expect(t.toISOString().slice(0, 10)).toBe('2026-11-30') // the UTC day (the trap)
    expect(uaeDayOf(t)).toBe('2026-12-01')
  })
  it('23:30 UAE is the same UAE day', () => {
    expect(uaeDayOf(uae(2026, 12, 1, 23, 30))).toBe('2026-12-01')
  })
  it('month and year boundaries', () => {
    expect(uaeDayOf(uae(2027, 1, 1, 0, 5))).toBe('2027-01-01')
    expect(uaeDayOf(uae(2026, 12, 31, 23, 59))).toBe('2026-12-31')
    expect(uaeDayOf(uae(2028, 3, 1, 0, 1))).toBe('2028-03-01')
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28')
    expect(shiftDay('2028-03-01', -1)).toBe('2028-02-29')
  })
  it('accepts ms as well as a Date', () => {
    expect(uaeDayOf(uae(2026, 12, 1, 0, 30).getTime())).toBe('2026-12-01')
  })
})

describe('quick ranges at 00:30 UAE on 2026-12-01 (UTC still 30-11)', () => {
  const now = uae(2026, 12, 1, 0, 30)
  it('today / yesterday / d7 / d30 / this month / last month', () => {
    expect(uaeQuickRange('today', now)).toEqual({ from: '2026-12-01', to: '2026-12-01' })
    expect(uaeQuickRange('yesterday', now)).toEqual({ from: '2026-11-30', to: '2026-11-30' })
    expect(uaeQuickRange('d7', now)).toEqual({ from: '2026-11-25', to: '2026-12-01' })
    expect(uaeQuickRange('d30', now)).toEqual({ from: '2026-11-02', to: '2026-12-01' })
    expect(uaeQuickRange('thisMonth', now)).toEqual({ from: '2026-12-01', to: '2026-12-01' })
    expect(uaeQuickRange('lastMonth', now)).toEqual({ from: '2026-11-01', to: '2026-11-30' })
    expect(uaeQuickRange('custom', now)).toBeNull()
  })
  it('weeks start on Monday (2026-12-01 is a Tuesday)', () => {
    expect(uaeQuickRange('thisWeek', now)).toEqual({ from: '2026-11-30', to: '2026-12-01' })
    expect(uaeQuickRange('lastWeek', now)).toEqual({ from: '2026-11-23', to: '2026-11-29' })
  })
})

describe('quick ranges at 23:30 UAE and across boundaries', () => {
  it('23:30 on 2026-11-30 is still 30-11', () => {
    const now = uae(2026, 11, 30, 23, 30)
    expect(uaeQuickRange('today', now)).toEqual({ from: '2026-11-30', to: '2026-11-30' })
    expect(uaeQuickRange('d7', now)).toEqual({ from: '2026-11-24', to: '2026-11-30' })
  })
  it('new year: 00:10 on 2027-01-01', () => {
    const now = uae(2027, 1, 1, 0, 10)
    expect(uaeQuickRange('yesterday', now)).toEqual({ from: '2026-12-31', to: '2026-12-31' })
    expect(uaeQuickRange('d7', now)).toEqual({ from: '2026-12-26', to: '2027-01-01' })
    expect(uaeQuickRange('lastMonth', now)).toEqual({ from: '2026-12-01', to: '2026-12-31' })
  })
  it('days ago and months ago', () => {
    const now = uae(2026, 12, 1, 0, 30)
    expect(uaeDaysAgo(0, now)).toBe('2026-12-01')
    expect(uaeDaysAgo(1, now)).toBe('2026-11-30')
    expect(uaeMonthsAgo(3, now)).toBe('2026-09-01')
    expect(uaeMonthsAgo(1, uae(2026, 3, 31, 1, 0))).toBe('2026-02-28')
  })
})

describe('the Fuel reports agree with the shared helper', () => {
  it('presetDays matches at 00:30 UAE', () => {
    const now = uae(2026, 12, 1, 0, 30)
    for (const k of ['today', 'yesterday', 'd7', 'thisMonth']) expect(presetDays(k, now)).toEqual(uaeQuickRange(k, now))
  })
})

describe('uaeMidnightSec', () => {
  it('is 00:00 UAE (20:00 UTC the evening before), not the browser midnight', () => {
    expect(uaeMidnightSec(uae(2026, 12, 13, 16, 40))).toBe(uae(2026, 12, 13) / 1000)
    expect(uaeMidnightSec(uae(2026, 12, 13, 0, 30))).toBe(Date.UTC(2026, 11, 12, 20) / 1000)
  })
})
