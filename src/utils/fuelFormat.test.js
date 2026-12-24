import { describe, expect, it } from 'vitest'
import { flagText, fmtRaw } from './fuelFormat'
import { rawToLitres } from './fuelCalibration'

// Client, 2026-12-24: "show the value all the time, even raw" — no "not calibrated" on a card, graph or report.
describe('a raw sensor value is shown plainly', () => {
  it('a vehicle with no calibration: the reason reads "Raw sensor value", not "not calibrated"', () => {
    const r = rawToLitres(255, null)
    expect(r).toEqual({ litres: null, flag: 'no_calibration' })
    expect(flagText(r.flag)).toBe('Raw sensor value')
    expect(flagText('no_calibration').toLowerCase()).not.toContain('calibrated')
  })
  it('the raw value itself is formatted as it is sent', () => {
    expect(fmtRaw(255)).toBe('255')
    expect(fmtRaw(3796)).toBe('3,796')
  })
  it('the other reasons are unchanged', () => {
    expect(flagText('out_of_range')).toBe('Outside the calibration — not converted')
    expect(flagText('no_tank')).toBe('Tank capacity missing')
    expect(flagText(null)).toBe('')
  })
})
