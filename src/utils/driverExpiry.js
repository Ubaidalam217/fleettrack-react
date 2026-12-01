/**
 * Driver ID Expiry Report (client, 2026-12-01): which drivers' documents have
 * run out or are about to. The Driver model has these expiry dates: licence
 * (licenseExpiry), Emirates ID (emiratesIdExpiry), visa (visaExpiry) and medical
 * (medicalExpiry). The tracker "Driver ID" (iButton code) has no expiry; the
 * Emirates ID is the driver's ID document, so that is the "ID" expiry.
 *
 * Dates are calendar dates ("YYYY-MM-DD") compared as day numbers against
 * today's LOCAL date (utils/licenceExpiry.js); `now` is injectable.
 *
 * A driver's own status is the worst of the documents: Expired if any is past,
 * else Expiring if any is within the window, else Valid. Days left and the sort
 * come from the soonest of them.
 */

import { licenceExpiryState, formatExpiryDate } from './licenceExpiry.js'

export const DEFAULT_WITHIN_DAYS = 30

export const DRIVER_EXPIRY_STATUS_FILTERS = [
  { key: 'attention', label: 'Expired + expiring' },
  { key: 'expired', label: 'Expired' },
  { key: 'expiring', label: 'Expiring' },
  { key: 'valid', label: 'Valid' },
  { key: 'all', label: 'All' },
]

/** Document fields the report reads. */
export const DRIVER_EXPIRY_DOCS = [
  { key: 'licenseExpiry', short: 'licence', label: 'Licence' },
  { key: 'emiratesIdExpiry', short: 'emiratesId', label: 'Emirates ID' },
  { key: 'visaExpiry', short: 'visa', label: 'Visa' },
  { key: 'medicalExpiry', short: 'medical', label: 'Medical' },
]

/** Days Left text: "Today", the number, or a dash. */
export function daysText(days) {
  if (days === null || days === undefined) return '—'
  if (days === 0) return 'Today'
  return String(days)
}

/** Status of one date: none / expired / expiring (within `within` days, today included) / valid. */
export function expiryStatus(expiry, now = new Date(), within = DEFAULT_WITHIN_DAYS) {
  const s = licenceExpiryState(expiry, now)
  if (s.state === 'none') return { state: 'none', days: null }
  if (s.days < 0) return { state: 'expired', days: s.days }
  return { state: s.days <= within ? 'expiring' : 'valid', days: s.days }
}

/** "Expired" / "Expiring in 5 days" / "Expiring today" / "Valid" / "—". */
export function statusText(state, days) {
  if (state === 'expired') return 'Expired'
  if (state === 'expiring') return days === 0 ? 'Expiring today' : `Expiring in ${days} day${days === 1 ? '' : 's'}`
  if (state === 'valid') return 'Valid'
  return '—'
}

const RANK = { expired: 0, expiring: 1, valid: 2, none: 3 }

/**
 * @param {object[]} drivers
 * @param {object} [o]
 * @param {string} [o.status='attention']  DRIVER_EXPIRY_STATUS_FILTERS key
 * @param {number} [o.within=30]           days counted as "expiring"
 * @param {string} [o.companyId]
 * @param {string} [o.driverStatus='Active']  'Active' | 'Inactive' | 'Suspended' | 'all'
 * @param {string[]|null} [o.driverIds]    restrict to these drivers (null = all)
 * @param {string} [o.vehicleId]           only the driver assigned to this vehicle
 * @param {string} [o.query]
 * @param {Date} [o.now]
 * @param {(vehicleId:string)=>string} [o.vehicleName]
 */
export function buildDriverExpiryRows(drivers, o = {}) {
  const {
    status = 'attention', within = DEFAULT_WITHIN_DAYS, companyId = '', driverStatus = 'Active',
    driverIds = null, vehicleId = '', query = '', now = new Date(), vehicleName = () => '',
  } = o
  const q = query.trim().toLowerCase()
  const ids = driverIds ? new Set(driverIds) : null
  const out = []
  for (const d of drivers ?? []) {
    if (d.deletedAt) continue
    if (companyId && d.companyId !== companyId) continue
    if (driverStatus !== 'all' && (d.status || 'Active') !== driverStatus) continue
    if (ids && !ids.has(d.id)) continue
    if (vehicleId && d.vehicleId !== vehicleId) continue

    const docs = {}
    let worst = 'none'
    let soonest = null // days left of the soonest document
    for (const doc of DRIVER_EXPIRY_DOCS) {
      const s = expiryStatus(d[doc.key], now, within)
      docs[doc.short] = s
      if (RANK[s.state] < RANK[worst]) worst = s.state
      if (s.days !== null && (soonest === null || s.days < soonest)) soonest = s.days
    }
    if (status === 'attention' ? !(worst === 'expired' || worst === 'expiring') : status !== 'all' && worst !== status) continue

    const row = {
      key: d.id,
      companyId: d.companyId,
      driverName: d.name || '—',
      employeeId: String(d.employeeId ?? '').trim() || '—',
      licenseNo: String(d.licenseNo ?? '').trim() || '—',
      licenceExpiry: formatExpiryDate(d.licenseExpiry) || '—',
      emiratesIdNo: String(d.emiratesId ?? '').trim() || '—',
      emiratesIdExpiry: formatExpiryDate(d.emiratesIdExpiry) || '—',
      visaExpiry: formatExpiryDate(d.visaExpiry) || '—',
      medicalExpiry: formatExpiryDate(d.medicalExpiry) || '—',
      vehicle: d.vehicleId ? vehicleName(d.vehicleId) || '—' : '—',
      state: worst,
      days: soonest,
      daysLeft: daysText(soonest),
      status: statusText(worst, soonest),
      docState: { licence: docs.licence.state, emiratesId: docs.emiratesId.state, visa: docs.visa.state, medical: docs.medical.state },
    }
    if (q && ![row.driverName, row.employeeId, row.licenseNo, row.emiratesIdNo, row.vehicle].some(v => String(v).toLowerCase().includes(q))) continue
    out.push(row)
  }
  // Soonest (or longest overdue) first; drivers with no expiry dates last; then by name.
  return out.sort((a, b) => {
    if ((a.days === null) !== (b.days === null)) return a.days === null ? 1 : -1
    return (a.days ?? 0) - (b.days ?? 0) || a.driverName.localeCompare(b.driverName)
  })
}

/** Counts for the closing summary. */
export function driverExpirySummary(rows) {
  const n = s => rows.filter(r => r.state === s).length
  return [
    { label: 'Expired', value: String(n('expired')) },
    { label: 'Expiring', value: String(n('expiring')) },
    { label: 'Valid', value: String(n('valid')) },
    { label: 'No expiry date', value: String(n('none')) },
    { label: 'Total Drivers', value: String(rows.length) },
  ]
}

/** Group rows by Business Group, numbering S. NO from 1 in each. */
export function groupDriverExpiryRows(rows, labelOf) {
  const by = new Map()
  for (const r of rows) {
    if (!by.has(r.companyId)) by.set(r.companyId, [])
    by.get(r.companyId).push(r)
  }
  return [...by.entries()]
    .map(([id, list]) => ({
      key: id, label: labelOf(id), total: `Total Drivers : ${list.length}`,
      rows: list.map((r, i) => ({ ...r, sno: String(i + 1) })),
    }))
    .sort((a, b) => a.label.localeCompare(b.label))
}
