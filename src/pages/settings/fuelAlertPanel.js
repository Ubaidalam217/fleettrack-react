/**
 * Settings › Fuel › Fuel alerts (2026-12-07): one row per fuel alert type of a Business Group,
 * read from and written to that BG's ordinary alert rule (the same rules as Settings › Alerts,
 * data/settings.js addAlert / updateAlert). Pure, so it is tested without rendering.
 *
 * The rules come from server/src/lib/fuelFaultDefaults.js and fuelAlertDefaults.js: faulty
 * reading (High, on), drain / theft (High, on), fill (Medium, on), low fuel (Medium, 15 % of the
 * tank, off). Thresholds: drain / fill in litres (empty = each vehicle's own limit, else 15 L);
 * low fuel in % of the tank.
 */

import { DEFAULT_FILL_DRAIN_L } from '../../utils/fuelLimits'

export const FUEL_ALERT_ROWS = Object.freeze([
  Object.freeze({ type: 'fuel_fault', label: 'Faulty reading', name: 'Faulty fuel reading', severity: 'High', field: null }),
  Object.freeze({ type: 'fuel_theft', label: 'Drain / theft', name: 'Fuel drain / theft', severity: 'High', field: 'litres', unit: 'L', min: 1, max: 1000 }),
  Object.freeze({ type: 'fuel_fill', label: 'Fill', name: 'Fuel fill', severity: 'Medium', field: 'litres', unit: 'L', min: 1, max: 1000 }),
  Object.freeze({ type: 'low_fuel', label: 'Low fuel', name: 'Low fuel', severity: 'Medium', field: 'percent', unit: '% of tank', min: 1, max: 99, defaultValue: '15' }),
])
export const FUEL_ALERT_TYPES = Object.freeze(FUEL_ALERT_ROWS.map(r => r.type))
export const rowMeta = type => FUEL_ALERT_ROWS.find(r => r.type === type) ?? null

export const PANEL_SEVERITIES = Object.freeze(['Low', 'Medium', 'High'])
/** The choices of a row: Low / Medium / High, plus the rule's own when it is another (Critical). */
export const severityOptions = current => (current && !PANEL_SEVERITIES.includes(current) ? [...PANEL_SEVERITIES, current] : [...PANEL_SEVERITIES])

const text = v => (v === null || v === undefined ? '' : String(v).trim())

/**
 * The rule a row reads and writes, of one BG and one type: the one for all vehicles first, then
 * the one named like the default, then the first by name. `others`: how many more rules of the type
 * the BG has (edited in Settings › Alerts).
 * @param {object[]} alerts  rules in the form's shape (data/adapters.js alert.toFe)
 */
export function pickRule(alerts, bgId, type) {
  const list = (alerts ?? []).filter(a => a.type === type && String(a.companyId) === String(bgId))
  if (!list.length) return { rule: null, others: 0 }
  const meta = rowMeta(type)
  const rank = a => (a.allVehicles ? 0 : 2) + (a.name === meta?.name ? 0 : 1)
  const sorted = [...list].sort((a, b) => rank(a) - rank(b) || String(a.name).localeCompare(String(b.name)))
  return { rule: sorted[0], others: sorted.length - 1 }
}

/**
 * A row's form values from its rule (or the defaults when the BG has none of that type).
 * `lowLitres`: a low-fuel rule set in litres in Settings › Alerts (kept as it is here).
 */
export function rowFromRule(rule, type) {
  const meta = rowMeta(type)
  if (!rule) return { on: false, severity: meta.severity, value: meta.defaultValue ?? '', lowLitres: null, exists: false }
  const s = rule.settings ?? {}
  const lowLitres = type === 'low_fuel' && text(s.litres) !== '' ? text(s.litres) : null
  return {
    on: rule.status === 'Active',
    severity: rule.severity || meta.severity,
    value: meta.field ? text(s[meta.field]) : '',
    lowLitres,
    exists: true,
  }
}

