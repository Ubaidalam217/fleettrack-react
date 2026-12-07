/**
 * Dashboard › Fuel & Energy (client, 2026-12-03: the card showed a placeholder): the litres
 * used, the fills and drains and the distance of the visible fuel vehicles over the last N UAE
 * days, per day, with the top vehicles.
 *
 * No second formula: per vehicle this runs exactly what the reports run.
 *
 *   litres, km   the Fuel Economy / Fuel Consumption reports: the Trip report's own trips
 *                (deriveTrips on the vehicle's messages, 0 km trips hidden, utils/tripFuelLoad.js)
 *                each with its fuel (lib/fuel.js tripFuelFromRows = GET /api/fuel/trips, then
 *                utils/tripFuel.js tripFuelRow: the device's counter when it has one, else
 *                start + fills - drains - end), grouped per UAE day by utils/fuelEconomy.js
 *                economyByDay. km = every trip's distance; L/100 km over the trips with litres.
 *   fills, drains the Fuel report's events over the period (lib/fuel.js calibratedFigures on the
 *                calibrated port, each vehicle's own fill / drain threshold, default 15 L), by
 *                the UAE day the event began.
 *
 * Messages come from our own copy only (lib/fuelAbnormal.js messagesOf: telemetry for a
 * tracker, UffizioPosition for an Uffizio vehicle). Each vehicle's readings are read ONCE
 * (the period plus the trip look-back). Answers are kept CACHE_MS per set of visible vehicles.
 */

import { createHash } from 'node:crypto'
import prisma from '../prisma.js'
import {
  activeCalibrations, fuelSettings, calibratedFigures, figureThresholds, tripFuelFromRows, tripReadRange, calibrationPort, samePort,
} from './fuel.js'
import { messagesOf } from './fuelAbnormal.js'
import { vehicleLabel } from './vehicleLabel.js'
import { deriveTrips, visibleTrips } from '../../../src/utils/usageReports.js'
import { tripFuelRow, MIN_KM_FOR_RATE } from '../../../src/utils/tripFuel.js'
import { economyByDay, uaeDayOf } from '../../../src/utils/fuelEconomy.js'
import { resolveThresholds } from '../../../src/utils/fuelLimits.js'

export const DEFAULT_DAYS = 7
export const MAX_DAYS = 31
export const CACHE_MS = 2 * 60_000
export const TOP_N = 5
/** At most this many fuel vehicles (the Fuel report's own cap). */
const MAX_VEHICLES = 100
/** Messages per vehicle for the period (7 days at one message every 10 s is ~60 000). */
const MAX_MESSAGES = 200_000
/** The trip windows go to the trip figures in parts of this many, like the report page (utils/tripFuelLoad.js). */
const TRIP_CHUNK = 250
const PARALLEL = 4
const UAE_MS = 4 * 3600_000
const DAY_MS = 86400_000

const r1 = v => Math.round(v * 10) / 10
const fin = v => typeof v === 'number' && Number.isFinite(v)

/** The period: from UAE midnight `days - 1` days back to now; the UAE day keys in it. */
export function periodOf(days, nowMs = Date.now()) {
  const toDay = uaeDayOf(nowMs / 1000)
  const fromDay = uaeDayOf((nowMs - (days - 1) * DAY_MS) / 1000)
  const fromMs = Date.parse(`${fromDay}T00:00:00Z`) - UAE_MS
  const keys = Array.from({ length: days }, (_, i) => uaeDayOf((fromMs + i * DAY_MS) / 1000))
  return { fromDay, toDay, fromMs, toMs: nowMs, keys }
}

/**
 * One vehicle over [fromMs, toMs]: its Fuel Economy days and total, and its fill / drain events.
 * @returns {Promise<{ readings: number, economy: { days, total }, events: object[] }>}
 */
export async function vehiclePeriod(v, cal, setting, fromMs, toMs) {
  const messages = await messagesOf(v, fromMs, toMs, { limit: MAX_MESSAGES })
  let trips = []
  try { trips = visibleTrips(deriveTrips(messages), true).trips } catch { trips = [] }
  const windows = trips.map(t => ({ from: t.startTs, to: t.endTs }))
  const readFrom = windows.length ? Math.min(fromMs, tripReadRange(windows).from) : fromMs
  const readTo = windows.length ? Math.max(toMs, tripReadRange(windows).to) : toMs
  const rows = await prisma.fuelReading.findMany({
    where: { vehicleId: v.id, ts: { gte: new Date(readFrom), lte: new Date(readTo) } },
    orderBy: { ts: 'asc' },
    select: { ts: true, port: true, raw: true, ign: true, speed: true, lat: true, lng: true },
  })
  const levels = []
  for (let i = 0; i < windows.length; i += TRIP_CHUNK) levels.push(...tripFuelFromRows(rows, cal, setting, windows.slice(i, i + TRIP_CHUNK)))
  const economy = economyByDay(trips.map((t, i) => ({ ...t, fuel: tripFuelRow(t, levels[i] ?? null, messages) })), null)
  // The Fuel report's fills and drains over the same period.
  const port = calibrationPort(cal)
  const inPeriod = rows.filter(r => { const t = r.ts.getTime(); return t >= fromMs && t <= toMs && samePort(r.port, port) })
  const { events } = calibratedFigures(inPeriod, cal, figureThresholds(resolveThresholds(setting, cal)))
  return { readings: inPeriod.length, economy, events }
}

