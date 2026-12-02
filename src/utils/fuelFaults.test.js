import { describe, expect, it } from 'vitest'
import { detectFaultEpisodes, faultSinceText, faultMessage, faultRange, faultWhatText, isFaultyReading } from './fuelFaults'
import { cleanSeries, detectFuelEvents } from './fuelEvents'
import { readingLitres } from './fuelCalibration'

// An invented table: 0 L at 500 mV ... 200 L at 3432 mV.
const table = { method: 'PORT', port: 'BLE Fuel Level 1', tankCapacityL: 200, points: [{ litres: 0, mv: 500 }, { litres: 100, mv: 2000 }, { litres: 200, mv: 3432 }] }
const MIN = 60_000
// 2026-11-27 10:20 UTC = 14:20 UAE
const T0 = Date.UTC(2026, 10, 27, 10, 0, 0)
const at = (i, raw) => ({ ts: T0 + i * 2 * MIN, raw })
const series = raws => raws.map((raw, i) => at(i, raw))

describe('faulty reading episodes', () => {
  it('a single glitch is not an episode', () => {
    expect(detectFaultEpisodes(series([2000, 2000, 30135, 2000, 2000, 2000]), table)).toEqual([])
  })

  it('a faulty stretch is ONE episode with its start, end, worst value and the way back', () => {
    const eps = detectFaultEpisodes(series([2000, 2000, 30135, 30140, 30022, 2010, 2000, 2000]), table)
    expect(eps).toHaveLength(1)
    expect(eps[0]).toMatchObject({ startTs: T0 + 4 * MIN, endTs: T0 + 8 * MIN, readings: 3, worstRaw: 30140, ongoing: false, recoveredTs: T0 + 10 * MIN })
    expect(faultSinceText(eps[0], table)).toBe('Faulty reading since 14:04: 30140 (table ends at 3432)')
  })

  it('one valid reading between faulty ones does not end it; two do', () => {
    const eps = detectFaultEpisodes(series([2000, 4095, 4095, 2000, 4095, 2000, 2000, 4095, 4095, 4095]), table)
    expect(eps).toHaveLength(2)
    expect(eps[0]).toMatchObject({ readings: 3, ongoing: false })
    expect(eps[1]).toMatchObject({ readings: 3, ongoing: true, recoveredTs: null })
  })

  it('a reading below the table is faulty too, and the text says so', () => {
    const eps = detectFaultEpisodes(series([2000, 0, 0, 2000, 2000]), table)
    expect(eps).toHaveLength(1)
    expect(faultSinceText(eps[0], table)).toMatch(/0 \(table starts at 500\)/)
  })

  it('a reading a little outside the table is held to the end, not faulty (10 % slack)', () => {
    expect(isFaultyReading(3600, table)).toBe(false)
    expect(isFaultyReading(3800, table)).toBe(true)
    expect(detectFaultEpisodes(series([3600, 3600, 3600]), table)).toEqual([])
  })

  it('a vehicle with no table has no episodes', () => {
    expect(detectFaultEpisodes(series([30135, 30135, 30135]), null)).toEqual([])
    expect(detectFaultEpisodes(series([30135, 30135, 30135]), { method: 'PORT', port: 'x', points: [] })).toEqual([])
  })

  it('CAN litres above 110 % of the tank, CAN percent above 110', () => {
    const vol = { method: 'CAN_VOLUME', tankCapacityL: 45 }
    expect(isFaultyReading(25, vol)).toBe(false)
    expect(isFaultyReading(49.5, vol)).toBe(false)
    expect(isFaultyReading(49.6, vol)).toBe(true)
    const eps = detectFaultEpisodes(series([25, 80, 81, 25, 25]), vol)
    expect(eps).toHaveLength(1)
    expect(faultSinceText(eps[0], vol)).toBe('Faulty reading since 14:02: 81 L (tank 45 L)')
    expect(isFaultyReading(120, { method: 'CAN', tankCapacityL: 45 })).toBe(true)
    expect(faultRange(vol)).toMatchObject({ hi: 45 })
    expect(faultRange(vol).okHi).toBeCloseTo(49.5, 6)
  })

  it('the alert message carries the label, value, range, period and count', () => {
    const [ep] = detectFaultEpisodes(series([2000, 30135, 30135, 2000, 2000]), table)
    expect(faultMessage('AD 46623 G1', ep, table)).toBe('AD 46623 G1: Faulty fuel reading: raw 30135 is outside the calibration table (ends at 3432) - please check the sensor or the calibration · 14:02 - 14:04 (2 readings)')
    const [open] = detectFaultEpisodes(series([2000, 30135, 30135]), table)
    expect(faultMessage('AD 46623 G1', open, table)).toMatch(/since 14:02, still going on/)
  })

  it('says plainly what is wrong for each method (client, 2026-12-02)', () => {
    expect(faultWhatText({ worstRaw: 4095 }, table)).toBe('raw 4095 is outside the calibration table (ends at 3432)')
    expect(faultWhatText({ worstRaw: 0 }, table)).toBe('raw 0 is outside the calibration table (starts at 500)')
    expect(faultWhatText({ worstRaw: 52 }, { method: 'CAN_VOLUME', tankCapacityL: 45 })).toBe('52 L is more than the 45 L tank')
    expect(faultWhatText({ worstRaw: 120 }, { method: 'CAN', tankCapacityL: 45 })).toBe('120 % is outside 0 - 100 %')
    expect(faultWhatText({ worstRaw: null }, table)).toBe('the sensor sent no number')
  })

  it('faulty readings never become litres and create no drain / fill pair', () => {
    const raws = [2000, 2000, 30135, 30135, 30135, 2000, 2000, 2000]
    const conv = series(raws).map(r => ({ ts: r.ts, litres: readingLitres({ port: table.port, raw: r.raw }, table).litres }))
    expect(conv.filter(r => r.litres === null)).toHaveLength(3)
    const clean = cleanSeries(conv, { threshold: 15 })
    expect(clean).toHaveLength(5)
    expect(detectFuelEvents(clean, { threshold: 15 })).toEqual([])
  })
})
