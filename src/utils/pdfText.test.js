import { describe, it, expect } from 'vitest'
import { jsPDF } from 'jspdf'
import { pdfSafe, withPdfSafeText } from './pdfText'

const drawn = doc => [...doc.output().matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)].map(m => m[1])

describe('pdfSafe', () => {
  it('leaves text Helvetica can draw alone, WinAnsi punctuation included', () => {
    for (const s of ['Mussafah — Bay 1', 'A – B “q” • € ™', 'é ü ß ×', '25.20000, 55.27000', '']) expect(pdfSafe(s)).toBe(s)
  })
  it('drops accents it cannot draw and marks letters with no glyph', () => {
    expect(pdfSafe('Wishāh, Al Dhaid')).toBe('Wishah, Al Dhaid')
    expect(pdfSafe('Al Khawānīj')).toBe('Al Khawanij')
    expect(pdfSafe('Driver محمد')).toBe('Driver ????')
  })
  it('spells out the symbols the report headers use', () => {
    expect(pdfSafe('Excess Idle :  ≥ 10 min')).toBe('Excess Idle :  >= 10 min')
    expect(pdfSafe('08:00 → 09:10, ≤ 5')).toBe('08:00 -> 09:10, <= 5')
  })
  it('passes non-strings through', () => {
    expect(pdfSafe(12)).toBe(12)
    expect(pdfSafe(null)).toBe(null)
  })
})

describe('withPdfSafeText', () => {
  it('keeps a whole cell readable when one letter has no glyph (jsPDF writes such a string as UTF-16 junk)', () => {
    const raw = new jsPDF({ unit: 'pt' })
    raw.text('Wishāh, Sharjah', 10, 10)
    expect(drawn(raw)[0]).toContain('\u0000') // the bug: every letter padded with a zero byte

    const doc = withPdfSafeText(new jsPDF({ unit: 'pt' }))
    doc.text('Wishāh, Sharjah', 10, 10)
    doc.text(['Line ā', 'Line 2'], 10, 30)
    expect(drawn(doc)).toEqual(['Wishah, Sharjah', 'Line a', 'Line 2'])
    expect(doc.splitTextToSize('Wishāh', 500)).toEqual(['Wishah'])
  })
})
