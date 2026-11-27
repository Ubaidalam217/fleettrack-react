/**
 * Fuel consumption during a trip (client, 2026-11-27: instead of an idling /
 * waste card, "show the fuel consumption during a trip"). Pure, `.js` imports
 * only: the server cuts the figures from a vehicle's full fuel series
 * (lib/fuel.js buildTripFuel), the vehicle panel from today's series.
 *
 * The trips are the Trip reports' own (utils/usageReports.js deriveTrips): there is no second
 * trip engine. Per trip:
 *
 *   start level   the last reading at or before the trip's start (else the first inside it)
 *   end level     the last reading at or before its end
 *   fills, drains those of utils/fuelEvents.js that began inside the trip
 *   consumed      the device's own consumption counter over the trip when it has
 *                 one (can.fuel.consumed*, source 'counter'), else
 *                 start + fills - drains - end, never below 0 (source 'level')
 *   L/100 km      consumed / distance * 100 (distance as the Trip report has it:
 *                 odometer-based for Uffizio), from MIN_KM_FOR_RATE km up
 *
 * Faulty readings (utils/fuelFaults.js) are not in the series, so they never make a
 * fill or a drain; a trip during which the sensor was faulty says so (`faulty`) because
 * its figure may be incomplete.
 */

export const MIN_KM_FOR_RATE = 1
/** A level older than this before a trip's start says nothing about the trip. */
export const STALE_MS = 30 * 60_000
/** A trip still open on the last message counts as under way only if that message is this recent. */
export const LIVE_TRIP_SEC = 30 * 60

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const r1 = v => Math.round(v * 10) / 10

/**
 * Level, fills, drains and litres used over one window from a fuel entry.
 * @param {{ calibrated?: boolean, series: {ts:number, v:number}[], events?: object[], faults?: object[] }} entry  ms
 * @returns {{ startL, endL, fills, drains, refillL, drainL, consumedL, faulty } | null}
 *          null: not calibrated, or no reading reaches the window
 */
export function fuelOverTrip(entry, fromMs, toMs) {
  if (!entry?.calibrated || !Array.isArray(entry.series) || !entry.series.length) return null
  const pts = entry.series.filter(p => num(p?.ts) !== null && num(p?.v) !== null).sort((a, b) => a.ts - b.ts)
  let start = null, end = null
  for (const p of pts) {
    if (p.ts <= fromMs) start = p
    if (p.ts <= toMs) end = p
  }
  if (!start) start = pts.find(p => p.ts >= fromMs && p.ts <= toMs) ?? null
  if (!start || !end || end.ts < start.ts) return null
  // The newest reading must be about the trip, not hours before it (the vehicle sent nothing since).
  if (end.ts < fromMs - STALE_MS) return null
  const inside = kind => (entry.events ?? []).filter(e => e?.kind === kind && num(e.startTs) !== null && e.startTs >= fromMs && e.startTs <= toMs)
  const fills = inside('fill'), drains = inside('drain')
  const refillL = fills.reduce((s, e) => s + (num(e.litres) ?? 0), 0)
  const drainL = drains.reduce((s, e) => s + (num(e.litres) ?? 0), 0)
  const faulty = (entry.faults ?? []).some(f => num(f?.startTs) !== null && f.startTs <= toMs && (num(f.endTs) ?? f.startTs) >= fromMs)
  return {
    startL: r1(start.v), endL: r1(end.v), fills: fills.length, drains: drains.length, refillL: r1(refillL), drainL: r1(drainL),
    consumedL: r1(Math.max(0, start.v + refillL - drainL - end.v)),
    faulty,
  }
}

const COUNTER_FIELDS = ['can.fuel.consumed.high.resolution', 'can.fuel.consumed']
const counterOf = m => {
  for (const f of COUNTER_FIELDS) { const v = num(m?.[f]); if (v !== null && v > 0) return v }
  return null
}

/**
 * Litres used over a trip from the device's cumulative consumption counter: the counter at the
 * trip's end minus the counter at its start (the last message at or before the start, else the
 * first inside). Null when the device has no counter, or fewer than two readings reach the trip.
 * @param {object[]} messages  ascending or not; `timestamp` in unix seconds
 */
export function counterOverTrip(messages, startTs, endTs) {
  let before = null, first = null, last = null
  for (const m of [...(messages ?? [])].sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))) {
    const c = counterOf(m)
    if (c === null || num(m.timestamp) === null) continue
    if (m.timestamp <= startTs) before = c
    else if (m.timestamp <= endTs) { if (first === null) first = c; last = c }
  }
  const from = before ?? first
  if (from === null || last === null) return null
  const d = last - from
  return d >= 0 ? r1(d) : null
}

/** L per 100 km, or null for a trip too short to say. */
export const litresPer100 = (litres, km) => (num(litres) !== null && num(km) !== null && km >= MIN_KM_FOR_RATE ? r1((litres / km) * 100) : null)

/**
 * One trip's fuel row.
 * @param {{ startTs: number, endTs: number, distanceKm: number }} trip   deriveTrips' trip (unix s)
 * @param {object|null} level  fuelOverTrip's result for the trip (or null)
 * @param {object[]} [messages]  the vehicle's messages, for the device's counter
 * @returns {null | { startL, endL, fills, drains, refillL, drainL, consumedL, source: 'counter'|'level', lPer100, faulty }}
 *          null: no fuel figure at all (no calibration / counter)
 */
export function tripFuelRow(trip, level, messages = null) {
  const counter = messages ? counterOverTrip(messages, trip.startTs, trip.endTs) : null
  if (!level && counter === null) return null
  const consumedL = counter !== null ? counter : level.consumedL
  return {
    startL: level?.startL ?? null, endL: level?.endL ?? null,
    fills: level?.fills ?? 0, drains: level?.drains ?? 0, refillL: level?.refillL ?? 0, drainL: level?.drainL ?? 0,
    consumedL, source: counter !== null ? 'counter' : 'level',
    lPer100: litresPer100(consumedL, trip.distanceKm),
    faulty: !!level?.faulty,
  }
}

/** "Counter" / "Level" wording for where the litres came from. */
export const SOURCE_TEXT = Object.freeze({ counter: 'the vehicle’s fuel counter', level: 'start + fills - drains - end' })

/**
 * The trip under way and the last finished one, with their fuel, from a vehicle's trips of today
 * (the Sensors tab: "Current trip: X L used", "Last trip: Y L").
 * @param {object[]} trips  deriveTrips (ascending)
 * @param {object} entry   a fuel entry (fuelOverTrip's input), may be null
 * @param {object[]} messages
 * @param {number} nowSec
 * @returns {{ current: object|null, last: object|null }}  each { trip, fuel } (fuel null when none)
 */
export function currentAndLastTrip(trips, entry, messages, nowSec) {
  const live = t => t.open && nowSec - t.endTs <= LIVE_TRIP_SEC
  const list = (trips ?? []).filter(t => (t.distanceKm ?? 0) >= 0.05 || live(t))
  const mk = t => ({ trip: t, fuel: tripFuelRow(t, fuelOverTrip(entry, t.startTs * 1000, (live(t) ? nowSec : t.endTs) * 1000), messages) })
  const lastT = list[list.length - 1] ?? null
  const current = lastT && live(lastT) ? mk(lastT) : null
  const finished = list.filter(t => !live(t))
  const last = finished.length ? mk(finished[finished.length - 1]) : null
  return { current, last }
}
