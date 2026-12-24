import { describe, expect, it } from 'vitest'
import {
  autoThresholdL, autoHint, resolveThresholds, DEFAULT_FILL_DRAIN_L, thresholdText, expectedOf, diffPct, isAbnormal, checkLimits, noSensorError, NO_SENSOR_NEEDS_EXPECTED,
} from './fuelLimits'

describe('default threshold: 15 L for every vehicle (client, 2026-12-02)', () => {
  it('15 L whatever the tank', () => {
    for (const tank of [null, 0, 45, 100, 500, 1200]) expect(autoThresholdL(tank)).toBe(15)
    expect(DEFAULT_FILL_DRAIN_L).toBe(15)
  })
  it('the hint names the figure, and says when it is a big share of a small tank', () => {
    expect(autoHint(500)).toBe('Default = 15 L')
    expect(autoHint(null)).toBe('Default = 15 L')
    expect(autoHint(45)).toBe('Default = 15 L (33.3 % of this 45 L tank: set an own value for a smaller limit)')
  })
})

describe('resolveThresholds', () => {
  const cal = { tankCapacityL: 600 } // default 15 L
  it('no setting: the default', () => {
    expect(resolveThresholds(null, cal)).toEqual({ fillL: 15, drainL: 15, cleanL: 15, autoL: 15, source: 'auto' })
    expect(resolveThresholds({ fillThresholdL: null }, null)).toMatchObject({ fillL: 15, drainL: 15, source: 'auto' })
  })
  it('own value for both; drain empty = fill', () => {
    expect(resolveThresholds({ fillThresholdL: 8 }, cal)).toMatchObject({ fillL: 8, drainL: 8, cleanL: 8, source: 'own' })
  })
  it('a drain different from the fill; cleaning uses the smaller', () => {
    expect(resolveThresholds({ fillThresholdL: 10, drainThresholdL: 4 }, cal)).toMatchObject({ fillL: 10, drainL: 4, cleanL: 4, source: 'own' })
    // Only a drain value: the fill falls back to the rule, else the default.
    expect(resolveThresholds({ drainThresholdL: 4 }, cal)).toMatchObject({ fillL: 15, drainL: 4 })
    expect(resolveThresholds({ drainThresholdL: 4 }, cal, { ruleL: 20 })).toMatchObject({ fillL: 20, drainL: 4 })
  })
  it('the rule’s litres only when the vehicle has none; the report’s value overrides all', () => {
    expect(resolveThresholds(null, cal, { ruleL: 15 })).toMatchObject({ fillL: 15, drainL: 15, source: 'rule' })
    expect(resolveThresholds({ fillThresholdL: 8 }, cal, { ruleL: 15 })).toMatchObject({ fillL: 8, source: 'own' })
    expect(resolveThresholds({ fillThresholdL: 8 }, cal, { override: 30, ruleL: 15 })).toMatchObject({ fillL: 30, drainL: 30, source: 'report' })
  })
  it('text', () => {
    expect(thresholdText(resolveThresholds({ fillThresholdL: 8 }, cal))).toBe('8 L (own)')
    expect(thresholdText(resolveThresholds({ fillThresholdL: 10, drainThresholdL: 4 }, cal))).toBe('Fill 10 L / drain 4 L (own)')
    expect(thresholdText(resolveThresholds(null, cal))).toBe('15 L (default)')
  })
})

describe('expected consumption', () => {
  it('empty = no check; tolerance defaults to 20 %', () => {
    expect(expectedOf(null)).toBeNull()
    expect(expectedOf({ expectedLPer100Km: null, tolerancePct: 10 })).toBeNull()
    expect(expectedOf({ expectedLPer100Km: 30 })).toEqual({ lPer100: 30, tolerancePct: 20, limitLPer100: 36 })
    expect(expectedOf({ expectedLPer100Km: 30, tolerancePct: 50 })).toMatchObject({ limitLPer100: 45 })
  })
  it('difference and abnormal', () => {
    expect(diffPct(37.5, 30)).toBe(25)
    expect(diffPct(24, 30)).toBe(-20)
    expect(diffPct(null, 30)).toBeNull()
    const e = expectedOf({ expectedLPer100Km: 30 })
    expect(isAbnormal(36, e)).toBe(false)
    expect(isAbnormal(36.1, e)).toBe(true)
    expect(isAbnormal(50, null)).toBe(false)
  })
})

describe('checkLimits (the form)', () => {
  it('blank = null, numbers in range, errors per field, absent fields left out', () => {
    expect(checkLimits({ fillThresholdL: '', expectedLPer100Km: '12,5' })).toEqual({ values: { fillThresholdL: null, expectedLPer100Km: 12.5 }, errors: {} })
    const r = checkLimits({ fillThresholdL: '0', drainThresholdL: 'x', tolerancePct: '201' })
    expect(Object.keys(r.errors).sort()).toEqual(['drainThresholdL', 'fillThresholdL', 'tolerancePct'])
  })
})

describe('No fuel sensor (client, 2026-12-24)', () => {
  it('expectedOf marks a flagged vehicle, and only with an expected value', () => {
    expect(expectedOf({ expectedLPer100Km: 17, noFuelSensor: true })).toEqual({ lPer100: 17, tolerancePct: 20, limitLPer100: 20.4, noSensor: true })
    expect(expectedOf({ expectedLPer100Km: 17, noFuelSensor: false })).not.toHaveProperty('noSensor')
    expect(expectedOf({ noFuelSensor: true })).toBeNull()
  })
  it('the flag without an expected value is refused with a plain message', () => {
    expect(noSensorError({ noFuelSensor: true, expectedLPer100Km: null })).toBe(NO_SENSOR_NEEDS_EXPECTED)
    expect(noSensorError({ noFuelSensor: true })).toBe(NO_SENSOR_NEEDS_EXPECTED)
    expect(noSensorError({ noFuelSensor: true, expectedLPer100Km: 17 })).toBeNull()
    expect(noSensorError({ noFuelSensor: false, expectedLPer100Km: null })).toBeNull()
    expect(NO_SENSOR_NEEDS_EXPECTED).toBe('Enter the expected L/100 km first: fuel is estimated from it.')
  })
  it('checkLimits: a true / false, checked against the expected value of the same form', () => {
    expect(checkLimits({ noFuelSensor: true, expectedLPer100Km: '17' })).toEqual({ values: { noFuelSensor: true, expectedLPer100Km: 17 }, errors: {} })
    expect(checkLimits({ noFuelSensor: true, expectedLPer100Km: '' }).errors).toEqual({ noFuelSensor: NO_SENSOR_NEEDS_EXPECTED })
    expect(checkLimits({ noFuelSensor: true, expectedLPer100Km: 'abc' }).errors.noFuelSensor).toBe(NO_SENSOR_NEEDS_EXPECTED)
    expect(checkLimits({ noFuelSensor: false, expectedLPer100Km: '' }).errors).toEqual({})
    // The flag alone (a form that does not carry the expected value): the server checks the saved value.
    expect(checkLimits({ noFuelSensor: true })).toEqual({ values: { noFuelSensor: true }, errors: {} })
    expect(checkLimits({ tolerancePct: 10 }).values).toEqual({ tolerancePct: 10 })
  })
})
