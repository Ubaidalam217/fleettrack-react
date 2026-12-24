/**
 * Fuel calibrations (client, 2026-11-24): applying, replacing (the old one is
 * kept as history, never overwritten) and reading them back.
 *
 * Litres are COMPUTED ON READ: the report and the alerts convert each stored
 * raw reading with the vehicle's calibration in use now (src/utils/
 * fuelCalibration.js, shared with the web page). So applying a calibration
 * takes effect on every stored reading at once, with nothing to recompute or
 * migrate, and a wrong table is fixed by uploading the right one.
 * FuelReading.litres is only what the calibration in use at the time gave
 * when the reading was stored — a record, not what the report shows.
 */

import prisma from '../prisma.js'
import { badRequest } from './http.js'
import {
  validateCalibration, readingLitres, rawToLitres, calibrationPort, canonicalPort, samePort, METHOD_PORT,
} from '../../../src/utils/fuelCalibration.js'
import { cleanSeries, detectFuelEvents, fuelSummary, rawSummary, downsample, noReadingMask, NO_READING_METHODS, NO_READING_MAX_L } from '../../../src/utils/fuelEvents.js'
import { fuelOverTrip } from '../../../src/utils/tripFuel.js'
import { detectFaultEpisodes, faultRange, faultValueText, faultSinceText } from '../../../src/utils/fuelFaults.js'
import { vehicleLabel as vehicleLabelOf } from './vehicleLabel.js'
import { resolveThresholds, expectedOf, autoThresholdL, noSensorError, LIMIT_FIELDS } from '../../../src/utils/fuelLimits.js'

export { readingLitres, rawToLitres, calibrationPort, canonicalPort, samePort }

/** The calibration in use per vehicle. */
export async function activeCalibrations(vehicleIds) {
  if (!vehicleIds?.length) return new Map()
  const rows = await prisma.fuelCalibration.findMany({ where: { vehicleId: { in: vehicleIds }, active: true } })
  return new Map(rows.map(r => [r.vehicleId, r]))
}

// ── per-vehicle limits (2026-11-30) ─────────────────────────────────────────

/** The own fuel limits per vehicle (VehicleFuelSetting); a vehicle without a row is not in the map. */
export async function fuelSettings(vehicleIds) {
  if (!vehicleIds?.length) return new Map()
  const rows = await prisma.vehicleFuelSetting.findMany({ where: { vehicleId: { in: vehicleIds } } })
  return new Map(rows.map(r => [r.vehicleId, r]))
}

/**
 * What the API sends for a vehicle's limits: the values as set (null = empty), what applies
 * now (the default 15 L etc., src/utils/fuelLimits.js) and who changed them last.
 */
export function limitsView(s, cal) {
  return {
    fillThresholdL: s?.fillThresholdL ?? null,
    drainThresholdL: s?.drainThresholdL ?? null,
    expectedLPer100Km: s?.expectedLPer100Km ?? null,
    tolerancePct: s?.tolerancePct ?? null,
    // "No fuel sensor" (client, 2026-12-24): the fuel is estimated from distance x expectedLPer100Km.
    noFuelSensor: s?.noFuelSensor === true,
    updatedAt: s?.updatedAt ?? null,
    updatedByName: s?.updatedByName ?? null,
    autoL: autoThresholdL(cal?.tankCapacityL),
    thresholds: resolveThresholds(s, cal),
    expected: expectedOf(s),
  }
}

const pickLimits = s => ({ ...Object.fromEntries(LIMIT_FIELDS.map(f => [f, s?.[f] ?? null])), noFuelSensor: s?.noFuelSensor === true })

/**
 * Save some limits on some vehicles (already scope-checked). `values` holds only the fields to
 * change (null = clear; `noFuelSensor` is true / false). Each vehicle whose values really change gets
 * one history row with the values before and after. "No fuel sensor" without an expected L/100 km
 * (the saved one or the one being set) is refused with a 400 and nothing is saved for any vehicle
 * (client, 2026-12-24). Returns the saved rows.
 */
