import { describe, expect, it } from 'vitest'
import { buildScopeIndex, findScope } from './reportScope'
import { createDriverHistory } from './driverHistory'
import {
  buildVehicleDriverRows, driversWithoutVehicle, filterVehicleDriverRows, groupVehicleDriverRows, limitGroups,
  vehicleDriverExportTables, vehicleDriverTotals, UNASSIGNED,
} from './vehicleDriverList'

const ctx = {
  companies: new Map([
    ['bgA', { id: 'bgA', name: 'Al Jaber Leasing', groupId: 'grp1', resellerId: '' }],
    ['bgB', { id: 'bgB', name: 'Desert Rose', groupId: '', resellerId: 'ggY' }],
  ]),
  groups: new Map([['grp1', { id: 'grp1', name: 'Dubai Metro', resellerId: 'ggX' }]]),
  branches: new Map([['brA', { id: 'brA', name: 'Mussafah', companyId: 'bgA' }]]),
  ggbs: new Map([['ggX', { id: 'ggX', name: 'Emirates GGB' }], ['ggY', { id: 'ggY', name: 'Northern GGB' }]]),
}

const V = [
  { id: 'v1', companyId: 'bgA', branchId: 'brA', vehicleNumber: 'D 1234', vehicleId: 'F10', vehicleType: 'Truck', make: 'Isuzu', model: 'NPR', imei: '1' },
  { id: 'v2', companyId: 'bgA', branchId: '', vehicleNumber: 'D 9', vehicleId: 'F2', imei: '2' },
  { id: 'v3', companyId: 'bgB', branchId: '', vehicleNumber: 'S 77', vehicleId: '', imei: '3' },
  // Desert Rose's, shared into Al Jaber's Mussafah branch.
  { id: 'v4', companyId: 'bgB', branchId: '', vehicleNumber: 'S 5', vehicleId: 'F5', imei: '4', ownerName: 'Desert Rose',
    shares: [{ id: 's1', level: 'branch', companyId: 'bgA', branchId: 'brA' }] },
]
const D = [
  { id: 'd1', companyId: 'bgA', vehicleId: 'v1', name: 'Ubaid Khan', driverNo: 7, employeeId: 'E-55', ibuttonCode: 'AB12', mobile: '0501112222', licenseExpiry: '2020-01-31', status: 'Active' },
  { id: 'd2', companyId: 'bgB', vehicleId: 'v4', name: 'Sara Ali', driverNo: 8, mobile: '0559', status: 'Suspended' },
  { id: 'd3', companyId: 'bgA', vehicleId: '', name: 'Zaid Spare', driverNo: 9, status: 'Active' },
  { id: 'd4', companyId: 'bgB', vehicleId: '', name: 'Bilal Idle', status: 'Inactive' },
]
const live = { 1: { lastTs: 1000, status: 'Running' }, 2: { lastTs: 2000, status: 'Stopped' } }
const opts = (scope, extra) => ({ drivers: D, ctx, scope, liveOf: v => live[v.imei] ?? null, nowSec: 5000, formatTs: ts => `t${ts}`, ...extra })
const index = buildScopeIndex(V, v => v, ctx)

