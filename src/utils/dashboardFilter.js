/**
 * The Dashboard's Filter panel: Company (Business Group), Branch, Group and
 * Vehicle Type dropdowns plus the per-vehicle tick boxes. Pure, so the rules
 * are tested (dashboardFilter.test.js).
 *
 * The dropdowns read the same attributes as the Live Map's filters
 * (utils/liveMapFilters.js), so "Company" means the same thing on both pages.
 * A Super Admin sees every company's vehicles (about 400 in production, most
 * of them other companies'), and every card's figure is an average over the
 * vehicles in view — choosing a company is how the score becomes that
 * company's score.
 */

import { vehicleAttributes } from './liveMapFilters.js'

export const ALL = ''

/** The dropdowns' starting point: everything. */
export const EMPTY_DASHBOARD_FILTER = Object.freeze({ company: ALL, branch: ALL, group: ALL, type: ALL })

// Placeholders the profile uses when there is no group; not a group to choose.
const NO_GROUP = new Set(['', '—', 'Business Group is its own group'])

/**
 * One vehicle's filterable attributes.
 * @param {object} v        a live vehicle
 * @param {object} profile  settingsProfileForImei(v.ident)
 */
export function dashboardAttributes(v, profile) {
  const a = vehicleAttributes(v, profile)
  const groupName = profile?.linked && !NO_GROUP.has(profile.groupName ?? '') ? profile.groupName : ''
  return { ...a, group: groupName, groupName }
}

/** Whether a vehicle's attributes pass the dropdowns. */
export function matchesDashboardFilter(attrs, f) {
  if (!f) return true
  if (f.company && attrs?.company !== f.company) return false
  if (f.branch && attrs?.branch !== f.branch) return false
  if (f.group && attrs?.group !== f.group) return false
  if (f.type && attrs?.assetType !== f.type) return false
  return true
}

/** Whether any dropdown is set. */
export const dropdownsSet = f => !!f && !!(f.company || f.branch || f.group || f.type)

/**
 * The choices each dropdown offers, from the vehicles in view: distinct
 * values sorted by label. Branches follow the chosen Company, and Group
 * follows it too (a company sits in one group).
 */
export function dashboardFilterOptions(attrsList, f = EMPTY_DASHBOARD_FILTER) {
  const distinct = (key, labelOf, keep = () => true) => {
    const seen = new Map()
    for (const a of attrsList) if (a?.[key] && keep(a) && !seen.has(a[key])) seen.set(a[key], labelOf(a) || a[key])
    return [...seen].map(([value, label]) => ({ value, label })).sort((x, y) => x.label.localeCompare(y.label))
  }
  const inCompany = a => !f.company || a.company === f.company
  return {
    company: distinct('company', a => a.companyName),
    branch: distinct('branch', a => a.branchName, inCompany),
    group: distinct('group', a => a.groupName, inCompany),
    type: distinct('assetType', a => a.assetTypeLabel),
  }
}

/**
 * The vehicle ids the Dashboard shows for an applied filter, or null for
 * "every vehicle" (nothing narrows). `applied.ids` are the ticked vehicles
 * (null = all of them); the dropdowns narrow on top. Read against the
 * current live list, so a saved filter works after a reload and a vehicle
 * added to the chosen company later is included.
 *
 * @param {object[]} vehicles
 * @param {Map<any, object>} attrsById
 * @param {{ ids?: any[]|null, company?: string, branch?: string, group?: string, type?: string }|null} applied
 */
export function selectedVehicleIds(vehicles, attrsById, applied) {
  if (!applied) return null
  const ticked = Array.isArray(applied.ids) ? new Set(applied.ids) : null
  if (!ticked && !dropdownsSet(applied)) return null
  return (vehicles ?? [])
    .filter(v => (!ticked || ticked.has(v.id)) && matchesDashboardFilter(attrsById.get(v.id), applied))
    .map(v => v.id)
}
