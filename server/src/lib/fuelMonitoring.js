/**
 * "Is fuel monitoring healthy?" (2026-12-07): per fuel vehicle whether its fuel readings arrive,
 * for the status card at the top of Settings › Fuel and the line in the Dashboard's Fuel & Energy
 * card (GET /api/fuel/monitoring).
 *
 * A fuel vehicle: a visible vehicle with a calibration in use, or with a fuel reading in the last
 * 7 days (the Settings › Fuel list). Its state, first rule that applies:
 *
 *   no_calibration  readings, but no calibration in use: no litres, no fuel alerts
 *   faulty          a faulty-reading episode is going on (values outside the calibration,
 *                   lib/fuel.js currentFaults): the sensor or the calibration needs a look
 *   silent          no reading for more than 24 h (or none at all in 30 days)
 *   delayed         no reading for more than 2 h although the vehicle moved or had its ignition
 *                   on in the last hour (its position messages say so)
 *   ok              a reading in the last 60 min ('reporting'); or none for 1-2 h ('late'); or
 *                   none for 2-24 h while the vehicle is parked ('parked': many sensors only
 *                   send while the engine runs)
 *
 * Also the fuel alert rules the user sees (on / off, threshold) and when the fuel alerts were last
 * checked: the last pass of this process (lib/fuelAlerts.js) or, after a restart, the newest
 * rule memory written by one (AlertState.updatedAt).
 */

import prisma from '../prisma.js'
import { activeCalibrations, calibrationPort, currentFaults, readingLitres, realPortReading, samePort } from './fuel.js'
import { messagesOf } from './fuelAbnormal.js'
import { lastFuelAlertPass } from './fuelAlerts.js'
import { vehicleLabel } from './vehicleLabel.js'

const MIN = 60_000
export const REPORTING_MS = 60 * MIN
export const DELAYED_MS = 2 * 3600_000
export const SILENT_MS = 24 * 3600_000
/** "Moved or ignition on" is looked for over this window. */
export const ACTIVE_WINDOW_MS = 60 * MIN
/** How far back the newest reading is looked for. */
const LATEST_WINDOW_MS = 30 * 86400_000
const FUEL_VEHICLE_WINDOW_MS = 7 * 86400_000
/** A message counts as moving above this speed (km/h). */
const MOVING_KMH = 3

export const MONITOR_STATES = Object.freeze(['faulty', 'silent', 'delayed', 'no_calibration', 'ok'])
export const RULE_TYPES = Object.freeze(['fuel_fault', 'fuel_theft', 'fuel_fill', 'low_fuel'])

/**
 * One vehicle's state (pure).
 * @param {{ calibrated: boolean, lastTs: number|null, faulty: boolean, active: boolean|null }} v
 *   active: moved or ignition on in the last hour (null = not looked at / unknown)
 * @returns {{ state: string, detail: string }}
 */
export function classifyFuelVehicle({ calibrated, lastTs, faulty, active }, nowMs) {
  if (!calibrated) return { state: 'no_calibration', detail: 'no_calibration' }
  if (faulty) return { state: 'faulty', detail: 'faulty' }
  const age = lastTs === null || lastTs === undefined ? Infinity : nowMs - lastTs
  if (age > SILENT_MS) return { state: 'silent', detail: lastTs ? 'silent' : 'never' }
  if (age <= REPORTING_MS) return { state: 'ok', detail: 'reporting' }
  if (active && age > DELAYED_MS) return { state: 'delayed', detail: 'delayed' }
  if (active) return { state: 'ok', detail: 'late' }
  return { state: 'ok', detail: 'parked' }
}

/** Does the vehicle need its last hour looked at? Only when the answer can change its state. */
export const needsActivity = ({ calibrated, lastTs, faulty }, nowMs) =>
  !!calibrated && !faulty && lastTs !== null && lastTs !== undefined && nowMs - lastTs > REPORTING_MS && nowMs - lastTs <= SILENT_MS

/** Moved or ignition on in these messages (Flespi-shaped)? */
export function movedOrIgnition(messages) {
  return (messages ?? []).some(m => m['engine.ignition.status'] === true || Number(m['position.speed']) > MOVING_KMH)
}

/** The summary counts. */
export function summarize(rows) {
  const s = { total: rows.length, ok: 0, delayed: 0, silent: 0, faulty: 0, noCalibration: 0 }
  for (const r of rows) {
    if (r.state === 'no_calibration') s.noCalibration++
    else if (s[r.state] !== undefined) s[r.state]++
  }
  return s
}

/**
 * The fuel alert rules of some rules (pure): per type whether one is on, how many, and the
 * threshold of the first one on (else the first): litres (null = each vehicle's own, else 15 L)
 * or percent of the tank.
 */
export function rulesState(alerts) {
  return RULE_TYPES.map(type => {
    const list = (alerts ?? []).filter(a => a.type === type)
    const on = list.filter(a => a.status === 'Active')
    const first = on[0] ?? list[0] ?? null
    const p = first?.params ?? {}
    return {
      type,
      on: on.length > 0,
      active: on.length,
      total: list.length,
      litres: typeof p.litres === 'number' ? p.litres : null,
      percent: type === 'low_fuel' && typeof p.percent === 'number' ? p.percent : null,
    }
  })
}

const SELECT = { id: true, plateNo: true, fleetNo: true, imei: true, dataSource: true, flespiDeviceId: true }

