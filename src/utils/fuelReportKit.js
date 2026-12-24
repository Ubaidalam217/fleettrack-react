/**
 * The shared part of the three Fuel reports (client, 2026-11-30: "separate sections / reports
 * with their own options, not all together in one report"): Fuel Level, Fill & Drain and Fuel
 * Consumption. Pure: no React, no fetch. The numbers are the old combined Fuel Report's own;
 * only where they are shown has moved.
 *
 *   Fuel Level        per-vehicle summary (start, end, lowest, highest) + the level graph
 *   Fill & Drain      the events table (fills, drains, faulty readings) + the counts
 *   Fuel Consumption  per-vehicle litres used + the per-trip table
 *
 * Estimated litres (client, 2026-12-24): a vehicle marked "No fuel sensor" with an expected L/100 km
 * (the report's `limits.expected.noSensor`) gets distance x expected / 100 for a trip with no fuel
 * figure (utils/fuelEconomy.js estimatedFuel). Every such figure carries "est." IN THE CELL (not only
 * in a column the user may hide), the Basis says "Estimated", and the vehicle's note says so.
 */

import { fmtLitres, fmtRaw } from './fuelFormat.js'
import { contextText } from './fuelEvents.js'
import { thresholdText } from './fuelLimits.js'
import { economyByDay, estimatedFuel, ESTIMATED_TEXT } from './fuelEconomy.js'

export const UAE = 4 * 3600_000
export const MAX_DAYS = 31
const pad = n => String(n).padStart(2, '0')

/** UAE time "20-11-2026 14:05". */
export function fmtTime(ms) {
  const d = new Date(ms + UAE)
  return `${pad(d.getUTCDate())}-${pad(d.getUTCMonth() + 1)}-${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}
export const fmtDay = s => { const [y, m, d] = String(s).split('-'); return d ? `${d}-${m}-${y}` : s }
/** "YYYY-MM-DD" UAE day -> the UTC instant (ms) it starts. */
export const dayStartMs = s => Date.parse(`${s}T00:00:00Z`) - UAE
/** The days are UAE days, whatever the browser's own time zone. */
export const uaeDay = ms => new Date(ms + UAE).toISOString().slice(0, 10)

export const PRESETS = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'd7', label: 'Last 7 Days' },
  { key: 'thisMonth', label: 'This Month' },
  { key: 'custom', label: 'Custom' },
]
export function presetDays(key, now = new Date()) {
  const t = now.getTime()
  const today = uaeDay(t)
  const back = n => uaeDay(t - n * 86400_000)
  switch (key) {
    case 'today': return { from: today, to: today }
    case 'yesterday': return { from: back(1), to: back(1) }
    case 'd7': return { from: back(6), to: today }
    case 'thisMonth': return { from: `${today.slice(0, 8)}01`, to: today }
    default: return null
  }
}

export const dur = ms => {
  const m = Math.round(ms / 60_000)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}
/** PDF / Excel text: no middle dots or long dashes (the PDF font). */
export const plain = v => (typeof v === 'string' ? v.replace(/\s*·\s*/g, ' - ').replace(/[–—]/g, '-') : v)
export const plainRow = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(v)]))

// ── the level graph's axis ────────────────────────────────────────────────────
export const spanOf = series => (series.length ? series[series.length - 1].ts - series[0].ts : 0)
/** Ticks on round UAE hours or midnights, about one per 120 px. */
export function timeTicks(from, to, width = 760) {
  const span = to - from
  const want = Math.max(2, Math.floor(width / 120))
  const steps = [3600_000, 2 * 3600_000, 3 * 3600_000, 6 * 3600_000, 12 * 3600_000, 86400_000, 2 * 86400_000, 5 * 86400_000, 7 * 86400_000]
  const step = steps.find(st => span / st <= want) ?? steps[steps.length - 1]
  const first = Math.ceil((from + UAE) / step) * step - UAE
  const out = []
  for (let t = first; t <= to; t += step) out.push(t)
  return out
}
export function axisTime(ms, span) {
  const d = new Date(ms + UAE)
  return span > 36 * 3600_000 ? `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}${d.getUTCHours() ? ` ${pad(d.getUTCHours())}h` : ''}` : `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}

