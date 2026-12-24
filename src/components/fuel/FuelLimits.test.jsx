import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { FuelLimitsFields, limitsForm } from './FuelLimits'
import { checkLimits } from '../../utils/fuelLimits'

// "No fuel sensor on this vehicle" next to Expected L/100 km (client, 2026-12-24).
describe('the Limits fields: No fuel sensor', () => {
  const html = (values, errors = {}) => renderToStaticMarkup(<FuelLimitsFields values={values} errors={errors} onChange={() => {}} idPrefix="t" />)

  it('a checkbox with its hint, unchecked by default', () => {
    const out = html(limitsForm(null))
    expect(out).toContain('No fuel sensor on this vehicle')
    expect(out).toContain('Fuel is estimated from distance × expected L/100 km and marked Estimated.')
    expect(out).toMatch(/<input[^>]*id="t-noFuelSensor"[^>]*type="checkbox"/)
    expect(out).not.toMatch(/id="t-noFuelSensor"[^>]*checked/)
  })
  it('checked when the vehicle has the flag', () => {
    expect(html(limitsForm({ expectedLPer100Km: 17, noFuelSensor: true }))).toMatch(/id="t-noFuelSensor"[^>]*checked/)
  })
  it('ticked without an expected value: a plain message under the box, never saved quietly', () => {
    const form = { ...limitsForm(null), noFuelSensor: true }
    const { errors, values } = checkLimits(form)
    expect(errors.noFuelSensor).toBe('Enter the expected L/100 km first: fuel is estimated from it.')
    expect(html(form, errors)).toContain('Enter the expected L/100 km first: fuel is estimated from it.')
    expect(values.noFuelSensor).toBe(true)
  })
  it('the form of a limits view', () => {
    expect(limitsForm({ expectedLPer100Km: 17, noFuelSensor: true })).toMatchObject({ expectedLPer100Km: '17', noFuelSensor: true })
    expect(limitsForm({ expectedLPer100Km: 17 })).toMatchObject({ noFuelSensor: false })
  })
})
