/**
 * Vehicle & Driver List (client, 2026-12-13: "a list for one Group, GGB, Business
 * Group or Branch, for example only Al Jaber or only one branch, showing the link
 * between each vehicle and its driver, exportable").
 *
 * Pure logic: one row per vehicle in the chosen scope (utils/reportScope.js), its
 * place, its driver today and since when, and when it last reported; then the
 * page's filters, the totals and the export tables. The page and the exports read
 * the same rows in the same order, so the files equal the screen.
 *
 * A vehicle shared into the scope counts there and is named where it was shared
 * to, with "Shared from <owner>". Its driver is its owner's: the Settings driver
 * holding it, else (a vehicle shared in, whose driver is another BG's) the
 * driver the recorded assignment history names today.
 */

import { placementsOf, GROUP_SHARE_LABEL } from './vehiclePlacement.js'
import { driverInScope, ggbOf } from './reportScope.js'
import { vehicleLabel } from './vehicleLabel.js'
import { licenceExpiryState, formatExpiryDate } from './licenceExpiry.js'

export const DASH = '—'
export const UNASSIGNED = 'Unassigned'

export const ASSIGNMENT_FILTERS = [
  { key: 'all', label: 'All vehicles' },
  { key: 'assigned', label: 'With a driver' },
  { key: 'unassigned', label: 'Without a driver' },
]

export const DRIVER_STATUSES = ['Active', 'Inactive', 'Suspended']

/** "DRV-0007", as Settings > Driver shows the driver number. */
export const driverCode = d => (d?.driverNo ? `DRV-${String(d.driverNo).padStart(4, '0')}` : '')

/** Is this placement the scope's (the place a shared vehicle shows in it)? */
export function placementMatches(p, scope, ctx) {
  if (!p || !scope) return !!p
  switch (scope.kind) {
    case 'bg': return p.bg?.id === scope.id
    case 'group': return p.group?.id === scope.id
    case 'branch': return p.branch?.id === scope.id
    case 'ggb': return ggbOf(p, ctx)?.id === scope.id
    default: return false
  }
}

/** The one place the row names: the scope's own when the vehicle shows there, else its first. */
function placeFor(reg, scope, ctx) {
  const all = placementsOf(reg, ctx)
  return all.find(p => placementMatches(p, scope, ctx)) ?? all[0] ?? null
}

const ownerOf = (reg, ctx) => reg.ownerName || ctx.companies.get(reg.companyId)?.name || ''

/** "Truck · Isuzu NPR" — type, then make and model. */
const typeModelOf = reg => [reg.vehicleType, [reg.make, reg.model].filter(Boolean).join(' ')].filter(Boolean).join(' · ')

/**
 * Every vehicle of the scope as a row, sorted by Business Group, then vehicle name.
 *
 * @param {object[]} vehicles  Settings vehicles ({ id, companyId, branchId, vehicleNumber, vehicleId, shares, owned … })
 * @param {object} o
 * @param {object[]} o.drivers  Settings drivers ({ id, companyId, vehicleId, name, status … })
 * @param {{companies: Map, groups: Map, branches: Map, ggbs?: Map}} o.ctx
 * @param {object|null} o.scope  an index entry ({ kind, id, ids }), null = every vehicle
 * @param {object|null} [o.history]  utils/driverHistory.js lookup, or null (mock mode)
 * @param {(reg) => ({lastTs?: number, status?: string}|null)} [o.liveOf]  the vehicle's last report
 * @param {number} [o.nowSec]
 * @param {(ts: number) => string} [o.formatTs]  epoch seconds → text
 */
