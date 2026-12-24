/**
 * /api/fuel — fuel calibrations and readings (client, 2026-11-24).
 *
 *   GET    /api/fuel/calibrations            the calibration in use of every visible vehicle
 *   GET    /api/fuel/series                  one vehicle's fuel over a period (panel + Replay)
 *   GET    /api/fuel/dashboard               the Dashboard card: litres, fills, drains, km per day
 *   GET    /api/fuel/monitoring              per fuel vehicle: reporting / delayed / silent / faulty
 *   GET    /api/fuel/vehicles/:id            one vehicle: its calibration, history, ports as last seen
 *   POST   /api/fuel/calibrations            apply one table to one or many vehicles
 *   DELETE /api/fuel/calibrations/:id        stop using a calibration (it stays in the history)
 *   POST   /api/fuel/vehicles/:id/backfill   import the last 2 days of a Flespi vehicle's fuel
 *                                            readings (lib/fuelBackfill.js); also run on its own
 *                                            when a vehicle gets its first fuel configuration
 *   PUT    /api/fuel/limits                  each vehicle's own fill / drain threshold and
 *                                            expected consumption (2026-11-30), history kept
 *
 * Reads follow the vehicle scope; writes need the vehicle as the caller's own
 * (not shared in) and the Fuel calibration screen at Edit (app.js).
 */

import { Router } from 'express'
import { z } from 'zod'
import prisma from '../prisma.js'
import { asyncHandler, badRequest, notFound } from '../lib/http.js'
import { assertCanWrite, findScopedOrThrow, scopedWhere } from '../lib/scope.js'
import { validate } from '../middleware/validate.js'
import { actorOf } from '../lib/vehicleMoves.js'
import { vehicleLabel } from '../lib/vehicleLabel.js'
import {
  activeCalibrations, applyCalibration, buildFuelReport, buildTripFuel, calibrationView, checkCalibrationInput, currentFaults, calibrationPort, latestPorts, realPortReading, samePort, REPORT_MAX_DAYS,
  fuelSettings, limitsView, saveFuelLimits,
} from '../lib/fuel.js'
import { METHOD_VALUES, MAX_POINTS } from '../../../src/utils/fuelCalibration.js'
import { LIMIT_RANGES, LIMIT_FLAGS } from '../../../src/utils/fuelLimits.js'
import { FLESPI_FUEL_METHODS } from '../../../src/utils/fuelCalibration.js'
import { backfillFuel } from '../lib/fuelBackfill.js'
import { ensureFuelDefaultRules } from '../lib/fuelAlertDefaults.js'
import { fuelDashboardCached } from '../lib/fuelDashboard.js'
import { buildFuelMonitoring, RULE_TYPES as MONITOR_RULE_TYPES } from '../lib/fuelMonitoring.js'

const router = Router()

const cell = z.union([z.null(), z.number(), z.string().max(40)])

const applySchema = z.object({
  vehicleIds: z.array(z.string().trim().min(1)).min(1, 'Choose at least one vehicle').max(200),
  method: z.enum(METHOD_VALUES, { message: 'Choose the reading method' }),
  port: z.union([z.null(), z.string().trim().max(80)]).optional(),
  // z.null() first: a blank capacity must stay null, not become 0.
  tankCapacityL: z.union([z.null(), z.coerce.number().positive('Must be more than 0').max(100_000)]).optional().default(null),
  points: z.array(z.object({ litres: cell, mv: cell, row: z.number().int().optional() })).max(MAX_POINTS).default([]),
  fileName: z.union([z.null(), z.string().trim().max(200)]).optional(),
  note: z.union([z.null(), z.string().trim().max(300)]).optional(),
})

router.get('/calibrations', asyncHandler(async (req, res) => {
  const vehicles = await prisma.vehicle.findMany({ where: scopedWhere('vehicle', req.scope), select: { id: true } })
  const cals = await activeCalibrations(vehicles.map(v => v.id))
  res.json({ data: [...cals.values()].map(calibrationView) })
}))

