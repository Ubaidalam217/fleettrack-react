/**
 * Pick a report's vehicles by company (client, 2026-12-02: "if I want the report of one
 * company, for example Al Jaber, I should be able to pick the company and get the report of
 * all its vehicles").
 *
 * Pure logic only. A company, group or branch is just a named set of vehicle ids; ticking it
 * adds or removes those ids from the page's own selection (null = all, or an array of ids),
 * so no report changes how it loads data. A vehicle shared into several places
 * (utils/vehiclePlacement.js) is a member of each.
 */

import { placementsOf } from './vehiclePlacement.js'

export const SCOPE_KINDS = [
  { kind: 'bg', title: 'By company' },
  { kind: 'group', title: 'Groups' },
  { kind: 'branch', title: 'Branches' },
  { kind: 'ggb', title: 'GGB' },
]

const KINDS = ['bg', 'group', 'branch', 'ggb']

/**
 * The GGB a placement sits under: its BG's, else its Group's (a "Shared with this
 * group" placement has only the Group). Only a GGB the viewer can see (`ctx.ggbs`):
 * the API leaves out the ones it may not, so they never become an option.
 */
export function ggbOf(p, ctx) {
  if (!ctx.ggbs) return null
  const bg = String(p.bg.id).startsWith('shared:') ? null : ctx.companies.get(p.bg.id)
  const groupId = p.group?.id || bg?.groupId || ''
  const id = bg?.resellerId || (groupId ? ctx.groups.get(groupId)?.resellerId : '') || ''
  const ggb = id ? ctx.ggbs.get(id) : null
  return ggb ? { id: ggb.id, name: ggb.name || 'GGB' } : null
}

/**
 * The company / group / branch / GGB index of the vehicles a page lists.
 * @param {Array} vehicles  the page's vehicles ({ id, ... })
 * @param {(v) => object|null} rowOf  the vehicle's Settings registration, or null
 * @param {{companies: Map, groups: Map, branches: Map, ggbs?: Map}} ctx  Maps by id;
 *   without `ggbs` there is no GGB scope
 * @returns {{bg: object[], group: object[], branch: object[], ggb: object[]}}
 *   each { key, kind, id, label, ids }, sorted by label
 */
export function buildScopeIndex(vehicles, rowOf, ctx) {
  const maps = Object.fromEntries(KINDS.map(k => [k, new Map()]))
  const add = (kind, part, id) => {
    if (!part?.id) return
    let s = maps[kind].get(part.id)
    if (!s) { s = { key: `${kind}:${part.id}`, kind, id: part.id, label: part.name, ids: [] }; maps[kind].set(part.id, s) }
    if (!s.ids.includes(id)) s.ids.push(id)
  }
  for (const v of vehicles ?? []) {
    const row = rowOf(v)
    if (!row?.companyId) continue
    for (const p of placementsOf(row, ctx)) {
      if (!p) continue
      // "Shared with this group" is a pseudo company, and "bg:<id>" a branch named after its BG.
      if (!String(p.bg.id).startsWith('shared:')) add('bg', p.bg, v.id)
      if (p.group && ctx.groups.has(p.group.id)) add('group', p.group, v.id)
      if (p.branch && !String(p.branch.id).startsWith('bg:')) add('branch', p.branch, v.id)
      add('ggb', ggbOf(p, ctx), v.id)
    }
  }
  const out = {}
  for (const k of KINDS) out[k] = [...maps[k].values()].sort((a, b) => a.label.localeCompare(b.label))
  return out
}

/** Every scope of the index, one flat list (companies, groups, branches, GGBs). */
export const allScopes = index => KINDS.flatMap(k => index?.[k] ?? [])

/** Does the index have anything to offer beyond the plain vehicle list? */
export const hasScopes = index => allScopes(index).length > 0

