import { describe, it, expect } from 'vitest'
import { findScope, pickerVehicles } from './driverVehiclePicker'

const vs = [{ id: 'a', n: 'KA 3' }, { id: 'b', n: 'KA 1' }, { id: 'c', n: 'DX 2' }]
const labelOf = v => v.n
const index = { bg: [], group: [{ key: 'group:g', ids: ['a', 'c'] }], branch: [{ key: 'branch:b', ids: ['b'] }] }

describe('driverVehiclePicker', () => {
  it('finds scopes by key; all/unknown is null', () => {
    expect(findScope(index, 'group:g').ids).toEqual(['a', 'c'])
    expect(findScope(index, 'all')).toBeNull()
    expect(findScope(index, 'nope')).toBeNull()
  })
  it('sorts and limits to the scope', () => {
    expect(pickerVehicles(vs, { labelOf }).map(v => v.id)).toEqual(['c', 'b', 'a'])
    expect(pickerVehicles(vs, { labelOf, scope: index.group[0] }).map(v => v.id)).toEqual(['c', 'a'])
  })
  it('searches label and note', () => {
    expect(pickerVehicles(vs, { labelOf, q: 'ka' }).map(v => v.id)).toEqual(['b', 'a'])
    expect(pickerVehicles(vs, { labelOf, q: 'zed', noteOf: v => (v.id === 'c' ? 'Zed' : '') }).map(v => v.id)).toEqual(['c'])
  })
  it('keeps the chosen vehicle even when filtered out', () => {
    expect(pickerVehicles(vs, { labelOf, q: 'DX', keepId: 'a' }).map(v => v.id)).toEqual(['c', 'a'])
  })
})