/**
 * Every visible vehicle with a calibration or a fuel reading in the last 7
 * days (or flagged "No fuel sensor"): its calibration and each port's newest reading, converted.
 */
router.get('/overview', asyncHandler(async (req, res) => {
  const vehicles = await prisma.vehicle.findMany({ where: scopedWhere('vehicle', req.scope), select: { id: true } })
  const ids = vehicles.map(v => v.id)
  if (!ids.length) return res.json({ data: [] })
  const [cals, settings, latest] = await Promise.all([
    activeCalibrations(ids),
    fuelSettings(ids),
    prisma.$queryRaw`
      SELECT DISTINCT ON ("vehicleId", port) "vehicleId", port, raw, ts, ign, speed
      FROM "FuelReading"
      WHERE "vehicleId" = ANY(${ids}) AND ts > ${new Date(Date.now() - 7 * 86400_000)}
      ORDER BY "vehicleId", port, ts DESC`,
  ])
  const byVehicle = new Map()
  for (const r of latest) {
    const list = byVehicle.get(r.vehicleId) ?? []
    list.push(r)
    byVehicle.set(r.vehicleId, list)
  }
  const out = []
  for (const id of ids) {
    const cal = cals.get(id) ?? null
    // A CAN "no reading" (a 0 while parked) is not the level: the last real reading is shown.
    const ports = []
    for (const r of byVehicle.get(id) ?? []) ports.push(await realPortReading(id, cal, r))
    // A vehicle flagged "No fuel sensor" (2026-12-24) is listed too: it has neither, but its fuel is estimated.
    if (!cal && !ports.length && !settings.get(id)?.noFuelSensor) continue
    out.push({ vehicleId: id, calibration: calibrationView(cal), ports, limits: limitsView(settings.get(id) ?? null, cal) })
  }
  // A vehicle whose newest reading is outside its calibration: the faulty episode still going on.
  const faults = await currentFaults(out.map(o => ({
    vehicleId: o.vehicleId, cal: cals.get(o.vehicleId) ?? null,
    latest: o.ports.find(p => cals.get(o.vehicleId) && samePort(p.port, calibrationPort(cals.get(o.vehicleId)))) ?? o.ports[0] ?? null,
  })))
  for (const o of out) o.fault = faults.get(o.vehicleId) ?? null
  res.json({ data: out })
}))

/**
 * GET /api/fuel/report?from&to&vehicleIds=a,b&threshold=15&allowance=0 — the Fuel report
 * (lib/fuel.js buildFuelReport). No vehicleIds: every visible vehicle with a
 * calibration or a reading in the period (`estimated=1`: or the "No fuel sensor" flag). `threshold` is "for all vehicles"; without it each
 * vehicle uses its own (else the default 15 L, src/utils/fuelLimits.js).
 */
const reportQuery = z.object({
  from: z.coerce.date({ message: 'Choose the From date' }),
  to: z.coerce.date({ message: 'Choose the To date' }),
  vehicleIds: z.string().trim().max(10_000).optional(),
  threshold: z.union([z.null(), z.coerce.number().min(1, 'At least 1 litre').max(1000)]).optional(),
  // Optional: litres per hour the engine may use, taken off a fall (default 0).
  allowance: z.union([z.null(), z.coerce.number().min(0, 'Not below 0').max(200, 'Up to 200 L/h')]).optional(),
  // Fuel Consumption only (2026-12-24): also list the vehicles flagged "No fuel sensor", whose litres are estimated.
  estimated: z.enum(['1', 'true']).optional(),
})

