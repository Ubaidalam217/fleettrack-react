// Where a lasting event started and ended and how far the vehicle drove during
// it (client, 2026-12-02: "limit 60, driving at 70: show the start, the end,
// the distance driven over the limit, the duration, the max speed").
//
// One rule for the server (lib/alertEngine.js closeEpisodes, which stores it on
// the AlertEvent) and the screens that work it out themselves from the
// messages they already hold (the violation reports, the event track dialog,
// Power Failure). The distance is the same stepper every other report uses
// (utils/distance.js: odometer first, GPS fallback), so an event's kilometres
// agree with Daywise for the same stretch.
//
// Defaults chosen without the client (2026-12-02) — change them here:
//   - a stationary event type (idle) is 0 km whatever the GPS drifted;
//   - the end place is the last fix inside the episode;
//   - an event still going on has no end and no distance (the screens show '—').

import { createDistanceStepper } from './distance.js'

/** Lasting types where the vehicle stands still by definition: 0 km. */
export const STATIONARY_EVENT_TYPES = Object.freeze(new Set(['idle']))

/**
 * Lasting (episode) types: they have a start and an end. Every other type is a
 * single point (harsh braking, SOS press, ignition, geofence enter / exit…).
 * panic is an episode in the engine but the screens show its start only.
 */
export const SPAN_EVENT_TYPES = Object.freeze(new Set([
  'overspeed', 'geofence_speed', 'idle', 'tamper', 'battery_tamper', 'panic',
  'temperature', 'offline', 'suspended_driver', 'custom',
  'fuel_theft', 'fuel_fill', 'low_fuel', 'fuel_fault', 'fuel_abnormal',
]))

/** The screens show an end place and a distance for these; SOS (panic) shows its start only. */
export const showsSpan = type => SPAN_EVENT_TYPES.has(type) && type !== 'panic'

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** A message carries a usable position (not 0,0 and not flagged invalid). */
export function fixOf(m) {
  const lat = num(m?.['position.latitude']), lng = num(m?.['position.longitude'])
  if (lat === null || lng === null || (lat === 0 && lng === 0) || m['position.valid'] === false) return null
  return { lat, lng }
}

const round2 = v => Math.round(v * 100) / 100

/**
 * The span of one event over a device's messages (Flespi-shaped, any order).
 * Messages before the start still go through the stepper, so the odometer is
 * anchored the way Daywise anchors it; only the intervals ending inside
 * (startTs, endTs] are counted.
 *
 * @param {object[]} msgs
 * @param {number} startTs  unix seconds
 * @param {number} endTs    unix seconds
 * @param {{ stationary?: boolean }} [opts]
 * @returns {{ startLat: number|null, startLng: number|null, endLat: number|null, endLng: number|null, distanceKm: number } | null}
 *          null when no message falls inside the window
 */
export function eventSpan(msgs, startTs, endTs, { stationary = false } = {}) {
  if (!Array.isArray(msgs) || num(startTs) === null || num(endTs) === null || endTs < startTs) return null
  const list = msgs.filter(m => num(m?.timestamp) !== null).sort((a, b) => a.timestamp - b.timestamp)
  const step = createDistanceStepper()
  let km = 0, inside = 0, first = null, last = null
  for (const m of list) {
    if (m.timestamp > endTs) break
    const d = step(m)
    if (m.timestamp < startTs) continue
    inside++
    if (m.timestamp > startTs) km += d.km
    const fix = fixOf(m)
    if (fix) { first ??= fix; last = fix }
  }
  if (!inside) return null
  return {
    startLat: first?.lat ?? null, startLng: first?.lng ?? null,
    endLat: last?.lat ?? null, endLng: last?.lng ?? null,
    distanceKm: stationary ? 0 : round2(Math.max(0, km)),
  }
}

/**
 * eventSpan for many windows over one device's messages: the stepper runs
 * once, each window is then two binary searches. Same results as eventSpan.
 *
 * @returns {(startTs: number, endTs: number, opts?: { stationary?: boolean }) => ReturnType<typeof eventSpan>}
 */
