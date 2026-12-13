import { describe, expect, it } from 'vitest'
import { buildScopeIndex, hasScopes, isEmptySelection, matchesSearch, NO_VEHICLE_HINT, resolveScopeView, scopeOptionGroups, scopeSelectionLabel, scopeState, selectionForScope, toggleScope } from './reportScope'

const rows = {
  1: { companyId: 'bgA', branchId: 'brA' },
  2: { companyId: 'bgA', branchId: '' },
  3: { companyId: 'bgA', branchId: '' },
  4: { companyId: 'bgB', branchId: '' },
  // owned by B, also shared to A's branch and to a group
  5: { companyId: 'bgB', branchId: '', shares: [{ level: 'branch', companyId: 'bgA', branchId: 'brA', id: 's1' }, { level: 'group', groupId: 'grp1', id: 's2' }] },
}
const ctx = {
  companies: new Map([['bgA', { id: 'bgA', name: 'Al Jaber Leasing', groupId: 'grp1' }], ['bgB', { id: 'bgB', name: 'Desert Rose', groupId: '' }]]),
  groups: new Map([['grp1', { id: 'grp1', name: 'Dubai Metro' }]]),
  branches: new Map([['brA', { id: 'brA', name: 'Mussafah' }]]),
}
const V = [1, 2, 3, 4, 5, 6].map(id => ({ id: String(id) }))
const ALL = V.map(v => v.id)
const index = buildScopeIndex(V, v => rows[v.id] ?? null, ctx)

describe('buildScopeIndex', () => {
  it('lists companies with their vehicles, shared ones under each place', () => {
    expect(index.bg.map(s => [s.label, s.ids])).toEqual([['Al Jaber Leasing', ['1', '2', '3', '5']], ['Desert Rose', ['4', '5']]])
  })
  it('lists groups and real branches only', () => {
    expect(index.group.map(s => [s.label, s.ids])).toEqual([['Dubai Metro', ['1', '2', '3', '5']]])
    expect(index.branch.map(s => [s.label, s.ids])).toEqual([['Mussafah', ['1', '5']]])
  })
  it('leaves unregistered vehicles out and is empty without data', () => {
    expect(buildScopeIndex(V, () => null, ctx)).toEqual({ bg: [], group: [], branch: [] })
    expect(hasScopes(buildScopeIndex(V, () => null, ctx))).toBe(false)
    expect(hasScopes(index)).toBe(true)
  })
})

describe('toggleScope / scopeState', () => {
  const jaber = index.bg[0]
  it('ticks every member and keeps page order', () => {
    expect(toggleScope(jaber, [], ALL)).toEqual(['1', '2', '3', '5'])
    expect(toggleScope(jaber, ['6'], ALL)).toEqual(['1', '2', '3', '5', '6'])
  })
  it('unticks when all are in; from "all" it leaves the rest', () => {
    expect(toggleScope(jaber, ['1', '2', '3', '5'], ALL)).toEqual([])
    expect(toggleScope(jaber, null, ALL)).toEqual(['4', '6'])
  })
  it('returns null when the result is every vehicle', () => {
    expect(toggleScope(jaber, ['4', '6', '1'], ALL)).toBe(null)
  })
  it('reports none / some / all', () => {
    expect(scopeState(jaber, new Set())).toBe('none')
    expect(scopeState(jaber, new Set(['1']))).toBe('some')
    expect(scopeState(jaber, new Set(['1', '2', '3', '5']))).toBe('all')
  })
})

describe('scopeSelectionLabel', () => {
  it('names the company when exactly its vehicles are chosen', () => {
    expect(scopeSelectionLabel(index, ['1', '2', '3', '5'], 6)).toBe('Al Jaber Leasing (4)')
  })
  it('adds the extra vehicles', () => {
    expect(scopeSelectionLabel(index, ['1', '2', '3', '5', '6'], 6)).toBe('Al Jaber Leasing + 1 vehicle')
    expect(scopeSelectionLabel(index, ['1', '2', '3', '5', '4'], 6)).toBe('Al Jaber Leasing + 1 vehicle')
  })
  it('is null for a partial company, one vehicle, all or none', () => {
    expect(scopeSelectionLabel(index, ['1', '2'], 6)).toBe(null)
    expect(scopeSelectionLabel(index, ['6'], 6)).toBe(null)
    expect(scopeSelectionLabel(index, ALL, 6)).toBe(null)
    expect(scopeSelectionLabel(index, [], 6)).toBe(null)
    expect(scopeSelectionLabel(null, ['1', '2'], 6)).toBe(null)
  })
})

describe('matchesSearch', () => {
  it('matches case-insensitively and an empty search matches all', () => {
    expect(matchesSearch('Al Jaber', 'jab')).toBe(true)
    expect(matchesSearch('Al Jaber', 'xyz')).toBe(false)
    expect(matchesSearch('Al Jaber', '  ')).toBe(true)
  })
})

describe('company field logic', () => {
  it('offers only the kinds that have data', () => {
    expect(scopeOptionGroups(index).map(g => g.title)).toEqual(['Companies', 'Groups', 'Branches'])
    expect(scopeOptionGroups({ bg: [], group: [], branch: [] })).toEqual([])
  })
  it('maps a scope to its vehicle ids, null when that is every vehicle', () => {
    expect(selectionForScope(index.bg[1], ALL)).toEqual(['4', '5'])
    expect(selectionForScope(null, ALL)).toBeNull()
    expect(selectionForScope({ ids: ALL }, ALL)).toBeNull()
  })
  it('maps a selection to the option', () => {
    expect(resolveScopeView(index, null, ALL, null).key).toBe('all')
    expect(resolveScopeView(index, ['4', '5'], ALL, null).key).toBe('bg:bgB')
    expect(resolveScopeView(index, ['2', '4'], ALL, null).key).toBe('custom')
  })
  it('keeps the chosen scope while vehicles are unticked, and lists only its vehicles', () => {
    const v = resolveScopeView(index, ['1', '2'], ALL, 'bg:bgA')
    expect(v.key).toBe('bg:bgA')
    expect(v.listIds).toEqual(['1', '2', '3', '5'])
    expect(v.selectedCount).toBe(2)
  })
  it('drops the chosen scope when the selection reaches outside it', () => {
    const v = resolveScopeView(index, ['1', '4'], ALL, 'bg:bgA')
    expect(v.key).toBe('custom')
    expect(v.listIds).toEqual(ALL)
  })
})

describe('a report opens with no vehicle chosen (owner, 2026-12-13)', () => {
  it('an empty selection is "Choose a company…", lists every vehicle and counts none', () => {
    const v = resolveScopeView(index, [], ALL, null)
    expect(v.key).toBe('custom')
    expect(v.selectedCount).toBe(0)
    expect(v.listIds).toEqual(ALL)
  })
  it('isEmptySelection: only an empty array; null is every vehicle', () => {
    expect(isEmptySelection([])).toBe(true)
    expect(isEmptySelection(null)).toBe(false)
    expect(isEmptySelection(['1'])).toBe(false)
    expect(NO_VEHICLE_HINT).toBe('Select at least one vehicle')
  })
  it('picking a company from nothing selects exactly its vehicles; All companies is the explicit all', () => {
    const bgA = index.bg.find(s => s.key === 'bg:bgA')
    expect(selectionForScope(bgA, ALL)).toEqual(['1', '2', '3', '5'])
    expect(selectionForScope(null, ALL)).toBeNull()
  })
  it('no company label for an empty selection', () => {
    expect(scopeSelectionLabel(index, [], ALL.length)).toBeNull()
  })
})
