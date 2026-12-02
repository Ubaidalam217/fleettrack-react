/**
 * The "Faulty fuel reading" alert is ON by default (client, 2026-12-02: a sensor that sends
 * values outside its calibration — AD 46623 G1 raw 30135, AD 26894 G1 raw 4095 — "should give
 * alert for wrong calibration"), without anyone creating a rule by hand.
 *
 * How: every Business Group with at least one vehicle with a fuel calibration in use gets ONE
 * ordinary fuel_fault rule (all its vehicles, severity High, in-app), the first time it is seen.
 * It is a normal rule from then on: it shows in Settings › Alerts, can be edited, set inactive,
 * or muted per vehicle (Vehicle.mutedAlerts), and runs in lib/fuelAlerts.js like any other
 * (one event per faulty episode, the bell, the phones, email when asked).
 *
 * No duplicates: a BG is handled once. The BGs already handled are kept in AppSetting
 * `fuelFaultDefaultRules` ({ bgs: { <bgId>: { alertId, at, existing } } }), so a BG that already
 * had a fuel_fault rule of its own gets none, and a default rule someone deleted is not made
 * again. Calls are queued in this process, so two at once cannot both create one.
 *
 * Run when the server starts (index.js) and after a calibration is saved (routes/fuel.js).
 */

import prisma from '../prisma.js'

export const DEFAULT_FAULT_RULE_NAME = 'Faulty fuel reading'
export const FAULT_DEFAULTS_KEY = 'fuelFaultDefaultRules'

let queue = Promise.resolve()

/**
 * Create the default fuel_fault rule of every BG that needs one.
 * @returns {Promise<object[]>} the rules created
 */
export function ensureFuelFaultRules() {
  const run = queue.then(doEnsure)
  queue = run.catch(() => {})
  return run
}

async function doEnsure() {
  const cals = await prisma.fuelCalibration.findMany({ where: { active: true }, select: { vehicle: { select: { bgId: true } } } })
  const bgIds = [...new Set(cals.map(c => c.vehicle?.bgId).filter(Boolean))]
  if (!bgIds.length) return []
  const row = await prisma.appSetting.findUnique({ where: { key: FAULT_DEFAULTS_KEY } })
  const done = { ...(row?.value?.bgs ?? {}) }
  const todo = bgIds.filter(id => !done[id])
  if (!todo.length) return []
  const existing = await prisma.alert.findMany({ where: { bgId: { in: todo }, type: 'fuel_fault' }, select: { id: true, bgId: true } })
  const own = new Map(existing.map(a => [a.bgId, a.id]))
  const at = new Date().toISOString()
  const created = []
  for (const bgId of todo) {
    if (own.has(bgId)) { done[bgId] = { alertId: own.get(bgId), at, existing: true }; continue }
    const alert = await prisma.alert.create({
      data: {
        name: DEFAULT_FAULT_RULE_NAME, type: 'fuel_fault', bgId, allVehicles: true, severity: 'High',
        params: {}, notify: { inApp: true, email: false },
      },
    })
    done[bgId] = { alertId: alert.id, at }
    created.push(alert)
  }
  await prisma.appSetting.upsert({
    where: { key: FAULT_DEFAULTS_KEY },
    create: { key: FAULT_DEFAULTS_KEY, value: { bgs: done } },
    update: { value: { bgs: done } },
  })
  if (created.length) console.log(`[fleetmax] default "${DEFAULT_FAULT_RULE_NAME}" alert added to ${created.length} business group(s)`)
  return created
}
