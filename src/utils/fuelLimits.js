/**
 * Per-vehicle fuel limits (client / lead, 2026-11-30): "the fill / drain threshold must not be
 * one number for all vehicles". Pure and shared — the server (reports, series, trips, alerts)
 * and the web (the Limits block, the report wording) read the same rules. `.js` imports only.
 *
 *   Fill threshold (L)      a rise of at least this is a FILL. Optional per vehicle.
 *   Drain threshold (L)     a fall of at least this is a DRAIN. Optional: empty = the fill value.
 *   Default (both empty)    15 L for every vehicle (client, 2026-12-02; was max(5 L, 2 % of the
 *                           tank)). The source key stays 'auto' for the API; the text says "default".
 *
 *   Expected consumption    L/100 km the vehicle should use (Ai Revofleet's "Predefined Mileage").
 *   Tolerance (%)           how far above expected is still normal; empty = 20 %.
 *   Empty expected          = no consumption check for that vehicle.
 *
 *   No fuel sensor          (client, 2026-12-24: "a fuel consumption assumption like 17 L/100 km,
 *                           then it shows the fuel consumption") a per-vehicle flag, `noFuelSensor`.
 *                           A flagged vehicle with an expected L/100 km gets its litres ESTIMATED
 *                           from distance x expected / 100 (utils/fuelEconomy.js) where a trip has
 *                           no fuel figure, always marked "Estimated" and never judged. The flag
 *                           means nothing without an expected value, so saving it without one is
 *                           refused (noSensorError).
 *
 * Which threshold wins, most specific first:
 *   1. the Fuel Report's "Threshold for all vehicles" when it is typed (one run, all vehicles);
 *   2. the vehicle's own value;
 *   3. the alert rule's litres, when the rule has one (rules saved before 2026-11-30 have 15 L);
 *   4. the default, DEFAULT_FILL_DRAIN_L (15 L).
 */

/** The fill / drain limit of a vehicle with no own value (client, 2026-12-02). One number, client and server. */
export const DEFAULT_FILL_DRAIN_L = 15
export const DEFAULT_TOLERANCE_PCT = 20

/** The allowed range of each field (inclusive). */
export const LIMIT_RANGES = Object.freeze({
  fillThresholdL: [1, 500],
  drainThresholdL: [1, 500],
  expectedLPer100Km: [1, 200],
  tolerancePct: [1, 200],
})
export const LIMIT_FIELDS = Object.freeze(Object.keys(LIMIT_RANGES))
/** The on / off settings next to the numbers (not ranges). */
export const LIMIT_FLAGS = Object.freeze(['noFuelSensor'])
/** What the person is told when "No fuel sensor" is on without an expected L/100 km. */
export const NO_SENSOR_NEEDS_EXPECTED = 'Enter the expected L/100 km first: fuel is estimated from it.'

const fin = v => typeof v === 'number' && Number.isFinite(v)
const pos = v => (fin(v) && v > 0 ? v : null)
const r1 = v => Math.round(v * 10) / 10

/**
 * The default limit: 15 L whatever the tank (client, 2026-12-02: "15 L"). The tank argument is
 * kept so callers need not change; it no longer moves the figure.
 */
export function autoThresholdL() {
  return DEFAULT_FILL_DRAIN_L
}

/** "Default = 15 L" (the hint under the fields); notes when 15 L is a large share of a small tank. */
export function autoHint(tankCapacityL) {
  const tank = pos(Number(tankCapacityL))
  const base = `Default = ${DEFAULT_FILL_DRAIN_L} L`
  if (tank && DEFAULT_FILL_DRAIN_L > tank * 0.25) return `${base} (${r1((DEFAULT_FILL_DRAIN_L / tank) * 100)} % of this ${tank} L tank: set an own value for a smaller limit)`
  return base
}

/**
 * The fill and drain thresholds of one vehicle.
 * @param {object|null} setting  { fillThresholdL, drainThresholdL } (VehicleFuelSetting) or null
 * @param {object|null} cal      the calibration in use ({ tankCapacityL }) or null
 * @param {{ override?: number|null, ruleL?: number|null }} [opts]
 * @returns {{ fillL: number, drainL: number, cleanL: number, autoL: number, source: 'report'|'own'|'rule'|'auto' }}
 *   cleanL: the smaller of the two, used to clean the series (dropouts), as the report does
 */
