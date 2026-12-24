import { describe, expect, it } from 'vitest'
import { monitoringStatus, vehicleText, affectedVehicles, ruleChips, alertCheckText, whenText, stateLabel, stateTone } from './fuelMonitoring'

const NOW = Date.UTC(2026, 11, 7, 10, 0, 0) // 14:00 UAE
const iso = msAgo => new Date(NOW - msAgo).toISOString()
const H = 3600_000
const sum = extra => ({ summary: { total: 5, ok: 5, delayed: 0, silent: 0, faulty: 0, noCalibration: 0, ...extra } })

describe('fuel monitoring texts', () => {
  it('green, amber, red, idle', () => {
    expect(monitoringStatus(sum())).toEqual({ tone: 'ok', text: 'All vehicles reporting' })
    expect(monitoringStatus(sum({ total: 6, noCalibration: 1 }))).toEqual({ tone: 'ok', text: 'All vehicles reporting · 1 showing raw values' })
    expect(monitoringStatus(sum({ ok: 3, delayed: 2 }))).toEqual({ tone: 'warn', text: '2 vehicles delayed' })
    expect(monitoringStatus(sum({ ok: 4, faulty: 1 }))).toEqual({ tone: 'bad', text: '1 faulty reading' })
    expect(monitoringStatus(sum({ ok: 1, faulty: 2, silent: 1, delayed: 1 }))).toEqual({ tone: 'bad', text: '2 faulty readings · 1 vehicle not reporting · 1 vehicle delayed' })
    expect(monitoringStatus(sum({ total: 0, ok: 0 }))).toEqual({ tone: 'idle', text: 'No fuel vehicles yet' })
    expect(monitoringStatus(sum({ total: 2, ok: 0, noCalibration: 2 }))).toEqual({ tone: 'warn', text: '2 fuel vehicles showing raw values' })
    expect(monitoringStatus(null)).toEqual({ tone: 'idle', text: '' })
  })

  it('times in UAE time: today only the hour, another day with the date', () => {
    expect(whenText(iso(2 * H), NOW)).toBe('12:00')
    expect(whenText(new Date(Date.UTC(2026, 11, 1, 5, 10)).toISOString(), NOW)).toBe('1 Dec, 09:10')
    expect(whenText(null, NOW)).toBe('')
  })

  it('each vehicle says since when', () => {
    expect(vehicleText({ state: 'faulty', fault: { since: new Date(Date.UTC(2026, 11, 1, 5, 10)).toISOString() } }, NOW)).toMatch(/^Faulty since 1 Dec, 09:10: values outside the calibration/)
    expect(vehicleText({ state: 'silent', lastReadingAt: iso(30 * H) }, NOW)).toBe('No reading since 6 Dec, 08:00 (30 h ago)')
    expect(vehicleText({ state: 'silent', lastReadingAt: null }, NOW)).toBe('No reading in the last 30 days')
    expect(vehicleText({ state: 'delayed', lastReadingAt: iso(3 * H) }, NOW)).toBe('No reading since 11:00 (3 h ago) although the vehicle is running')
    expect(vehicleText({ state: 'ok', detail: 'parked', lastReadingAt: iso(5 * H) }, NOW)).toBe('Parked, last reading 09:00 (5 h ago)')
    expect(vehicleText({ state: 'no_calibration' }, NOW)).toMatch(/not converted to litres/)
    // Client, 2026-12-24: the raw value first, not just a label.
    expect(vehicleText({ state: 'no_calibration', raw: 3796, lastReadingAt: iso(5 * H) }, NOW)).toBe('3796 raw · last reading 09:00 (5 h ago) · add a calibration for litres')
    expect(vehicleText({ state: 'no_calibration', raw: 255.04 }, NOW)).toBe('255 raw · add a calibration for litres')
    expect(stateLabel('no_calibration')).toBe('Raw value')
    expect(stateLabel('silent')).toBe('Not reporting')
    expect([stateTone('faulty'), stateTone('silent'), stateTone('delayed'), stateTone('no_calibration'), stateTone('ok')]).toEqual(['bad', 'bad', 'warn', 'warn', 'ok'])
  })

  it('affected vehicles: every one not ok', () => {
    const data = { vehicles: [{ vehicleId: 'a', state: 'faulty' }, { vehicleId: 'b', state: 'ok' }, { vehicleId: 'c', state: 'no_calibration' }] }
    expect(affectedVehicles(data).map(v => v.vehicleId)).toEqual(['a', 'c'])
    expect(affectedVehicles(null)).toEqual([])
  })

  it('alert chips and the last check', () => {
    expect(ruleChips([
      { type: 'fuel_fault', on: true, total: 1 },
      { type: 'fuel_theft', on: true, total: 1, litres: null },
      { type: 'fuel_fill', on: true, total: 1, litres: 25 },
      { type: 'low_fuel', on: false, total: 1, percent: 15 },
    ])).toEqual([
      { type: 'fuel_fault', label: 'Faulty reading', on: true, text: 'On' },
      { type: 'fuel_theft', label: 'Drain / theft', on: true, text: 'On · own / 15 L' },
      { type: 'fuel_fill', label: 'Fill', on: true, text: 'On · 25 L' },
      { type: 'low_fuel', label: 'Low fuel', on: false, text: 'Off' },
    ])
    expect(ruleChips([]).map(c => c.text)).toEqual(['Not set', 'Not set', 'Not set', 'Not set'])
    expect(ruleChips([{ type: 'low_fuel', on: true, total: 1, percent: 20 }])[3].text).toBe('On · 20 %')
    expect(alertCheckText(iso(3 * 60_000), NOW)).toBe('Fuel alerts checked 3 min ago')
    expect(alertCheckText(null, NOW)).toBe('')
  })

  it('no wording about where the data comes from', () => {
    const texts = [
      monitoringStatus(sum({ ok: 1, faulty: 2, silent: 1, delayed: 1 })).text,
      ...['faulty', 'silent', 'delayed', 'no_calibration', 'ok'].map(state => vehicleText({ state, detail: 'parked', lastReadingAt: iso(H), fault: { since: iso(H) } }, NOW) + stateLabel(state)),
      ...ruleChips([]).map(c => c.label + c.text),
    ].join(' ')
    expect(texts).not.toMatch(/flespi|uffizio|feed|source|provider/i)
  })
})