/** 'all' | 'some' | 'none': how much of the scope is in the selection (a Set of ids). */
export function scopeState(scope, selected) {
  if (!scope.ids.length) return 'none'
  let n = 0
  for (const id of scope.ids) if (selected.has(id)) n++
  return n === 0 ? 'none' : n === scope.ids.length ? 'all' : 'some'
}

/**
 * The selection after ticking a scope: every member added, or (when all were in) removed.
 * Returns an array of ids, in the page's vehicle order; null when that is every vehicle.
 * @param {string[]} allIds  every vehicle id the page lists
 * @param {string[]|null} current  the page's selection (null = all)
 */
export function toggleScope(scope, current, allIds) {
  const selected = new Set(current ?? allIds)
  const remove = scopeState(scope, selected) === 'all'
  for (const id of scope.ids) { if (remove) selected.delete(id); else selected.add(id) }
  const next = allIds.filter(id => selected.has(id))
  return next.length === allIds.length ? null : next
}

/** Case-insensitive match of a search text against a label. */
export const matchesSearch = (label, q) => !q.trim() || String(label ?? '').toLowerCase().includes(q.trim().toLowerCase())

/**
 * The company name for a report header / summary, or null when the selection is not a company:
 * 'Al Jaber Leasing (11)' when exactly its vehicles are chosen, 'Al Jaber Leasing + 2 vehicles'
 * when they and a few more are. The largest fully covered scope (company first, then group,
 * then branch) with at least two vehicles wins. Everything selected, or nothing, is null: the
 * page's own 'All (21)' stays.
 * @param {string[]} ids  the selected vehicle ids
 */
export function scopeSelectionLabel(index, ids, totalCount) {
  if (!index || !ids?.length || ids.length >= totalCount) return null
  const selected = new Set(ids)
  let best = null
  for (const kind of ['bg', 'group', 'branch']) {
    for (const s of index[kind]) {
      if (s.ids.length < 2 || scopeState(s, selected) !== 'all') continue
      if (!best || s.ids.length > best.ids.length) best = s
    }
    if (best) break
  }
  // A whole GGB names itself when it is larger than the best company / group / branch.
  for (const s of index.ggb ?? []) {
    if (s.ids.length < 2 || scopeState(s, selected) !== 'all') continue
    if (!best || s.ids.length > best.ids.length) best = s
  }
  if (!best) return null
  const extra = ids.length - best.ids.length
  if (extra === 0) return `${best.label} (${best.ids.length})`
  return `${best.label} + ${extra} vehicle${extra === 1 ? '' : 's'}`
}

/** Select options of the COMPANY field: [{ title, scopes }] for the kinds that have data. */
export function scopeOptionGroups(index) {
  const title = { bg: 'Companies', group: 'Groups', branch: 'Branches', ggb: 'GGB' }
  return KINDS
    .map(kind => ({ kind, title: title[kind], scopes: index?.[kind] ?? [] }))
    .filter(g => g.scopes.length > 0)
}

/** The scope with this key ('bg:<id>', 'ggb:<id>' …), or null ('all', unknown). */
export const findScope = (index, key) => (key && key !== 'all' ? allScopes(index).find(s => s.key === key) ?? null : null)

/**
 * Is the vehicle in the scope? null scope = every vehicle. A vehicle shared into a
 * company, group or branch is in it, as in the index.
 */
export const vehicleInScope = (scope, vehicleId) => !scope || scope.ids.includes(vehicleId)

/**
 * Is the driver in the scope? Drivers belong to a Business Group (no branch), so:
 * a company, group or GGB scope takes the drivers of its companies; any scope also
 * takes a driver whose vehicle is in it (a driver of the owner on a vehicle shared
 * in). A branch scope only has the drivers of its vehicles.
 * @param {{companyId: string, vehicleId?: string}} driver
 * @param {object|null} scope  an index entry ({ kind, id, ids }), null = all
 * @param {{companies: Map, groups: Map}} ctx
 */
