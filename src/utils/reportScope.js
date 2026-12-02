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
]

const EMPTY = { bg: [], group: [], branch: [] }

/**
 * The company / group / branch index of the vehicles a page lists.
 * @param {Array} vehicles  the page's vehicles ({ id, ... })
 * @param {(v) => object|null} rowOf  the vehicle's Settings registration, or null
 * @param {{companies: Map, groups: Map, branches: Map}} ctx  Maps by id
 * @returns {{bg: object[], group: object[], branch: object[]}}  each { key, kind, label, ids }, sorted by label
 */
export function buildScopeIndex(vehicles, rowOf, ctx) {
  const maps = { bg: new Map(), group: new Map(), branch: new Map() }
  const add = (kind, part, id) => {
    if (!part?.id) return
    let s = maps[kind].get(part.id)
    if (!s) { s = { key: `${kind}:${part.id}`, kind, label: part.name, ids: [] }; maps[kind].set(part.id, s) }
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
    }
  }
  const out = {}
  for (const k of Object.keys(EMPTY)) out[k] = [...maps[k].values()].sort((a, b) => a.label.localeCompare(b.label))
  return out
}

/** Does the index have anything to offer beyond the plain vehicle list? */
export const hasScopes = index => !!index && (index.bg.length > 0 || index.group.length > 0 || index.branch.length > 0)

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
  if (!best) return null
  const extra = ids.length - best.ids.length
  if (extra === 0) return `${best.label} (${best.ids.length})`
  return `${best.label} + ${extra} vehicle${extra === 1 ? '' : 's'}`
}
