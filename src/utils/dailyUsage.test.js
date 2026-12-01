import { describe, expect, it } from 'vitest'
import { usageSec, formatLatLng, locationCell, dailyUsageDays, dailyUsageTotals } from './dailyUsage'
import { sumTrips } from './usageReports'

// Local-time timestamps so the day split does not depend on the machine's zone.
const ts = (d, h, m = 0) => Math.floor(new Date(2026, 10, d, h, m).getTime() / 1000)
const trip = (day, h1, h2, o = {}) => ({
  startTs: ts(day, h1), endTs: ts(day, h2), driveSec: 1800, idleSec: 600, distanceKm: 10, maxSpeed: 60,
  startLat: 25.1, startLng: 55.1, endLat: 25.2, endLng: 55.2, driver: 'Ali', ...o,
})

describe('usage time', () => {
  it('is drive plus idle', () => {
    expect(usageSec({ driveSec: 1800, idleSec: 600 })).toBe(2400)
    expect(usageSec({ driveSec: 100 })).toBe(100)
    expect(usageSec(null)).toBe(0)
  })
  it('agrees with the summary totals Full / Summary Usage show', () => {
    const trips = [trip(2, 8, 9), trip(2, 12, 13), trip(3, 8, 9)]
    const s = sumTrips(trips)
    expect(usageSec(s)).toBe(s.driveSec + s.idleSec)
    expect(dailyUsageTotals(dailyUsageDays(trips)).usageSec).toBe(usageSec(s))
  })
})

describe('location', () => {
  it('formats coordinates to 5 places, dash without them', () => {
    expect(formatLatLng(25.2048493, 55.2707828)).toBe('25.20485, 55.27078')
    expect(formatLatLng(null, 55)).toBe('—')
    expect(formatLatLng(undefined, undefined)).toBe('—')
  })
  it('name mode shows the address, falling back to coordinates', () => {
    const p = { text: 'Sheikh Zayed Rd;', lat: 25.1, lng: 55.1 }
    expect(locationCell(p, 'name')).toBe('Sheikh Zayed Rd;')
    expect(locationCell({ ...p, text: null }, 'name')).toBe('25.10000, 55.10000')
    expect(locationCell(p)).toBe('Sheikh Zayed Rd;')
  })
  it('lat/long mode always shows coordinates', () => {
    expect(locationCell({ text: 'Sheikh Zayed Rd;', lat: 25.1, lng: 55.1 }, 'latlng')).toBe('25.10000, 55.10000')
    expect(locationCell({ text: 'x' }, 'latlng')).toBe('—')
  })
})

describe('daily aggregation', () => {
  const trips = [
    trip(2, 8, 9, { driver: 'Ali', maxSpeed: 80, startLat: 1, startLng: 2, endLat: 3, endLng: 4 }),
    trip(2, 14, 15, { driver: 'Omar', maxSpeed: 95, distanceKm: 5, endLat: 7, endLng: 8, open: true }),
    trip(4, 7, 8, { driver: 'Ali' }),
  ]
  const days = dailyUsageDays(trips)
  it('one entry per day with trips', () => {
    expect(days).toHaveLength(2)
    expect(days.map(d => d.trips)).toEqual([2, 1])
  })
  it('first ignition on / last ignition off with their places', () => {
    const d = days[0]
    expect(d.firstTs).toBe(ts(2, 8))
    expect(d.lastTs).toBe(ts(2, 15))
    expect([d.startLat, d.startLng, d.endLat, d.endLng]).toEqual([1, 2, 7, 8])
    expect(d.lastOpen).toBe(true)
    expect(days[1].lastOpen).toBe(false)
  })
  it('sums time and distance, takes the top speed, names every driver', () => {
    const d = days[0]
    expect(d.driveSec).toBe(3600)
    expect(d.idleSec).toBe(1200)
    expect(d.usageSec).toBe(4800)
    expect(d.distanceKm).toBe(15)
    expect(d.maxSpeed).toBe(95)
    expect(d.drivers).toBe('Ali, Omar')
  })
  it('totals over the days', () => {
    const t = dailyUsageTotals(days)
    expect(t).toMatchObject({ days: 2, trips: 3, usageSec: 7200, distanceKm: 25, maxSpeed: 95 })
  })
  it('no trips gives no days', () => {
    expect(dailyUsageDays([])).toEqual([])
    expect(dailyUsageDays(undefined)).toEqual([])
    expect(dailyUsageTotals([])).toMatchObject({ days: 0, usageSec: 0 })
  })
})
