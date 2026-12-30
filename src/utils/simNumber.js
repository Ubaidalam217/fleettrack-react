/**
 * The SIM / mobile number to show for a vehicle (client, 2026-12-30: "if the
 * vehicle has the SIM number, put it in Parameters"). The Settings record wins
 * (typed by a person); when it is empty, a number the platform already sends
 * with the vehicle is used. Only a phone-like value counts: a SIM serial
 * (ICCID, 18-22 digits) is not a number you can call.
 */

const KEY = /(^|[^a-z])(sim[ _.-]?(no|num|number|mobile|msisdn)?|mobile|msisdn|phone|contact)([^a-z]|$)/i

/** Does this look like a phone number (7-15 digits, optional + and separators)? */
export function looksLikePhone(value) {
  const s = String(value ?? '').trim()
  if (!/^\+?[\d\s().-]{7,20}$/.test(s)) return false
  const digits = s.replace(/\D/g, '')
  return digits.length >= 7 && digits.length <= 15
}

/** The first phone-like value among a vehicle's raw fields whose name mentions SIM / mobile / phone. */
export function simFromRaw(raw) {
  if (!raw || typeof raw !== 'object') return ''
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'object') continue
    if (KEY.test(key) && looksLikePhone(value)) return String(value).trim()
  }
  return ''
}

/** @param {string} settingsNo the Settings record's mobile number  @param {object} vehicle the Live Map vehicle */
export function simNumberOf(settingsNo, vehicle) {
  if (String(settingsNo ?? '').trim()) return String(settingsNo).trim()
  return simFromRaw(vehicle?.uffizio?.raw) || simFromRaw(vehicle?.master) || ''
}
