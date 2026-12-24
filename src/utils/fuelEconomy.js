/**
 * Fuel Economy and Fuel Abnormal Consumption (client / lead, 2026-11-30, after Ai Revofleet's
 * "Fuel Economy" and "Fuel Abnormal Consumption" with its per-vehicle "Predefined Mileage").
 * Pure: no React, no fetch, `.js` imports only.
 *
 * The input is one vehicle's trips as the Trip report has them (utils/tripFuelLoad.js:
 * deriveTrips — distance odometer-based for Uffizio, per trip for Flespi) each with its fuel
 * (utils/tripFuel.js tripFuelRow: the device's counter when it has one, else start + fills -
 * drains - end). Per UAE day of the trip's start:
 *
 *   distance   every trip's km
 *   litres     the litres of the trips that have a fuel figure
 *   fuelKm     the km of those trips: L/100 km = litres / fuelKm x 100, km/L = fuelKm / litres
 *   status     'faulty'  the sensor was faulty during a trip (the figure may be incomplete)
 *              'missing' no fuel figure, or part of the distance has none
 *              'estimated' part or all of the litres are ESTIMATED (see below): never judged
 *              'above'   L/100 km above expected x (1 + tolerance)
 *              'normal'  within it
 *              null      no expected value set, or under 1 km (no ratio)
 * No idling / waste figures (the client does not want them).
 *
 * Estimated litres (client, 2026-12-24: "a fuel consumption assumption like 17 L/100 km, then it
 * shows the fuel consumption", for vehicles with no fuel sensor). The rule, in one place:
 *   - only a vehicle flagged "No fuel sensor" WITH an expected L/100 km (expectedOf(...).noSensor);
 *   - only a trip that has no fuel figure at all (a trip with a measured figure stays measured,
 *     so a vehicle with a sensor is never estimated and its gaps stay "Fuel data missing");
 *   - litres = distance x expected / 100, from NOISE_KM up;
 *   - the bucket (day / total) carries `estimated` and the status 'estimated' when ANY trip in it
 *     is estimated, whatever the rest is;
 *   - an estimate would equal the expected value by construction, so it is never judged: not
 *     'above' / 'normal', no difference, not in abnormalOf, and it never makes fills, drains or
 *     a level (the trips are not given a `fuel` object, the series is not touched).
 */

import { diffPct, isAbnormal } from './fuelLimits.js'
import { MIN_KM_FOR_RATE } from './tripFuel.js'

export { MIN_KM_FOR_RATE }
/** A trip below this distance is not counted as "distance without fuel data" (GPS jitter). */
const NOISE_KM = 0.05
/** The alert / abnormal list: a trip must be at least this long to be judged. */
export const MIN_TRIP_KM_FOR_ABNORMAL = 5

const UAE_OFFSET_MS = 4 * 3600_000
const r1 = v => Math.round(v * 10) / 10
const r2 = v => Math.round(v * 100) / 100
const fin = v => typeof v === 'number' && Number.isFinite(v)

/** "YYYY-MM-DD" UAE day of a unix-seconds time. */
export const uaeDayOf = tsSec => new Date(tsSec * 1000 + UAE_OFFSET_MS).toISOString().slice(0, 10)

export const STATUS_LABEL = Object.freeze({
  normal: 'Normal',
  above: 'Above expected',
  missing: 'Fuel data missing',
  faulty: 'Faulty reading',
  estimated: 'Estimated',
})

/** The word that marks an estimated figure on every screen and export (short form "est." in a narrow cell). */
export const ESTIMATED_TEXT = 'Estimated'

/**
 * The estimated fuel of one trip, or null when it is not estimated: not a "No fuel sensor" vehicle
 * with an expected value, the trip has a measured figure, or it is under NOISE_KM.
 * @param {{ distanceKm: number, fuel?: object|null }} trip
 * @param {object|null} expected  expectedOf() of the vehicle
 * @returns {null | { consumedL: number, lPer100: number|null, estimated: true }}  lPer100: only from MIN_KM_FOR_RATE km
 */
export function estimatedFuel(trip, expected) {
  if (!expected?.noSensor || !fin(expected.lPer100)) return null
  if (trip?.fuel && fin(trip.fuel.consumedL)) return null
  const km = fin(trip?.distanceKm) ? trip.distanceKm : 0
  if (km < NOISE_KM) return null
  return { consumedL: (km * expected.lPer100) / 100, lPer100: km >= MIN_KM_FOR_RATE ? expected.lPer100 : null, estimated: true }
}