/** The error of a row's threshold, or null. Drain / fill may be empty; low fuel needs a %. */
export function validateRow(type, row) {
  const meta = rowMeta(type)
  if (!meta?.field || row.lowLitres) return null
  const v = text(row.value).replace(',', '.')
  if (v === '') return meta.field === 'litres' ? null : 'Enter a % of the tank'
  const n = Number(v)
  if (!Number.isFinite(n)) return 'Must be a number'
  if (n < meta.min || n > meta.max) return `Between ${meta.min} and ${meta.max}`
  return null
}

/** Has the row changed from what its rule says? */
export function rowChanged(rule, type, row) {
  const was = rowFromRule(rule, type)
  return was.on !== row.on || was.severity !== row.severity || text(was.value) !== text(row.value)
}

/**
 * The rule to save for a row (form shape, for addAlert / updateAlert): the rule as it is, with
 * the row's on / off, severity and threshold. A BG without a rule of the type gets a new one for
 * all its vehicles, in-app only.
 */
export function ruleToSave(rule, type, row, bgId) {
  const meta = rowMeta(type)
  const value = text(row.value).replace(',', '.')
  const base = rule ?? {
    name: meta.name, type, companyId: bgId, allVehicles: true, vehicleIds: [],
    settings: {}, notify: { inApp: true, email: false, sms: false }, emails: [],
  }
  const settings = { ...(base.settings ?? {}) }
  if (meta.field === 'litres') settings.litres = value
  if (type === 'fuel_theft' && (settings.allowanceLph === undefined || settings.allowanceLph === null)) settings.allowanceLph = '0'
  if (type === 'low_fuel' && !row.lowLitres) { settings.litres = ''; settings.percent = value }
  return { ...base, severity: row.severity, status: row.on ? 'Active' : 'Inactive', settings }
}

/** The help text under a row, with the value typed (or what an empty field means). */
export function helpText(type, row) {
  const v = text(row?.value)
  switch (type) {
    case 'fuel_fault':
      return 'Alert when the sensor sends values outside the vehicle’s calibration table, so the level cannot be read. One alert per episode, until the readings are valid again.'
    case 'fuel_theft':
      return v
        ? `Alert when the level falls by at least ${v} L between two readings, moving or parked. A vehicle with its own drain limit (Calibration › Limits) uses that.`
        : `Alert when the level falls by at least the vehicle’s own drain limit (Calibration › Limits), else ${DEFAULT_FILL_DRAIN_L} L, between two readings, moving or parked.`
    case 'fuel_fill':
      return v
        ? `Alert when the level rises by at least ${v} L (a fill). A vehicle with its own fill limit (Calibration › Limits) uses that.`
        : `Alert when the level rises by at least the vehicle’s own fill limit (Calibration › Limits), else ${DEFAULT_FILL_DRAIN_L} L (a fill).`
    case 'low_fuel':
      if (row?.lowLitres) return `Alert when the level is under ${row.lowLitres} L (set in Settings › Alerts). Raised once, closed when the tank is filled again.`
      return `Alert when the level is under ${v || '…'} % of the vehicle’s tank. Raised once, closed when the tank is filled again.`
    default:
      return ''
  }
}

/** The empty threshold field's placeholder. */
export const placeholderOf = type => (type === 'fuel_theft' || type === 'fuel_fill' ? `Vehicle’s own, else ${DEFAULT_FILL_DRAIN_L}` : type === 'low_fuel' ? '15' : '')

/**
 * The Business Groups the panel offers: those with a fuel vehicle (a calibration in use) first,
 * else every BG the user sees. [{ id, name }] by name.
 */
export function panelBusinessGroups(companies, vehicles, calibratedIds) {
  const withFuel = new Set((vehicles ?? []).filter(v => calibratedIds?.has?.(v.id)).map(v => String(v.companyId)))
  const all = (companies ?? []).map(c => ({ id: String(c.id), name: c.name ?? '' }))
  const fuel = all.filter(c => withFuel.has(c.id))
  return (fuel.length ? fuel : all).sort((a, b) => a.name.localeCompare(b.name))
}