export function resolveThresholds(setting, cal, { override = null, ruleL = null } = {}) {
  const autoL = autoThresholdL(cal?.tankCapacityL)
  const all = pos(override)
  if (all) return { fillL: all, drainL: all, cleanL: all, autoL, source: 'report' }
  const ownFill = pos(setting?.fillThresholdL)
  const ownDrain = pos(setting?.drainThresholdL)
  const rule = pos(ruleL)
  let fillL, drainL, source
  if (ownFill || ownDrain) {
    fillL = ownFill ?? rule ?? autoL
    drainL = ownDrain ?? ownFill ?? rule ?? autoL
    source = 'own'
  } else if (rule) {
    fillL = rule
    drainL = rule
    source = 'rule'
  } else {
    fillL = autoL
    drainL = autoL
    source = 'auto'
  }
  return { fillL, drainL, cleanL: Math.min(fillL, drainL), autoL, source }
}

export const THRESHOLD_SOURCE_TEXT = Object.freeze({ report: 'for all vehicles', own: 'own', rule: 'alert rule', auto: 'default' })

/** "8 L (own)", "Fill 10 L / drain 6 L (own)", "15 L (default)". */
export function thresholdText(t) {
  if (!t) return '—'
  const src = THRESHOLD_SOURCE_TEXT[t.source] ?? t.source
  return t.fillL === t.drainL ? `${t.fillL} L (${src})` : `Fill ${t.fillL} L / drain ${t.drainL} L (${src})`
}

/**
 * The expected consumption of a vehicle, or null when none is set (no check).
 * @returns {null | { lPer100: number, tolerancePct: number, limitLPer100: number, noSensor?: true }}
 *   limitLPer100: expected x (1 + tolerance), above it is abnormal
 *   noSensor: only when the vehicle is flagged "No fuel sensor" (client, 2026-12-24): the
 *   Fuel Economy figures estimate its trips' litres from lPer100 (utils/fuelEconomy.js)
 */
export function expectedOf(setting) {
  const lPer100 = pos(setting?.expectedLPer100Km)
  if (!lPer100) return null
  const tolerancePct = pos(setting?.tolerancePct) ?? DEFAULT_TOLERANCE_PCT
  return { lPer100, tolerancePct, limitLPer100: r1(lPer100 * (1 + tolerancePct / 100)), ...(setting?.noFuelSensor === true ? { noSensor: true } : {}) }
}

/**
 * "No fuel sensor" needs an expected L/100 km: the message when `limits` ({ noFuelSensor,
 * expectedLPer100Km }, the values AFTER a change) has the flag on and no expected value, else null.
 */
export function noSensorError(limits) {
  return limits?.noFuelSensor === true && !pos(limits?.expectedLPer100Km) ? NO_SENSOR_NEEDS_EXPECTED : null
}

/** Actual vs expected: difference in % (+25 = 25 % above), rounded to 0.1; null when either is missing. */
export function diffPct(actual, expected) {
  if (!fin(actual) || !pos(expected)) return null
  return r1(((actual - expected) / expected) * 100)
}

/** Is an L/100 km figure above the vehicle's expected x (1 + tolerance)? */
export function isAbnormal(lPer100, expected) {
  return !!expected && fin(lPer100) && lPer100 > expected.limitLPer100 + 1e-9
}

/**
 * Check one Limits form (strings or numbers): `{ values, errors }`; '' / null / undefined = empty (null).
 * Only the fields present in `input` are returned (an absent field = not changed).
 * `noFuelSensor` is a true / false; with it on, an expected value that is in the same input must be set
 * (the server checks the saved value again for a change of the flag alone).
 */
export function checkLimits(input) {
  const values = {}
  const errors = {}
  for (const f of LIMIT_FIELDS) {
    if (!(f in (input ?? {}))) continue
    const raw = input[f]
    if (raw === null || raw === undefined || String(raw).trim() === '') { values[f] = null; continue }
    const n = Number(String(raw).trim().replace(',', '.'))
    const [lo, hi] = LIMIT_RANGES[f]
    if (!Number.isFinite(n)) errors[f] = 'Must be a number'
    else if (n < lo || n > hi) errors[f] = `${lo} – ${hi}`
    else values[f] = n
  }
  if ('noFuelSensor' in (input ?? {})) values.noFuelSensor = input.noFuelSensor === true
  if (values.noFuelSensor && 'expectedLPer100Km' in values && values.expectedLPer100Km === null) errors.noFuelSensor = NO_SENSOR_NEEDS_EXPECTED
  else if (values.noFuelSensor && 'expectedLPer100Km' in errors) errors.noFuelSensor = NO_SENSOR_NEEDS_EXPECTED
  return { values, errors }
}
