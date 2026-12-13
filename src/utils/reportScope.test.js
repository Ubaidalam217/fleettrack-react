import { describe, expect, it } from 'vitest'
import {
  buildScopeIndex, driverInScope, findScope, hasScopes, isEmptySelection, matchesSearch, NO_VEHICLE_HINT, resolveScopeView, scopeOptionGroups,
  scopeSelectionLabel, scopeState, selectionForScope, toggleScope, vehicleInScope, withEmptyCompanies,
} from './reportScope'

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
    expect(buildScopeIndex(V, () => null, ctx)).toEqual({ bg: [], group: [], branch: [], ggb: [] })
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

describe('GGB scope', () => {
  // ggX holds grp1 (so bgA); bgB has no group but sits straight under ggY.
  const gctx = {
    companies: new Map([
      ['bgA', { id: 'bgA', name: 'Al Jaber Leasing', groupId: 'grp1', resellerId: '' }],
      ['bgB', { id: 'bgB', name: 'Desert Rose', groupId: '', resellerId: 'ggY' }],
    ]),
    groups: new Map([['grp1', { id: 'grp1', name: 'Dubai Metro', resellerId: 'ggX' }]]),
    branches: ctx.branches,
    ggbs: new Map([['ggX', { id: 'ggX', name: 'Emirates GGB' }], ['ggY', { id: 'ggY', name: 'Northern GGB' }]]),
  }
  const gi = buildScopeIndex(V, v => rows[v.id] ?? null, gctx)

  it('puts each vehicle under the GGB of every place it shows, shared ones included', () => {
    expect(gi.ggb.map(s => [s.key, s.ids])).toEqual([['ggb:ggX', ['1', '2', '3', '5']], ['ggb:ggY', ['4', '5']]])
  })
  it('offers GGB last and only when GGBs are known', () => {
    expect(scopeOptionGroups(gi).map(g => g.title)).toEqual(['Companies', 'Groups', 'Branches', 'GGB'])
    expect(index.ggb).toEqual([])
  })
  it('leaves out a GGB the user may not see', () => {
    const hidden = buildScopeIndex(V, v => rows[v.id] ?? null, { ...gctx, ggbs: new Map([['ggX', { id: 'ggX', name: 'Emirates GGB' }]]) })
    expect(hidden.ggb.map(s => s.key)).toEqual(['ggb:ggX'])
  })
  it('names a whole GGB when it is larger than any company in it', () => {
    const two = { ...gctx, companies: new Map([...gctx.companies, ['bgC', { id: 'bgC', name: 'Coast', groupId: 'grp1' }]]) }
    const r = { ...rows, 6: { companyId: 'bgC', branchId: '' } }
    const i2 = buildScopeIndex(V, v => r[v.id] ?? null, two)
    expect(i2.ggb[0].ids).toEqual(['1', '2', '3', '5', '6'])
    // ggX = bgA + bgC: larger than Al Jaber Leasing (4), the best company.
    expect(scopeSelectionLabel(i2, ['1', '2', '3', '5', '6'], 6)).toBe('Emirates GGB (5)')
    // Just Al Jaber's vehicles still name Al Jaber.
    expect(scopeSelectionLabel(i2, ['1', '2', '3', '5'], 6)).toBe('Al Jaber Leasing (4)')
  })
  it('finds a scope by key and resolves it in the company field', () => {
    expect(findScope(gi, 'ggb:ggY').ids).toEqual(['4', '5'])
    expect(findScope(gi, 'all')).toBeNull()
    expect(resolveScopeView(gi, ['4', '5'], ALL, 'ggb:ggY').key).toBe('ggb:ggY')
  })
})

describe('vehicleInScope / driverInScope', () => {
  const gctx = {
    companies: new Map([['bgA', { id: 'bgA', groupId: 'grp1', resellerId: '' }], ['bgB', { id: 'bgB', groupId: '', resellerId: 'ggY' }]]),
    groups: new Map([['grp1', { id: 'grp1', resellerId: 'ggX' }]]),
  }
  const scope = (kind, id, ids) => ({ kind, id, key: `${kind}:${id}`, ids })
  it('takes every vehicle without a scope and the members with one', () => {
    expect(vehicleInScope(null, '9')).toBe(true)
    expect(vehicleInScope(index.branch[0], '5')).toBe(true) // shared into the branch
    expect(vehicleInScope(index.branch[0], '2')).toBe(false)
  })
  it('places a driver by its company, group and GGB', () => {
    const d = { companyId: 'bgA', vehicleId: '' }
    expect(driverInScope(d, scope('bg', 'bgA', []), gctx)).toBe(true)
    expect(driverInScope(d, scope('bg', 'bgB', []), gctx)).toBe(false)
    expect(driverInScope(d, scope('group', 'grp1', []), gctx)).toBe(true)
    expect(driverInScope(d, scope('ggb', 'ggX', []), gctx)).toBe(true)
    expect(driverInScope(d, scope('ggb', 'ggY', []), gctx)).toBe(false)
    expect(driverInScope({ companyId: 'bgB' }, scope('ggb', 'ggY', []), gctx)).toBe(true)
  })
  it('takes a driver whose vehicle is in the scope; a branch only those', () => {
    expect(driverInScope({ companyId: 'bgB', vehicleId: '5' }, scope('bg', 'bgA', ['5']), gctx)).toBe(true)
    expect(driverInScope({ companyId: 'bgA', vehicleId: '1' }, scope('branch', 'brA', ['1', '5']), gctx)).toBe(true)
    expect(driverInScope({ companyId: 'bgA', vehicleId: '' }, scope('branch', 'brA', ['1', '5']), gctx)).toBe(false)
  })
})

describe('withEmptyCompanies', () => {
  it('adds companies (and their group and GGB) that have no vehicle yet', () => {
    const c = {
      companies: new Map([['bgA', { id: 'bgA', name: 'Al Jaber Leasing', groupId: 'grp1' }], ['bgZ', { id: 'bgZ', name: 'Zed', groupId: 'grp9' }]]),
      groups: new Map([['grp1', { id: 'grp1', name: 'Dubai Metro' }], ['grp9', { id: 'grp9', name: 'Nine', resellerId: 'ggX' }]]),
      ggbs: new Map([['ggX', { id: 'ggX', name: 'Emirates GGB' }]]),
    }
    const out = withEmptyCompanies(index, c)
    expect(out.bg.map(s => [s.label, s.ids.length])).toEqual([['Al Jaber Leasing', 4], ['Desert Rose', 2], ['Zed', 0]])
    expect(out.group.map(s => s.label)).toEqual(['Dubai Metro', 'Nine'])
    expect(out.ggb.map(s => s.key)).toEqual(['ggb:ggX'])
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
