import { readPersisted, writePersisted } from '../utils/persistedCache'

/**
 * The last good live vehicle list, kept per signed-in user so the Dashboard and
 * the Live Map list paint real vehicles at once on the next visit, while the
 * first real read is still on its way (hooks/useFlespiMQTT.js, data/uffizioLive.js).
 *
 * Only the vehicle objects the screens already hold (name, plate, driver on the
 * card, position, status, readings) and when they were read: no token, no
 * password. The Uffizio vehicles' raw device record, the one heavy field, is
 * left out. A snapshot older than 24 h is not used. The total is capped by
 * persistedCache (a list that would not fit in 2 MB is simply not kept).
 */

export const SNAPSHOT_MAX_AGE_MS = 24 * 3600 * 1000
/** Live store name for Flespi trackers / for the Uffizio vehicles. */
export const SNAP_FLESPI = 'live-flespi'
export const SNAP_UFFIZIO = 'live-uffizio'

const slim = v => (v?.uffizio?.raw ? { ...v, uffizio: { ...v.uffizio, raw: null } } : v)

/** @returns {boolean} whether the list reached storage */
export function saveLiveVehicles(userId, name, vehicles, lastUpdatedMs = Date.now()) {
  if (!Array.isArray(vehicles) || !vehicles.length) return false
  return writePersisted(userId, name, { vehicles: vehicles.map(slim), lastUpdated: lastUpdatedMs })
}

/** @returns {{ vehicles: object[], lastUpdated: number, at: number } | null} */
export function loadLiveVehicles(userId, name, { now = Date.now() } = {}) {
  const hit = readPersisted(userId, name, { maxAgeMs: SNAPSHOT_MAX_AGE_MS, now })
  const value = hit?.value
  if (!value || !Array.isArray(value.vehicles) || !value.vehicles.length) return null
  const vehicles = value.vehicles.filter(v => v && typeof v === 'object' && v.id !== undefined && v.id !== null)
  if (!vehicles.length) return null
  return { vehicles, lastUpdated: Number.isFinite(value.lastUpdated) ? value.lastUpdated : hit.at, at: hit.at }
}