// ── columns ───────────────────────────────────────────────────────────────────
export const LEVEL_COLUMNS = [
  { key: 'vehicle', label: 'Vehicle',  width: '22%', pdf: 20 },
  { key: 'start',   label: 'Start',    width: '12%', pdf: 12, align: 'right' },
  { key: 'end',     label: 'End',      width: '12%', pdf: 12, align: 'right' },
  { key: 'min',     label: 'Lowest',   width: '12%', pdf: 12, align: 'right' },
  { key: 'max',     label: 'Highest',  width: '12%', pdf: 12, align: 'right' },
  { key: 'note',    label: 'Note',     width: '30%', pdf: 32 },
]
export const FD_SUMMARY_COLUMNS = [
  { key: 'vehicle',   label: 'Vehicle',         width: '20%', pdf: 20 },
  { key: 'fills',     label: 'Fills',           width: '16%', pdf: 16, align: 'right' },
  { key: 'drains',    label: 'Drains',          width: '16%', pdf: 16, align: 'right' },
  { key: 'faults',    label: 'Faulty readings', width: '12%', pdf: 12, align: 'right' },
  { key: 'threshold', label: 'Fill / drain at', width: '16%', pdf: 16 },
  { key: 'note',      label: 'Note',            width: '20%', pdf: 20 },
]
export const EVENT_COLUMNS = [
  { key: 'time',     label: 'Time',          width: '13%', pdf: 12 },
  { key: 'vehicle',  label: 'Vehicle',       width: '11%', pdf: 10 },
  { key: 'kind',     label: 'Event',         width: '9%',  pdf: 9 },
  { key: 'litres',   label: 'Litres',        width: '8%',  pdf: 7, align: 'right' },
  { key: 'before',   label: 'Before',        width: '8%',  pdf: 7, align: 'right' },
  { key: 'after',    label: 'After',         width: '8%',  pdf: 7, align: 'right' },
  { key: 'duration', label: 'Time span',     width: '8%',  pdf: 8 },
  { key: 'context',  label: 'Context',       width: '13%', pdf: 14 },
  { key: 'location', label: 'Location',      width: '22%', pdf: 19, hrefKey: 'href' },
]
export const CONSUMPTION_COLUMNS = [
  { key: 'vehicle',  label: 'Vehicle',            width: '22%', pdf: 20 },
  { key: 'trips',    label: 'Trips',              width: '8%',  pdf: 8, align: 'right' },
  { key: 'distance', label: 'Distance',           width: '13%', pdf: 13, align: 'right' },
  { key: 'used',     label: 'Litres used',        width: '13%', pdf: 13, align: 'right' },
  { key: 'per100',   label: 'L/100 km',           width: '11%', pdf: 11, align: 'right' },
  { key: 'period',   label: 'Used (fuel level)',  width: '14%', pdf: 14, align: 'right' },
  { key: 'note',     label: 'Note',               width: '19%', pdf: 19 },
]
// Trips with their fuel (client, 2026-11-27): the Trip reports' own trips, the litres used in each.
export const TRIP_COLUMNS = [
  { key: 'vehicle',   label: 'Vehicle',       width: '9%',  pdf: 9 },
  { key: 'tStart',    label: 'Trip start',    width: '9%',  pdf: 9 },
  { key: 'tEnd',      label: 'Trip end',      width: '9%',  pdf: 9 },
  { key: 'from',      label: 'From',          width: '11%', pdf: 11 },
  { key: 'to',        label: 'To',            width: '11%', pdf: 11 },
  { key: 'distance',  label: 'Distance',      width: '6%',  pdf: 6, align: 'right' },
  { key: 'fuelStart', label: 'Fuel start',    width: '6%',  pdf: 6, align: 'right' },
  { key: 'fuelEnd',   label: 'Fuel end',      width: '6%',  pdf: 6, align: 'right' },
  { key: 'consumed',  label: 'Consumed',      width: '7%',  pdf: 7, align: 'right' },
  { key: 'per100',    label: 'L/100 km',      width: '6%',  pdf: 6, align: 'right' },
  { key: 'fills',     label: 'Fills',         width: '6%',  pdf: 6, align: 'right' },
  { key: 'drains',    label: 'Drains',        width: '6%',  pdf: 6, align: 'right' },
  { key: 'basis',     label: 'Basis',         width: '8%',  pdf: 8 },
]
export const BASIS_TEXT = { counter: 'Fuel counter', level: 'Level', estimated: ESTIMATED_TEXT }
/** "12.3 L" -> "12.3 L est." for an estimated figure; short enough for a narrow column and the PDF. */
export const estTag = (text, estimated) => (estimated ? `${text} est.` : text)
/** The expected value of a vehicle whose litres are estimated, else null (the vehicle's `limits` as the Fuel report sends them). */
const estimateOf = v => (v?.limits?.expected?.noSensor ? v.limits.expected : null)
/** The columns as a PDF / Excel table wants them. */
export const pdfColumns = cols => cols.map(c => ({ key: c.key, label: c.label, width: c.pdf, align: c.align, ...(c.hrefKey ? { hrefKey: c.hrefKey } : {}) }))

