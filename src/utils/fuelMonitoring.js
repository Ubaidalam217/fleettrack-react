/**
 * "Is fuel monitoring healthy?" (2026-12-07): the texts of the status card at the top of Settings ›
 * Fuel and of the line in the Dashboard's Fuel & Energy card, from GET /api/fuel/monitoring
 * (server/src/lib/fuelMonitoring.js). Pure. Times are UAE time.
 *
 * Wording rule (client): nothing here may hint at where the readings come from.
 */

import { ageText } from './fuelFormat'
import { DEFAULT_FILL_DRAIN_L } from './fuelLimits'

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

const DUBAI = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
const DUBAI_TIME = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dubai', hour: '2-digit', minute: '2-digit', hour12: false })
const dayKey = ms => new Date(ms + 4 * 3600_000).toISOString().slice(0, 10)

/** "14:20" today (UAE), else "1 Dec, 09:10"; '' without a time. */
export function whenText(iso, nowMs = Date.now()) {
  const t = iso ? new Date(iso).getTime() : NaN
  if (!Number.isFinite(t)) return ''
  return dayKey(t) === dayKey(nowMs) ? DUBAI_TIME.format(t) : DUBAI.format(t)
}

/**
 * The one-line status: tone 'ok' (green) / 'warn' (amber) / 'bad' (red) / 'idle' (no fuel vehicle).
 * Faulty readings and vehicles silent for a day are red, delayed ones amber.
 */
export function monitoringStatus(data) {
  const s = data?.summary
  if (!s) return { tone: 'idle', text: '' }
  const watched = (s.total ?? 0) - (s.noCalibration ?? 0)
  if (watched <= 0) {
    return s.noCalibration
      ? { tone: 'warn', text: `${plural(s.noCalibration, 'fuel vehicle', 'fuel vehicles')} showing raw values` }
      : { tone: 'idle', text: 'No fuel vehicles yet' }
  }
  const parts = []
  if (s.faulty) parts.push(plural(s.faulty, 'faulty reading', 'faulty readings'))
  if (s.silent) parts.push(`${plural(s.silent, 'vehicle', 'vehicles')} not reporting`)
  if (s.delayed) parts.push(`${plural(s.delayed, 'vehicle', 'vehicles')} delayed`)
  if (!parts.length) {
    const extra = s.noCalibration ? ` · ${s.noCalibration} showing raw values` : ''
    return { tone: 'ok', text: `All vehicles reporting${extra}` }
  }
  return { tone: s.faulty || s.silent ? 'bad' : 'warn', text: parts.join(' · ') }
}

export const TONE_COLORS = Object.freeze({ ok: '#10b981', warn: '#d97706', bad: '#dc2626', idle: 'var(--c-text3)' })

const STATE_LABELS = Object.freeze({ faulty: 'Faulty reading', silent: 'Not reporting', delayed: 'Delayed', no_calibration: 'Raw value', ok: 'Reporting' })
export const stateLabel = state => STATE_LABELS[state] ?? state
export const stateTone = state => (state === 'faulty' || state === 'silent' ? 'bad' : state === 'ok' ? 'ok' : 'warn')

/** What a vehicle's row says after its label: since when, how old the last reading is. */
export function vehicleText(v, nowMs = Date.now()) {
  const last = v.lastReadingAt ? `${whenText(v.lastReadingAt, nowMs)} (${ageText(v.lastReadingAt, nowMs)})` : ''
  switch (v.state) {
    case 'faulty':
      return `Faulty since ${whenText(v.fault?.since, nowMs) || '—'}: values outside the calibration. Check the sensor or the calibration table.`
    case 'silent':
      return v.lastReadingAt ? `No reading since ${last}` : 'No reading in the last 30 days'
    case 'delayed':
      return `No reading since ${last} although the vehicle is running`
    case 'no_calibration': {
      // The value comes first (client, 2026-12-24): "3796 raw · last reading 5 min ago".
      if (!Number.isFinite(v.raw)) return 'Readings arrive but are not converted to litres: add a calibration'
      return `${Math.round(v.raw * 10) / 10} raw${last ? ` · last reading ${last}` : ''} · add a calibration for litres`
    }
    default:
      if (v.detail === 'parked') return `Parked, last reading ${last}`
      return v.lastReadingAt ? `Last reading ${last}` : ''
  }
}

/** The vehicles to list under the status: every one that is not 'ok', most urgent first (as sent). */
export const affectedVehicles = data => (data?.vehicles ?? []).filter(v => v.state !== 'ok')

const RULE_LABELS = Object.freeze({ fuel_fault: 'Faulty reading', fuel_theft: 'Drain / theft', fuel_fill: 'Fill', low_fuel: 'Low fuel' })

/** The four alert chips: "Drain / theft: On · 15 L", "Low fuel: Off". */
export function ruleChips(rules) {
  return Object.keys(RULE_LABELS).map(type => {
    const r = (rules ?? []).find(x => x.type === type) ?? { on: false, total: 0 }
    let value = ''
    if (r.on && (type === 'fuel_theft' || type === 'fuel_fill')) value = r.litres ? `${r.litres} L` : `own / ${DEFAULT_FILL_DRAIN_L} L`
    if (r.on && type === 'low_fuel') value = r.litres ? `${r.litres} L` : r.percent ? `${r.percent} %` : ''
    return { type, label: RULE_LABELS[type], on: !!r.on, text: r.on ? `On${value ? ` · ${value}` : ''}` : r.total ? 'Off' : 'Not set' }
  })
}

/** "Alerts checked 3 min ago"; '' when they were not checked yet. */
export function alertCheckText(iso, nowMs = Date.now()) {
  return iso ? `Fuel alerts checked ${ageText(iso, nowMs)}` : ''
}
