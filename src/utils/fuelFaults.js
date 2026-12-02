/**
 * Faulty fuel readings (client, 2026-11-27): a reading outside the vehicle's
 * calibration (AD 46623 G1 sends 30135 while its table ends at 3432) is NOT
 * clamped to full (the other portal shows 500 L, which the client says is
 * wrong) and not hidden either: it is a FAULTY-READING EVENT, so wrong
 * information is never shown quietly.
 *
 * What is faulty is decided by rawToLitres (utils/fuelCalibration.js): a value
 * more than 10 % of the table's span beyond its ends, a CAN percent above 110,
 * a CAN litres figure above 110 % of the tank (or below 0), no number at all.
 * A faulty reading is never turned into litres, so it never reaches the series
 * the fills, drains and consumption are worked out from.
 *
 * Episodes: ONE event per run of faulty readings. A run needs FAULT_MIN_READINGS
 * consecutive faulty readings (a single glitch is nothing) and ends after
 * FAULT_RECOVER_READINGS consecutive valid readings. A lone valid reading
 * between two faulty ones does not end it. Pure, `.js` imports only, shared by
 * the server (report, alerts) and the web (panels).
 */

import { rawToLitres, toNumber, OUT_OF_RANGE_FRACTION } from './fuelCalibration.js'

export const FAULT_MIN_READINGS = 2
export const FAULT_RECOVER_READINGS = 2