async function mapLimited(items, n, fn) {
  const out = new Array(items.length)
  let next = 0
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i) } }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker))
  return out
}

/**
 * The card's figures for some vehicles (already scope-checked).
 * @param {{ id, plateNo, fleetNo, imei, dataSource, flespiDeviceId }[]} vehicles
 */
export async function buildFuelDashboard(vehicles, { days = DEFAULT_DAYS, nowMs = Date.now() } = {}) {
  const p = periodOf(days, nowMs)
  const cals = await activeCalibrations(vehicles.map(v => v.id))
  const fuelVehicles = vehicles.filter(v => cals.has(v.id)).slice(0, MAX_VEHICLES)
  const settings = await fuelSettings(fuelVehicles.map(v => v.id))
  const per = await mapLimited(fuelVehicles, PARALLEL, v => vehiclePeriod(v, cals.get(v.id), settings.get(v.id) ?? null, p.fromMs, p.toMs))

  const byDay = new Map(p.keys.map(k => [k, { date: k, usedL: 0, fillL: 0, drainL: 0, km: 0, fills: 0, drains: 0 }]))
  const totals = { usedL: 0, fillL: 0, drainL: 0, km: 0, fuelKm: 0, fills: 0, drains: 0 }
  const top = []
  let withData = 0
  fuelVehicles.forEach((v, i) => {
    const { readings, economy, events } = per[i]
    const usedL = fin(economy.total.litres) ? economy.total.litres : 0
    if (readings > 0 || usedL > 0) withData++
    for (const d of economy.days) {
      const b = byDay.get(d.day)
      if (!b) continue
      b.usedL += fin(d.litres) ? d.litres : 0
      b.km += fin(d.km) ? d.km : 0
    }
    totals.usedL += usedL
    totals.km += fin(economy.total.km) ? economy.total.km : 0
    totals.fuelKm += fin(economy.total.fuelKm) ? economy.total.fuelKm : 0
    for (const e of events) {
      const b = byDay.get(uaeDayOf(e.startTs / 1000))
      const l = fin(e.litres) ? e.litres : 0
      if (!b) continue
      if (e.kind === 'fill') { b.fillL += l; b.fills++; totals.fillL += l; totals.fills++ } else if (e.kind === 'drain') { b.drainL += l; b.drains++; totals.drainL += l; totals.drains++ }
    }
    if (usedL > 0) top.push({ vehicleId: v.id, label: vehicleLabel(v) || v.id, usedL: r1(usedL), lPer100km: economy.total.lPer100 ?? null })
  })
  top.sort((a, b) => b.usedL - a.usedL || a.label.localeCompare(b.label))
  return {
    from: p.fromDay,
    to: p.toDay,
    days: [...byDay.values()].map(b => ({ date: b.date, usedL: r1(b.usedL), fillL: r1(b.fillL), drainL: r1(b.drainL), km: r1(b.km), fills: b.fills, drains: b.drains })),
    vehicles: withData,
    fuelVehicles: fuelVehicles.length,
    totals: {
      usedL: r1(totals.usedL), fillL: r1(totals.fillL), drainL: r1(totals.drainL), km: r1(totals.km), fills: totals.fills, drains: totals.drains,
      lPer100km: totals.fuelKm >= MIN_KM_FOR_RATE && totals.usedL > 0 ? r1((totals.usedL / totals.fuelKm) * 100) : null,
    },
    top: top.slice(0, TOP_N),
    updatedAt: new Date(nowMs).toISOString(),
  }
}

// ── cache ───────────────────────────────────────────────────────────────────

const cache = new Map()
const MAX_ENTRIES = 200

/** Test hook. */
export function __resetFuelDashboardCache() { cache.clear() }

/**
 * buildFuelDashboard kept CACHE_MS per set of visible vehicles (two users who see the same
 * vehicles share one answer), the period and the UAE day. A request while one is being
 * worked out waits for it; a failure is not kept.
 */
export function fuelDashboardCached(vehicles, { days = DEFAULT_DAYS, nowMs = Date.now() } = {}) {
  const ids = vehicles.map(v => v.id).sort()
  const key = `${days}|${uaeDayOf(nowMs / 1000)}|${createHash('sha1').update(ids.join(',')).digest('hex')}`
  const hit = cache.get(key)
  if (hit && nowMs - hit.at < CACHE_MS) return hit.promise
  const promise = buildFuelDashboard(vehicles, { days, nowMs })
  cache.set(key, { at: nowMs, promise })
  promise.catch(() => { if (cache.get(key)?.promise === promise) cache.delete(key) })
  if (cache.size > MAX_ENTRIES) {
    for (const [k, e] of cache) if (nowMs - e.at >= CACHE_MS || cache.size > MAX_ENTRIES) cache.delete(k)
  }
  return promise
}
