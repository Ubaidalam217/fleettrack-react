import { describe, expect, it } from 'vitest'
import { fuelOverTrip, counterOverTrip, tripFuelRow, currentAndLastTrip, litresPer100 } from './tripFuel'
import { cleanSeries, detectFuelEvents } from './fuelEvents'
import { deriveTrips } from './usageReports'
import { readingLitres } from './fuelCalibration'
import { detectFaultEpisodes } from './fuelFaults'

// Invented vehicle: one reading every 2 minutes, from T0.
const T0 = 1_800_000_000
const STEP = 120
const table = { method: 'PORT', port: 'p', points: [{ litres: 0, mv: 500 }, { litres: 100, mv: 2500 }] }
const mv = l => 500 + l * 20

/** A fuel entry like the Fuel report's (series in ms with litres, events, faults) from litres / raw values. */
function entryOf(raws) {
  const readings = raws.map((raw, i) => ({ ts: (T0 + i * STEP) * 1000, raw }))
  const series = cleanSeries(readings.map(r => ({ ts: r.ts, litres: readingLitres({ port: 'p', raw: r.raw }, table).litres })), { threshold: 15 })
  return { calibrated: true, series: series.map(p => ({ ts: p.ts, v: p.litres })), events: detectFuelEvents(series, { threshold: 15 }), faults: detectFaultEpisodes(readings, table) }
}
const win = (i, j) => [(T0 + i * STEP) * 1000, (T0 + j * STEP) * 1000]

describe('fuel over a trip', () => {
  it('a normal trip: start 80, end 70 = 10 L used, no fills or drains', () => {
    const e = entryOf([80, 80, 79, 78, 76, 74, 72, 70, 70, 70].map(mv))
    expect(fuelOverTrip(e, ...win(1, 7))).toEqual({ startL: 80, endL: 70, fills: 0, drains: 0, refillL: 0, drainL: 0, consumedL: 10, faulty: false })
  })

  it('a trip with a refill: start + fills - end', () => {
    // 60 -> down to 50, refilled +40 to 90, down to 80: used 10 + 10 = 20.
    const e = entryOf([60, 58, 56, 54, 52, 50, 70, 90, 88, 86, 84, 82, 80, 80].map(mv))
    const f = fuelOverTrip(e, ...win(0, 12))
    expect(f).toMatchObject({ startL: 60, endL: 80, fills: 1, drains: 0 })
    // The median filter rounds the step off a little (36 L of the 40): used = 60 + filled - 80.
    expect(f.refillL).toBeGreaterThan(30)
    expect(f.consumedL).toBeCloseTo(60 + f.refillL - 80, 1)
  })

  it('a trip with a drain: the stolen litres are not consumption', () => {
    // 80 -> 76, drained 30 L to 46, driving on to 44: consumed 4 + 2 = 6.
    const e = entryOf([80, 78, 76, 60, 46, 45, 44, 44].map(mv))
    const f = fuelOverTrip(e, ...win(0, 6))
    expect(f).toMatchObject({ startL: 80, endL: 44, drains: 1 })
    // The drain is measured median to median (3 readings each side), so a little driving is in it.
    expect(f.drainL).toBeGreaterThanOrEqual(30)
    expect(f.drainL).toBeLessThanOrEqual(33)
    expect(f.consumedL).toBeCloseTo(80 - f.drainL - 44, 1)
  })

  it('a trip with a faulty stretch: the faulty readings are left out, the trip says so', () => {
    const e = entryOf([80, 78, 76, 30135, 30135, 30135, 72, 70, 70].map((v, i) => (v > 5000 ? v : mv(v))))
    const f = fuelOverTrip(e, ...win(0, 7))
    expect(f).toMatchObject({ startL: 80, endL: 70, drains: 0, fills: 0, consumedL: 10, faulty: true })
    // A trip clear of the stretch is not marked.
    expect(fuelOverTrip(entryOf([80, 78, 76, 30135, 30135, 30135, 72, 70, 70, 70, 68].map(v => (v > 5000 ? v : mv(v)))), ...win(7, 10)).faulty).toBe(false)
  })

  it('no fuel: no calibration, or no reading reaches the trip', () => {
    expect(fuelOverTrip({ calibrated: false, series: [] }, 0, 1)).toBeNull()
    expect(fuelOverTrip(entryOf([80, 79].map(mv)), 10 ** 15, 10 ** 15 + 5)).toBeNull()
    expect(tripFuelRow({ startTs: T0, endTs: T0 + 600, distanceKm: 5 }, null, [])).toBeNull()
  })
})

