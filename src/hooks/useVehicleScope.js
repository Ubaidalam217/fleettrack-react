import { useCallback, useMemo } from 'react'
import { useBranches, useCompanies, useGroups, useResellers, useVehicles, vehicleByImei } from '../data/settings'
import { buildScopeIndex, scopeSelectionLabel, withEmptyCompanies } from '../utils/reportScope'

/**
 * The company / group / branch / GGB index of the vehicles a report lists (utils/reportScope.js).
 * `vehicles` need `id`, and `ident` (the IMEI) to find the Settings registration; pass `rowOf`
 * when the page's vehicles already are Settings rows (the Fuel reports). The stores are
 * subscribed so a rename or a new registration re-groups without a reload.
 */
export function useVehicleScope(vehicles, rowOf) {
  const companies = useCompanies()
  const groups = useGroups()
  const branches = useBranches()
  const ggbs = useResellers()
  const settingsVehicles = useVehicles()
  return useMemo(() => buildScopeIndex(
    vehicles,
    rowOf ?? (v => vehicleByImei(v.ident ?? v.live?.ident ?? v.imei)),
    {
      companies: new Map(companies.map(c => [c.id, c])),
      groups: new Map(groups.map(g => [g.id, g])),
      branches: new Map(branches.map(b => [b.id, b])),
      // GGBs: the API lists only those the user may see (none below a GGB admin).
      ggbs: new Map(ggbs.map(r => [r.id, r])),
    },
  // settingsVehicles: vehicleByImei reads that store, so a registration edit re-groups the vehicle.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ), [vehicles, rowOf, companies, groups, branches, ggbs, settingsVehicles])
}

/**
 * The org Maps ({ companies, groups, branches, ggbs }) and the scope index of the Settings
 * vehicles, for the list reports that start from Settings (Vehicle & Driver List, the driver
 * lists). Every company the user can see is a scope, also one with no vehicle yet.
 */
export function useOrgScope() {
  const companies = useCompanies()
  const groups = useGroups()
  const branches = useBranches()
  const ggbs = useResellers()
  const vehicles = useVehicles()
  return useMemo(() => {
    const ctx = {
      companies: new Map(companies.map(c => [c.id, c])),
      groups: new Map(groups.map(g => [g.id, g])),
      branches: new Map(branches.map(b => [b.id, b])),
      ggbs: new Map(ggbs.map(r => [r.id, r])),
    }
    return { ctx, index: withEmptyCompanies(buildScopeIndex(vehicles, v => v, ctx), ctx) }
  }, [companies, groups, branches, ggbs, vehicles])
}

/**
 * The page's own selection text ('All (14)', 'Select vehicles', '3 vehicles'), or the company
 * name when the chosen vehicles are a company's (see scopeSelectionLabel). Use the result in the
 * control and in the report header, so both read the same.
 * @param {string} plain  the page's existing label
 * @param {Array} vehicles  the page's vehicles
 * @param {Array} ids  the vehicles chosen (effective ids)
 * @param {boolean} allSelected
 */
export function useScopedSelectionLabel(plain, vehicles, ids, allSelected, rowOf) {
  const index = useVehicleScope(vehicles, rowOf)
  return useMemo(
    () => (allSelected ? null : scopeSelectionLabel(index, ids, vehicles.length)) ?? plain,
    [index, ids, vehicles.length, allSelected, plain],
  )
}

/**
 * `rowOf` for a page whose vehicles ARE the Settings vehicles (id = the Settings id): the
 * Fuel and Expense reports. Stable between renders unless the registrations change.
 */
export function useSettingsRowOf() {
  const settingsVehicles = useVehicles()
  return useCallback(v => (settingsVehicles ?? []).find(x => String(x.id) === String(v.id)) ?? null, [settingsVehicles])
}
