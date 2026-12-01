/**
 * Daily Usage Report (client, 2026-12-01): one line per vehicle per day.
 *
 * Built from the SAME trips as Full Usage and Summary Usage (utils/usageReports
 * deriveTrips), so the numbers agree with them. Nothing is derived a second
 * time here: this only folds one day's trips into a line.
 *
 * Usage time is what the client calls "Ignition ON to OFF": the Drive time and
 * the Idle time added together, not the two shown apart.
 */

import { byDay, sumTrips } from './usageReports.js'

/** Drive + idle of anything that carries driveSec / idleSec (a trip or a sumTrips total), in seconds. */
export const usageSec = s => (s?.driveSec ?? 0) + (s?.idleSec ?? 0)

/** "25.20450, 55.27050", the coordinates as a location cell. */
export function formatLatLng(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) ? `${lat.toFixed(5)}, ${lng.toFixed(5)}` : '—'
}

export const LOCATION_MODES = [
  { key: 'name', label: 'Name' },
  { key: 'latlng', label: 'Latitude, Longitude' },
]

/**
 * A location cell: the address name, or the coordinates.
 * Name mode falls back to the coordinates while the address is still being
 * looked up (or has no name), as the other reports do.
 */
export function locationCell({ text, lat, lng }, mode = 'name') {
  if (mode === 'latlng') return formatLatLng(lat, lng)
  return text || formatLatLng(lat, lng)
}

/**
 * One entry per day that has trips, oldest first.
 * @param {object[]} trips  from deriveTrips, in time order (already narrowed by the 0 km setting)
 */
export function dailyUsageDays(trips) {
  return byDay(trips ?? []).map(d => {
    const s = sumTrips(d.trips)
    const first = d.trips[0]
    const last = d.trips[d.trips.length - 1]
    return {
      key: d.key,
      date: d.date,
      trips: s.trips,
      firstTs: s.firstStart,
      lastTs: s.lastStop,
      lastOpen: !!last.open,
      startLat: first.startLat, startLng: first.startLng,
      endLat: last.endLat, endLng: last.endLng,
      driveSec: s.driveSec,
      idleSec: s.idleSec,
      usageSec: usageSec(s),
      distanceKm: s.distanceKm,
      maxSpeed: s.maxSpeed,
      drivers: [...new Set(d.trips.map(t => t.driver).filter(Boolean))].join(', ') || '—',
    }
  })
}

/** The period totals under a vehicle's lines. */
export function dailyUsageTotals(days) {
  const t = { days: days.length, trips: 0, driveSec: 0, idleSec: 0, usageSec: 0, distanceKm: 0, maxSpeed: 0 }
  for (const d of days) {
    t.trips += d.trips
    t.driveSec += d.driveSec
    t.idleSec += d.idleSec
    t.usageSec += d.usageSec
    t.distanceKm += d.distanceKm
    if (d.maxSpeed > t.maxSpeed) t.maxSpeed = d.maxSpeed
  }
  return t
}
