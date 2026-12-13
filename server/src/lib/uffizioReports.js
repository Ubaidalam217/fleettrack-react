/**
 * The Uffizio vehicles in the Daywise reports and the Dashboard (client,
 * 2026-11-26: "We can get the same standard reports").
 *
 *   uffizioDaywise(scope, year, month)  GET /api/reports/uffizio-daywise
 *
 * A Flespi vehicle's month comes from the DailyUsage job (lib/dailyUsage.js);
 * an Uffizio vehicle has no Flespi device, so its month is worked out here
 * from its own ~2-minute samples (UffizioPosition) with the SAME derivation
 * the browser uses (src/utils/uffizioReports.js deriveUffizioMonth, which is
 * deriveDeviceMonth plus the estimated share): distance from the odometer,
 * engine time from the ignition, UAE days. One small answer instead of a
 * month of samples per vehicle in the browser.
 *
 * A month is kept in memory per vehicle: for good once it has ended (the
 * samples arrive as they happen, so an hour after the end nothing changes),
 * else for CACHE_MS.
 */

import prisma from '../prisma.js'
import { scopedWhere } from './scope.js'
import { liveIdOf, positionToMessage } from './uffizioLive.js'
import { deriveUffizioMonth } from '../../../src/utils/uffizioReports.js'
import { daysInMonth, uaeDayStart } from '../../../src/utils/daywiseCore.js'

/** Samples before the month that still count (the interval across its first midnight is split). */
const LEAD_SEC = 6 * 3600
/** An unfinished month is worked out again after this long. */
const CACHE_MS = 2 * 60 * 1000
/** A month is final this long after it ends. */
const SETTLE_SEC = 3600
/** Kept months at most (vehicles x months). */
const MAX_CACHE = 2000

const cache = new Map() // `${vehicleId}|${year}-${month}` -> { at, final, value }

/** For tests. */
export function __resetUffizioReports() {
  cache.clear()
}

/** A vehicle's month, from its samples (ascending), in the route's shape. */
function monthValue(vehicleId, rows, year, month) {
  const id = liveIdOf(vehicleId)
  const d = deriveUffizioMonth(rows.map(p => positionToMessage(p, id)), year, month)
  return {
    deviceId: id,
    distanceKm: d.distanceKm,
    ignitionSec: d.ignitionSec,
    estimatedKm: d.estimatedKm,
    samplesPerDay: d.samplesPerDay,
    totalKm: d.totalKm,
    totalSec: d.totalSec,
    totalEstimatedKm: d.totalEstimatedKm,
    noData: d.noData,
    source: d.source,
  }
}

const SAMPLE_SELECT = { vehicleId: true, ts: true, lat: true, lng: true, speed: true, heading: true, ign: true, odometerKm: true, driverTag: true, externalVolt: true }
/**
 * Vehicles whose samples are read in one query. A month of 2-minute samples is
 * ~22 000 rows a vehicle, so a few at a time keeps one answer's memory modest
 * while ~400 vehicles take ~50 queries instead of 400 one after the other (the
 * Super Admin's Dashboard waited over a minute for its month).
 */
const READ_BATCH = 8

/**
 * GET /api/reports/uffizio-daywise?year&month[&vehicleIds=a,b] - every Uffizio vehicle the account may see,
 * or only those of vehicleIds (a report's selection).
 */
export async function uffizioDaywise(scope, year, month, nowSec = Math.floor(Date.now() / 1000), vehicleIds = null) {
  const vehicles = await prisma.vehicle.findMany({
    where: scopedWhere('vehicle', scope, { dataSource: 'UFFIZIO', ...(vehicleIds ? { id: { in: vehicleIds } } : {}) }),
    select: { id: true },
    orderBy: { id: 'asc' },
  })
  const monthEnd = uaeDayStart(year, month, daysInMonth(year, month)) + 86400
  const from = uaeDayStart(year, month, 1) - LEAD_SEC
  const keyOf = id => `${id}|${year}-${month}`
  const values = new Map()
  const missing = []
  for (const v of vehicles) {
    const hit = cache.get(keyOf(v.id))
    if (hit && (hit.final || Date.now() - hit.at < CACHE_MS)) values.set(v.id, hit.value)
    else missing.push(v.id)
  }
  for (let i = 0; i < missing.length; i += READ_BATCH) {
    const ids = missing.slice(i, i + READ_BATCH)
    const rows = await prisma.uffizioPosition.findMany({
      where: { vehicleId: { in: ids }, ts: { gte: new Date(from * 1000), lt: new Date(monthEnd * 1000) } },
      orderBy: [{ vehicleId: 'asc' }, { ts: 'asc' }],
      select: SAMPLE_SELECT,
    })
    const byVehicle = new Map(ids.map(id => [id, []]))
    for (const r of rows) byVehicle.get(r.vehicleId)?.push(r)
    for (const id of ids) {
      const value = monthValue(id, byVehicle.get(id), year, month)
      if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value)
      cache.set(keyOf(id), { at: Date.now(), final: nowSec > monthEnd + SETTLE_SEC, value })
      values.set(id, value)
    }
  }
  const devices = vehicles.map(v => values.get(v.id))
  return { year, month, devices, capped: false }
}