// ── the rows ──────────────────────────────────────────────────────────────────
export const val = (v, unit) => (v === null || v === undefined ? '—' : unit === 'L' ? fmtLitres(v) : fmtRaw(v))

const noteOf = v => (!v.summary.readings && !v.faults?.length ? 'No readings'
  : !v.calibrated ? 'Raw sensor values'
  : v.faults?.length ? `${v.faults.length} faulty reading event${v.faults.length === 1 ? '' : 's'}: ${v.outOfRange} reading${v.outOfRange === 1 ? '' : 's'} left out`
  : v.outOfRange ? `${v.outOfRange} reading${v.outOfRange === 1 ? '' : 's'} outside the calibration left out` : '')

/** Fuel Level: one row per vehicle. */
export const levelRows = list => list.map(v => ({
  key: v.vehicleId, vehicle: v.label,
  start: val(v.summary.start, v.unit), end: val(v.summary.end, v.unit), min: val(v.summary.min, v.unit), max: val(v.summary.max, v.unit),
  note: noteOf(v),
}))

/** Fill & Drain: one row per vehicle. */
export const fillDrainSummaryRows = list => list.map(v => ({
  key: v.vehicleId, vehicle: v.label,
  fills: v.calibrated ? `${v.summary.fills}${v.summary.fills ? ` (${fmtLitres(v.summary.filled)})` : ''}` : '—',
  drains: v.calibrated ? `${v.summary.drains}${v.summary.drains ? ` (${fmtLitres(v.summary.drained)})` : ''}` : '—',
  faults: String(v.faults?.length ?? 0),
  threshold: v.calibrated ? thresholdText(v.thresholds) : '—',
  note: noteOf(v),
}))

export const EVENT_FILTERS = [
  { key: 'all', label: 'All events' },
  { key: 'fill', label: 'Fills' },
  { key: 'drain', label: 'Drains' },
  { key: 'fault', label: 'Faulty readings' },
]
/**
 * Fill & Drain: every fill, drain and faulty reading, by time. `kind` limits them
 * ('all' | 'fill' | 'drain' | 'fault'); `placeOf(e)` gives the place text, `hrefOf(e, label)` the map link.
 */
export function eventRows(list, { placeOf, hrefOf, kind = 'all' }) {
  return list.flatMap(v => [
    ...(kind === 'all' || kind === 'fill' || kind === 'drain' ? v.events : []).filter(e => kind === 'all' || e.kind === kind).map((e, i) => ({
      key: `${v.vehicleId}-${i}`,
      time: fmtTime(e.startTs),
      vehicle: v.label,
      kind: e.kind === 'fill' ? 'Fill' : 'Drain',
      litres: `${e.kind === 'fill' ? '+' : '−'}${fmtLitres(e.litres)}`,
      before: fmtLitres(e.before), after: fmtLitres(e.after),
      duration: dur(e.endTs - e.startTs),
      context: contextText(e),
      location: placeOf(e),
      href: hrefOf(e, v.label),
      ts: e.startTs,
    })),
    // Faulty readings (client, 2026-11-27): shown, never turned into litres.
    ...(kind === 'all' || kind === 'fault' ? (v.faults ?? []) : []).map((f, i) => ({
      key: `${v.vehicleId}-f${i}`,
      time: fmtTime(f.startTs),
      vehicle: v.label,
      kind: 'Faulty reading',
      litres: '—', before: '—', after: '—',
      duration: f.ongoing ? `${dur(f.endTs - f.startTs)} (going on)` : dur(f.endTs - f.startTs),
      context: `Raw ${f.value}, ${f.readings} readings`,
      location: placeOf(f),
      href: hrefOf(f, v.label),
      ts: f.startTs,
    })),
  ]).sort((a, b) => a.ts - b.ts)
}