export async function saveFuelLimits(vehicleIds, values, by) {
  return prisma.$transaction(async tx => {
    const out = []
    for (const vehicleId of vehicleIds) {
      const prev = await tx.vehicleFuelSetting.findUnique({ where: { vehicleId } })
      const before = pickLimits(prev)
      const after = { ...before, ...values }
      const refused = noSensorError(after)
      if (refused) throw badRequest(refused, { noFuelSensor: refused })
      if (prev && JSON.stringify(before) === JSON.stringify(after)) { out.push(prev); continue }
      const meta = { updatedById: by?.id ?? null, updatedByName: by?.name ?? null }
      const row = await tx.vehicleFuelSetting.upsert({
        where: { vehicleId },
        create: { vehicleId, ...after, ...meta },
        update: { ...after, ...meta },
      })
      await tx.vehicleFuelSettingChange.create({ data: { vehicleId, before, after, byId: by?.id ?? null, byName: by?.name ?? null } })
      out.push(row)
    }
    return out
  })
}

/** What the API sends for one calibration. */
export const calibrationView = c => c && ({
  id: c.id,
  vehicleId: c.vehicleId,
  method: c.method,
  port: c.port,
  tankCapacityL: c.tankCapacityL,
  points: Array.isArray(c.points) ? c.points : [],
  fileName: c.fileName,
  note: c.note,
  active: c.active,
  createdByName: c.createdByName,
  createdAt: c.createdAt,
  replacedAt: c.replacedAt,
  replacedByName: c.replacedByName,
})

/**
 * Check what was sent for a new calibration and put it in order.
 * Throws 400 with per-row details (`points.<row>`) on a bad table.
 */
export function checkCalibrationInput({ method, port, tankCapacityL, points }) {
  if (method === 'CAN') {
    if (!(tankCapacityL > 0)) throw badRequest('CAN reads the level in percent, so the tank capacity is needed', { tankCapacityL: 'Enter the tank capacity' })
    return { method, port: METHOD_PORT.CAN, tankCapacityL, points: [], warnings: [] }
  }
  // CAN litres: the vehicle reports litres itself; the tank is optional (it only catches a faulty figure).
  if (method === 'CAN_VOLUME') return { method, port: METHOD_PORT.CAN_VOLUME, tankCapacityL: tankCapacityL ?? null, points: [], warnings: [] }
  const usePort = method === 'PORT' ? String(port ?? '').trim() : METHOD_PORT[method]
  if (!usePort) throw badRequest('Choose the port this calibration is for', { port: 'Choose the port' })
  const v = validateCalibration(points, { tankCapacityL })
  if (v.errors.length) {
    const details = {}
    for (const e of v.errors) details[e.row === null ? 'points' : `points.${e.row}`] = e.message
    throw badRequest(v.errors[0].row === null ? v.errors[0].message : `Row ${v.errors[0].row}: ${v.errors[0].message}`, details)
  }
  return { method, port: usePort.slice(0, 80), tankCapacityL: tankCapacityL ?? null, points: v.points, warnings: v.warnings }
}

/**
 * Put a checked calibration in use on one vehicle: the one in use is kept as
 * history (active false, replacedAt, replacedByName).
 */
export async function applyCalibration(vehicleId, cal, { by, fileName = null, note = null } = {}) {
  return prisma.$transaction(async tx => {
    const now = new Date()
    await tx.fuelCalibration.updateMany({
      where: { vehicleId, active: true },
      data: { active: false, replacedAt: now, replacedByName: by?.name ?? null },
    })
    return tx.fuelCalibration.create({
      data: {
        vehicleId, method: cal.method, port: canonicalPort(cal.port), tankCapacityL: cal.tankCapacityL, points: cal.points,
        fileName, note, createdById: by?.id ?? null, createdByName: by?.name ?? null,
      },
    })
  })
}

/**
 * A vehicle's fuel ports as last seen (newest reading per port within the last
 * 7 days), each with the litres its calibration gives.
 */