describe('buildVehicleDriverRows', () => {
  it('one row per vehicle with its driver, place and last report; sorted by company then vehicle', () => {
    const rows = buildVehicleDriverRows(V, opts(null))
    expect(rows.map(r => r.key)).toEqual(['v2', 'v1', 'v4', 'v3'])
    const r1 = rows.find(r => r.key === 'v1')
    expect(r1).toMatchObject({
      vehicle: 'F10 - D 1234', typeModel: 'Truck · Isuzu NPR', bg: 'Al Jaber Leasing', group: 'Dubai Metro', branch: 'Mussafah',
      driverName: 'Ubaid Khan', tagCode: 'AB12', driverNo: 'DRV-0007 / E-55', mobile: '0501112222', driverStatus: 'Active',
      licenceKey: 'expired', lastReport: 't1000', statusKey: 'Running', assigned: true, sharedFrom: '',
    })
    expect(r1.licenceExpiry).toBe('31 Jan 2020 · Expired')
  })

  it('a vehicle with no driver reads Unassigned', () => {
    const r3 = buildVehicleDriverRows(V, opts(null)).find(r => r.key === 'v3')
    expect(r3).toMatchObject({ assigned: false, driverName: UNASSIGNED, tagCode: '', mobile: '', lastReport: 'Never', statusKey: 'NoData', vehicle: 'S 77', branch: '—' })
  })

  it('company scope: own vehicles plus the one shared in, named where it was shared to', () => {
    const rows = buildVehicleDriverRows(V, opts(findScope(index, 'bg:bgA')))
    expect(rows.map(r => r.key)).toEqual(['v2', 'v4', 'v1'])
    expect(rows.find(r => r.key === 'v4')).toMatchObject({ bg: 'Al Jaber Leasing', branch: 'Mussafah', shared: true, sharedFrom: 'Shared from Desert Rose', driverName: 'Sara Ali' })
  })

  it('branch, group and GGB scopes', () => {
    expect(buildVehicleDriverRows(V, opts(findScope(index, 'branch:brA'))).map(r => r.key)).toEqual(['v4', 'v1'])
    expect(buildVehicleDriverRows(V, opts(findScope(index, 'group:grp1'))).map(r => r.key)).toEqual(['v2', 'v4', 'v1'])
    expect(buildVehicleDriverRows(V, opts(findScope(index, 'ggb:ggY'))).map(r => r.key)).toEqual(['v4', 'v3'])
    // In its owner's scope the shared vehicle is at home: no "Shared from".
    expect(buildVehicleDriverRows(V, opts(findScope(index, 'bg:bgB'))).find(r => r.key === 'v4').sharedFrom).toBe('')
  })

  it('a vehicle shared in takes its driver and "since" from the history when Settings has none', () => {
    const history = createDriverHistory({
      drivers: [{ id: 'dx', name: 'Owner Driver', driverNo: 3, employeeId: '', removed: false }],
      assignments: [{ driverId: 'dx', vehicleId: 'v3', role: 'Primary', startDate: '1970-01-01T00:33:20.000Z', endDate: null }],
    })
    const r3 = buildVehicleDriverRows(V, opts(null, { history })).find(r => r.key === 'v3')
    expect(r3).toMatchObject({ assigned: true, driverName: 'Owner Driver', driverNo: 'DRV-0003', assignedSince: 't2000', tagCode: '—', mobile: '—', driverStatus: '—', licenceExpiry: '—' })
    // A Settings driver with no recorded row: no date.
    expect(buildVehicleDriverRows(V, opts(null, { history })).find(r => r.key === 'v1').assignedSince).toBe('—')
  })
})

describe('filters and totals', () => {
  const rows = buildVehicleDriverRows(V, opts(null))
  it('assigned / unassigned', () => {
    expect(filterVehicleDriverRows(rows, { assignment: 'assigned' }).map(r => r.key)).toEqual(['v1', 'v4'])
    expect(filterVehicleDriverRows(rows, { assignment: 'unassigned' }).map(r => r.key)).toEqual(['v2', 'v3'])
  })
  it('driver status leaves out vehicles without a driver', () => {
    expect(filterVehicleDriverRows(rows, { driverStatus: 'Suspended' }).map(r => r.key)).toEqual(['v4'])
    expect(filterVehicleDriverRows(rows, { driverStatus: 'Active' }).map(r => r.key)).toEqual(['v1'])
  })
  it('vehicle status', () => {
    expect(filterVehicleDriverRows(rows, { vehicleStatus: 'Stopped' }).map(r => r.key)).toEqual(['v2'])
    expect(filterVehicleDriverRows(rows, { vehicleStatus: 'NoData' }).map(r => r.key)).toEqual(['v4', 'v3'])
  })
  it('search: plate, fleet no, driver name, Driver ID, mobile; "unassigned" is not a driver name', () => {
    const q = query => filterVehicleDriverRows(rows, { query }).map(r => r.key)
    expect(q('d 9')).toEqual(['v2'])
    expect(q('f5')).toEqual(['v4'])
    expect(q('ubaid')).toEqual(['v1'])
    expect(q('ab12')).toEqual(['v1'])
    expect(q('0559')).toEqual(['v4'])
    expect(q('E-55')).toEqual(['v1'])
    expect(q('unassigned')).toEqual([])
  })
  it('totals and per-company count lines', () => {
    expect(vehicleDriverTotals(rows)).toEqual({ vehicles: 4, assigned: 2, unassigned: 2 })
    const groups = groupVehicleDriverRows(rows)
    expect(groups.map(g => [g.label, g.rows.length])).toEqual([['Al Jaber Leasing', 2], ['Desert Rose', 2]])
    expect(groups[0].total).toBe('Vehicles : 2  ·  With a driver : 1  ·  Without a driver : 1')
  })
})