router.get('/report', validate(reportQuery, 'query'), asyncHandler(async (req, res) => {
  const { from, to, vehicleIds, threshold, allowance, estimated } = req.validatedQuery
  if (to < from) throw badRequest('The From date must be before the To date', { from: 'After To' })
  if (to - from > REPORT_MAX_DAYS * 86400_000 + 3600_000) throw badRequest(`Up to ${REPORT_MAX_DAYS} days at a time`, { to: `Up to ${REPORT_MAX_DAYS} days` })
  const wanted = vehicleIds ? [...new Set(vehicleIds.split(',').map(s => s.trim()).filter(Boolean))].slice(0, 100) : null
  const select = { id: true, plateNo: true, fleetNo: true, imei: true, bg: { select: { name: true } } }
  let vehicles
  if (wanted) {
    vehicles = await prisma.vehicle.findMany({ where: scopedWhere('vehicle', req.scope, { id: { in: wanted } }), select })
  } else {
    const visible = await prisma.vehicle.findMany({ where: scopedWhere('vehicle', req.scope), select: { id: true } })
    const ids = visible.map(v => v.id)
    const [withReadings, withCal, noSensor] = await Promise.all([
      prisma.fuelReading.groupBy({ by: ['vehicleId'], where: { vehicleId: { in: ids }, ts: { gte: from, lte: to } } }),
      prisma.fuelCalibration.findMany({ where: { vehicleId: { in: ids }, active: true }, select: { vehicleId: true } }),
      // Flagged "No fuel sensor" (2026-12-24): listed only for Fuel Consumption (`estimated`), which shows their
      // estimated litres; the other reports have nothing to show for a vehicle with no sensor.
      estimated ? prisma.vehicleFuelSetting.findMany({ where: { vehicleId: { in: ids }, noFuelSensor: true }, select: { vehicleId: true } }) : [],
    ])
    const keep = [...new Set([...withReadings.map(r => r.vehicleId), ...withCal.map(c => c.vehicleId), ...noSensor.map(c => c.vehicleId)])].slice(0, 100)
    vehicles = keep.length ? await prisma.vehicle.findMany({ where: { id: { in: keep } }, select }) : []
  }
  const report = await buildFuelReport(vehicles, { from, to, threshold: threshold ?? undefined, allowanceLph: allowance ?? 0 })
  report.sort((a, b) => a.label.localeCompare(b.label))
  res.set('Cache-Control', 'no-store')
  res.json({ data: { from, to, threshold: threshold ?? null, allowanceLph: allowance ?? 0, vehicles: report } })
}))

/**
 * GET /api/fuel/dashboard?days=7 — the Dashboard's Fuel & Energy card (2026-12-03): the visible
 * fuel vehicles' litres used, fills, drains and km per UAE day over the last `days` days (default
 * 7, up to 31), the totals with L/100 km and the top vehicles by litres. The same figures as the
 * Fuel Economy / Fuel Consumption reports and the Fuel report's fills / drains for the same days
 * (lib/fuelDashboard.js); kept 2 minutes per set of visible vehicles.
 */
const dashboardQuery = z.object({
  days: z.coerce.number().int('Whole days').min(1, 'At least 1 day').max(31, 'Up to 31 days').optional().default(7),
})

router.get('/dashboard', validate(dashboardQuery, 'query'), asyncHandler(async (req, res) => {
  const { days } = req.validatedQuery
  const vehicles = await prisma.vehicle.findMany({
    where: scopedWhere('vehicle', req.scope),
    select: { id: true, plateNo: true, fleetNo: true, imei: true, dataSource: true, flespiDeviceId: true },
  })
  res.set('Cache-Control', 'no-store')
  res.json({ data: await fuelDashboardCached(vehicles, { days }) })
}))

/**
 * GET /api/fuel/monitoring — is fuel monitoring healthy? (2026-12-07, lib/fuelMonitoring.js): per
 * visible fuel vehicle its state (ok / delayed / silent / faulty / no_calibration), last reading
 * and last real level; the counts; the fuel alert rules the user sees (on / off, threshold); when
 * the fuel alerts were last checked.
 */
