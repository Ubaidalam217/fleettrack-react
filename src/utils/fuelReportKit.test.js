import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  levelRows, fillDrainSummaryRows, eventRows, eventTotals, consumptionRows, tripRows, presetDays, fmtTime, dayStartMs, plain, EVENT_FILTERS,
  LEVEL_COLUMNS, FD_SUMMARY_COLUMNS, EVENT_COLUMNS, CONSUMPTION_COLUMNS, TRIP_COLUMNS, pdfColumns, timeTicks,
} from './fuelReportKit'
import { ALL_REPORTS, REPORT_CATEGORIES } from '../components/sidebar/reportsNav'
import { levelIn, screenForPath, ALL_SCREENS } from '../data/screens'

// An invented vehicle entry, as GET /api/fuel/report sends it.
const T0 = Date.UTC(2026, 10, 20, 4, 0, 0) // 08:00 UAE
const entry = {
  vehicleId: 'v1', label: 'AB 1234', calibrated: true, unit: 'L', outOfRange: 2, thresholds: { fill: 8, drain: 8, source: 'own' },
  summary: { start: 60, end: 42.5, min: 30, max: 75, used: 18.5, readings: 120, fills: 1, filled: 40, drains: 1, drained: 12.5, drainsByContext: { stopped: 1 } },
  events: [
    { kind: 'drain', startTs: T0 + 3600_000, endTs: T0 + 3720_000, litres: 12.5, before: 50, after: 37.5, context: 'stopped', lat: 24.4, lng: 54.4 },
    { kind: 'fill', startTs: T0, endTs: T0 + 600_000, litres: 40, before: 35, after: 75, context: 'stopped', lat: 24.5, lng: 54.5 },
  ],
  faults: [{ startTs: T0 + 7200_000, endTs: T0 + 7500_000, ongoing: false, value: 30135, readings: 4, text: 'Fuel sensor reading outside the calibration', lat: null, lng: null }],
  series: [{ ts: T0, v: 60 }, { ts: T0 + 600_000, v: 75 }],
}
const raw = { vehicleId: 'v2', label: 'CD 5', calibrated: false, unit: 'raw', outOfRange: 0, summary: { start: 3796, end: 3500, min: 3400, max: 3800, used: null, readings: 10, fills: 0, drains: 0 }, events: [], faults: [], series: [] }
const none = { vehicleId: 'v3', label: 'EF 9', calibrated: true, unit: 'L', outOfRange: 0, summary: { readings: 0, fills: 0, drains: 0 }, events: [], faults: [], series: [] }
const placeOf = e => (e.lat == null ? '—' : `${e.lat}, ${e.lng}`)
const hrefOf = () => null

describe('Fuel Level rows', () => {
  it('start, end, lowest, highest in litres, raw when not calibrated, a note why when odd', () => {
    const rows = levelRows([entry, raw, none])
    expect(rows[0]).toMatchObject({ vehicle: 'AB 1234', start: '60.0 L', end: '42.5 L', min: '30.0 L', max: '75.0 L', note: '1 faulty reading event: 2 readings left out' })
    expect(rows[1]).toMatchObject({ start: '3,796', end: '3,500', note: 'Raw sensor values' })
    expect(rows[2]).toMatchObject({ start: '—', note: 'No readings' })
  })
})

describe('Fill & Drain rows', () => {
  it('counts with litres, the vehicle limit and the faulty events', () => {
    const [a, b] = fillDrainSummaryRows([entry, raw])
    expect(a).toMatchObject({ fills: '1 (40.0 L)', drains: '1 (12.5 L)', faults: '1' })
    expect(b).toMatchObject({ fills: '—', drains: '—', threshold: '—' })
  })
  it('lists fills, drains and faulty readings by time, and filters by type', () => {
    const all = eventRows([entry], { placeOf, hrefOf })
    expect(all.map(r => r.kind)).toEqual(['Fill', 'Drain', 'Faulty reading'])
    expect(all[0]).toMatchObject({ time: '20-11-2026 08:00', litres: '+40.0 L', before: '35.0 L', after: '75.0 L', duration: '10 min', location: '24.5, 54.5' })
    expect(all[1].litres).toBe('−12.5 L')
    expect(all[2]).toMatchObject({ litres: '—', context: 'Raw 30135, 4 readings', duration: '5 min' })
    expect(eventRows([entry], { placeOf, hrefOf, kind: 'fill' }).map(r => r.kind)).toEqual(['Fill'])
    expect(eventRows([entry], { placeOf, hrefOf, kind: 'drain' }).map(r => r.kind)).toEqual(['Drain'])
    expect(eventRows([entry], { placeOf, hrefOf, kind: 'fault' }).map(r => r.kind)).toEqual(['Faulty reading'])
    expect(EVENT_FILTERS.map(k => k.key)).toEqual(['all', 'fill', 'drain', 'fault'])
  })
  it('totals and the drains by context', () => {
    expect(eventTotals([entry, raw])).toMatchObject({ fills: 1, drains: 1, filled: 40, drained: 12.5, faults: 1, contexts: [['Stopped', 1]] })
  })
})

