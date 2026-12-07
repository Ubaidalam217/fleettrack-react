/**
 * The fuel alerts on by default (2026-12-07): production had only the "Faulty fuel reading" rule
 * (lib/fuelFaultDefaults.js), so no fill, drain or low-fuel alert was ever raised although the
 * Fill & Drain report shows several a day. Every Business Group with a fuel calibration in use now
 * gets, once, one ordinary rule of each:
 *
 *   fuel_theft  "Fuel drain / theft"  High    active    litres: null = each vehicle's own drain
 *                                                       limit, else the default 15 L
 *                                                       (src/utils/fuelLimits.js); allowance 0 L/h
 *   fuel_fill   "Fuel fill"           Medium  active    litres: null = the vehicle's own fill
 *                                                       limit, else 15 L
 *   low_fuel    "Low fuel"            Medium  INACTIVE  15 % of the vehicle's tank; off until the
 *                                                       client turns it on (Settings › Fuel)
 *
 * All vehicles of the BG, in-app only (no email). They are normal rules from then on: they show
 * in Settings › Alerts and Settings › Fuel › Fuel alerts, can be edited, switched off, deleted, or
 * muted per vehicle, and run in lib/fuelAlerts.js (one event per episode; a new rule's first pass
 * reads back 2 h only, so turning one on does not raise the past).
 *
 * No duplicates, exactly like the fault rule: each (BG, type) is handled once and recorded in
 * AppSetting `fuelAlertDefaultRules` ({ bgs: { <bgId>: { <type>: { alertId, at, existing? } } } }).
 * A BG that already had a rule of that type gets none; a default rule that was deleted or edited
 * is never made again. Calls are queued in this process, so two at once cannot both create one.
 *
 * Run when the server starts (index.js) and after a calibration is saved (routes/fuel.js), through
 * ensureFuelDefaultRules (the fault rule first, then these).
 */

import prisma from '../prisma.js'
import { ensureFuelFaultRules } from './fuelFaultDefaults.js'

export const ALERT_DEFAULTS_KEY = 'fuelAlertDefaultRules'

/** The default rule of each type (the fault rule is lib/fuelFaultDefaults.js). */
export const FUEL_ALERT_DEFAULTS = Object.freeze([
  Object.freeze({ type: 'fuel_theft', name: 'Fuel drain / theft', severity: 'High', status: 'Active', params: { litres: null, allowanceLph: 0 } }),
  Object.freeze({ type: 'fuel_fill', name: 'Fuel fill', severity: 'Medium', status: 'Active', params: { litres: null } }),
  Object.freeze({ type: 'low_fuel', name: 'Low fuel', severity: 'Medium', status: 'Inactive', params: { litres: null, percent: 15 } }),
])

let queue = Promise.resolve()

/**
 * Create the default drain / fill / low-fuel rules of every BG that needs them.
 * @returns {Promise<object[]>} the rules created
 */
export function ensureFuelAlertRules() {
  const run = queue.then(doEnsure)
  queue = run.catch(() => {})
  return run
}

/** The fault rule, then the drain / fill / low-fuel rules. Never throws. */
export async function ensureFuelDefaultRules() {
  const out = []
  try { out.push(...await ensureFuelFaultRules()) } catch (err) { console.error(`[fleetmax] default fuel fault alert failed: ${err.message}`) }
  try { out.push(...await ensureFuelAlertRules()) } catch (err) { console.error(`[fleetmax] default fuel alerts failed: ${err.message}`) }
  return out
}

async function doEnsure() {
  const cals = await prisma.fuelCalibration.findMany({ where: { active: true }, select: { vehicle: { select: { bgId: true } } } })
  const bgIds = [...new Set(cals.map(c => c.vehicle?.bgId).filter(Boolean))]
  if (!bgIds.length) return []
  const row = await prisma.appSetting.findUnique({ where: { key: ALERT_DEFAULTS_KEY } })
  const done = Object.fromEntries(Object.entries(row?.value?.bgs ?? {}).map(([k, v]) => [k, { ...v }]))
  const todo = []
  for (const bgId of bgIds) for (const d of FUEL_ALERT_DEFAULTS) if (!done[bgId]?.[d.type]) todo.push({ bgId, d })
  if (!todo.length) return []
  const existing = await prisma.alert.findMany({
    where: { bgId: { in: [...new Set(todo.map(t => t.bgId))] }, type: { in: FUEL_ALERT_DEFAULTS.map(d => d.type) } },
    select: { id: true, bgId: true, type: true },
    orderBy: { createdAt: 'asc' },
  })
  const own = new Map()
  for (const a of existing) if (!own.has(`${a.bgId}|${a.type}`)) own.set(`${a.bgId}|${a.type}`, a.id)
  const at = new Date().toISOString()
  const created = []
  for (const { bgId, d } of todo) {
    done[bgId] = done[bgId] ?? {}
    const mine = own.get(`${bgId}|${d.type}`)
    if (mine) { done[bgId][d.type] = { alertId: mine, at, existing: true }; continue }
    const alert = await prisma.alert.create({
      data: {
        name: d.name, type: d.type, bgId, allVehicles: true, severity: d.severity, status: d.status,
        params: { ...d.params }, notify: { inApp: true, email: false },
      },
    })
    done[bgId][d.type] = { alertId: alert.id, at }
    created.push(alert)
  }
  await prisma.appSetting.upsert({
    where: { key: ALERT_DEFAULTS_KEY },
    create: { key: ALERT_DEFAULTS_KEY, value: { bgs: done } },
    update: { value: { bgs: done } },
  })
  if (created.length) console.log(`[fleetmax] ${created.length} default fuel alert rule(s) added`)
  return created
}