router.get('/monitoring', asyncHandler(async (req, res) => {
  const [vehicles, alerts] = await Promise.all([
    prisma.vehicle.findMany({ where: scopedWhere('vehicle', req.scope), select: { id: true } }),
    prisma.alert.findMany({ where: scopedWhere('alert', req.scope, { type: { in: [...MONITOR_RULE_TYPES] } }), select: { id: true, type: true, status: true, params: true } }),
  ])
  res.set('Cache-Control', 'no-store')
  res.json({ data: await buildFuelMonitoring(vehicles.map(v => v.id), { alerts }) })
}))

/**
 * GET /api/fuel/series?vehicleId&from&to — one vehicle's fuel over a period, for the
 * vehicle panel's Fuel Monitoring and the Replay fuel line: the Fuel report's entry
 * (graph series in litres or raw, fill / drain events with the report's thresholds,
 * summary) plus `latest`, the newest reading of the port in use. Scoped like the
 * other fuel reads; the period is capped like the report.
 */
const seriesQuery = z.object({
  vehicleId: z.string().trim().min(1, 'Choose the vehicle'),
  from: z.coerce.date({ message: 'Choose the From time' }),
  to: z.coerce.date({ message: 'Choose the To time' }),
  threshold: z.union([z.null(), z.coerce.number().min(1).max(1000)]).optional(),
})

router.get('/series', validate(seriesQuery, 'query'), asyncHandler(async (req, res) => {
  const { vehicleId, from, to, threshold } = req.validatedQuery
  if (to < from) throw badRequest('From must be before To', { from: 'After To' })
  if (to - from > REPORT_MAX_DAYS * 86400_000 + 3600_000) throw badRequest(`Up to ${REPORT_MAX_DAYS} days at a time`, { to: `Up to ${REPORT_MAX_DAYS} days` })
  const v = await findScopedOrThrow('vehicle', vehicleId, req.scope, {
    select: { id: true, plateNo: true, fleetNo: true, imei: true, bg: { select: { name: true } } },
  })
  const [entry] = await buildFuelReport([v], { from, to, threshold: threshold ?? undefined })
  const cal = entry.calibration ? { method: entry.calibration.method, port: entry.calibration.port, points: entry.calibration.points, tankCapacityL: entry.calibration.tankCapacityL } : null
  const ports = await latestPorts(v.id, cal)
  const latest = ports.find(p => entry.port && samePort(p.port, entry.port)) ?? ports[0] ?? null
  res.set('Cache-Control', 'no-store')
  res.json({ data: { ...entry, latest } })
}))

/**
 * GET /api/fuel/trips?vehicleId&windows=from-to,from-to — the fuel of trips (client, 2026-11-27):
 * for each window (unix seconds; the trips come from the Trip reports' own engine, run by the
 * page) the level at its start and end, the fills and drains inside it and the litres used
 * (lib/fuel.js buildTripFuel). A GET like the other reads, so a view-only user may use it.
 * `windows[i]` is null when the vehicle has no calibration or no reading reaches the window.
 */
const tripsQuery = z.object({
  vehicleId: z.string().trim().min(1, 'Choose the vehicle'),
  windows: z.string().trim().min(1).max(10_000),
  threshold: z.union([z.null(), z.coerce.number().min(1).max(1000)]).optional(),
})
const MAX_TRIP_WINDOWS = 300

router.get('/trips', validate(tripsQuery, 'query'), asyncHandler(async (req, res) => {
  const { vehicleId, windows: raw, threshold } = req.validatedQuery
  const windows = raw.split(',').map(w => {
    const [a, b] = w.split('-').map(Number)
    return { from: a, to: b }
  })
  if (windows.length > MAX_TRIP_WINDOWS) throw badRequest(`Up to ${MAX_TRIP_WINDOWS} trips at a time`, { windows: `Up to ${MAX_TRIP_WINDOWS}` })
  if (windows.some(w => !Number.isFinite(w.from) || !Number.isFinite(w.to) || w.to < w.from)) throw badRequest('Each trip window is "from-to" in unix seconds', { windows: 'from-to' })
  const spanMs = (Math.max(...windows.map(w => w.to)) - Math.min(...windows.map(w => w.from))) * 1000
  if (spanMs > REPORT_MAX_DAYS * 86400_000 + 3600_000) throw badRequest(`Up to ${REPORT_MAX_DAYS} days at a time`, { windows: `Up to ${REPORT_MAX_DAYS} days` })
  const v = await findScopedOrThrow('vehicle', vehicleId, req.scope, {
    select: { id: true, plateNo: true, fleetNo: true, imei: true, bg: { select: { name: true } } },
  })
  res.set('Cache-Control', 'no-store')
  res.json({ data: await buildTripFuel(v, windows, { threshold: threshold ?? undefined }) })
}))

