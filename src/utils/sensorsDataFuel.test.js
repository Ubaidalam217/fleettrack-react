import { describe, expect, it } from 'vitest'
import { computeSensors } from './sensorsData'

// Invented SMART5-like telemetry: fuel over CAN, nothing on fuel.sensor.value.
const NOW = 1_800_000_000
const msg = (ts, extra) => ({ timestamp: ts, 'engine.ignition.status': true, ...extra })

describe('Fuel Monitoring from the fuel pipeline', () => {
  const messages = [msg(NOW - 600, { 'can.fuel.consumed.high.resolution': 5671.2, 'can.fuel.volume': 22 }), msg(NOW - 60, { 'can.fuel.consumed.high.resolution': 5677.2, 'can.fuel.volume': 22 })]

  it('falls back to can.fuel.volume in litres for a vehicle with no fuel configuration', () => {
    const f = computeSensors(messages, {}, null, NOW).fuel
    expect(f).toMatchObject({ levelUnit: 'L', currentLevel: 22, consumedToday: expect.closeTo(6, 5), fillEvents: null, theftEvents: null })
  })

  it('shows nothing for a CAN volume of 0 and keeps the percent logic for fuel.sensor.value', () => {
    expect(computeSensors([msg(NOW - 5, { 'can.fuel.volume': 0 })], {}, null, NOW).fuel).toBeNull()
    const pct = computeSensors([msg(NOW - 60, { 'fuel.sensor.value': 40 }), msg(NOW - 30, { 'fuel.sensor.value': 55 })], { fuelLevel: 55 }, null, NOW).fuel
    expect(pct).toMatchObject({ levelUnit: '%', currentLevel: 55, fillEvents: 1 })
  })

  it('a CAN volume of ~0 while parked is no reading: the card keeps the last real level with its time (2026-12-02)', () => {
    const parked = (ts, v) => ({ timestamp: ts, 'engine.ignition.status': false, 'position.speed': 0, 'can.fuel.volume': v })
    const f = computeSensors([msg(NOW - 3600, { 'can.fuel.volume': 32 }), msg(NOW - 3540, { 'can.fuel.volume': 31.9 }), parked(NOW - 600, 1), parked(NOW - 60, 0.5)], {}, null, NOW).fuel
    expect(f).toMatchObject({ levelUnit: 'L', currentLevel: null, lastLevel: 31.9, lastLevelAt: NOW - 3540 })
    // A configured CAN port with only "no reading" for 7 days: no level at all, never 0.
    const info = { calibration: { method: 'CAN_VOLUME' }, calibrated: true, latest: { raw: 0, litres: null, flag: 'no_reading', ts: new Date((NOW - 60) * 1000).toISOString() }, series: [], summary: { readings: 0 } }
    expect(computeSensors([], {}, info, NOW).fuel).toMatchObject({ currentLevel: null, lastLevel: null })
  })

  it('uses the calibrated latest reading, the fuel report events and its own used figure', () => {
    const info = {
      calibration: { method: 'CAN_VOLUME' }, calibrated: true, latest: { raw: 22, litres: 22, ts: new Date((NOW - 120) * 1000).toISOString() },
      series: [{ ts: 1, v: 30 }], summary: { readings: 5, used: 8 },
      events: [{ kind: 'fill', litres: 40 }, { kind: 'drain', litres: 20 }, { kind: 'drain', litres: 16 }],
    }
    const f = computeSensors([msg(NOW - 60, {})], {}, info, NOW).fuel
    expect(f).toMatchObject({ levelUnit: 'L', currentLevel: 22, consumedToday: 8, fillEvents: 1, theftEvents: 2, note: null })
  })

  it('shows the raw value plainly (no "not calibrated") without a table, and a stale value as the last one', () => {
    const info = { calibration: null, calibrated: false, latest: { raw: 84, litres: null, ts: new Date((NOW - 7200) * 1000).toISOString() }, series: [{ ts: 1, v: 84 }], events: [], summary: { readings: 1 } }
    const f = computeSensors([], {}, info, NOW).fuel
    expect(f).toMatchObject({ levelUnit: 'raw', note: 'raw sensor value', currentLevel: null, lastLevel: 84, fillEvents: null })
  })

  it('a faulty latest reading is never shown as a level: a warning and the last good level instead', () => {
    const info = {
      calibration: { method: 'PORT' }, calibrated: true,
      latest: { raw: 30135, litres: null, flag: 'out_of_range', ts: new Date((NOW - 60) * 1000).toISOString() },
      series: [{ ts: (NOW - 3600) * 1000, v: 80 }], summary: { readings: 5, used: 2 }, events: [],
      faults: [{ ongoing: true, text: 'Faulty reading since 14:20: 30135 (table ends at 3432)' }],
    }
    const f = computeSensors([msg(NOW - 60, {})], {}, info, NOW).fuel
    expect(f).toMatchObject({ levelUnit: 'L', currentLevel: null, lastLevel: 80, faultText: 'Faulty reading since 14:20: 30135 (table ends at 3432)' })
  })

  it('prefers the device’s day counter over the series for consumption', () => {
    const info = { calibration: { method: 'AIN1' }, calibrated: true, latest: { raw: 1, litres: 10, ts: new Date(NOW * 1000).toISOString() }, series: [], summary: { readings: 4, used: 3 }, events: [] }
    expect(computeSensors(messages, {}, info, NOW).fuel.consumedToday).toBeCloseTo(6, 5)
  })
})

