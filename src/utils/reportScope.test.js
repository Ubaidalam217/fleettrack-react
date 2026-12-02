import { describe, expect, it } from 'vitest'
import { buildScopeIndex, hasScopes, matchesSearch, scopeSelectionLabel, scopeState, toggleScope } from './reportScope'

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
