import { describe, it, expect } from 'vitest'
import {
  humaniseKey, extraReadings, periodicSensorGroups, trackerSensorGroups, latestFields, editAccess, vehicleEditPath,
} from './sensorGroups'

const rowsOf = (groups, id) => Object.fromEntries((groups.find(g => g.id === id)?.rows ?? []).map(r => [r.label, r.value]))

describe('humaniseKey', () => {
  it('splits camelCase and underscores', () => {
    expect(humaniseKey('ExternalVolt')).toBe('External volt')
    expect(humaniseKey('ble_temp_2')).toBe('Ble temp 2')
    expect(humaniseKey('')).toBe('')
  })
})

describe('extraReadings', () => {
  it('skips what the card already shows and empty values', () => {
    const e = extraReadings({ Speed: 5, ExternalVolt: 12, Temperature2: 20.5, Humidity: '--', RPM: 1500, Door: 'OPEN', DIN1: 1 })
    expect(e.temperature).toEqual([{ label: 'Temperature2', value: '20.5' }])
    expect(e.engine).toEqual([{ label: 'Rpm', value: '1500' }])
    expect(e.inputs.map(r => r.label)).toEqual(['Din1', 'Door'])
  })
})

describe('periodicSensorGroups', () => {
  const v = {
    temperature: 4.5, ignition: true,
    uffizio: {
      externalVolt: 24.1, batteryPct: 80, power: true, odometerKm: 1234.56, sos: false, satellites: 9,
      fuel: { calibrated: false, raw: 3796 },
      raw: { Fuel: [{ port_name: 'A', value: 10 }, { port_name: 'B', value: 20 }], Temperature: 'analog 2 : 85.16', Temperature2: 7, RPM: 900 },
    },
  }
  it('shows temperature, voltages, ignition, odometer, fuel ports and the extras', () => {
    const g = periodicSensorGroups(v)
    expect(g.map(x => x.id)).toEqual(['fuel', 'temperature', 'power', 'engine', 'inputs'])
    expect(rowsOf(g, 'temperature')).toMatchObject({ Temperature: '4.5 °C', 'Temperature input': 'analog 2 : 85.16', Temperature2: '7' })
    expect(rowsOf(g, 'power')).toMatchObject({ 'External voltage': '24.1 V', Battery: '80 %', 'Main power': 'On' })
    expect(rowsOf(g, 'engine')).toMatchObject({ 'Ignition (IGN)': 'On', Odometer: '1234.6 km', Rpm: '900' })
    expect(rowsOf(g, 'fuel')).toMatchObject({ Fuel: '3796 raw', 'Fuel · A': '10 raw', 'Fuel · B': '20 raw' })
  })
  it('hides a group with no data and shows "no value" as null, never invented', () => {
    const g = periodicSensorGroups({ temperature: null, ignition: null, uffizio: { externalVolt: 12, raw: {} } })
    expect(g.map(x => x.id)).toEqual(['power'])
    expect(rowsOf(g, 'power')['Battery']).toBeNull()
    expect(periodicSensorGroups({})).toEqual([])
  })
})

describe('trackerSensorGroups', () => {
  const msgs = [
    { 'external.powersource.voltage': 12.3, 'ble.sensor.temperature.1': 20, 'ble.sensor.humidity.1': 50, 'ble.sensor.temperature.2': 4, 'ble.sensor.humidity.2': 60 },
    { 'engine.ignition.status': true, 'vehicle.mileage': 100.04, din: 1, 'can.engine.rpm': 0, 'can.engine.coolant.temperature': 0 },
  ]
  it('takes the newest value of each field', () => {
    expect(latestFields(msgs)['external.powersource.voltage']).toBe(12.3)
    expect(latestFields(msgs)['engine.ignition.status']).toBe(true)
  })
  it('lists probes (when more than one), voltages, ignition, odometer and inputs; drops placeholder zeros', () => {
    const g = trackerSensorGroups(msgs, {})
    expect(rowsOf(g, 'probes')).toMatchObject({ 'Probe 1 temperature': '20 °C', 'Probe 2 temperature': '4 °C', 'Probe 2 humidity': '60 %' })
    expect(rowsOf(g, 'power')['External voltage']).toBe('12.3 V')
    expect(rowsOf(g, 'engine')).toMatchObject({ 'Ignition (IGN)': 'On', Odometer: '100 km', 'Engine RPM': null, 'Coolant temperature': null })
    expect(rowsOf(g, 'inputs')).toEqual({ 'Digital input': '1' })
  })
  it('has no groups for no messages', () => {
    expect(trackerSensorGroups([], {})).toEqual([])
  })
})

describe('editAccess', () => {
  it('lets someone with edit rights on an owned vehicle edit', () => {
    expect(editAccess({ canWrite: true, shared: false, loading: false }).enabled).toBe(true)
  })
  it('disables, with a plain hint, without edit rights', () => {
    const s = editAccess({ canWrite: false, shared: false, loading: false })
    expect(s.enabled).toBe(false)
    expect(s.hint).toMatch(/permission/)
  })
  it('disables a vehicle shared in from another Business Group, even with rights', () => {
    expect(editAccess({ canWrite: true, shared: true, loading: false }).enabled).toBe(false)
  })
  it('waits while the register loads', () => {
    expect(editAccess({ canWrite: true, shared: false, loading: true }).enabled).toBe(false)
  })
})

describe('vehicleEditPath', () => {
  it('links the Settings vehicle edit of that id', () => {
    expect(vehicleEditPath('abc 1')).toBe('/settings/vehicle?edit=abc%201')
  })
})