export async function latestPorts(vehicleId, cal) {
  const since = new Date(Date.now() - 7 * 86400_000)
  const ports = await prisma.fuelReading.groupBy({ by: ['port'], where: { vehicleId, ts: { gte: since } }, _max: { ts: true } })
  const out = []
  for (const p of ports) {
    const r = await prisma.fuelReading.findFirst({ where: { vehicleId, port: p.port, ts: p._max.ts } })
    if (!r) continue
    out.push(await realPortReading(vehicleId, cal, r))
  }
  return out.sort((a, b) => a.port.localeCompare(b.port))
}

/**
 * A port's newest reading as the screens show it: { port, raw, ts, ign, speed, litres, flag }.
 * On a CAN calibration a newest reading that is "no reading" (src/utils/fuelEvents.js rule 0:
 * a 0 while parked, a sudden 0 that comes back) is not the level: the last REAL reading is
 * shown instead, with its own time (so its age), and `noReadingSince` the first no-reading
 * after it. None in 7 days: litres null, flag 'no_reading'.
 */
export async function realPortReading(vehicleId, cal, r) {
  const conv = readingLitres(r, cal)
  const plain = { port: r.port, raw: r.raw, ts: r.ts, ign: r.ign ?? null, speed: r.speed ?? null, litres: conv.litres, flag: conv.flag }
  if (!cal || !NO_READING_METHODS.includes(cal.method) || conv.litres === null || conv.litres > NO_READING_MAX_L + 1e-9) return plain
  if (!samePort(r.port, calibrationPort(cal))) return plain
  const rows = await prisma.fuelReading.findMany({
    where: { vehicleId, port: r.port, ts: { gte: new Date(r.ts.getTime() - 7 * 86400_000), lte: r.ts } },
    orderBy: { ts: 'desc' }, take: 300,
    select: { ts: true, port: true, raw: true, ign: true, speed: true },
  })
  const list = rows.reverse().map(x => ({ ...x, tsDate: x.ts, ts: x.ts.getTime(), litres: readingLitres(x, cal).litres })).filter(x => x.litres !== null)
  if (!list.length) return plain
  const mask = noReadingMask(list, { method: cal.method })
  if (!mask[list.length - 1]) return plain
  let k = list.length - 1
  while (k >= 0 && mask[k]) k--
  const since = list[k + 1].tsDate
  if (k < 0) return { ...plain, litres: null, flag: 'no_reading', noReadingSince: since }
  const real = list[k]
  return { port: real.port, raw: real.raw, ts: real.tsDate, ign: real.ign, speed: real.speed, litres: real.litres, flag: null, noReadingSince: since }
}

// ── the Fuel report ─────────────────────────────────────────────────────────

/** The longest period one report may cover. */
export const REPORT_MAX_DAYS = 31

/**
 * The Fuel report of some vehicles over a period. Per vehicle: the port it
 * reads (the calibrated one, else the one with the most readings), the graph
 * series (litres, or raw when not calibrated; at most ~800 points), the
 * summary and the fill / drain events (src/utils/fuelEvents.js).
 *
 * @param {{ id, plateNo, fleetNo, imei, bg?: { name } }[]} vehicles  already scope-checked
 */
