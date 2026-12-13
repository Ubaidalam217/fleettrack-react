/**
 * /api/data-monitor — Settings › Device Data Monitor (client, 2026-11-16).
 * Super Admin and Group Global Admin (GGB_ADMIN) only: it shows every tracker in the account and every user's
 * Flespi usage.
 *
 *   GET /api/data-monitor/devices    every tracker: last hour, last 24 h, status,
 *                                    likely cause and the recommended fix
 *   GET /api/data-monitor/requests   our Flespi usage: last 60 s vs the plan's
 *                                    limits, last hour by user / endpoint / device,
 *                                    last 24 h by hour
 *   GET /api/data-monitor/settings   the thresholds (defaults filled in)
 *   PUT /api/data-monitor/settings   change some of them
 *
 * Nothing here writes to Flespi or to a device (lib/dataMonitor.js).
 */

import { Router } from 'express'
import { z } from 'zod'
import { asyncHandler, forbidden } from '../lib/http.js'
import prisma from '../prisma.js'
import { isSuperAdmin, ROLES, scopedWhere, userWhere } from '../lib/scope.js'
import { validate } from '../middleware/validate.js'
import { SETTINGS_SPEC, DEFAULT_SETTINGS, getSettings, saveSettings } from '../lib/trafficMonitor.js'
import { devicesView, requestsView } from '../lib/dataMonitor.js'

const router = Router()

router.use((req, _res, next) => {
  // Super Admin and the GGB-level admin (client, 2026-12). Everyone below stays out.
  if (!isSuperAdmin(req.scope) && req.scope.role !== ROLES.GGB_ADMIN) return next(forbidden('Only a Super Admin or a Group Global Admin can open the Device Data Monitor'))
  next()
})

// Every setting optional; numbers within the spec's range, so a typo is a 400
// on that field rather than silently clamped.
const settingsBody = z.object(Object.fromEntries(Object.entries(SETTINGS_SPEC).map(([k, spec]) => [
  k,
  typeof spec.def === 'boolean'
    ? z.boolean().optional()
    : z.coerce.number().min(spec.min, `At least ${spec.min}`).max(spec.max, `At most ${spec.max}`).optional(),
]))).strict()
  .refine(v => (v.requestShedPct ?? getSettings().requestShedPct) >= (v.requestWarnPct ?? getSettings().requestWarnPct), {
    message: 'Must be at least the warning level', path: ['requestShedPct'],
  })

/** Never cached: the figures move every minute. */
const send = (res, data) => {
  res.set('Cache-Control', 'no-store')
  res.json({ data })
}

/**
 * A GGB admin sees the whole monitor, but only its own GGB's trackers and accounts by name:
 * another GGB's vehicles (the hidden fuel-vehicle GGB among them, which only a Super Admin may
 * see) and other companies' users must not show up here. The account-wide load figures stay.
 */
const digitsOf = v => String(v ?? '').replace(/\D/g, '')

async function devicesFor(scope) {
  const view = await devicesView()
  if (isSuperAdmin(scope)) return view
  const mine = new Set((await prisma.vehicle.findMany({ where: scopedWhere('vehicle', scope), select: { id: true } })).map(v => v.id))
  const devices = view.devices.filter(d => d.vehicle && mine.has(d.vehicle.id))
  const totals = devices.reduce((t, r) => {
    t.msgsLastHour += r.lastHour.msgs
    t.bytesLastHour += r.lastHour.bytes
    t.droppedLastHour += r.lastHour.exactDuplicates
    t.msgsDay += r.day.msgs
    t[r.status]++
    return t
  }, { msgsLastHour: 0, bytesLastHour: 0, droppedLastHour: 0, msgsDay: 0, overload: 0, high: 0, normal: 0 })
  return { ...view, devices, totals }
}

async function requestsFor(scope) {
  const view = await requestsView()
  if (isSuperAdmin(scope)) return view
  const users = new Set((await prisma.user.findMany({ where: userWhere(scope), select: { id: true } })).map(u => `user:${u.id}`))
  const other = r => (r.kind === 'user' && !users.has(r.key) ? { ...r, label: 'Another account', name: null, role: null } : r)
  // Device rows: only this GGB's trackers by name; the fleet-wide keys stay.
  const ids = view.byDevice.map(r => r.key).filter(k => /^\d+$/.test(k)).map(Number)
  const states = ids.length ? await prisma.deviceState.findMany({ where: { deviceId: { in: ids } }, select: { deviceId: true, ident: true } }) : []
  const imeiOf = new Map(states.map(st => [String(st.deviceId), digitsOf(st.ident)]))
  const imeis = [...imeiOf.values()].filter(Boolean)
  const mine = new Set(imeis.length
    ? (await prisma.vehicle.findMany({ where: scopedWhere('vehicle', scope, { imei: { in: imeis } }), select: { imei: true } })).map(v => v.imei)
    : [])
  const byDevice = view.byDevice.filter(r => !/^\d+$/.test(r.key) || mine.has(imeiOf.get(r.key)))
  return { ...view, bySource: view.bySource.map(other), byDevice, day: { ...view.day, bySource: view.day.bySource.map(other) } }
}

router.get('/devices', asyncHandler(async (req, res) => send(res, await devicesFor(req.scope))))
router.get('/requests', asyncHandler(async (req, res) => send(res, await requestsFor(req.scope))))
router.get('/settings', (_req, res) => send(res, { settings: getSettings(), defaults: DEFAULT_SETTINGS, spec: SETTINGS_SPEC }))
// The thresholds apply to every account's trackers, so only a Super Admin changes them.
router.put('/settings', (req, _res, next) => next(isSuperAdmin(req.scope) ? undefined : forbidden('Only a Super Admin can change the thresholds')), validate(settingsBody), asyncHandler(async (req, res) => {
  const settings = await saveSettings(req.body)
  send(res, { settings, defaults: DEFAULT_SETTINGS, spec: SETTINGS_SPEC })
}))

export default router