describe('driversWithoutVehicle', () => {
  const name = id => ctx.companies.get(id)?.name
  it('the scope’s drivers with no vehicle, filtered', () => {
    expect(driversWithoutVehicle(D, { ctx, companyName: name }).map(r => r.driverName)).toEqual(['Bilal Idle', 'Zaid Spare'])
    expect(driversWithoutVehicle(D, { ctx, scope: findScope(index, 'bg:bgA') }).map(r => r.driverName)).toEqual(['Zaid Spare'])
    expect(driversWithoutVehicle(D, { ctx, scope: findScope(index, 'ggb:ggY') }).map(r => r.driverName)).toEqual(['Bilal Idle'])
    expect(driversWithoutVehicle(D, { ctx, driverStatus: 'Inactive' }).map(r => r.driverName)).toEqual(['Bilal Idle'])
    expect(driversWithoutVehicle(D, { ctx, query: 'drv-0009' }).map(r => r.driverName)).toEqual(['Zaid Spare'])
  })
  it('none for a branch: drivers are kept per company', () => {
    expect(driversWithoutVehicle(D, { ctx, scope: findScope(index, 'branch:brA') })).toEqual([])
  })
})

describe('limitGroups', () => {
  const groups = [
    { key: 'a', rows: [1, 2, 3], total: 'A' },
    { key: 'b', rows: [4, 5], total: 'B' },
    { key: 'c', rows: [6], total: false },
  ]
  it('keeps everything under the limit', () => {
    expect(limitGroups(groups, 10)).toEqual({ groups, shown: 6, total: 6 })
    expect(limitGroups(groups, Infinity).shown).toBe(6)
  })
  it('cuts inside a group, drops its count line and the groups after', () => {
    const r = limitGroups(groups, 4)
    expect(r.shown).toBe(4)
    expect(r.total).toBe(6)
    expect(r.groups).toEqual([{ key: 'a', rows: [1, 2, 3], total: 'A' }, { key: 'b', rows: [4], total: false }])
    expect(limitGroups(groups, 3).groups.map(g => g.key)).toEqual(['a'])
  })
})

describe('vehicleDriverExportTables', () => {
  it('maps the shown columns of the screen rows, same order, plus the spare-driver table', () => {
    const rows = buildVehicleDriverRows(V, opts(null))
    const groups = groupVehicleDriverRows(rows)
    const cols = [{ key: 'vehicle', label: 'Vehicle', pdf: 9 }, { key: 'driverName', label: 'Driver', pdf: 10 }]
    const spare = driversWithoutVehicle(D, { ctx })
    const tables = vehicleDriverExportTables(groups, cols, {
      heading: 'Drivers without a vehicle — 2', rows: spare, columns: [{ key: 'driverName', label: 'Driver', pdf: 10 }],
    })
    expect(tables).toHaveLength(3)
    expect(tables[0]).toEqual({
      heading: 'Al Jaber Leasing — Vehicles : 2  ·  With a driver : 1  ·  Without a driver : 1',
      columns: [{ key: 'vehicle', label: 'Vehicle', width: 9 }, { key: 'driverName', label: 'Driver', width: 10 }],
      rows: [{ vehicle: 'F2 - D 9', driverName: 'Unassigned' }, { vehicle: 'F10 - D 1234', driverName: 'Ubaid Khan' }],
    })
    expect(tables.flatMap(t => t.rows.map(r => r.vehicle ?? r.driverName))).toEqual(['F2 - D 9', 'F10 - D 1234', 'F5 - S 5', 'S 77', 'Bilal Idle', 'Zaid Spare'])
    expect(vehicleDriverExportTables(groups, cols, { heading: 'x', rows: [], columns: cols })).toHaveLength(2)
  })
})

describe('a Business Group user', () => {
  it('sees no Group name it is not allowed to see', () => {
    const own = { ...ctx, groups: new Map(), ggbs: new Map() }
    const r1 = buildVehicleDriverRows(V, opts(null, { ctx: own })).find(r => r.key === 'v1')
    expect(r1.group).toBe('—')
    expect(r1.bg).toBe('Al Jaber Leasing')
  })
})