export function buildVehicleDriverRows(vehicles, { drivers = [], ctx, scope = null, history = null, liveOf = () => null, nowSec = Math.floor(Date.now() / 1000), formatTs = String } = {}) {
  const byVehicle = new Map()
  for (const d of drivers) if (d?.vehicleId && !d.deletedAt && !byVehicle.has(d.vehicleId)) byVehicle.set(d.vehicleId, d)
  const inScope = scope ? new Set(scope.ids) : null

  const rows = []
  for (const reg of vehicles ?? []) {
    if (!reg?.id || (inScope && !inScope.has(reg.id))) continue
    const p = placeFor(reg, scope, ctx)
    const realBranch = p?.branch && !String(p.branch.id).startsWith('bg:')
    const sharedBg = String(p?.bg?.id ?? '').startsWith('shared:')

    // The driver: the Settings one holding the vehicle, else who the history says holds it now.
    let driver = byVehicle.get(reg.id) ?? null
    if (!driver && history) {
      const id = history.assignedAt(reg.id, nowSec)
      const h = id ? history.driver(id) : null
      // Another company's driver (on a vehicle shared in): the history has only its name and numbers.
      if (h && !h.removed) driver = { ...h, fromHistory: true }
    }
    const lic = driver ? licenceExpiryState(driver.licenseExpiry) : null
    const since = driver && history ? history.assignedSince(reg.id, driver.id, nowSec) : null
    const live = liveOf(reg) ?? null
    const lastTs = Number.isFinite(live?.lastTs) ? live.lastTs : null

    rows.push({
      key: reg.id,
      vehicleKey: reg.id,
      groupKey: p?.bg?.id || 'none',
      vehicle: vehicleLabel(reg) || DASH,
      plateNo: reg.vehicleNumber || '',
      fleetNo: reg.vehicleId || '',
      typeModel: typeModelOf(reg) || DASH,
      bg: sharedBg ? GROUP_SHARE_LABEL : p?.bg?.name || DASH,
      // Only a Group the user can see (a Business Group user sees none).
      group: p?.group && ctx.groups.has(p.group.id) ? p.group.name : DASH,
      branch: realBranch ? p.branch.name : DASH,
      shared: !!p?.shared,
      sharedFrom: p?.shared ? `Shared from ${ownerOf(reg, ctx) || 'another company'}` : '',
      assigned: !!driver,
      driverId: driver?.id ?? '',
      driverName: driver ? driver.name || DASH : UNASSIGNED,
      tagCode: driver?.ibuttonCode || (driver ? DASH : ''),
      driverNo: driver ? [driverCode(driver), driver.employeeId].filter(Boolean).join(' / ') || DASH : '',
      mobile: driver ? driver.mobile || DASH : '',
      licenceKey: lic?.state ?? '',
      licenceExpiry: !driver ? '' : lic.state === 'none' ? DASH : `${formatExpiryDate(driver.licenseExpiry)} · ${lic.label}`,
      driverStatus: !driver ? '' : driver.fromHistory ? DASH : driver.status || 'Active',
      assignedSinceTs: since,
      assignedSince: since != null ? formatTs(since) : driver ? DASH : '',
      statusKey: live?.status || 'NoData',
      lastTs,
      lastReport: lastTs != null ? formatTs(lastTs) : 'Never',
    })
  }
  const byName = (a, b) => a.vehicle.localeCompare(b.vehicle, undefined, { numeric: true })
  return rows.sort((a, b) => a.bg.localeCompare(b.bg) || byName(a, b))
}

const norm = s => String(s ?? '').toLowerCase()

/** Does the search text match the vehicle (plate, fleet no) or its driver (name, Driver ID, numbers, mobile)? */
export function rowMatches(row, query) {
  const q = norm(query).trim()
  if (!q) return true
  return [row.vehicle, row.plateNo, row.fleetNo, row.assigned ? row.driverName : '', row.tagCode, row.driverNo, row.mobile]
    .some(v => norm(v).includes(q))
}

/**
 * The page's filters over the rows, order kept.
 * @param {{assignment?: 'all'|'assigned'|'unassigned', driverStatus?: string, vehicleStatus?: string, query?: string}} f
 *   driverStatus other than 'all' keeps only vehicles whose driver has it (so no unassigned ones).
 */
export function filterVehicleDriverRows(rows, { assignment = 'all', driverStatus = 'all', vehicleStatus = 'all', query = '' } = {}) {
  return rows.filter(r =>
    (assignment === 'all' || (assignment === 'assigned' ? r.assigned : !r.assigned)) &&
    (driverStatus === 'all' || (r.assigned && r.driverStatus === driverStatus)) &&
    (vehicleStatus === 'all' || r.statusKey === vehicleStatus) &&
    rowMatches(r, query))
}

/** { vehicles, assigned, unassigned } of the rows shown. */
export function vehicleDriverTotals(rows) {
  const assigned = rows.filter(r => r.assigned).length
  return { vehicles: rows.length, assigned, unassigned: rows.length - assigned }
}