const UAE_MS = 4 * 3600_000
const pad = n => String(n).padStart(2, '0')
/** UAE clock "14:20". */
export const uaeClock = ms => { const d = new Date(ms + UAE_MS); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` }
/** UAE "27-11-2026 14:20". */
export const uaeDateTime = ms => { const d = new Date(ms + UAE_MS); return `${pad(d.getUTCDate())}-${pad(d.getUTCMonth() + 1)}-${d.getUTCFullYear()} ${uaeClock(ms)}` }

const fmtNum = v => (Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100))

/** True when the reading cannot be turned into litres because it is outside what the calibration allows. */
export function isFaultyReading(raw, cal) {
  if (!cal) return false
  return rawToLitres(raw, cal).flag === 'out_of_range'
}

/**
 * What the calibration accepts: { lo, hi } is the table's (or the tank's / percent's) own
 * span, { okLo, okHi } what is still accepted (10 % beyond it), and a short
 * `limit` text for the message.
 * @returns {{ method: string, lo: number|null, hi: number|null, okLo: number|null, okHi: number|null, unit: string }|null}
 */
export function faultRange(cal) {
  if (!cal) return null
  if (cal.method === 'CAN_VOLUME') {
    const tank = toNumber(cal.tankCapacityL)
    return { method: cal.method, lo: 0, hi: tank > 0 ? tank : null, okLo: 0, okHi: tank > 0 ? tank * (1 + OUT_OF_RANGE_FRACTION) : null, unit: 'L' }
  }
  if (cal.method === 'CAN') return { method: cal.method, lo: 0, hi: 100, okLo: 0, okHi: 100 * (1 + OUT_OF_RANGE_FRACTION), unit: '%' }
  const mv = (Array.isArray(cal.points) ? cal.points : []).map(p => p?.mv).filter(v => typeof v === 'number' && Number.isFinite(v))
  if (mv.length < 2) return null
  const lo = Math.min(...mv), hi = Math.max(...mv)
  const slack = (hi - lo) * OUT_OF_RANGE_FRACTION
  return { method: cal.method, lo, hi, okLo: lo - slack, okHi: hi + slack, unit: 'mV' }
}

/** "table ends at 3432" / "table starts at 500" / "tank 45 L" / "CAN level goes up to 100 %". */
export function rangeHint(cal, raw) {
  const r = faultRange(cal)
  if (!r) return ''
  const v = toNumber(raw)
  const below = v !== null && r.okLo !== null && v < r.okLo
  if (r.method === 'CAN_VOLUME') return below ? 'a tank cannot hold less than 0 L' : `tank ${fmtNum(r.hi)} L`
  if (r.method === 'CAN') return below ? 'level cannot be below 0 %' : 'full is 100 %'
  return below ? `table starts at ${fmtNum(r.lo)}` : `table ends at ${fmtNum(r.hi)}`
}

/**
 * The faulty episodes of a vehicle's readings of ONE port.
 * @param {{ ts: number, raw: number }[]} readings  any order; ts in ms
 * @param {object} cal  { method, points, tankCapacityL }
 * @returns {{ startTs: number, endTs: number, recoveredTs: number|null, ongoing: boolean, readings: number,
 *             worstRaw: number|null, minRaw: number|null, maxRaw: number|null }[]}
 */
export function detectFaultEpisodes(readings, cal) {
  const range = faultRange(cal)
  const out = []
  if (!range && cal?.method !== 'CAN_VOLUME' && cal?.method !== 'CAN') return out
  const list = (readings ?? []).filter(r => Number.isFinite(r?.ts)).sort((a, b) => a.ts - b.ts)
  const mid = range ? (range.lo + (range.hi ?? range.lo)) / 2 : 0
  let run = [] // consecutive faulty readings not yet an episode
  let ep = null
  let valid = 0
  let firstValidTs = null
  const close = () => {
    const nums = ep.items.map(r => toNumber(r.raw)).filter(v => v !== null)
    const worst = nums.length ? nums.reduce((a, b) => (Math.abs(b - mid) > Math.abs(a - mid) ? b : a)) : null
    out.push({
      startTs: ep.items[0].ts, endTs: ep.items[ep.items.length - 1].ts, recoveredTs: ep.recoveredTs ?? null,
      ongoing: ep.recoveredTs == null, readings: ep.items.length,
      worstRaw: worst, minRaw: nums.length ? Math.min(...nums) : null, maxRaw: nums.length ? Math.max(...nums) : null,
    })
  }
  for (const r of list) {
    if (isFaultyReading(r.raw, cal)) {
      valid = 0; firstValidTs = null
      if (ep) ep.items.push(r)
      else {
        run.push(r)
        if (run.length >= FAULT_MIN_READINGS) { ep = { items: [...run], recoveredTs: null }; run = [] }
      }
    } else {
      run = []
      if (ep) {
        if (valid === 0) firstValidTs = r.ts
        valid++
        if (valid >= FAULT_RECOVER_READINGS) { ep.recoveredTs = firstValidTs; close(); ep = null; valid = 0; firstValidTs = null }
      }
    }
  }
  if (ep) close()
  return out
}

/** "30135 (table ends at 3432)" */
export function faultValueText(ep, cal) {
  const v = ep?.worstRaw
  if (v === null || v === undefined) return 'no value'
  const unit = faultRange(cal)?.unit
  const shown = unit === '%' || unit === 'L' ? `${fmtNum(v)} ${unit}` : fmtNum(v)
  const hint = rangeHint(cal, v)
  return hint ? `${shown} (${hint})` : shown
}

/** "Faulty reading since 14:20: 30135 (table ends at 3432)" */
export function faultSinceText(ep, cal) {
  return `Faulty reading since ${uaeClock(ep.startTs)}: ${faultValueText(ep, cal)}`
}

/**
 * What is wrong, in plain words (client, 2026-12-02): "raw 30135 is outside the calibration table
 * (ends at 3432)", "52 L is more than the 45 L tank", "120 % is outside 0 - 100 %".
 */
export function faultWhatText(ep, cal) {
  const v = ep?.worstRaw
  if (v === null || v === undefined) return 'the sensor sent no number'
  const r = faultRange(cal)
  if (!r) return `raw ${fmtNum(v)} is outside the calibration`
  const below = r.okLo !== null && v < r.okLo
  if (r.method === 'CAN_VOLUME') return below ? `${fmtNum(v)} L is below 0 L` : `${fmtNum(v)} L is more than the ${fmtNum(r.hi)} L tank`
  if (r.method === 'CAN') return `${fmtNum(v)} % is outside 0 - 100 %`
  return `raw ${fmtNum(v)} is outside the calibration table (${below ? `starts at ${fmtNum(r.lo)}` : `ends at ${fmtNum(r.hi)}`})`
}

/**
 * The alert's message (client, 2026-12-02): "<label>: Faulty fuel reading: raw 30135 is outside the
 * calibration table (ends at 3432) - please check the sensor or the calibration · 14:20 - 14:50 (4 readings)".
 */
export function faultMessage(label, ep, cal, { driver = '' } = {}) {
  const span = ep.ongoing
    ? `since ${uaeClock(ep.startTs)}, still going on`
    : `${uaeClock(ep.startTs)} - ${uaeClock(ep.endTs)}`
  return `${label}: Faulty fuel reading: ${faultWhatText(ep, cal)} - please check the sensor or the calibration · ${span} (${ep.readings} readings)${driver}`
}