/** The ratios and the status of a bucket { km, litres, fuelKm, missingKm, faulty }. */
export function judge(b, expected) {
  const hasFuel = b.fuelKm > 0 || (fin(b.litres) && b.litres > 0)
  const rated = hasFuel && b.fuelKm >= MIN_KM_FOR_RATE
  const lPer100 = rated ? r1((b.litres / b.fuelKm) * 100) : null
  const kmPerL = rated && b.litres > 0 ? r2(b.fuelKm / b.litres) : null
  // An estimate equals the expected value by construction: no difference, no judgement.
  const diff = lPer100 !== null && expected && !b.estimated ? diffPct(lPer100, expected.lPer100) : null
  let status = null
  if (b.faulty) status = 'faulty'
  else if (b.estimated) status = 'estimated'
  else if (b.km >= MIN_KM_FOR_RATE && (!hasFuel || b.missingKm >= NOISE_KM)) status = 'missing'
  else if (lPer100 !== null && expected) status = isAbnormal(lPer100, expected) ? 'above' : 'normal'
  return { ...b, km: r1(b.km), fuelKm: r1(b.fuelKm), litres: hasFuel ? r1(b.litres) : null, estimatedL: b.estimated ? r1(b.estimatedL) : 0, lPer100, kmPerL, diffPct: diff, status }
}

const empty = () => ({ trips: 0, km: 0, litres: 0, fuelKm: 0, missingKm: 0, faulty: false, estimated: false, estimatedL: 0 })
function add(b, t, expected) {
  const km = fin(t.distanceKm) ? t.distanceKm : 0
  b.trips += 1
  b.km += km
  if (t.fuel && fin(t.fuel.consumedL)) {
    b.litres += t.fuel.consumedL
    b.fuelKm += km
    if (t.fuel.faulty) b.faulty = true
    return
  }
  const est = estimatedFuel(t, expected)
  if (est) {
    b.litres += est.consumedL
    b.fuelKm += km
    b.estimatedL += est.consumedL
    b.estimated = true
  } else if (km >= NOISE_KM) b.missingKm += km
}

/**
 * One vehicle's Fuel Economy: a row per day with trips, and the total.
 * @param {object[]} trips  [{ startTs, endTs (s), distanceKm, fuel: tripFuelRow | null }]
 * @param {object|null} expected  src/utils/fuelLimits.js expectedOf() (with `noSensor`: trips without a figure are estimated)
 * @returns {{ days: object[], total: object }}  each judged (see judge)
 */
export function economyByDay(trips, expected = null) {
  const byDay = new Map()
  const total = empty()
  for (const t of [...(trips ?? [])].sort((a, b) => a.startTs - b.startTs)) {
    const day = uaeDayOf(t.startTs)
    if (!byDay.has(day)) byDay.set(day, empty())
    add(byDay.get(day), t, expected)
    add(total, t, expected)
  }
  return {
    days: [...byDay.entries()].map(([day, b]) => ({ day, ...judge(b, expected) })),
    total: judge(total, expected),
  }
}

/**
 * The abnormal ones (L/100 km above expected x (1 + tolerance)): the days, and the single
 * trips of at least MIN_TRIP_KM_FOR_ABNORMAL km with a clean fuel figure. An estimated day (see the
 * header) is never abnormal, and an estimated trip has no fuel figure to judge.
 * @returns {{ days: object[], trips: object[] }}  each with excessPct (= diffPct)
 */
export function abnormalOf(trips, expected) {
  if (!expected) return { days: [], trips: [] }
  const { days } = economyByDay(trips, expected)
  const tripRows = (trips ?? [])
    .filter(t => t.fuel && !t.fuel.estimated && !t.fuel.faulty && fin(t.fuel.consumedL) && fin(t.distanceKm) && t.distanceKm >= MIN_TRIP_KM_FOR_ABNORMAL)
    .map(t => {
      const lPer100 = r1((t.fuel.consumedL / t.distanceKm) * 100)
      return { trip: t, km: r1(t.distanceKm), litres: r1(t.fuel.consumedL), lPer100, excessPct: diffPct(lPer100, expected.lPer100) }
    })
    .filter(r => isAbnormal(r.lPer100, expected))
  return {
    days: days.filter(d => d.status === 'above').map(d => ({ ...d, excessPct: d.diffPct })),
    trips: tripRows,
  }
}