export async function buildFuelReport(vehicles, { from, to, threshold, allowanceLph = 0 }) {
  const ids = vehicles.map(v => v.id)
  const [cals, settings, rows] = await Promise.all([
    activeCalibrations(ids),
    fuelSettings(ids),
    prisma.fuelReading.findMany({
      where: { vehicleId: { in: ids }, ts: { gte: from, lte: to } },
      orderBy: { ts: 'asc' },
      select: { vehicleId: true, ts: true, port: true, raw: true, ign: true, speed: true, lat: true, lng: true },
    }),
  ])
  const byVehicle = new Map(ids.map(id => [id, []]))
  for (const r of rows) byVehicle.get(r.vehicleId)?.push(r)

  return vehicles.map(v => {
    const cal = cals.get(v.id) ?? null
    const setting = settings.get(v.id) ?? null
    const all = byVehicle.get(v.id) ?? []
    const counts = new Map()
    for (const r of all) counts.set(r.port, (counts.get(r.port) ?? 0) + 1)
    const port = (cal && calibrationPort(cal)) || [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null
    const mine = all.filter(r => samePort(r.port, port))
    const base = {
      vehicleId: v.id, label: vehicleLabelOf(v), company: v.bg?.name ?? null, port,
      ports: [...counts.keys()], calibration: calibrationView(cal),
      // `threshold` given = "Threshold for all vehicles"; else each vehicle's own, else the default 15 L.
      thresholds: resolveThresholds(setting, cal, { override: threshold }),
      limits: limitsView(setting, cal),
    }
    if (!cal) {
      return {
        ...base, calibrated: false, unit: 'raw',
        series: downsample(mine.map(r => ({ ts: r.ts.getTime(), v: r.raw }))),
        summary: rawSummary(mine.map(r => ({ ts: r.ts.getTime(), raw: r.raw }))),
        events: [], outOfRange: 0, faults: [],
      }
    }
    const { series, events, outOfRange, faults } = calibratedFigures(mine, cal, { ...figureThresholds(base.thresholds), allowanceLph })
    return {
      ...base, calibrated: true, unit: 'L',
      series: downsample(series.map(p => ({ ts: p.ts, v: p.litres }))),
      summary: fuelSummary(series, events),
      events, outOfRange, faults,
    }
  })
}

/**
 * One vehicle's calibrated readings of its port as the report and the trip figures use them:
 * the cleaned litres series (full, not downsampled), the fills and drains, how many readings
 * were outside the calibration, and the faulty-reading episodes. Readings outside the
 * calibration are never litres (they are not in the series): each run of them is a
 * faulty-reading event of its own (client, 2026-11-27).
 */
export function calibratedFigures(mine, cal, { threshold, fillThreshold, drainThreshold, allowanceLph = 0 } = {}) {
  let outOfRange = 0
  const converted = mine.map(r => {
    const { litres, flag } = readingLitres(r, cal)
    if (flag === 'out_of_range') outOfRange++
    return { ts: r.ts.getTime(), litres, ign: r.ign, speed: r.speed, lat: r.lat, lng: r.lng }
  })
  // CAN: a 0 while parked / a sudden 0 that comes back is no reading (rule 0 of fuelEvents.js).
  const series = cleanSeries(converted, { threshold, method: cal?.method })
  // Any fall / rise of the threshold, moving or not (client, 2026-11-25).
  const events = detectFuelEvents(series, { threshold, fillThreshold, drainThreshold, allowanceLph })
  return { series, events, outOfRange, faults: faultEpisodesOf(mine, cal) }
}

/** resolveThresholds' answer as calibratedFigures' options. */
export const figureThresholds = t => ({ threshold: t.cleanL, fillThreshold: t.fillL, drainThreshold: t.drainL })

/** How far before a trip's first window a level is looked for (the "start" of a trip is the last reading before it). */
const TRIP_LOOKBACK_MS = 12 * 3600_000

/**
 * Fuel over trip windows (client, 2026-11-27: "fuel consumption during a trip"): for each
 * window the level at its start and end, the fills and drains inside it and the litres used
 * (src/utils/tripFuel.js), from the vehicle's full cleaned series. The trips themselves come
 * from the same trip engine as the Trip reports (utils/usageReports.js deriveTrips), run by
 * the page on the vehicle's messages; only their windows come here.
 *
 * @param {{ id: string, plateNo?, fleetNo?, imei?, bg?: object }} vehicle  already scope-checked
 * @param {{ from: number, to: number }[]} windows  unix seconds
 * @returns {Promise<{ vehicleId, calibrated: boolean, windows: (object|null)[] }>}
 */
export async function buildTripFuel(vehicle, windows, { threshold } = {}) {
  const cal = (await activeCalibrations([vehicle.id])).get(vehicle.id) ?? null
  const setting = cal ? (await fuelSettings([vehicle.id])).get(vehicle.id) ?? null : null
  if (!cal || !windows.length) return { vehicleId: vehicle.id, calibrated: !!cal, windows: windows.map(() => null) }
  const { from, to } = tripReadRange(windows)
  const rows = await prisma.fuelReading.findMany({
    where: { vehicleId: vehicle.id, ts: { gte: new Date(from), lte: new Date(to) } },
    orderBy: { ts: 'asc' },
    select: { ts: true, port: true, raw: true, ign: true, speed: true, lat: true, lng: true },
  })
  return { vehicleId: vehicle.id, calibrated: true, windows: tripFuelFromRows(rows, cal, setting, windows, { threshold }) }
}

/** The readings buildTripFuel reads for some windows (unix s): from TRIP_LOOKBACK_MS before the first to the end of the last, in ms. */
export function tripReadRange(windows) {
  return {
    from: Math.min(...windows.map(w => w.from)) * 1000 - TRIP_LOOKBACK_MS,
    to: Math.max(...windows.map(w => w.to)) * 1000,
  }
}

/**
 * buildTripFuel's figures from readings already read (the Dashboard reads a vehicle's week once):
 * only the readings of tripReadRange(windows) and of the calibrated port are used, so the answer is
 * the one GET /api/fuel/trips gives for the same windows.
 * @param {{ ts: Date, port, raw, ign, speed, lat, lng }[]} rows  ascending by ts
 * @returns {(object|null)[]}  fuelOverTrip per window
 */
export function tripFuelFromRows(rows, cal, setting, windows, { threshold } = {}) {
  if (!cal || !windows.length) return windows.map(() => null)
  const { from, to } = tripReadRange(windows)
  const port = calibrationPort(cal)
  const mine = rows.filter(r => { const t = r.ts.getTime(); return t >= from && t <= to && samePort(r.port, port) })
  const entry = { calibrated: true, ...calibratedFigures(mine, cal, figureThresholds(resolveThresholds(setting, cal, { override: threshold }))) }
  entry.series = entry.series.map(p => ({ ts: p.ts, v: p.litres }))
  return windows.map(w => fuelOverTrip(entry, w.from * 1000, w.to * 1000))
}

/**
 * The faulty-reading episodes of one vehicle's stored readings (of one port), each with the
 * place of its first reading and the texts the screens show (src/utils/fuelFaults.js).
 */
export function faultEpisodesOf(rows, cal) {
  const eps = detectFaultEpisodes(rows.map(r => ({ ts: r.ts instanceof Date ? r.ts.getTime() : r.ts, raw: r.raw })), cal)
  const range = faultRange(cal)
  return eps.map(e => {
    const first = rows.find(r => (r.ts instanceof Date ? r.ts.getTime() : r.ts) === e.startTs)
    return {
      ...e,
      lat: first?.lat ?? null, lng: first?.lng ?? null,
      unit: range?.unit ?? null, rangeLo: range?.lo ?? null, rangeHi: range?.hi ?? null,
      value: faultValueText(e, cal),
      text: faultSinceText(e, cal),
    }
  })
}

/**
 * Faulty-reading episodes of the last `days` days for vehicles whose newest reading is outside
 * the calibration (the Settings > Fuel list and the vehicle's Fuel section show "Faulty reading
 * since 14:20..."). Only the episode still going on is returned, per vehicle.
 * @param {{ vehicleId: string, cal: object|null, latest: object|null }[]} items
 * @returns {Promise<Map<string, object>>}
 */
export async function currentFaults(items, days = 3) {
  const out = new Map()
  const since = new Date(Date.now() - days * 86400_000)
  for (const it of items) {
    if (!it.cal || it.latest?.flag !== 'out_of_range') continue
    const rows = await prisma.fuelReading.findMany({
      where: { vehicleId: it.vehicleId, port: it.latest.port, ts: { gte: since } },
      orderBy: { ts: 'asc' },
      select: { ts: true, raw: true, lat: true, lng: true },
    })
    const ongoing = faultEpisodesOf(rows, it.cal).filter(e => e.ongoing).pop()
    if (ongoing) out.set(it.vehicleId, ongoing)
  }
  return out
}
