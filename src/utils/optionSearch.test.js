import { describe, it, expect } from 'vitest'
import { matchesOption, filterOptionGroups, firstOption } from './optionSearch.js'

const groups = [
  { title: 'Companies', options: [{ value: 'a', label: 'AAA Transport service (2)' }, { value: 'b', label: 'Al Jaber Leasing - Fuel (45)' }, { value: 'c', label: 'Al Firas General Contracting (14)' }] },
  { title: 'Groups', options: [{ value: 'g', label: 'Al Jaber Group (3)' }] },
]

describe('matchesOption', () => {
  it('matches words in any order, ignoring case and extra spaces', () => {
    expect(matchesOption('Al Jaber Leasing - Fuel (45)', 'jaber fuel')).toBe(true)
    expect(matchesOption('Al Jaber Leasing - Fuel (45)', '  FUEL   al ')).toBe(true)
    expect(matchesOption('Al Jaber Leasing - Fuel (45)', 'jaber hauling')).toBe(false)
  })
  it('an empty search matches everything', () => {
    expect(matchesOption('x', '')).toBe(true)
    expect(matchesOption('x', '   ')).toBe(true)
    expect(matchesOption(null, 'a')).toBe(false)
  })
})

describe('filterOptionGroups', () => {
  it('keeps matching options and drops empty groups', () => {
    const r = filterOptionGroups(groups, 'jaber')
    expect(r.map(g => g.title)).toEqual(['Companies', 'Groups'])
    expect(r[0].options.map(o => o.value)).toEqual(['b'])
    expect(filterOptionGroups(groups, 'transport').map(g => g.title)).toEqual(['Companies'])
    expect(filterOptionGroups(groups, 'zzz')).toEqual([])
  })
  it('returns everything for an empty search and tolerates no groups', () => {
    expect(filterOptionGroups(groups, '')).toEqual(groups)
    expect(filterOptionGroups(null, 'a')).toEqual([])
  })
})

describe('firstOption', () => {
  it('is what Enter picks', () => {
    expect(firstOption(groups, 'al')?.value).toBe('b')
    expect(firstOption(groups, 'group')?.value).toBe('g')
    expect(firstOption(groups, 'zzz')).toBeNull()
  })
})