router.get('/vehicles/:id', asyncHandler(async (req, res) => {
  const v = await findScopedOrThrow('vehicle', req.params.id, req.scope, {
    select: { id: true, plateNo: true, fleetNo: true, imei: true, dataSource: true, bgId: true },
  })
  const [history, setting, changes, backfills] = await Promise.all([
    prisma.fuelCalibration.findMany({ where: { vehicleId: v.id }, orderBy: { createdAt: 'desc' }, take: 50 }),
    prisma.vehicleFuelSetting.findUnique({ where: { vehicleId: v.id } }),
    prisma.vehicleFuelSettingChange.findMany({ where: { vehicleId: v.id }, orderBy: { at: 'desc' }, take: 20 }),
    prisma.fuelBackfill.findMany({ where: { vehicleId: v.id }, orderBy: { at: 'desc' }, take: 5 }),
  ])
  const cal = history.find(c => c.active) ?? null
  const ports = await latestPorts(v.id, cal)
  const latest = ports.find(p => cal && samePort(p.port, calibrationPort(cal))) ?? ports[0] ?? null
  const faults = await currentFaults([{ vehicleId: v.id, cal, latest }])
  res.json({
    data: {
      vehicle: { id: v.id, label: vehicleLabel(v), dataSource: v.dataSource },
      calibration: calibrationView(cal),
      history: history.filter(c => !c.active).map(calibrationView),
      ports,
      fault: faults.get(v.id) ?? null,
      limits: limitsView(setting, cal),
      limitsHistory: changes.map(c => ({ at: c.at, byName: c.byName, before: c.before, after: c.after })),
      backfills: backfills.map(b => ({ at: b.at, trigger: b.trigger, source: b.source, added: b.added, error: b.error, byName: b.byName })),
    },
  })
}))

/**
 * POST /api/fuel/vehicles/:id/backfill — "Import the last 2 days": the vehicle's fuel readings
 * of the last 48 hours (our telemetry copy, else one Flespi call), never overwriting what is
 * there. Answers how many rows were added; a failure is reported in `error`, not as a 5xx.
 */
router.post('/vehicles/:id/backfill', asyncHandler(async (req, res) => {
  assertCanWrite(req.scope, 'vehicle')
  const v = await findScopedOrThrow('ownedVehicle', req.params.id, req.scope, { select: { id: true } })
  const [r] = await backfillFuel([v.id], { trigger: 'manual', by: actorOf(req) })
  res.json({ data: r ?? { vehicleId: v.id, added: 0, error: 'Not found' } })
}))

/**
 * PUT /api/fuel/limits — some vehicles' own fuel limits (2026-11-30). A field left out is not
 * changed; null clears it (fill / drain empty = the default 15 L, expected empty = no check, tolerance
 * empty = 20 %); noFuelSensor true / false (needs an expected value, 2026-12-24). The same rights as a calibration: the Fuel screen at Edit (app.js) and the
 * vehicle as the caller's own. Each real change is kept with who and when.
 */
