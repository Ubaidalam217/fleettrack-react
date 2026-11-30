import { describe, expect, it } from 'vitest'
import { economyByDay, abnormalOf, uaeDayOf, STATUS_LABEL } from './fuelEconomy'
import { expectedOf } from './fuelLimits'

// Invented trips. 2026-11-20 06:00 UAE = 02:00 UTC.
const T0 = Date.UTC(2026, 10, 20, 2, 0, 0) / 1000
const trip = (dayOffset, hour, km, litres, extra = {}) => ({
  startTs: T0 + dayOffset * 86400 + hour * 3600, endTs: T0 + dayOffset * 86400 + hour * 3600 + 1800, distanceKm: km,
  fuel: litres === null ? null : { consumedL: litres, faulty: false, source: 'level', ...extra },
})
const expected = expectedOf({ expectedLPer100Km: 30 }) // abnormal above 36

describe('economyByDay', () => {
  it('a row per UAE day and a total; L/100 km, km/L, difference and status', () => {
    const { days, total } = economyByDay([trip(0, 0, 50, 15), trip(0, 3, 50, 15), trip(1, 0, 100, 40)], expected)
    expect(days.map(d => [d.day, d.trips, d.km, d.litres, d.lPer100, d.kmPerL, d.diffPct, d.status])).toEqual([
      ['2026-11-20', 2, 100, 30, 30, 3.33, 0, 'normal'],
      ['2026-11-21', 1, 100, 40, 40, 2.5, 33.3, 'above'],
    ])
    expect(total).toMatchObject({ trips: 3, km: 200, litres: 70, lPer100: 35, status: 'normal' })
  })
  it('a trip just before UAE midnight counts on that UAE day', () => {
    expect(uaeDayOf(Date.UTC(2026, 10, 20, 19, 59) / 1000)).toBe('2026-11-20')
    expect(uaeDayOf(Date.UTC(2026, 10, 20, 20, 1) / 1000)).toBe('2026-11-21')
  })
  it('under 1 km: no ratio and no status', () => {
    const { days } = economyByDay([trip(0, 0, 0.6, 0.4)], expected)
    expect(days[0]).toMatchObject({ km: 0.6, litres: 0.4, lPer100: null, kmPerL: null, status: null })
  })
  it('fuel data missing: no figure at all, or part of the distance without one', () => {
    expect(economyByDay([trip(0, 0, 40, null)], expected).days[0]).toMatchObject({ litres: null, lPer100: null, status: 'missing' })
    const part = economyByDay([trip(0, 0, 40, 12), trip(0, 2, 20, null)], expected).days[0]
    expect(part).toMatchObject({ km: 60, fuelKm: 40, litres: 12, lPer100: 30, status: 'missing' })
  })
  it('a faulty stretch wins over the ratio', () => {
    expect(economyByDay([trip(0, 0, 40, 30, { faulty: true })], expected).days[0].status).toBe('faulty')
  })
  it('no expected value: figures but no judgement', () => {
    expect(economyByDay([trip(0, 0, 100, 50)], null).days[0]).toMatchObject({ lPer100: 50, diffPct: null, status: null })
  })
  it('labels', () => {
    expect(Object.values(STATUS_LABEL)).toEqual(['Normal', 'Above expected', 'Fuel data missing', 'Faulty reading'])
  })
})

describe('abnormalOf', () => {
  it('only the days and trips above expected x (1 + tolerance); short, faulty and fuel-less trips are left out', () => {
    const trips = [
      trip(0, 0, 100, 30), // 30: normal
      trip(1, 0, 50, 25), // 50: abnormal (+66.7 %)
      trip(1, 3, 3, 3), // 100 L/100 km but only 3 km: not judged as a trip
      trip(2, 0, 60, 40, { faulty: true }), // faulty: never abnormal
      trip(3, 0, 80, null), // no fuel
    ]
    const r = abnormalOf(trips, expected)
    expect(r.trips.map(t => [t.km, t.litres, t.lPer100, t.excessPct])).toEqual([[50, 25, 50, 66.7]])
    expect(r.days.map(d => [d.day, d.lPer100, d.excessPct])).toEqual([['2026-11-21', 52.8, 76]])
  })
  it('nothing without an expected value', () => {
    expect(abnormalOf([trip(0, 0, 50, 40)], null)).toEqual({ days: [], trips: [] })
  })
})
