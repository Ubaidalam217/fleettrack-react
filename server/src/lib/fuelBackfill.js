/**
 * Fuel backfill (lead / client, 2026-11-30: "tracker replaced / new fuel configuration: no fuel
 * must be lost"). When a Flespi vehicle gets its fuel configuration (Input 1 / 2, CAN percent,
 * CAN litres), its fuel readings of the last 48 hours are imported into FuelReading, so the
 * report and the graphs do not start empty. Also on demand ("Import the last 2 days").
 *
 * Where the history comes from:
 *   1. our own telemetry copy (lib/telemetry.js messagesResponse) when it is live and covers
 *      the whole window — no Flespi traffic at all;
 *   2. else ONE Flespi GET messages call for the device(s) of that request, through the same
 *      gate as the browser's reads (lib/trafficMonitor.js flespiGate: held back when the plan's
 *      per-minute limit is near or Flespi just answered 429), with a field list, a message cap
 *      per device and a timeout. Never one call per vehicle: a bulk calibration asks for its
 *      devices in one call (at most MAX_DEVICES_PER_CALL), and the same vehicle is not read
 *      from Flespi again within FLESPI_COOLDOWN_MS.
 * An Uffizio vehicle has no backfill: the Uffizio API gives no history.
 *
 * The same rules as the live store (lib/flespiFuel.js readingOf): volts are stored as mV,
 * CAN litres of 0 and CAN percent of 0 with no volume are no reading. Idempotent: rows that are
 * already there (vehicleId + port + ts) are never overwritten (skipDuplicates), so a second
 * import adds nothing. Each import is recorded in FuelBackfill with the newest reading it
 * added: the fuel alerts raise nothing for readings up to that time (lib/fuelAlerts.js), so
 * an import never raises alerts for the past.
 *
 * Errors are reported in the answer, never thrown at a calibration save.
 */

import prisma from '../prisma.js'
import * as flespi from './flespi.js'
import { messagesResponse } from './telemetry.js'
import { flespiGate } from './trafficMonitor.js'
import { readingLitres, canonicalPort } from './fuel.js'
import { readingOf } from './flespiFuel.js'
import { FLESPI_FUEL_SOURCES, FLESPI_FUEL_METHODS } from '../../../src/utils/fuelCalibration.js'

export const BACKFILL_HOURS = 48
/** Messages read per device at most (a busy tracker sends ~1,500 in two days). */
export const MAX_MESSAGES_PER_DEVICE = 20_000
/** Devices one Flespi call may ask for; the rest are left for the button. */
export const MAX_DEVICES_PER_CALL = 10
/** The same vehicle is not read from Flespi again within this time. */
export const FLESPI_COOLDOWN_MS = 60_000
const FLESPI_TIMEOUT_MS = 20_000
const MAX_FUTURE_MS = 10 * 60_000

export const BACKFILL_FIELDS = Object.freeze([
  'timestamp', 'engine.ignition.status', 'position.latitude', 'position.longitude', 'position.speed',
  ...new Set(Object.values(FLESPI_FUEL_SOURCES).map(s => s.field)),
])

const digits = s => String(s ?? '').replace(/\D/g, '')
const isNum = v => typeof v === 'number' && Number.isFinite(v)
const lastFlespiRead = new Map() // vehicleId -> ms

/** Test hook. */
export function __resetBackfill() { lastFlespiRead.clear() }

/**
 * FuelReading rows from Flespi-shaped messages for one calibration (pure).
 * @param {object[]} messages  { timestamp (s), 'ain.1', 'can.fuel.volume', ... }
 */
export function readingsFromMessages(vehicleId, cal, messages, nowMs = Date.now()) {
  const src = FLESPI_FUEL_SOURCES[cal?.method]
  if (!src) return []
  const out = new Map()
  for (const m of messages ?? []) {
    const ts = m?.timestamp
    if (!isNum(ts)) continue
    const inputs = {}
    for (const s of Object.values(FLESPI_FUEL_SOURCES)) if (isNum(m[s.field])) inputs[s.field] = { value: m[s.field], ts }
    const r = readingOf(cal.method, inputs)
    if (!r) continue
    const tsMs = Math.round(r.ts * 1000)
    if (tsMs > nowMs + MAX_FUTURE_MS) continue
    const port = canonicalPort(r.port)
    out.set(`${port}|${tsMs}`, {
      vehicleId, ts: new Date(tsMs), port, raw: r.raw,
      litres: readingLitres({ port: r.port, raw: r.raw }, cal).litres,
      ign: typeof m['engine.ignition.status'] === 'boolean' ? m['engine.ignition.status'] : null,
      lat: isNum(m['position.latitude']) ? m['position.latitude'] : null,
      lng: isNum(m['position.longitude']) ? m['position.longitude'] : null,
      speed: isNum(m['position.speed']) ? m['position.speed'] : null,
    })
  }
  return [...out.values()].sort((a, b) => a.ts - b.ts)
}