/** The last valid level of a vehicle whose newest reading is not one (faulty). */
async function lastValidLevel(vehicleId, cal, port) {
  const rows = await prisma.fuelReading.findMany({
    where: { vehicleId, port, ts: { gte: new Date(Date.now() - FUEL_VEHICLE_WINDOW_MS) } },
    orderBy: { ts: 'desc' }, take: 500, select: { ts: true, port: true, raw: true },
  })
  for (const r of rows) {
    const c = readingLitres(r, cal)
    if (c.litres !== null && !c.flag) return { litres: Math.round(c.litres * 10) / 10, at: r.ts.toISOString() }
  }
  return null
}

/**
 * The monitoring answer for some vehicles (already scope-checked).
 * @param {{ id }[]} vehicles  visible vehicle ids (the rest is read here)
 * @param {{ alerts?: object[], nowMs?: number, activity?: (v, fromMs, toMs) => Promise<boolean> }} [opts]
 */
export async function buildFuelMonitoring(vehicleIds, { alerts = [], nowMs = Date.now(), activity } = {}) {
  const isActive = activity ?? (async (v, fromMs, toMs) => movedOrIgnition(await messagesOf(v, fromMs, toMs, { limit: 2000 })))
  const ids = [...new Set(vehicleIds)]
  const cals = await activeCalibrations(ids)
  const latest = ids.length ? await prisma.$queryRaw`
    SELECT DISTINCT ON ("vehicleId", port) "vehicleId", port, raw, ts, ign, speed
    FROM "FuelReading"
    WHERE "vehicleId" = ANY(${ids}) AND ts > ${new Date(nowMs - LATEST_WINDOW_MS)}
    ORDER BY "vehicleId", port, ts DESC` : []
  const byVehicle = new Map()
  for (const r of latest) {
    const cal = cals.get(r.vehicleId) ?? null
    // The calibrated port when there is a calibration, else the newest port.
    if (cal && !samePort(r.port, calibrationPort(cal))) continue
    const prev = byVehicle.get(r.vehicleId)
    if (!prev || r.ts > prev.ts) byVehicle.set(r.vehicleId, r)
  }
  const fuelIds = ids.filter(id => cals.has(id) || (byVehicle.get(id) && nowMs - byVehicle.get(id).ts.getTime() <= FUEL_VEHICLE_WINDOW_MS))
  const meta = new Map((fuelIds.length ? await prisma.vehicle.findMany({ where: { id: { in: fuelIds } }, select: SELECT }) : []).map(v => [v.id, v]))

  const items = []
  for (const id of fuelIds) {
    const cal = cals.get(id) ?? null
    const r = byVehicle.get(id) ?? null
    const real = r ? await realPortReading(id, cal, r) : null
    items.push({ id, cal, r, real })
  }
  const faults = await currentFaults(items.filter(i => i.cal && i.real).map(i => ({ vehicleId: i.id, cal: i.cal, latest: i.real })))

  const rows = []
  for (const { id, cal, r, real } of items) {
    const v = meta.get(id) ?? { id }
    const lastTs = r ? r.ts.getTime() : null
    const fault = faults.get(id) ?? null
    const input = { calibrated: !!cal, lastTs, faulty: !!fault, active: null }
    if (needsActivity(input, nowMs)) {
      try { input.active = await isActive(v, nowMs - ACTIVE_WINDOW_MS, nowMs) } catch { input.active = null }
    }
    const { state, detail } = classifyFuelVehicle(input, nowMs)
    let level = null
    if (cal && real?.litres !== null && real?.litres !== undefined && !real.flag) level = { litres: Math.round(real.litres * 10) / 10, at: real.ts.toISOString() }
    else if (cal && r) level = await lastValidLevel(id, cal, r.port)
    rows.push({
      vehicleId: id,
      label: vehicleLabel(v) || id,
      state,
      detail,
      lastReadingAt: r ? r.ts.toISOString() : null,
      ageMin: lastTs === null ? null : Math.max(0, Math.round((nowMs - lastTs) / MIN)),
      level,
      // The sensor's newest raw value (client, 2026-12-24: show the value, not only "not calibrated").
      raw: r && Number.isFinite(Number(r.raw)) ? Number(r.raw) : null,
      fault: fault ? { since: new Date(fault.startTs).toISOString(), text: fault.text ?? null } : null,
    })
  }
  const order = s => MONITOR_STATES.indexOf(s)
  rows.sort((a, b) => order(a.state) - order(b.state) || a.label.localeCompare(b.label))

  // When the fuel alerts were last checked.
  const pass = lastFuelAlertPass()
  const fuelAlertIds = alerts.filter(a => RULE_TYPES.includes(a.type)).map(a => a.id)
  const mem = fuelAlertIds.length ? await prisma.alertState.aggregate({ where: { alertId: { in: fuelAlertIds } }, _max: { updatedAt: true } }) : null
  const times = [pass?.at ?? null, mem?._max?.updatedAt?.getTime() ?? null].filter(t => typeof t === 'number')

  return {
    checkedAt: new Date(nowMs).toISOString(),
    summary: summarize(rows),
    vehicles: rows,
    rules: rulesState(alerts),
    lastAlertCheckAt: times.length ? new Date(Math.max(...times)).toISOString() : null,
  }
}