/** Fills, drains (and their litres), faulty events and the drains by context, over the vehicles. */
export const DRAIN_CONTEXTS = [['moving', 'While moving'], ['idle', 'At idle'], ['stopped', 'Stopped'], ['between_trips', 'Between trips'], ['gap', 'After a data gap'], ['unknown', 'Ignition not known']]
export function eventTotals(list) {
  const t = list.reduce((s, v) => ({ fills: s.fills + (v.summary.fills ?? 0), drains: s.drains + (v.summary.drains ?? 0), filled: s.filled + (v.summary.filled ?? 0), drained: s.drained + (v.summary.drained ?? 0), faults: s.faults + (v.faults?.length ?? 0) }), { fills: 0, drains: 0, filled: 0, drained: 0, faults: 0 })
  const contexts = DRAIN_CONTEXTS
    .map(([key, label]) => [label, list.reduce((n, v) => n + (v.summary.drainsByContext?.[key] ?? 0), 0)])
    .filter(([, n]) => n > 0)
  return { ...t, contexts }
}

/** The faulty-event count over the vehicles. */
export const faultCountOf = list => list.reduce((n, v) => n + (v.faults?.length ?? 0), 0)

/** Fuel Consumption: one row per vehicle from its trips (the same sums as Fuel Economy's total). */
export function consumptionRows(list, tripsOf, { tripsLoading = false } = {}) {
  return list.map(v => {
    const t = tripsOf(v.vehicleId)
    // A vehicle with no fuel sensor keeps its trips without a figure (they are estimated); any other drops them.
    const expected = estimateOf(v)
    const total = economyByDay(expected ? (t?.trips ?? []) : (t?.trips ?? []).filter(x => x.fuel), expected).total
    const note = t?.error ? `Trips could not be loaded: ${t.error}`
      : !t ? (tripsLoading ? 'Loading the trips…' : 'No trips')
      : !total.trips ? 'No trip with fuel data'
      : total.faulty ? 'Faulty readings in a trip *'
      : total.estimated ? 'Estimated from distance × expected L/100 km' : ''
    return {
      key: v.vehicleId, vehicle: v.label,
      trips: String(total.trips), distance: `${total.km.toFixed(1)} km`,
      used: total.litres === null ? '—' : estTag(fmtLitres(total.litres), total.estimated),
      per100: total.lPer100 === null ? '—' : estTag(total.lPer100.toFixed(1), total.estimated),
      period: v.calibrated ? val(v.summary.used, 'L') : '—',
      note,
    }
  })
}

/**
 * Fuel Consumption: every trip with its fuel, by start time. `placeOf(lat, lng)` gives the place text.
 * A trip of a "No fuel sensor" vehicle with no figure of its own is listed with its ESTIMATED litres
 * (est. in the cells, Basis "Estimated"); no start / end level, fills or drains are made up for it.
 */
export function tripRows(list, tripsOf, placeOf) {
  return list.flatMap(v => (tripsOf(v.vehicleId)?.trips ?? []).map(t => {
    const est = t.fuel ? null : estimatedFuel(t, estimateOf(v))
    if (!t.fuel && !est) return null
    const L = x => (x == null ? '—' : fmtLitres(x))
    if (est) {
      return {
        key: `${v.vehicleId}-t${t.startTs}`,
        vehicle: v.label,
        tStart: fmtTime(t.startTs * 1000), tEnd: fmtTime(t.endTs * 1000),
        from: placeOf(t.startLat, t.startLng), to: placeOf(t.endLat, t.endLng),
        distance: `${t.distanceKm.toFixed(1)} km`,
        fuelStart: '—', fuelEnd: '—',
        consumed: estTag(fmtLitres(est.consumedL), true),
        per100: est.lPer100 == null ? '—' : estTag(est.lPer100.toFixed(1), true),
        fills: '—', drains: '—',
        basis: BASIS_TEXT.estimated,
        ts: t.startTs,
      }
    }
    const f = t.fuel
    return {
      key: `${v.vehicleId}-t${t.startTs}`,
      vehicle: v.label,
      tStart: fmtTime(t.startTs * 1000), tEnd: fmtTime(t.endTs * 1000),
      from: placeOf(t.startLat, t.startLng), to: placeOf(t.endLat, t.endLng),
      distance: `${t.distanceKm.toFixed(1)} km`,
      fuelStart: L(f.startL), fuelEnd: L(f.endL),
      consumed: `${fmtLitres(f.consumedL)}${f.faulty ? ' *' : ''}`,
      per100: f.lPer100 == null ? '—' : f.lPer100.toFixed(1),
      fills: f.fills ? `${f.fills} (${fmtLitres(f.refillL)})` : '0',
      drains: f.drains ? `${f.drains} (${fmtLitres(f.drainL)})` : '0',
      basis: `${BASIS_TEXT[f.source]}${f.faulty ? ', faulty reading' : ''}`,
      ts: t.startTs,
    }
  }).filter(Boolean)).sort((a, b) => a.ts - b.ts)
}