export function createSpanIndex(msgs) {
  const list = (Array.isArray(msgs) ? msgs : []).filter(m => num(m?.timestamp) !== null).sort((a, b) => a.timestamp - b.timestamp)
  const step = createDistanceStepper()
  const cum = new Array(list.length)
  let km = 0
  for (let i = 0; i < list.length; i++) { km += step(list[i]).km; cum[i] = km }
  // First index with timestamp >= t / > t.
  const lower = t => { let lo = 0, hi = list.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid].timestamp < t) lo = mid + 1; else hi = mid } return lo }
  const upper = t => { let lo = 0, hi = list.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid].timestamp <= t) lo = mid + 1; else hi = mid } return lo }
  return (startTs, endTs, { stationary = false } = {}) => {
    if (num(startTs) === null || num(endTs) === null || endTs < startTs) return null
    const a = lower(startTs), b = upper(endTs) - 1
    if (a > b) return null
    // The step of message i covers (i-1, i]; the ones ending inside (startTs, endTs].
    const first = list[a].timestamp > startTs ? a : a + 1
    const dist = first <= b ? cum[b] - (first > 0 ? cum[first - 1] : 0) : 0
    let s = null, e = null
    for (let i = a; i <= b && !s; i++) s = fixOf(list[i])
    for (let i = b; i >= a && !e; i--) e = fixOf(list[i])
    return {
      startLat: s?.lat ?? null, startLng: s?.lng ?? null,
      endLat: e?.lat ?? null, endLng: e?.lng ?? null,
      distanceKm: stationary ? 0 : round2(Math.max(0, dist)),
    }
  }
}

/**
 * The distance of an event for a screen: the stored value wins; else worked
 * out from the messages at hand; null while it is still going on or when
 * nothing can be measured.
 */
export function eventDistanceKm(ev, msgs) {
  return resolveEventSpan(ev, msgs).distanceKm
}

/**
 * An event's end place and distance for a screen (API shape: occurredAt,
 * endedAt, endLat, endLng, distanceKm, type): what the server stored, else
 * worked out from the messages at hand. All null for an event still going on
 * (no endedAt) or a single-point one.
 */
export function resolveEventSpan(ev, msgs) {
  const none = { endLat: null, endLng: null, distanceKm: null }
  const start = toSec(ev?.occurredAt ?? ev?.startTs), end = toSec(ev?.endedAt ?? ev?.endTs)
  if (start === null || end === null) return none
  const storedEnd = num(ev.endLat) !== null && num(ev.endLng) !== null
  const storedKm = num(ev.distanceKm)
  const stationary = STATIONARY_EVENT_TYPES.has(ev.type)
  const span = storedEnd && storedKm !== null ? null : eventSpan(msgs, start, end, { stationary })
  return {
    endLat: storedEnd ? ev.endLat : span?.endLat ?? null,
    endLng: storedEnd ? ev.endLng : span?.endLng ?? null,
    distanceKm: storedKm ?? span?.distanceKm ?? (stationary ? 0 : null),
  }
}

/** unix seconds from seconds, milliseconds, an ISO string or a Date. */
export function toSec(v) {
  if (v == null || v === '') return null
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? Math.floor(v.getTime() / 1000) : null
  if (typeof v === 'number') return Number.isFinite(v) ? (v > 1e12 ? Math.floor(v / 1000) : v) : null
  const t = Date.parse(v)
  return Number.isFinite(t) ? Math.floor(t / 1000) : null
}

/** "3.4 km" / "0.0 km", or '—' when unknown. */
export function formatKm(km) {
  return num(km) === null ? '—' : `${km.toFixed(1)} km`
}

/** "12 min", "1 h 05 min", "45 s", or '' when unknown. */
export function formatSpanDuration(sec) {
  const s = num(sec)
  if (s === null || s < 0) return ''
  if (s < 60) return `${Math.round(s)} s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60), r = m % 60
  return `${h} h ${String(r).padStart(2, '0')} min`
}

/** "for 12 min · 3.4 km" for an event that ended, '' otherwise. */
export function spanText(ev) {
  if (!ev?.endedAt) return ''
  const dur = formatSpanDuration(ev.durationSec)
  const km = num(ev.distanceKm) !== null ? formatKm(ev.distanceKm) : ''
  return [dur && `for ${dur}`, km].filter(Boolean).join(' · ')
}
