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
import { isSuperAdmin, ROLES, vehicleWhere, userWhere } from '../lib/scope.js'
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
 * What a Group Global Admin may see: the trackers of its own vehicles and the
 * calls of its own users. Without this the page listed every tracker of every
 * GGB (the hidden fuel GGB included) and every user's e-mail. A Super Admin
 * gets null — everything.
 */
async function visibleTo(scope) {
  if (isSuperAdmin(scope)) return null
  const [vehicles, users] = await Promise.all([
    prisma.vehicle.findMany({ where: vehicleWhere(scope), select: { imei: true } }),
    prisma.user.findMany({ where: userWhere(scope), select: { id: true } }),
  ])
  return { imeis: new Set(vehicles.map(v => v.imei).filter(Boolean)), userIds: new Set(users.map(u => u.id)) }
}

router.get('/devices', asyncHandler(async (req, res) => send(res, await devicesView(Date.now(), { only: await visibleTo(req.scope) }))))
router.get('/requests', asyncHandler(async (req, res) => send(res, await requestsView(Date.now(), { only: await visibleTo(req.scope) }))))
router.get('/settings', (_req, res) => send(res, { settings: getSettings(), defaults: DEFAULT_SETTINGS, spec: SETTINGS_SPEC }))
// The thresholds apply to every account's trackers, so only a Super Admin changes them.
router.put('/settings', (req, _res, next) => next(isSuperAdmin(req.scope) ? undefined : forbidden('Only a Super Admin can change the thresholds')), validate(settingsBody), asyncHandler(async (req, res) => {
  const settings = await saveSettings(req.body)
  send(res, { settings, defaults: DEFAULT_SETTINGS, spec: SETTINGS_SPEC })
}))

export default router
