import { describe, expect, it } from 'vitest'
import {
  FUEL_ALERT_ROWS, pickRule, rowFromRule, validateRow, rowChanged, ruleToSave, helpText, severityOptions, panelBusinessGroups,
} from './fuelAlertPanel'
import { alert as A } from '../../data/adapters'

// Invented rules, in the form's shape (data/adapters.js alert.toFe).
const rule = (type, extra = {}) => ({
  id: `r-${type}`, name: FUEL_ALERT_ROWS.find(r => r.type === type).name, type, severity: 'High', companyId: 'bg1',
  allVehicles: true, vehicleIds: [], settings: {}, notify: { inApp: true, email: false, sms: false }, emails: [], status: 'Active', ...extra,
})

describe('Settings › Fuel › Fuel alerts', () => {
  it('four rows: faulty reading, drain / theft, fill, low fuel', () => {
    expect(FUEL_ALERT_ROWS.map(r => [r.type, r.label, r.field])).toEqual([
      ['fuel_fault', 'Faulty reading', null], ['fuel_theft', 'Drain / theft', 'litres'], ['fuel_fill', 'Fill', 'litres'], ['low_fuel', 'Low fuel', 'percent'],
    ])
  })

  it('pickRule: the BG’s rule for all vehicles first, then the default name; counts the others', () => {
    const list = [
      rule('fuel_theft', { id: 'a', name: 'Zed', allVehicles: false, vehicleIds: ['v'] }),
      rule('fuel_theft', { id: 'b', name: 'Night drain' }),
      rule('fuel_theft', { id: 'c' }),
      rule('fuel_theft', { id: 'd', companyId: 'bg2' }),
    ]
    expect(pickRule(list, 'bg1', 'fuel_theft')).toEqual({ rule: list[2], others: 2 })
    expect(pickRule(list, 'bg2', 'fuel_theft').rule.id).toBe('d')
    expect(pickRule(list, 'bg1', 'fuel_fill')).toEqual({ rule: null, others: 0 })
  })

  it('rowFromRule: on / off, severity, threshold; defaults without a rule', () => {
    expect(rowFromRule(rule('fuel_theft', { settings: { litres: '20', allowanceLph: '0' } }), 'fuel_theft')).toEqual({ on: true, severity: 'High', value: '20', lowLitres: null, exists: true })
    expect(rowFromRule(rule('low_fuel', { status: 'Inactive', severity: 'Medium', settings: { litres: null, percent: '15' } }), 'low_fuel')).toMatchObject({ on: false, value: '15', lowLitres: null })
    expect(rowFromRule(rule('low_fuel', { settings: { litres: '40', percent: '' } }), 'low_fuel').lowLitres).toBe('40')
    expect(rowFromRule(null, 'low_fuel')).toEqual({ on: false, severity: 'Medium', value: '15', lowLitres: null, exists: false })
    expect(rowFromRule(null, 'fuel_fault')).toMatchObject({ on: false, severity: 'High', value: '' })
  })

  it('validateRow: litres may be empty (vehicle’s own / 15 L), 1–1000; low fuel needs 1–99 %', () => {
    expect(validateRow('fuel_theft', { value: '' })).toBeNull()
    expect(validateRow('fuel_theft', { value: '25' })).toBeNull()
    expect(validateRow('fuel_fill', { value: '0' })).toBe('Between 1 and 1000')
    expect(validateRow('fuel_fill', { value: 'abc' })).toBe('Must be a number')
    expect(validateRow('low_fuel', { value: '' })).toBe('Enter a % of the tank')
    expect(validateRow('low_fuel', { value: '100' })).toBe('Between 1 and 99')
    expect(validateRow('low_fuel', { value: '12,5' })).toBeNull()
    expect(validateRow('low_fuel', { value: '', lowLitres: '40' })).toBeNull()
    expect(validateRow('fuel_fault', { value: '' })).toBeNull()
  })

  it('ruleToSave keeps the rule and changes only status, severity, threshold; the API body is valid', () => {
    const r = rule('fuel_theft', { emails: ['ops@example.test'], notify: { inApp: true, email: true, sms: false }, settings: { litres: '', allowanceLph: '3' } })
    const row = { on: false, severity: 'Medium', value: '25' }
    expect(rowChanged(r, 'fuel_theft', row)).toBe(true)
    expect(rowChanged(r, 'fuel_theft', rowFromRule(r, 'fuel_theft'))).toBe(false)
    const next = ruleToSave(r, 'fuel_theft', row, 'bg1')
    expect(next).toMatchObject({ id: r.id, name: r.name, status: 'Inactive', severity: 'Medium', emails: ['ops@example.test'], settings: { litres: '25', allowanceLph: '3' } })
    expect(A.toApiUpdate(next)).toMatchObject({ type: 'fuel_theft', status: 'Inactive', severity: 'Medium', params: { litres: 25, allowanceLph: 3 }, allVehicles: true })
    // Empty = each vehicle's own limit, else 15 L: sent as null.
    expect(A.toApiUpdate(ruleToSave(r, 'fuel_theft', { ...row, value: '' }, 'bg1')).params.litres).toBeNull()
  })

  it('ruleToSave: low fuel in %, a deleted rule comes back for all vehicles', () => {
    const low = ruleToSave(rule('low_fuel', { settings: { litres: '', percent: '15' } }), 'low_fuel', { on: true, severity: 'High', value: '20' }, 'bg1')
    expect(A.toApiUpdate(low).params).toEqual({ litres: null, percent: 20 })
    const kept = ruleToSave(rule('low_fuel', { settings: { litres: '40', percent: '' } }), 'low_fuel', { on: true, severity: 'High', value: '', lowLitres: '40' }, 'bg1')
    expect(A.toApiUpdate(kept).params).toEqual({ litres: 40, percent: null })
    const fresh = ruleToSave(null, 'fuel_fill', { on: true, severity: 'Medium', value: '' }, 'bg9')
    expect(A.toApiCreate(fresh)).toMatchObject({ bgId: 'bg9', name: 'Fuel fill', type: 'fuel_fill', status: 'Active', allVehicles: true, params: { litres: null }, notify: { inApp: true, email: false } })
    const fault = ruleToSave(null, 'fuel_fault', { on: true, severity: 'High', value: '' }, 'bg9')
    expect(A.toApiCreate(fault)).toMatchObject({ name: 'Faulty fuel reading', type: 'fuel_fault', params: {} })
  })

  it('help texts say what each alert does; nothing about where data comes from', () => {
    expect(helpText('fuel_theft', { value: '20' })).toMatch(/^Alert when the level falls by at least 20 L between two readings/)
    expect(helpText('fuel_theft', { value: '' })).toMatch(/own drain limit .* else 15 L/)
    expect(helpText('fuel_fill', { value: '30' })).toMatch(/rises by at least 30 L/)
    expect(helpText('low_fuel', { value: '15' })).toMatch(/under 15 % of the vehicle’s tank/)
    expect(helpText('low_fuel', { value: '', lowLitres: '40' })).toMatch(/under 40 L/)
    const all = FUEL_ALERT_ROWS.map(r => helpText(r.type, { value: '' }) + r.label).join(' ')
    expect(all).not.toMatch(/flespi|uffizio|feed|source|provider/i)
  })

  it('severity choices and Business Groups', () => {
    expect(severityOptions('High')).toEqual(['Low', 'Medium', 'High'])
    expect(severityOptions('Critical')).toEqual(['Low', 'Medium', 'High', 'Critical'])
    const companies = [{ id: 'b', name: 'Beta' }, { id: 'a', name: 'Alpha' }, { id: 'c', name: 'Gamma' }]
    const vehicles = [{ id: 'v1', companyId: 'c' }, { id: 'v2', companyId: 'b' }, { id: 'v3', companyId: 'a' }]
    expect(panelBusinessGroups(companies, vehicles, new Set(['v1', 'v2']))).toEqual([{ id: 'b', name: 'Beta' }, { id: 'c', name: 'Gamma' }])
    expect(panelBusinessGroups(companies, vehicles, new Set()).map(b => b.id)).toEqual(['a', 'b', 'c'])
  })
})
