/**
 * Abnormal fuel consumption (lead / client, 2026-11-30, after Ai Revofleet's "Fuel Abnormal
 * Consumption" against a per-vehicle "Predefined Mileage"): the alert type `fuel_abnormal`.
 *
 * Once per FINISHED trip (the Trip report's own trips, utils/usageReports.js deriveTrips, on
 * the vehicle's messages of the last LOOKBACK_MS from OUR copy only — our telemetry for a
 * Flespi tracker, UffizioPosition for an Uffizio vehicle; this never calls Flespi):
 *
 *   litres     the device's fuel counter over the trip when it has one, else the level:
 *              start + fills - drains - end (lib/fuel.js buildTripFuel, utils/tripFuel.js),
 *              with the vehicle's own fill / drain threshold
 *   skipped    a trip under MIN_TRIP_KM km, one with a faulty stretch or no fuel figure
 *   abnormal   L/100 km above the vehicle's expected x (1 + tolerance) (utils/fuelLimits.js)
 *
 * Estimated litres are never judged (client, 2026-12-24): a vehicle flagged "No fuel sensor" has
 * its litres estimated from distance x expected L/100 km in the REPORTS only (utils/fuelEconomy.js);
 * that figure equals the expected value by construction, so it would never be abnormal, and it
 * makes no event. Here a trip has a fuel figure only when it was measured (a calibration), so an
 * estimated trip is simply "no fuel figure" and skipped, and `fuel.estimated` is refused if ever set.
 *
 * A vehicle is checked only when it has a fuel calibration AND an expected value, and a rule
 * of the type covers it (its BG / its list, not muted). One event per trip: AlertState keeps,
 * per rule and vehicle, the end of the last trip looked at, so a trip is never judged twice
 * and a restart raises nothing again. The first pass looks back FIRST_LOOKBACK_MS only.
 * Bounded: at most MAX_VEHICLES vehicles and MAX_MESSAGES messages each per pass, run at most
 * every RUN_EVERY_MS (after the fuel alert pass, lib/fuelAlerts.js).
 */

import prisma from '../prisma.js'
import { pushEvents } from './push.js'
import { emailEvents } from './alertEngine.js'
import { bgFleetWhere } from './scope.js'
import { SHARED_BG_RULES_APPLY } from './sharePolicy.js'
import { vehicleLabel } from './vehicleLabel.js'
import { activeCalibrations, fuelSettings, buildTripFuel } from './fuel.js'
import { messagesBetween } from './telemetry.js'
import { positionToMessage, liveIdOf } from './uffizioLive.js'
import { deriveTrips } from '../../../src/utils/usageReports.js'
import { tripFuelRow } from '../../../src/utils/tripFuel.js'
import { expectedOf, isAbnormal, diffPct } from '../../../src/utils/fuelLimits.js'
import { MIN_TRIP_KM_FOR_ABNORMAL } from '../../../src/utils/fuelEconomy.js'

export const TYPE = 'fuel_abnormal'
export const MIN_TRIP_KM = MIN_TRIP_KM_FOR_ABNORMAL
const LOOKBACK_MS = 12 * 3600_000
const FIRST_LOOKBACK_MS = 2 * 3600_000
const MAX_VEHICLES = 500
const MAX_MESSAGES = 20_000
export const RUN_EVERY_MS = 5 * 60_000

const r1 = v => Math.round(v * 10) / 10
const digits = s => String(s ?? '').replace(/\D/g, '')
let lastRunAt = 0

/** Test hook. */
export function __resetAbnormal() { lastRunAt = 0 }

/** The pass, at most every RUN_EVERY_MS (called after each fuel alert pass). */
export async function maybeRunAbnormalPass(nowMs = Date.now()) {
  if (nowMs - lastRunAt < RUN_EVERY_MS) return []
  lastRunAt = nowMs
  return runAbnormalPass(nowMs)
}

/** "<label>: Abnormal fuel consumption, 45.2 L/100 km vs expected 30 L/100 km (+50.7 %, tolerance 20 %) · 52.3 km, 23.6 L" */
export function abnormalMessage(label, { lPer100, km, litres }, expected, driver = '') {
  const excess = diffPct(lPer100, expected.lPer100)
  return `${label}: Abnormal fuel consumption, ${lPer100} L/100 km vs expected ${expected.lPer100} L/100 km (${excess > 0 ? '+' : ''}${excess} %, tolerance ${expected.tolerancePct} %) · ${km} km, ${litres} L${driver}`
}

/**
 * The vehicle's messages (Flespi-shaped) over [fromMs, toMs] from our own data only (also the
 * Dashboard's fuel card, lib/fuelDashboard.js, with a larger `limit`).
 * @param {{ id, dataSource, flespiDeviceId, imei }} v
 */
export async function messagesOf(v, fromMs, toMs, { limit = MAX_MESSAGES } = {}) {
  if (v.dataSource === 'UFFIZIO') {
    const rows = await prisma.uffizioPosition.findMany({
      where: { vehicleId: v.id, ts: { gte: new Date(fromMs), lte: new Date(toMs) } },
      orderBy: { ts: 'asc' },
      take: limit,
    })
    return rows.map(p => positionToMessage(p, liveIdOf(v.id)))
  }
  let deviceId = v.flespiDeviceId ?? null
  if (deviceId == null && digits(v.imei)) {
    deviceId = (await prisma.deviceState.findFirst({ where: { ident: digits(v.imei) }, select: { deviceId: true } }))?.deviceId ?? null
  }
  if (deviceId == null) return []
  return messagesBetween([deviceId], Math.floor(fromMs / 1000), Math.ceil(toMs / 1000), { limit })
}