/** The rows per Business Group, each with its own count line; groups in row order. */
export function groupVehicleDriverRows(rows) {
  const by = new Map()
  for (const r of rows) {
    if (!by.has(r.groupKey)) by.set(r.groupKey, { key: r.groupKey, label: r.bg, rows: [] })
    by.get(r.groupKey).rows.push(r)
  }
  return [...by.values()].map(g => {
    const t = vehicleDriverTotals(g.rows)
    return { ...g, total: `Vehicles : ${t.vehicles}  ·  With a driver : ${t.assigned}  ·  Without a driver : ${t.unassigned}` }
  })
}

/**
 * The scope's drivers with no vehicle (the second table), by name. A branch scope
 * has none: drivers are kept per Business Group, not per branch.
 * @param {{scope, ctx, driverStatus?, query?, companyName?: (id) => string}} o
 */
export function driversWithoutVehicle(drivers, { scope = null, ctx, driverStatus = 'all', query = '', companyName = () => '' } = {}) {
  if (scope?.kind === 'branch') return []
  const q = norm(query).trim()
  return (drivers ?? [])
    .filter(d => d && !d.deletedAt && !d.vehicleId && driverInScope(d, scope, ctx))
    .filter(d => driverStatus === 'all' || (d.status || 'Active') === driverStatus)
    .map(d => {
      const lic = licenceExpiryState(d.licenseExpiry)
      const bg = ctx?.companies?.get(d.companyId)
      // The vehicle table's keys, so the section prints under the same columns.
      return {
        key: d.id,
        vehicle: 'No vehicle',
        typeModel: '',
        group: (bg?.groupId && ctx.groups?.get(bg.groupId)?.name) || DASH,
        branch: '',
        sharedFrom: '',
        assignedSince: '',
        lastReport: '',
        driverName: d.name || DASH,
        tagCode: d.ibuttonCode || DASH,
        driverNo: [driverCode(d), d.employeeId].filter(Boolean).join(' / ') || DASH,
        mobile: d.mobile || DASH,
        licenceKey: lic.state,
        licenceExpiry: lic.state === 'none' ? DASH : `${formatExpiryDate(d.licenseExpiry)} · ${lic.label}`,
        driverStatus: d.status || 'Active',
        bg: companyName(d.companyId) || DASH,
      }
    })
    .filter(r => !q || [r.driverName, r.tagCode, r.driverNo, r.mobile].some(v => norm(v).includes(q)))
    .sort((a, b) => a.driverName.localeCompare(b.driverName))
}

/**
 * The first `limit` rows of the groups, for the screen (a long list renders a page
 * at a time; print and the exports always take everything). A group cut short
 * loses its count line, the groups after the cut are left out.
 * @returns {{groups: object[], shown: number, total: number}}
 */
export function limitGroups(groups, limit) {
  const total = groups.reduce((n, g) => n + g.rows.length, 0)
  if (!(limit < total)) return { groups, shown: total, total }
  const out = []
  let left = limit
  for (const g of groups) {
    if (left <= 0) break
    if (g.rows.length <= left) out.push(g)
    else out.push({ ...g, rows: g.rows.slice(0, left), total: false })
    left -= g.rows.length
  }
  return { groups: out, shown: limit, total }
}

/**
 * The PDF / Excel tables (utils/geoZoneExport.js), from exactly what the screen shows:
 * the same groups, rows and visible columns, in the same order.
 * @param {object[]} groups  groupVehicleDriverRows output
 * @param {object[]} columns  the shown columns ({ key, label, pdf })
 * @param {{rows: object[], columns: object[], heading: string}|null} [spare]  drivers without a vehicle
 */
export function vehicleDriverExportTables(groups, columns, spare = null) {
  const cols = columns.map(c => ({ key: c.key, label: c.label, width: c.pdf }))
  const strip = r => Object.fromEntries(cols.map(c => [c.key, r[c.key] ?? '']))
  const tables = groups.map(g => ({ heading: `${g.label} — ${g.total}`, columns: cols, rows: g.rows.map(strip) }))
  if (spare?.rows?.length && spare.columns?.length) {
    const sc = spare.columns.map(c => ({ key: c.key, label: c.label, width: c.pdf }))
    tables.push({ heading: spare.heading, columns: sc, rows: spare.rows.map(r => Object.fromEntries(sc.map(c => [c.key, r[c.key] ?? '']))) })
  }
  return tables
}