describe('Fuel Consumption rows', () => {
  const trip = (startTs, km, fuel) => ({ startTs, endTs: startTs + 1800, distanceKm: km, startLat: 24.1, startLng: 54.1, endLat: null, endLng: null, fuel })
  const f = (consumedL, extra = {}) => ({ startL: 60, endL: 50, fills: 0, drains: 0, refillL: 0, drainL: 0, consumedL, source: 'level', lPer100: Math.round(consumedL / 0.5) / 10, faulty: false, ...extra })
  const t1 = trip(1_000_000, 50, f(10))
  const t2 = trip(1_010_000, 50, f(7.5, { fills: 1, refillL: 20, source: 'counter', faulty: true }))
  const t3 = trip(1_020_000, 5, null)
  const tripsOf = id => (id === 'v1' ? { trips: [t3, t2, t1] } : undefined)
  it('per vehicle: trips, distance, litres used, L/100 km (as Fuel Economy sums them)', () => {
    const [a, b] = consumptionRows([entry, raw], tripsOf)
    expect(a).toMatchObject({ trips: '2', distance: '100.0 km', used: '17.5 L', per100: '17.5', period: '18.5 L', note: 'Faulty readings in a trip *' })
    expect(b).toMatchObject({ trips: '0', used: '—', per100: '—', note: 'No trips' })
    expect(consumptionRows([raw], tripsOf, { tripsLoading: true })[0].note).toBe('Loading the trips…')
    expect(consumptionRows([entry], () => ({ trips: [], error: 'x' }))[0].note).toBe('Trips could not be loaded: x')
  })
  it('per trip: the old Trips fuel table, by start time, only trips with fuel', () => {
    const rows = tripRows([entry], tripsOf, (lat, lng) => (lat == null ? '—' : `${lat},${lng}`))
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ distance: '50.0 km', fuelStart: '60.0 L', fuelEnd: '50.0 L', consumed: '10.0 L', per100: '2.0', fills: '0', drains: '0', basis: 'Level', from: '24.1,54.1', to: '—' })
    expect(rows[1]).toMatchObject({ consumed: '7.5 L *', fills: '1 (20.0 L)', basis: 'Fuel counter, faulty reading' })
  })
})

describe('Fuel Consumption: a vehicle with no fuel sensor (client, 2026-12-24)', () => {
  const trip = (startTs, km, fuel) => ({ startTs, endTs: startTs + 1800, distanceKm: km, startLat: 24.1, startLng: 54.1, endLat: null, endLng: null, fuel })
  const f = (consumedL, extra = {}) => ({ startL: 60, endL: 50, fills: 0, drains: 0, refillL: 0, drainL: 0, consumedL, source: 'level', lPer100: Math.round(consumedL / 0.5) / 10, faulty: false, ...extra })
  const noSensor = { vehicleId: 'n1', label: 'NS 17', calibrated: false, unit: 'raw', summary: { readings: 0, fills: 0, drains: 0 }, events: [], faults: [], series: [], limits: { expected: { lPer100: 17, tolerancePct: 20, limitLPer100: 20.4, noSensor: true } } }
  const withSensorGap = { ...entry, limits: { expected: { lPer100: 17, tolerancePct: 20, limitLPer100: 20.4 } } } // expected, but NOT flagged
  const trips = [trip(1_000_000, 100, null), trip(1_010_000, 50, null)]
  const tripsOf = () => ({ trips })

  it('per vehicle: the estimated litres and L/100 km say "est." in the cell, and the note says why', () => {
    const [r] = consumptionRows([noSensor], tripsOf)
    expect(r).toMatchObject({ trips: '2', distance: '150.0 km', used: '25.5 L est.', per100: '17.0 est.', note: 'Estimated from distance × expected L/100 km' })
  })
  it('per trip: estimated litres, no made-up levels, fills or drains; Basis "Estimated"', () => {
    const rows = tripRows([noSensor], tripsOf, () => '—')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ distance: '100.0 km', consumed: '17.0 L est.', per100: '17.0 est.', fuelStart: '—', fuelEnd: '—', fills: '—', drains: '—', basis: 'Estimated' })
    expect(rows[1]).toMatchObject({ consumed: '8.5 L est.' })
  })
  it('a measured trip of the same vehicle stays measured, with no est.', () => {
    const mixed = () => ({ trips: [trip(1_000_000, 50, f(10)), trip(1_010_000, 100, null)] })
    const rows = tripRows([noSensor], mixed, () => '—')
    expect(rows[0]).toMatchObject({ consumed: '10.0 L', basis: 'Level' })
    expect(rows[1]).toMatchObject({ consumed: '17.0 L est.', basis: 'Estimated' })
    // The vehicle's total says Estimated because part of it is.
    expect(consumptionRows([noSensor], mixed)[0]).toMatchObject({ used: '27.0 L est.' })
  })
  it('a vehicle WITH a sensor (even with an expected value) is never estimated: its trips with no figure stay out', () => {
    expect(tripRows([withSensorGap], tripsOf, () => '—')).toEqual([])
    expect(consumptionRows([withSensorGap], tripsOf)[0]).toMatchObject({ trips: '0', used: '—', note: 'No trip with fuel data' })
  })
})

