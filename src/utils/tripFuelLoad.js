/**
 * Trips with their fuel for ONE vehicle over a period (client, 2026-11-27: fuel consumption
 * during a trip). The trips are the Trip reports' own: the vehicle's messages go through
 * deriveTrips (utils/usageReports.js), with the 0 km trips hidden as there; the fuel of each
 * trip's window comes from the server (GET /api/fuel/trips: the vehicle's full fuel series)
 * and, when the device has a fuel counter, from the counter in the same messages.
 */

import { fetchFleetMessages } from './replay'
import { DISTANCE_FIELDS } from './distance'
import { deriveTrips, visibleTrips } from './usageReports'
import { tripFuelRow } from './tripFuel'
import { fetchTripFuel } from '../data/fuel'

export const TRIP_FUEL_FIELDS = ['timestamp', 'engine.ignition.status', ...DISTANCE_FIELDS, 'can.fuel.consumed.high.resolution', 'can.fuel.consumed'].join(',')
const CHUNK = 250

/**
 * @param {{ deviceId: number|string, vehicleId: string, fromTs: number, toTs: number, threshold?: number, signal?: AbortSignal }} o
 * @returns {Promise<{ trips: object[], hasFuel: boolean, truncated: boolean }>}
 *   trips: deriveTrips' trips, each with `fuel` (tripFuelRow, or null when there is no fuel figure)
 */
export async function loadVehicleTrips({ deviceId, vehicleId, fromTs, toTs, threshold, signal }) {
  const byDevice = await fetchFleetMessages([deviceId], fromTs, toTs, { fields: TRIP_FUEL_FIELDS, signal })
  const entry = byDevice.get(deviceId)
  const messages = entry?.messages ?? []
  const { trips } = visibleTrips(deriveTrips(messages), true)
  const levels = []
  for (let i = 0; i < trips.length; i += CHUNK) {
    const part = trips.slice(i, i + CHUNK)
    const r = await fetchTripFuel({ vehicleId, windows: part.map(t => ({ from: t.startTs, to: t.endTs })), threshold })
    levels.push(...(r?.windows ?? part.map(() => null)))
  }
  const rows = trips.map((t, i) => ({ ...t, fuel: tripFuelRow(t, levels[i] ?? null, messages) }))
  return { trips: rows, hasFuel: rows.some(t => t.fuel), truncated: !!entry?.truncated }
}