/** The Flespi device of a vehicle without asking Flespi: its link, else our device states by IMEI. */
async function deviceIdsOf(vehicles) {
  const out = new Map()
  const missing = []
  for (const v of vehicles) {
    if (v.flespiDeviceId != null) out.set(v.id, v.flespiDeviceId)
    else if (digits(v.imei)) missing.push(v)
  }
  if (missing.length) {
    const states = await prisma.deviceState.findMany({ where: { ident: { in: missing.map(v => digits(v.imei)) } }, select: { deviceId: true, ident: true } })
    const byIdent = new Map(states.map(s => [digits(s.ident), s.deviceId]))
    for (const v of missing) if (byIdent.has(digits(v.imei))) out.set(v.id, byIdent.get(digits(v.imei)))
  }
  return out
}

/**
 * The messages of some devices over [fromS, toS]: our copy first, else one Flespi call.
 * @returns {Promise<{ byDevice: Map<number, object[]>, source: 'local'|'flespi'|null, error: string|null }>}
 */
async function historyOf(deviceIds, fromS, toS, { allowFlespi = true } = {}) {
  const data = JSON.stringify({ from: fromS, to: toS, count: MAX_MESSAGES_PER_DEVICE, fields: BACKFILL_FIELDS.join(',') })
  const group = list => {
    const byDevice = new Map(deviceIds.map(id => [id, []]))
    for (const m of list ?? []) byDevice.get(m['device.id'])?.push(m)
    return byDevice
  }
  const local = await messagesResponse(deviceIds, data)
  if (local) return { byDevice: group(local.result), source: 'local', error: null }
  if (!allowFlespi) return { byDevice: new Map(), source: null, error: 'Read from the tracker platform less than a minute ago; try again shortly.' }
  if (!flespi.isConfigured()) return { byDevice: new Map(), source: null, error: 'Our own copy does not hold the last 2 days and the tracker platform is not configured on this server.' }
  const busy = flespiGate('/messages')
  if (busy) return { byDevice: new Map(), source: null, error: busy.message }
  try {
    const res = await flespi.forward(`/gw/devices/${deviceIds.join(',')}/messages?data=${encodeURIComponent(data)}`, { timeoutMs: FLESPI_TIMEOUT_MS })
    if (res.status !== 200) return { byDevice: new Map(), source: null, error: `The tracker platform answered ${res.status}${res.status === 429 ? ' (plan limit reached; try again in a minute)' : ''}.` }
    return { byDevice: group(JSON.parse(res.text).result), source: 'flespi', error: null }
  } catch (err) {
    return { byDevice: new Map(), source: null, error: err?.message || 'Could not read the tracker platform' }
  }
}

/**
 * Import the last 48 hours of fuel readings of some vehicles (already scope-checked).
 * @param {string[]} vehicleIds
 * @param {{ nowMs?: number, trigger?: 'auto'|'manual', by?: { id, name } }} [opts]
 * @returns {Promise<{ vehicleId, added, source, from, to, skipped?: string, error?: string }[]>}
 */
