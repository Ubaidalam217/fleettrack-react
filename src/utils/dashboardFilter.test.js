import { describe, expect, it } from 'vitest'
import { EMPTY_DASHBOARD_FILTER, dashboardAttributes, matchesDashboardFilter, dashboardFilterOptions, selectedVehicleIds, dropdownsSet } from './dashboardFilter'

const profile = (vehicle, extra = {}) => ({ linked: true, vehicle, bgName: 'Client Leasing', branchName: 'Dubai', groupName: 'Client Group', ...extra })
const vehicles = [
  { id: 1, master: { vehicleType: 'truck' } },
  { id: 'uffizio:a', master: { vehicleType: 'car' } },
  { id: 'uffizio:b', master: { vehicleType: 'truck' } },
  { id: 4, master: {} },
]
const attrs = new Map([
  [1, dashboardAttributes(vehicles[0], profile({ companyId: 'c1', branchId: 'b1' }))],
  ['uffizio:a', dashboardAttributes(vehicles[1], profile({ companyId: 'c1', branchId: '' }, { branchName: 'Client Leasing' }))],
  ['uffizio:b', dashboardAttributes(vehicles[2], profile({ companyId: 'o1', branchId: '' }, { bgName: 'Other Co', branchName: 'Other Co', groupName: '—' }))],
  [4, dashboardAttributes(vehicles[3], { linked: false })],
])

describe('dashboard filter', () => {
  it('nothing applied, or nothing narrowing, is every vehicle (null)', () => {
    expect(selectedVehicleIds(vehicles, attrs, null)).toBeNull()
    expect(selectedVehicleIds(vehicles, attrs, { ids: null, ...EMPTY_DASHBOARD_FILTER })).toBeNull()
    expect(dropdownsSet(EMPTY_DASHBOARD_FILTER)).toBe(false)
  })

  it('Company narrows to that business group, so the cards recompute for it', () => {
    expect(selectedVehicleIds(vehicles, attrs, { ids: null, ...EMPTY_DASHBOARD_FILTER, company: 'c1' })).toEqual([1, 'uffizio:a'])
  })

  it('Branch, Group and Vehicle Type narrow too; a vehicle with no group never matches a group', () => {
    expect(selectedVehicleIds(vehicles, attrs, { ids: null, ...EMPTY_DASHBOARD_FILTER, branch: 'b1' })).toEqual([1])
    expect(selectedVehicleIds(vehicles, attrs, { ids: null, ...EMPTY_DASHBOARD_FILTER, group: 'Client Group' })).toEqual([1, 'uffizio:a'])
    expect(selectedVehicleIds(vehicles, attrs, { ids: null, ...EMPTY_DASHBOARD_FILTER, type: 'truck' })).toEqual([1, 'uffizio:b'])
    expect(matchesDashboardFilter(attrs.get(4), { company: 'c1' })).toBe(false)
  })

  it('ticked vehicles and dropdowns combine, and ids no longer live are dropped', () => {
    expect(selectedVehicleIds(vehicles, attrs, { ids: [1, 'uffizio:b', 99], ...EMPTY_DASHBOARD_FILTER })).toEqual([1, 'uffizio:b'])
    expect(selectedVehicleIds(vehicles, attrs, { ids: [1, 'uffizio:b'], ...EMPTY_DASHBOARD_FILTER, type: 'truck', company: 'o1' })).toEqual(['uffizio:b'])
    expect(selectedVehicleIds(vehicles, attrs, { ids: [], ...EMPTY_DASHBOARD_FILTER })).toEqual([])
  })

  it('offers the companies in view by name, branches and groups of the chosen company', () => {
    const all = [...attrs.values()]
    const o = dashboardFilterOptions(all, EMPTY_DASHBOARD_FILTER)
    expect(o.company).toEqual([{ value: 'c1', label: 'Client Leasing' }, { value: 'o1', label: 'Other Co' }])
    expect(o.group).toEqual([{ value: 'Client Group', label: 'Client Group' }])
    expect(o.type.map(t => t.value)).toEqual(['car', 'truck'])
    const c1 = dashboardFilterOptions(all, { ...EMPTY_DASHBOARD_FILTER, company: 'o1' })
    expect(c1.branch).toEqual([{ value: 'bg:o1', label: 'Other Co' }])
    expect(c1.group).toEqual([])
  })
})