// z.null() first: a blank must stay null, not be coerced to 0.
const limit = ([lo, hi], unit) => z.union([z.null(), z.coerce.number().min(lo, `${lo} – ${hi} ${unit}`).max(hi, `${lo} – ${hi} ${unit}`)]).optional()
const limitsSchema = z.object({
  vehicleIds: z.array(z.string().trim().min(1)).min(1, 'Choose at least one vehicle').max(200),
  fillThresholdL: limit(LIMIT_RANGES.fillThresholdL, 'L'),
  drainThresholdL: limit(LIMIT_RANGES.drainThresholdL, 'L'),
  expectedLPer100Km: limit(LIMIT_RANGES.expectedLPer100Km, 'L/100 km'),
  tolerancePct: limit(LIMIT_RANGES.tolerancePct, '%'),
  // "No fuel sensor on this vehicle" (client, 2026-12-24): lib/fuel.js saveFuelLimits refuses it without an expected value.
  noFuelSensor: z.boolean({ message: 'Must be on or off' }).optional(),
})

router.put('/limits', validate(limitsSchema), asyncHandler(async (req, res) => {
  assertCanWrite(req.scope, 'vehicle')
  const ids = [...new Set(req.body.vehicleIds)]
  for (const id of ids) await findScopedOrThrow('ownedVehicle', id, req.scope, { select: { id: true } })
  const values = {}
  for (const f of [...Object.keys(LIMIT_RANGES), ...LIMIT_FLAGS]) if (req.body[f] !== undefined) values[f] = req.body[f]
  const rows = await saveFuelLimits(ids, values, actorOf(req))
  const cals = await activeCalibrations(ids)
  res.json({ data: rows.map(r => ({ vehicleId: r.vehicleId, limits: limitsView(r, cals.get(r.vehicleId) ?? null) })) })
}))

router.post('/calibrations', validate(applySchema), asyncHandler(async (req, res) => {
  assertCanWrite(req.scope, 'vehicle')
  const ids = [...new Set(req.body.vehicleIds)]
  // Every vehicle first, so one out of reach applies nothing.
  const vehicles = []
  for (const id of ids) vehicles.push(await findScopedOrThrow('ownedVehicle', id, req.scope, { select: { id: true } }))
  const cal = checkCalibrationInput(req.body)
  const by = actorOf(req)
  // Vehicles with no fuel configuration in use before this one get their last 2 days imported.
  const before = await activeCalibrations(vehicles.map(v => v.id))
  const applied = []
  for (const v of vehicles) {
    const row = await applyCalibration(v.id, cal, { by, fileName: req.body.fileName ?? null, note: req.body.note ?? null })
    applied.push(calibrationView(row))
  }
  // The vehicle's BG gets the default fuel alerts it has none of yet: "Faulty fuel reading"
  // (2026-12-02), drain / theft, fill and low fuel (inactive) (2026-12-07). Never throws.
  await ensureFuelDefaultRules()
  let backfill = []
  const first = FLESPI_FUEL_METHODS.includes(cal.method) ? vehicles.filter(v => !before.has(v.id)).map(v => v.id) : []
  if (first.length) {
    // Never fails the save: whatever went wrong is reported next to it.
    try { backfill = await backfillFuel(first, { trigger: 'auto', by }) } catch (err) { backfill = first.map(vehicleId => ({ vehicleId, added: 0, error: err?.message || 'Import failed' })) }
  }
  res.status(201).json({ data: { applied, warnings: cal.warnings, backfill } })
}))

router.delete('/calibrations/:id', asyncHandler(async (req, res) => {
  assertCanWrite(req.scope, 'vehicle')
  const cal = await prisma.fuelCalibration.findUnique({ where: { id: req.params.id } })
  if (!cal) throw notFound('Calibration')
  await findScopedOrThrow('ownedVehicle', cal.vehicleId, req.scope, { select: { id: true } })
  if (!cal.active) throw badRequest('This calibration is not in use')
  const row = await prisma.fuelCalibration.update({
    where: { id: cal.id },
    data: { active: false, replacedAt: new Date(), replacedByName: actorOf(req).name },
  })
  res.json({ data: calibrationView(row) })
}))

export default router