describe('the device counter', () => {
  const msgs = [5672, 5672.4, 5674, 5676.5, 5679, 5681].map((c, i) => ({ timestamp: T0 + i * STEP, 'can.fuel.consumed.high.resolution': c }))
  it('litres over a trip = counter at its end - counter at its start', () => {
    expect(counterOverTrip(msgs, T0 + STEP, T0 + 4 * STEP)).toBe(6.6) // 5679 - 5672.4 (the message at the start is the anchor)
    expect(counterOverTrip([{ timestamp: T0, 'can.fuel.consumed.high.resolution': 0 }, { timestamp: T0 + 5, 'can.fuel.consumed.high.resolution': 0 }], T0, T0 + 10)).toBeNull()
  })

  it('the counter wins over the level figure, and the row says which was used', () => {
    const trip = { startTs: T0 + STEP, endTs: T0 + 4 * STEP, distanceKm: 40 }
    const level = { startL: 30, endL: 20, fills: 0, drains: 0, refillL: 0, drainL: 0, consumedL: 10, faulty: false }
    expect(tripFuelRow(trip, level, msgs)).toMatchObject({ consumedL: 6.6, source: 'counter', lPer100: 16.5 })
    expect(tripFuelRow(trip, level, [])).toMatchObject({ consumedL: 10, source: 'level', lPer100: 25 })
    expect(tripFuelRow(trip, null, msgs)).toMatchObject({ consumedL: 6.6, source: 'counter', startL: null })
  })

  it('L/100 km needs a trip of at least 1 km', () => {
    expect(litresPer100(2, 0.5)).toBeNull()
    expect(litresPer100(5, 50)).toBe(10)
  })
})

describe('current and last trip of today', () => {
  // A drive 06:00-06:20 (every 2 min, odometer rising), parked, a second drive 07:00 on, still going.
  const drive = (start, n, odo0) => Array.from({ length: n }, (_, i) => ({
    timestamp: start + i * STEP, 'engine.ignition.status': true, 'position.speed': 40, 'position.latitude': 25 + i * 0.001, 'position.longitude': 55, 'vehicle.mileage': odo0 + i * 1.3, 'position.valid': true,
  }))
  const off = ts => ({ timestamp: ts, 'engine.ignition.status': false, 'position.speed': 0, 'position.latitude': 25.02, 'position.longitude': 55, 'vehicle.mileage': 113, 'position.valid': true })
  const first = drive(T0, 11, 100)
  const second = drive(T0 + 3600, 6, 113)
  const messages = [...first, off(T0 + 11 * STEP), ...second]
  const entry = {
    calibrated: true, events: [], faults: [],
    series: [
      ...Array.from({ length: 12 }, (_, i) => ({ ts: (T0 + i * STEP) * 1000, v: 80 - i * 0.5 })),
      ...Array.from({ length: 6 }, (_, i) => ({ ts: (T0 + 3600 + i * STEP) * 1000, v: 74 - i * 0.6 })),
    ],
  }

  it('the trip under way and the last finished one, each with its litres', () => {
    const trips = deriveTrips(messages)
    expect(trips).toHaveLength(2)
    const now = T0 + 3600 + 5 * STEP + 30
    const { current, last } = currentAndLastTrip(trips, entry, messages, now)
    expect(last.fuel).toMatchObject({ source: 'level', consumedL: 5.5 })
    expect(last.trip.distanceKm).toBeGreaterThan(10)
    expect(current.fuel.consumedL).toBeCloseTo(3, 1)
  })

  it('a trip whose last sample is old is not "current"', () => {
    const { current, last } = currentAndLastTrip(deriveTrips(messages), entry, messages, T0 + 86_400)
    expect(current).toBeNull()
    expect(last.trip.startTs).toBe(T0 + 3600)
  })

  it('a vehicle without fuel has no figures', () => {
    const { current, last } = currentAndLastTrip(deriveTrips(messages), null, messages, T0 + 3600 + 5 * STEP + 30)
    expect(current.fuel).toBeNull()
    expect(last.fuel).toBeNull()
  })
})
