import { describe, it, expect } from 'vitest'
import { loadSheetMode, saveSheetMode, SHEET_MODE_KEY, clampSheetVh } from './sheetMode'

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

describe('clampSheetVh', () => {
  it('lowers an old 80 to 60', () => { expect(clampSheetVh(80)).toBe(60) })
  it('keeps values in range and raises tiny ones to 20', () => {
    expect(clampSheetVh(42)).toBe(42)
    expect(clampSheetVh(5)).toBe(20)
  })
  it('rejects junk', () => {
    expect(clampSheetVh('abc')).toBeNull()
    expect(clampSheetVh(0)).toBeNull()
    expect(clampSheetVh(null)).toBeNull()
  })
})
