import { describe, expect, it } from 'vitest'
import {
  autoThresholdL, autoHint, resolveThresholds, thresholdText, expectedOf, diffPct, isAbnormal, checkLimits,
} from './fuelLimits'

describe('AUTO threshold: max(5 L, 2 % of the tank)', () => {
  it('5 L for a small or unknown tank, 2 % for a big one', () => {
    expect(autoThresholdL(null)).toBe(5)
    expect(autoThresholdL(0)).toBe(5)
    expect(autoThresholdL(100)).toBe(5)
    expect(autoThresholdL(250)).toBe(5)
    expect(autoThresholdL(500)).toBe(10)
    expect(autoThresholdL(1200)).toBe(24)
  })
  it('the hint names the figure', () => {
    expect(autoHint(500)).toBe('Auto = 5 L or 2 % of the tank = 10 L')
    expect(autoHint(null)).toMatch(/^Auto = 5 L \(no tank capacity/)
  })
})

describe('resolveThresholds', () => {
  const cal = { tankCapacityL: 600 } // AUTO 12 L
  it('no setting: AUTO', () => {
    expect(resolveThresholds(null, cal)).toEqual({ fillL: 12, drainL: 12, cleanL: 12, autoL: 12, source: 'auto' })
    expect(resolveThresholds({ fillThresholdL: null }, null)).toMatchObject({ fillL: 5, drainL: 5, source: 'auto' })
  })
  it('own value for both; drain empty = fill', () => {
    expect(resolveThresholds({ fillThresholdL: 8 }, cal)).toMatchObject({ fillL: 8, drainL: 8, cleanL: 8, source: 'own' })
  })
  it('a drain different from the fill; cleaning uses the smaller', () => {
    expect(resolveThresholds({ fillThresholdL: 10, drainThresholdL: 4 }, cal)).toMatchObject({ fillL: 10, drainL: 4, cleanL: 4, source: 'own' })
    // Only a drain value: the fill falls back to the rule, else AUTO.
    expect(resolveThresholds({ drainThresholdL: 4 }, cal)).toMatchObject({ fillL: 12, drainL: 4 })
    expect(resolveThresholds({ drainThresholdL: 4 }, cal, { ruleL: 15 })).toMatchObject({ fillL: 15, drainL: 4 })
  })
  it('the rule’s litres only when the vehicle has none; the report’s value overrides all', () => {
    expect(resolveThresholds(null, cal, { ruleL: 15 })).toMatchObject({ fillL: 15, drainL: 15, source: 'rule' })
    expect(resolveThresholds({ fillThresholdL: 8 }, cal, { ruleL: 15 })).toMatchObject({ fillL: 8, source: 'own' })
    expect(resolveThresholds({ fillThresholdL: 8 }, cal, { override: 30, ruleL: 15 })).toMatchObject({ fillL: 30, drainL: 30, source: 'report' })
  })
  it('text', () => {
    expect(thresholdText(resolveThresholds({ fillThresholdL: 8 }, cal))).toBe('8 L (own)')
    expect(thresholdText(resolveThresholds({ fillThresholdL: 10, drainThresholdL: 4 }, cal))).toBe('Fill 10 L / drain 4 L (own)')
    expect(thresholdText(resolveThresholds(null, cal))).toBe('12 L (auto)')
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