describe('shared bits', () => {
  it('UAE days and times', () => {
    expect(presetDays('today', new Date(Date.UTC(2026, 10, 30, 21, 0)))).toEqual({ from: '2026-12-01', to: '2026-12-01' })
    expect(fmtTime(dayStartMs('2026-11-20'))).toBe('20-11-2026 00:00')
    expect(plain('A · B – C')).toBe('A - B - C')
    expect(timeTicks(T0, T0 + 6 * 3600_000).length).toBeGreaterThan(1)
  })
  it('column keys are unique and the PDF widths exist', () => {
    for (const cols of [LEVEL_COLUMNS, FD_SUMMARY_COLUMNS, EVENT_COLUMNS, CONSUMPTION_COLUMNS, TRIP_COLUMNS]) {
      expect(new Set(cols.map(c => c.key)).size).toBe(cols.length)
      expect(pdfColumns(cols).every(c => c.width > 0)).toBe(true)
    }
  })
})

describe('the three Fuel reports in the hub, permissions and routes', () => {
  const fuel = REPORT_CATEGORIES.find(c => c.id === 'fuel')
  it('lists Fuel Level, Fill & Drain and Fuel Consumption, then Economy and Abnormal; no combined Fuel Report', () => {
    expect(fuel.reports.map(r => [r.label, r.path])).toEqual([
      ['Fuel Level', '/reports/fuel/level'], ['Fill & Drain', '/reports/fuel/fill-drain'], ['Fuel Consumption', '/reports/fuel/consumption'],
      ['Fuel Economy', '/reports/fuel-economy'], ['Fuel Abnormal Consumption', '/reports/fuel-abnormal'],
    ])
    expect(fuel.reports.slice(0, 3).map(r => r.desc)).toEqual(['Fuel level over time.', 'Fills and drains of fuel.', 'Litres used in each trip.'])
    expect(ALL_REPORTS.some(r => r.path === '/reports/fuel' || r.label === 'Fuel Report')).toBe(false)
  })
  it('each of the three has its own screen; the old Fuel Report permission carries over', () => {
    for (const p of ['/reports/fuel/level', '/reports/fuel/fill-drain', '/reports/fuel/consumption']) {
      expect(ALL_SCREENS.some(s => s.id === p)).toBe(true)
      expect(screenForPath(p)).toBe(p)
      expect(levelIn({ '/reports/fuel': 'none' }, p)).toBe('none')
      expect(levelIn({ '/reports/fuel': 'view' }, p)).toBe('view')
      expect(levelIn({ '/reports/fuel': 'view', [p]: 'modify' }, p)).toBe('modify')
      expect(levelIn({}, p)).toBe('addDelete')
    }
    expect(screenForPath('/reports/fuel')).toBe('/reports/fuel/level')
  })
  it('/reports/fuel redirects to the Fuel Level report', () => {
    const app = readFileSync(new URL('../App.jsx', import.meta.url), 'utf8')
    expect(app).toMatch(/path="\/reports\/fuel"\s+element=\{<Navigate to="\/reports\/fuel\/level" replace \/>\}/)
    for (const p of ['level', 'fill-drain', 'consumption']) expect(app).toContain(`path="/reports/fuel/${p}"`)
  })
})
