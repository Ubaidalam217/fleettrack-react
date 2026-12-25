/**
 * The current month from the server PLUS the one or two days it has not
 * finished yet, without asking Flespi for the other ~25 days.
 *
 * The server (server/src/lib/dailyUsage.js) lists the days it has not computed
 * in `missingDays`. For the running month that is, at worst, today and
 * yesterday (the job is still on them). Treating that as "the server cannot
 * answer" sent the browser to Flespi for EVERY day of the month (70-100 calls).
 * Here the server's days are kept and only the missing recent days are worked
 * out in the browser, with the same deriveDeviceMonth the server and the full
 * browser path use.
 *
 * Pure (no network, no browser): the caller passes `fetchDays`.
 */

import { UAE_OFFSET_SEC, daysInMonth, deriveDeviceMonth, uaeDayStart } from './daywiseCore.js'

const DAY_SEC = 86400

/** At most this many missing days are filled in the browser; more means the full month is computed there. */
export const MAX_MERGE_DAYS = 2

/** "YYYY-MM-DD" -> day of month, or null when it is not a day of year-month. */
function dayOfKey(key, year, month) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key))
  if (!m || Number(m[1]) !== year || Number(m[2]) !== month) return null
  const d = Number(m[3])
  return d >= 1 && d <= daysInMonth(year, month) ? d : null
}

/**
 * What to do with the server's `missingDays`.
 *
 * - `none`: nothing missing, use the server month as it is.
 * - `merge`: only few (<= MAX_MERGE_DAYS) RECENT days (today, yesterday: not
 *   finished, or not computed yet), `days` are their days of the month.
 * - `full`: anything else (an old month, a server that just started, an
 *   unreadable key): the browser computes the whole month, so it is never wrong.
 *
 * @returns {{ mode: 'none'|'merge'|'full', days: number[] }}
 */
export function planMissingDays(missingDays, year, month, nowMs = Date.now()) {
  const list = Array.isArray(missingDays) ? missingDays : []
  if (!list.length) return { mode: 'none', days: [] }
  if (list.length > MAX_MERGE_DAYS) return { mode: 'full', days: [] }
  const now = Math.floor(nowMs / 1000)
  // Start of the UAE day `now` falls in; recent = that day or the one before.
  const todayStart = Math.floor((now + UAE_OFFSET_SEC) / DAY_SEC) * DAY_SEC - UAE_OFFSET_SEC
  const days = []
  for (const key of list) {
    const d = dayOfKey(key, year, month)
    if (d == null || uaeDayStart(year, month, d) < todayStart - DAY_SEC) return { mode: 'full', days: [] }
    days.push(d)
  }
  return { mode: 'merge', days: [...new Set(days)].sort((a, b) => a - b) }
}

/**
 * Unix-second starts of the days to read for the missing `days`: each one with
 * the day before (the odometer anchor and the interval crossing midnight into
 * it) and the day after when that has begun (the interval crossing out of it) —
 * the same window the server reduces a day over.
 */
export function windowDayStarts(days, year, month, nowMs = Date.now()) {
  const now = Math.floor(nowMs / 1000)
  const set = new Set()
  for (const d of days) {
    const ds = uaeDayStart(year, month, d)
    set.add(ds - DAY_SEC)
    set.add(ds)
    if (ds + DAY_SEC <= now) set.add(ds + DAY_SEC)
  }
  return [...set].sort((a, b) => a - b)
}

const sum = arr => arr.reduce((a, b) => a + b, 0)
const emptyDevice = n => ({ deviceId: null, distanceKm: new Array(n + 1).fill(0), ignitionSec: new Array(n + 1).fill(0), totalKm: 0, totalSec: 0 })

/**
 * Put the missing days' figures into the server's per-device months.
 *
 * @param {object[]} serverDevices  data.devices of /api/reports/daywise
 * @param {Map<number, object[]>} byDevice  messages around the missing days
 * @param {number[]} ids  the devices asked for (each gets an entry, as in the browser path)
 * @param {number[]} days  the missing days of the month
 * @returns {Map<number, object>} deviceId -> { distanceKm[], ignitionSec[], totalKm, totalSec }
 */
export function mergeMissingDays(serverDevices, byDevice, ids, days, year, month) {
  const n = daysInMonth(year, month)
  const out = new Map((serverDevices ?? []).map(d => [d.deviceId, d]))
  const wanted = new Set([...ids, ...out.keys()])
  for (const id of wanted) {
    const msgs = (byDevice.get(id) ?? []).slice().sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))
    const base = out.get(id)
    if (!msgs.length && base) continue // nothing new for this device: the server's month stands
    const derived = deriveDeviceMonth(msgs, year, month)
    const dev = base
      ? { ...base, distanceKm: base.distanceKm.slice(), ignitionSec: base.ignitionSec.slice() }
      : { ...emptyDevice(n), deviceId: id }
    for (const d of days) {
      dev.distanceKm[d] = derived.distanceKm[d]
      dev.ignitionSec[d] = Math.round(derived.ignitionSec[d]) // the server stores whole seconds
    }
    dev.totalKm = sum(dev.distanceKm)
    dev.totalSec = sum(dev.ignitionSec)
    out.set(id, dev)
  }
  return out
}

/**
 * The server's answer, completed.
 *
 * @param {object} data  GET /api/reports/daywise `data`
 * @param {number[]} ids  devices asked for
 * @param {(dayStarts: number[]) => Promise<{ byDevice: Map<number, object[]>, capped: boolean }>} fetchDays
 * @returns {Promise<{ derived: Map, capped: boolean, merged: boolean, partial: boolean } | null>}
 *   null = the browser must compute the whole month (`full`).
 *   partial = the missing days could not be read: the server's part is returned anyway.
 */
export async function completeServerMonth(data, ids, year, month, fetchDays, nowMs = Date.now()) {
  const plan = planMissingDays(data.missingDays, year, month, nowMs)
  if (plan.mode === 'full') return null
  const capped = !!data.capped
  const serverMap = new Map(data.devices.map(d => [d.deviceId, d]))
  if (plan.mode === 'none') return { derived: serverMap, capped, merged: false, partial: false }
  try {
    const { byDevice, capped: dayCapped } = await fetchDays(windowDayStarts(plan.days, year, month, nowMs))
    return {
      derived: mergeMissingDays(data.devices, byDevice, ids, plan.days, year, month),
      capped: capped || !!dayCapped,
      merged: true,
      partial: false,
    }
  } catch {
    // The Dashboard still shows the server's days; the missing ones read 0 until the next refresh.
    return { derived: serverMap, capped, merged: true, partial: true }
  }
}