// An invented device shaped like the 'SMART5 Fuel' one (client, 2026-11-27): 270 messages in a day with
// can.fuel.volume 15..26 L, can.fuel.level always 0, a consumption counter 5672..5681, and a tracker
// that also reports a fuel.sensor.value of 0. It is not registered, so there is no calibration.
describe('an unregistered Flespi device with CAN litres (regression)', () => {
  const N = 270
  const messages = Array.from({ length: N }, (_, i) => ({
    timestamp: NOW - (N - i) * 60,
    'engine.ignition.status': true,
    'position.speed': i % 9 === 0 ? 0 : 35,
    'position.latitude': 25.1 + i * 0.0002, 'position.longitude': 55.2, 'vehicle.mileage': 1000 + i * 0.4, 'position.valid': true,
    'can.fuel.volume': 15 + Math.floor((i / (N - 1)) * 11),
    'fuel.sensor.value': 0,
    'can.fuel.consumed.high.resolution': 5672 + (i / (N - 1)) * 9,
  }))

  it('shows the litres read-only, with the time of the value, the counter consumption and a not-set-up hint', () => {
    const f = computeSensors(messages, { fuelLevel: 0 }, null, NOW).fuel
    expect(f).toMatchObject({ levelUnit: 'L', currentLevel: 26, fillEvents: null, theftEvents: null, levelAt: NOW - 60 })
    expect(f.note).toMatch(/not set up/)
    expect(f.consumedToday).toBeCloseTo(9, 3)
  })

  it('also with no live snapshot and no fuel.sensor.value at all, and with an old last value', () => {
    expect(computeSensors(messages.map(({ 'fuel.sensor.value': _, ...m }) => m), {}, null, NOW).fuel.currentLevel).toBe(26)
    const old = computeSensors(messages, { fuelLevel: 0 }, null, NOW + 7200).fuel
    expect(old).toMatchObject({ currentLevel: null, lastLevel: 26, lastLevelAt: NOW - 60 })
  })

  it('a real percent sensor (not 0) keeps the percent card', () => {
    const f = computeSensors(messages.map((m, i) => ({ ...m, 'fuel.sensor.value': 40 + (i % 3) })), { fuelLevel: 41 }, null, NOW).fuel
    expect(f.levelUnit).toBe('%')
  })

  it('has the consumption of the trip under way and of the last one, from the counter', () => {
    const gap = [...messages.slice(0, 100), ...messages.slice(100).map(m => ({ ...m, timestamp: m.timestamp + 3600 }))]
    const f = computeSensors(gap, {}, null, NOW + 3600).fuel
    expect(f.lastTrip).toMatchObject({ source: 'counter' })
    expect(f.lastTrip.usedL).toBeGreaterThan(2)
    expect(f.currentTrip).toMatchObject({ source: 'counter' })
    expect(f.currentTrip.usedL).toBeGreaterThan(4)
  })

  it('a registered vehicle with CAN litres and a 45 L tank: 25 L is 25 L and 56 %; above 49.5 L is faulty', () => {
    const info = { calibration: { method: 'CAN_VOLUME', tankCapacityL: 45 }, calibrated: true, latest: { raw: 25, litres: 25, ts: new Date((NOW - 30) * 1000).toISOString() }, series: [{ ts: (NOW - 30) * 1000, v: 25 }], summary: { readings: 5, used: 1 }, events: [], faults: [] }
    expect(computeSensors([], {}, info, NOW).fuel).toMatchObject({ levelUnit: 'L', currentLevel: 25, tankL: 45 })
    const bad = { ...info, latest: { raw: 52, litres: null, flag: 'out_of_range', ts: new Date((NOW - 30) * 1000).toISOString() }, faults: [{ ongoing: true, text: 'Faulty reading since 10:00: 52 L (tank 45 L)' }] }
    expect(computeSensors([], {}, bad, NOW).fuel).toMatchObject({ currentLevel: null, lastLevel: 25, faultText: 'Faulty reading since 10:00: 52 L (tank 45 L)' })
  })
})
