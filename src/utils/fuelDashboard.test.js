import { describe, expect, it } from 'vitest'
import { dashboardView, dayBars, dayParts, eventsText, litresText } from './fuelDashboard'

// Invented figures.
const DATA = {
  from: '2026-12-01', to: '2026-12-07',
  days: [
    { date: '2026-12-01', usedL: 40.5, fillL: 0, drainL: 0, km: 120, fills: 0, drains: 0 },
    { date: '2026-12-07', usedL: 12, fillL: 100, drainL: 20, km: 40, fills: 1, drains: 1 },
  ],
  vehicles: 2, fuelVehicles: 3,
  totals: { usedL: 1234.56, fillL: 100, drainL: 20, km: 160, fills: 1, drains: 1, lPer100km: 32.84 },
  top: [{ vehicleId: 'a', label: 'AD 1', usedL: 30, lPer100km: 31.2 }, { vehicleId: 'b', label: 'AD 2', usedL: 22.5, lPer100km: null }],
}

describe('fuel dashboard card', () => {
  it('litresText / dayParts / eventsText', () => {
    expect(litresText(12.34)).toBe('12.3 L')
    expect(litresText(1234.56)).toBe('1,235 L')
    expect(litresText(null)).toBe('—')
    expect(dayParts('2026-12-07')).toEqual({ day: 'Mon', label: '7 Dec' })
    expect(dayParts('x')).toEqual({ day: '', label: '' })
    expect(eventsText(0, 0, 'fill', 'fills')).toBe('None')
    expect(eventsText(1, 18, 'drain', 'drains')).toBe('1 drain · 18.0 L')
    expect(eventsText(3, 420, 'fill', 'fills')).toBe('3 fills · 420.0 L')
  })

  it('dayBars: one bar per day, 0 for a missing value', () => {
    expect(dayBars([{ date: '2026-12-06', usedL: null, km: 5 }])).toEqual([{ date: '2026-12-06', day: 'Sun', label: '6 Dec', usedL: 0, km: 5, fills: 0, drains: 0 }])
    expect(dayBars(null)).toEqual([])
  })

  it('states: loading, empty, nodata, ok', () => {
    expect(dashboardView(null).state).toBe('loading')
    expect(dashboardView({ ...DATA, fuelVehicles: 0, vehicles: 0 }).state).toBe('empty')
    const none = dashboardView({ ...DATA, vehicles: 0, totals: { usedL: 0, fillL: 0, drainL: 0, km: 0, lPer100km: null } })
    expect(none.state).toBe('nodata')
    expect(none.text).toMatch(/3 fuel vehicles, nothing measured in the last 2 days/)
    const v = dashboardView(DATA)
    expect(v).toMatchObject({
      state: 'ok', usedText: '1,235 L', rateText: '32.8 L/100 km', kmText: '160 km',
      fillsText: '1 fill · 100.0 L', drainsText: '1 drain · 20.0 L', hasDrains: true, vehiclesText: '2 of 3 fuel vehicles',
    })
    expect(v.bars).toHaveLength(2)
    expect(v.top).toEqual([
      { id: 'a', label: 'AD 1', usedText: '30.0 L', rateText: '31.2 L/100 km' },
      { id: 'b', label: 'AD 2', usedText: '22.5 L', rateText: '' },
    ])
  })

  it('no wording about where the data comes from', () => {
    const texts = JSON.stringify([dashboardView(DATA), dashboardView({ ...DATA, fuelVehicles: 0 }), dashboardView({ ...DATA, vehicles: 0, totals: {} })])
    expect(texts).not.toMatch(/flespi|uffizio|feed|source|provider/i)
  })
})
