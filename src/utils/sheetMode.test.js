import { describe, it, expect } from 'vitest'
import { loadSheetMode, saveSheetMode, SHEET_MODE_KEY } from './sheetMode'

const mem = (init = {}) => {
  const d = { ...init }
  return { getItem: k => (k in d ? d[k] : null), setItem: (k, v) => { d[k] = String(v) }, d }
}

describe('sheetMode', () => {
  it('opens collapsed by default', () => {
    expect(loadSheetMode(mem())).toBe('min')
  })
  it('remembers a user who opened it', () => {
    const s = mem()
    saveSheetMode('normal', s)
    expect(loadSheetMode(s)).toBe('normal')
    saveSheetMode('min', s)
    expect(loadSheetMode(s)).toBe('min')
  })
  it('never stores max or junk', () => {
    const s = mem()
    saveSheetMode('max', s)
    expect(s.d[SHEET_MODE_KEY]).toBeUndefined()
    expect(loadSheetMode(mem({ [SHEET_MODE_KEY]: 'max' }))).toBe('min')
  })
  it('survives a throwing storage', () => {
    const bad = { getItem() { throw new Error('x') }, setItem() { throw new Error('x') } }
    expect(loadSheetMode(bad)).toBe('min')
    expect(() => saveSheetMode('normal', bad)).not.toThrow()
  })
})