export function driverInScope(driver, scope, ctx) {
  if (!scope) return true
  if (driver?.vehicleId && scope.ids.includes(driver.vehicleId)) return true
  const bg = ctx?.companies?.get(driver?.companyId)
  switch (scope.kind) {
    case 'bg': return driver?.companyId === scope.id
    case 'group': return !!bg && bg.groupId === scope.id
    case 'ggb': return !!bg && (bg.resellerId || ctx.groups?.get(bg.groupId)?.resellerId) === scope.id
    default: return false
  }
}

/**
 * The index with every company the viewer can see, also those without a vehicle
 * yet, so a driver report can still pick them (their scope has no vehicle ids).
 * A company's Group and GGB are added the same way when they are missing.
 * @param {{companies: Map, groups: Map, ggbs?: Map}} ctx
 */
export function withEmptyCompanies(index, ctx) {
  const out = Object.fromEntries(KINDS.map(k => [k, [...(index?.[k] ?? [])]]))
  const have = kind => new Set(out[kind].map(s => s.id))
  const add = (kind, id, name) => {
    if (!id || have(kind).has(id)) return
    out[kind].push({ key: `${kind}:${id}`, kind, id, label: name || '—', ids: [] })
  }
  for (const c of ctx.companies.values()) {
    add('bg', c.id, c.name)
    const g = c.groupId ? ctx.groups.get(c.groupId) : null
    if (g) add('group', g.id, g.name)
    const ggbId = c.resellerId || g?.resellerId
    const ggb = ggbId ? ctx.ggbs?.get(ggbId) : null
    if (ggb) add('ggb', ggb.id, ggb.name)
  }
  for (const k of KINDS) out[k].sort((a, b) => a.label.localeCompare(b.label))
  return out
}

const sameIds = (a, b) => a.size === b.size && [...a].every(x => b.has(x))

/**
 * What the COMPANY field shows for the page's selection.
 * @param {string|null} chosenKey  the scope the user last picked ('bg:1'), or null
 * @param {string[]|null} selectedIds  the page's selection (null = all)
 * @returns {{key: string, scope: object|null, listIds: string[], selectedCount: number}}
 *   key: 'all' | a scope key | 'custom'; listIds: the vehicles the VEHICLES list offers
 */
export function resolveScopeView(index, selectedIds, allIds, chosenKey) {
  const sel = new Set(selectedIds ?? allIds)
  const all = allScopes(index)
  const result = (key, scope) => ({ key, scope, listIds: scope ? allIds.filter(id => scope.ids.includes(id)) : allIds, selectedCount: sel.size })
  const chosen = chosenKey ? all.find(s => s.key === chosenKey) : null
  // Ticks inside a chosen scope keep it (shown as "k of n"); a selection reaching outside it does not.
  if (chosen && [...sel].every(id => chosen.ids.includes(id))) return result(chosen.key, chosen)
  if (selectedIds == null || (allIds.length > 0 && sameIds(sel, new Set(allIds)))) return result('all', null)
  const exact = all.find(s => sameIds(new Set(s.ids), sel))
  if (exact) return result(exact.key, exact)
  return result('custom', null)
}

/*
 * Every report opens with no vehicle chosen (owner, 2026-12-13): a page starts its selection
 * state as [] so nothing is fetched for the whole fleet on page open, and only what the user
 * picks is used. null ("all") comes only from an explicit pick (All companies, the "All
 * vehicles" tick).
 */

/** The hint shown while nothing is chosen; the Generate button stays off. */
export const NO_VEHICLE_HINT = 'Select at least one vehicle'

/** Is this selection (null = all, or an array of ids) empty? */
export const isEmptySelection = ids => Array.isArray(ids) && ids.length === 0

/** The selection after picking a scope in the COMPANY field (null = all vehicles). */
export function selectionForScope(scope, allIds) {
  if (!scope) return null
  const ids = allIds.filter(id => scope.ids.includes(id))
  return ids.length === allIds.length ? null : ids
}
