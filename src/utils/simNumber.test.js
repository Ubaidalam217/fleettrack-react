import { describe, it, expect } from 'vitest'
import { looksLikePhone, simFromRaw, simNumberOf } from './simNumber'

describe('simNumber', () => {
  it('accepts phone-like values and rejects SIM serials and words', () => {
    expect(looksLikePhone('+971 50 123 4567')).toBe(true)
    expect(looksLikePhone('0501234567')).toBe(true)
    expect(looksLikePhone('8997101234567890123')).toBe(false)
    expect(looksLikePhone('n/a')).toBe(false)
    expect(looksLikePhone('')).toBe(false)
  })

  it('reads a number from the raw fields whose name says SIM or mobile', () => {
    expect(simFromRaw({ Speed: 40, SimNo: '971501234567' })).toBe('971501234567')
    expect(simFromRaw({ 'Mobile No': '0501234567' })).toBe('0501234567')
    expect(simFromRaw({ Imei: '864636068585849', Simulation: '0501234567' })).toBe('')
    expect(simFromRaw({ sim: { a: 1 } })).toBe('')
    expect(simFromRaw(null)).toBe('')
  })

  it('prefers the Settings number', () => {
    expect(simNumberOf(' 0509999999 ', { uffizio: { raw: { SimNo: '0501234567' } } })).toBe('0509999999')
    expect(simNumberOf('', { uffizio: { raw: { SimNo: '0501234567' } } })).toBe('0501234567')
    expect(simNumberOf('', {})).toBe('')
  })
})