export async function backfillFuel(vehicleIds, { nowMs = Date.now(), trigger = 'manual', by = null } = {}) {
  const toS = Math.floor(nowMs / 1000)
  const fromS = toS - BACKFILL_HOURS * 3600
  const from = new Date(fromS * 1000), to = new Date(toS * 1000)
  const vehicles = await prisma.vehicle.findMany({
    where: { id: { in: vehicleIds } },
    select: { id: true, imei: true, flespiDeviceId: true, dataSource: true, fuelCalibrations: { where: { active: true }, take: 1 } },
  })
  const results = []
  const todo = []
  for (const v of vehicles) {
    const cal = v.fuelCalibrations[0] ?? null
    const base = { vehicleId: v.id, added: 0, source: null, from, to }
    if (v.dataSource === 'UFFIZIO') results.push({ ...base, skipped: 'uffizio', error: 'Fuel-feed vehicles cannot import past readings: the fuel feed API gives no history.' })
    else if (!cal || !FLESPI_FUEL_METHODS.includes(cal.method)) results.push({ ...base, skipped: 'no_config', error: 'Choose a fuel input (Input 1 / 2, CAN litres or CAN percent) first.' })
    else todo.push({ v, cal })
  }
  const devices = await deviceIdsOf(todo.map(t => t.v))
  const withDevice = []
  for (const t of todo) {
    if (devices.has(t.v.id)) withDevice.push(t)
    else results.push({ vehicleId: t.v.id, added: 0, source: null, from, to, skipped: 'no_device', error: 'No tracker device is linked to this vehicle yet.' })
  }
  const asked = withDevice.slice(0, MAX_DEVICES_PER_CALL)
  for (const t of withDevice.slice(MAX_DEVICES_PER_CALL)) {
    results.push({ vehicleId: t.v.id, added: 0, source: null, from, to, skipped: 'too_many', error: `Only ${MAX_DEVICES_PER_CALL} vehicles are imported at once; use “Import the last 2 days” on this one.` })
  }
  if (asked.length) {
    const cooling = asked.some(t => nowMs - (lastFlespiRead.get(t.v.id) ?? 0) < FLESPI_COOLDOWN_MS)
    const ids = [...new Set(asked.map(t => devices.get(t.v.id)))]
    const h = await historyOf(ids, fromS, toS, { allowFlespi: !cooling })
    if (h.source === 'flespi') for (const t of asked) lastFlespiRead.set(t.v.id, nowMs)
    for (const t of asked) {
      const base = { vehicleId: t.v.id, added: 0, source: h.source, from, to }
      if (h.error) { results.push({ ...base, error: h.error }); continue }
      results.push({ ...base, ...(await storeImported(t.v.id, t.cal, h.byDevice.get(devices.get(t.v.id)) ?? [], from, to, nowMs)) })
    }
  }
  // A record of each import: the newest reading it added is the floor of the fuel alerts.
  for (const r of results) {
    if (r.skipped === 'no_config') continue
    await prisma.fuelBackfill.create({
      data: {
        vehicleId: r.vehicleId, trigger, source: r.source, fromTs: from, toTs: to, added: r.added,
        newestTs: r.newestTs ?? null, error: r.error ? String(r.error).slice(0, 300) : null, byName: by?.name ?? null,
      },
    })
  }
  if (results.some(r => r.added > 0)) {
    try {
      // Loaded here: fuelAlerts imports the alert engine, which imports flespiFuel / this file's neighbours.
      const { runFuelAlertPass } = await import('./fuelAlerts.js')
      await runFuelAlertPass(nowMs)
    } catch (err) { console.error(`[fleetmax] fuel alert pass after a backfill failed: ${err.message}`) }
  }
  return results.map(({ newestTs, ...r }) => r) // eslint-disable-line no-unused-vars
}

/** Insert the rows that are not there yet; the newest one added. */
async function storeImported(vehicleId, cal, messages, from, to, nowMs) {
  const rows = readingsFromMessages(vehicleId, cal, messages, nowMs).filter(r => r.ts >= from && r.ts <= to)
  if (!rows.length) return { added: 0, newestTs: null }
  const have = await prisma.fuelReading.findMany({
    where: { vehicleId, ts: { gte: from, lte: to } },
    select: { port: true, ts: true },
  })
  const seen = new Set(have.map(r => `${r.port}|${r.ts.getTime()}`))
  const fresh = rows.filter(r => !seen.has(`${r.port}|${r.ts.getTime()}`))
  if (!fresh.length) return { added: 0, newestTs: null }
  const res = await prisma.fuelReading.createMany({ data: fresh, skipDuplicates: true })
  return { added: res.count, newestTs: res.count ? fresh[fresh.length - 1].ts : null }
}

/** The newest imported reading per vehicle (the fuel alerts raise nothing up to it). */
export async function backfillFloors(vehicleIds) {
  if (!vehicleIds?.length) return new Map()
  const rows = await prisma.fuelBackfill.groupBy({ by: ['vehicleId'], where: { vehicleId: { in: vehicleIds }, newestTs: { not: null } }, _max: { newestTs: true } })
  return new Map(rows.map(r => [r.vehicleId, r._max.newestTs.getTime()]))
}