/**
 * The finished trips of one vehicle ended after `afterMs`, each with its fuel figure.
 * @returns {Promise<{ trips: object[], lastEndMs: number|null }>}
 */
export async function judgedTrips(v, fromMs, toMs, afterMs) {
  const messages = await messagesOf(v, fromMs, toMs)
  let all = []
  try { all = deriveTrips(messages) } catch { all = [] }
  const finished = all.filter(t => !t.open && t.endTs * 1000 > afterMs)
  if (!finished.length) return { trips: [], lastEndMs: null }
  const lastEndMs = Math.max(...finished.map(t => t.endTs * 1000))
  const long = finished.filter(t => (t.distanceKm ?? 0) >= MIN_TRIP_KM)
  if (!long.length) return { trips: [], lastEndMs }
  const levels = await buildTripFuel(v, long.map(t => ({ from: t.startTs, to: t.endTs })))
  const trips = long.map((t, i) => ({ trip: t, fuel: tripFuelRow(t, levels.windows[i] ?? null, messages) }))
  return { trips, lastEndMs }
}

const VEHICLE_SELECT = { id: true, bgId: true, mutedAlerts: true, imei: true, plateNo: true, fleetNo: true, flespiDeviceId: true, dataSource: true, driver: { select: { id: true, name: true } } }

/** One pass over every active `fuel_abnormal` rule. Returns the events it created. */
export async function runAbnormalPass(nowMs = Date.now()) {
  const alerts = await prisma.alert.findMany({ where: { status: 'Active', type: TYPE }, include: { vehicles: { select: { vehicleId: true } } } })
  if (!alerts.length) return []
  const fleets = new Map()
  for (const bgId of new Set(alerts.map(a => a.bgId))) {
    fleets.set(bgId, await prisma.vehicle.findMany({ where: SHARED_BG_RULES_APPLY ? bgFleetWhere(bgId) : { bgId }, select: VEHICLE_SELECT }))
  }
  const allIds = [...new Set([...fleets.values()].flat().map(v => v.id))]
  const [cals, settings] = await Promise.all([activeCalibrations(allIds), fuelSettings(allIds)])
  // Only vehicles with a calibration AND an expected value are ever looked at.
  const checked = new Set(allIds.filter(id => cals.has(id) && expectedOf(settings.get(id))).slice(0, MAX_VEHICLES))
  if (!checked.size) return []
  const states = await prisma.alertState.findMany({ where: { alertId: { in: alerts.map(a => a.id) } } })
  const stateOf = new Map(states.map(r => [`${r.alertId}|${r.subject}`, r.state]))
  const cache = new Map()

  const events = []
  const changed = []
  for (const alert of alerts) {
    const listed = new Set(alert.vehicles.map(x => x.vehicleId))
    for (const v of fleets.get(alert.bgId) ?? []) {
      if (!checked.has(v.id) || !(alert.allVehicles || listed.has(v.id))) continue
      if (Array.isArray(v.mutedAlerts) && v.mutedAlerts.includes(TYPE)) continue
      const subject = `v:${v.id}`
      const prev = stateOf.get(`${alert.id}|${subject}`) ?? null
      const afterMs = Math.max(nowMs - LOOKBACK_MS, prev?.lastEndMs ?? nowMs - FIRST_LOOKBACK_MS)
      const key = `${v.id}|${afterMs}`
      if (!cache.has(key)) cache.set(key, await judgedTrips(v, nowMs - LOOKBACK_MS, nowMs, afterMs))
      const { trips, lastEndMs } = cache.get(key)
      if (lastEndMs === null) continue
      const expected = expectedOf(settings.get(v.id))
      const label = vehicleLabel(v)
      const driver = v.driver ? ` · Driver: ${v.driver.name}` : ''
      for (const { trip, fuel } of trips) {
        if (!fuel || fuel.estimated || fuel.faulty || !(fuel.consumedL >= 0)) continue
        const km = r1(trip.distanceKm)
        const lPer100 = r1((fuel.consumedL / trip.distanceKm) * 100)
        if (!isAbnormal(lPer100, expected)) continue
        events.push({
          alertId: alert.id, bgId: alert.bgId, type: TYPE, severity: alert.severity, title: alert.name, vehicleId: v.id, driverId: v.driver?.id ?? null,
          message: abnormalMessage(label, { lPer100, km, litres: r1(fuel.consumedL) }, expected, driver),
          value: lPer100, peakValue: diffPct(lPer100, expected.lPer100),
          occurredAt: new Date(trip.startTs * 1000), endedAt: new Date(trip.endTs * 1000), durationSec: Math.max(0, trip.endTs - trip.startTs),
          lat: trip.startLat ?? null, lng: trip.startLng ?? null,
          endLat: trip.endLat ?? null, endLng: trip.endLng ?? null, distanceKm: Number.isFinite(trip.distanceKm) ? Math.round(trip.distanceKm * 100) / 100 : null,
        })
      }
      const next = { ...(prev ?? {}), lastEndMs: Math.max(prev?.lastEndMs ?? 0, lastEndMs), checkedAt: nowMs }
      changed.push({ alertId: alert.id, subject, state: next })
    }
  }
  if (changed.length) {
    await prisma.$transaction(changed.map(c => prisma.alertState.upsert({
      where: { alertId_subject: { alertId: c.alertId, subject: c.subject } },
      create: c,
      update: { state: c.state },
    })))
  }
  const created = []
  for (const e of events) created.push(await prisma.alertEvent.create({ data: e }))
  if (created.length) {
    emailEvents(created, alerts).catch(err => console.error(`[fleetmax] abnormal fuel email failed: ${err.message}`))
    pushEvents(created)
  }
  return created
}
