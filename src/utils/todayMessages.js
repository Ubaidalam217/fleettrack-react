import { fetchFleetMessages } from './replay'
import { compareIds } from './uffizioReports'
import { uaeMidnightSec } from './uaeCalendar'

/**
 * Today's messages for a set of vehicles — one fleet-wide Flespi read, eight
 * small fields — shared by everything that cuts today into trips: the Driver
 * Info tab's Vehicles Driven Today and the Dashboard's trip figures.
 *
 * The promise is kept a few minutes per day and vehicle set, then read afresh,
 * because today keeps growing.
 */

export const TODAY_FIELDS = [
  'timestamp', 'position.latitude', 'position.longitude', 'position.speed', 'position.valid',
  'engine.ignition.status', 'vehicle.mileage', 'ibutton.code', 'external.powersource.voltage',
].join(',')

const TTL_MS = 5 * 60 * 1000
const cache = new Map() // `${day}|${ids}` -> { expiresAt, promise }

/** @returns {Promise<Map<number, {messages: object[], truncated: boolean}>>} */
export function fetchTodayMessages(ids) {
  const sorted = [...new Set(ids)].filter(id => typeof id === 'string' || Number.isFinite(Number(id))).sort(compareIds)
  // "Today" is the UAE day (00:00 UAE), not the browser's: a PC in Pakistan
  // would otherwise start today at 23:00 UAE and count an hour of yesterday.
  const fromTs = uaeMidnightSec()
  const key = `${fromTs}|${sorted.join(',')}`
  const hit = cache.get(key)
  if (hit && hit.expiresAt > Date.now()) return hit.promise
  for (const k of cache.keys()) if (!k.startsWith(`${fromTs}|`)) cache.delete(k) // yesterday's
  const promise = fetchFleetMessages(sorted, fromTs, Math.floor(Date.now() / 1000), { fields: TODAY_FIELDS })
    .catch(err => { cache.delete(key); throw err })
  cache.set(key, { expiresAt: Date.now() + TTL_MS, promise })
  return promise
}
