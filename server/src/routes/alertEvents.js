/**
 * /api/alert-events — what the alert engine raised (lib/alertEngine.js).
 *
 *   GET  /api/alert-events?limit=50&before=<ISO>&unread=true
 *        newest first, scoped to the caller's BGs (and a sub-user's vehicles);
 *        `unreadCount` rides along so the bell needs no second request.
 *        &from=<ISO>&to=<ISO>&deviceIds=1,2,3 narrow it to a range and to some
 *        trackers — the Event Occurrence Report's query (up to 2000 rows);
 *        &vehicleIds=a,b adds vehicles without a tracker id (Uffizio).
 *   POST /api/alert-events/read   { ids?: string[] }   — omit ids to mark all read
 *
 * "Read" is shared by the BG rather than per user, the way a control room works:
 * once someone has looked at an alert it stops ringing for everyone.
 */

import { Router } from 'express'
import { z } from 'zod'
import prisma from '../prisma.js'
import { asyncHandler } from '../lib/http.js'
import { scopedWhere } from '../lib/scope.js'
import { validate } from '../middleware/validate.js'
import { vehicleLabel } from '../lib/vehicleLabel.js'
import { journeysLevel } from '../lib/permissions.js'
import { collapseTwins, seesSeveralBgs, twinExcess, withTwinIds } from '../lib/alertTwins.js'
import { cachedResponse } from '../lib/responseCache.js'

const router = Router()

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(2000).default(50),
  before: z.string().datetime().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  deviceIds: z.string().trim().regex(/^\d+(,\d+)*$/).max(4000).optional(),
  // Vehicles without a Flespi device (the Uffizio ones, 2026-11-26): their
  // events carry the vehicle only. With deviceIds too, either matches.
  vehicleIds: z.string().trim().regex(/^[A-Za-z0-9_-]+(,[A-Za-z0-9_-]+)*$/).max(8000).optional(),
  unread: z.enum(['true', 'false']).optional(),
  type: z.string().trim().min(1).optional(),
})

const readBody = z.object({
  ids: z.array(z.string().trim().min(1)).max(500).optional(),
})

/** Journey alerts (type journey_*) only for accounts that may open Journeys. */
function journeyFilter(req, where) {
  if (journeysLevel(req.user, req.scope.role) !== 'none') return where
  return { AND: [where, { NOT: { type: { startsWith: 'journey_' } } }] }
}

/**
 * A support-ticket notice (type ticket_*, lib/tickets.js) is for one person: it
 * is in that account's bell and nobody else's, whatever BG or role either has.
 * Every other event follows its BG as before.
 */
function ticketFilter(req, where) {
  const ticket = { type: { startsWith: 'ticket_' } }
  return { OR: [{ AND: [where, { NOT: ticket }] }, { AND: [ticket, { userId: req.user.id }] }] }
}

/** What this account's bell may show: its BG's alerts, and its own ticket notices. */
const visibleEvents = req => ticketFilter(req, journeyFilter(req, scopedWhere('alertEvent', req.scope)))

const INCLUDE = {
  // bgId: the owner BG, which of two twin events is kept (lib/alertTwins.js).
  // flespiDeviceId: the tracker a fuel alert (vehicle only) is reported under.
  vehicle: { select: { id: true, bgId: true, plateNo: true, fleetNo: true, imei: true, flespiDeviceId: true } },
  driver: { select: { id: true, name: true } },
  bg: { select: { id: true, name: true } },
}

router.get(
  '/',
  validate(listQuery, 'query'),
  asyncHandler(async (req, res) => {
    const { limit, before, unread, type, from, to, deviceIds, vehicleIds } = req.validatedQuery
    const wantedDevices = deviceIds ? deviceIds.split(',').map(Number) : []
    // The fuel alerts (lib/fuelAlerts.js, fuelAbnormal.js) carry the vehicle,
    // not the tracker: those of a vehicle on one of these trackers count too,
    // and are handed back under its tracker id so the reports place them.
    const byDevice = deviceIds
      ? { OR: [{ deviceId: { in: wantedDevices } }, { deviceId: null, vehicle: { flespiDeviceId: { in: wantedDevices } } }] }
      : null
    const byVehicle = vehicleIds ? { vehicleId: { in: vehicleIds.split(',') } } : null
    const scope = visibleEvents(req)
    const where = {
      AND: [
        scope,
        before ? { occurredAt: { lt: new Date(before) } } : {},
        unread === 'true' ? { readAt: null } : {},
        type ? { type } : {},
        from ? { occurredAt: { gte: new Date(from) } } : {},
        to ? { occurredAt: { lte: new Date(to) } } : {},
        byDevice && byVehicle ? { OR: [byDevice, byVehicle] } : byDevice ?? byVehicle ?? {},
      ],
    }
    // An account that sees several BGs gets one row per happening: a vehicle
    // shared into a second BG raises the same alert in both (lib/alertTwins.js).
    // Twice the rows are read so a page is still `limit` long after that.
    const several = seesSeveralBgs(req.scope)
    const unreadWhere = { AND: [scope, { readAt: null }] }
    const [found, unreadTotal, excess] = await Promise.all([
      prisma.alertEvent.findMany({ where, orderBy: [{ occurredAt: 'desc' }, { id: 'asc' }], take: several ? limit * 2 : limit, include: INCLUDE }),
      prisma.alertEvent.count({ where: unreadWhere }),
      several ? twinExcess(unreadWhere) : 0,
    ])
    const rows = several ? collapseTwins(found).slice(0, limit) : found
    const unreadCount = Math.max(0, unreadTotal - excess)
    res.set('Cache-Control', 'no-store')
    // The vehicle's name now, not as it was when the alert fired: the message
    // keeps that (it is what the e-mail and push said); this is for the
    // vehicle column and badge, so a rename shows at once.
    const trackerOf = r => (r.deviceId == null && wantedDevices.includes(r.vehicle?.flespiDeviceId) ? { deviceId: r.vehicle.flespiDeviceId } : {})
    res.json({ data: rows.map(r => ({ ...r, ...trackerOf(r), vehicleLabel: r.vehicle ? vehicleLabel(r.vehicle) : null })), unreadCount })
  })
)

/**
 * GET /api/alert-events/counts?types=overspeed,idle&from=<ISO>&split=<ISO>
 *   → { data: { from, split, groups: [{ deviceId, type, before, after }] }, cachedAt }
 *
 * What the Dashboard's safety score and violation counts read, in ONE call: how
 * many events of each of `types` each tracker raised since `from`, split at
 * `split` (`before` = from <= occurredAt < split, `after` = occurredAt >= split;
 * no split puts everything in `after`). It used to ask the list above once per
 * type with a 2000-row cap each; this counts in the database, so nothing is cut.
 *
 * The same visibility as the list (BG scope, sub-user vehicles, journey and
 * ticket notices: visibleEvents) and, for an account that sees several BGs, the
 * same twin collapse, so the numbers are the list's numbers. Events with no
 * tracker id come back under deviceId null. Kept 60 s per account.
 */
const countsQuery = z.object({
  types: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_]*(,[A-Za-z][A-Za-z0-9_]*)*$/).max(400),
  from: z.string().datetime(),
  split: z.string().datetime().optional(),
})
const COUNTS_TTL_MS = 60_000

async function countEvents(req, types, from, split) {
  const where = { AND: [visibleEvents(req), { type: { in: types } }, { occurredAt: { gte: from } }] }
  const groups = new Map()
  const add = (deviceId, type, period, n) => {
    const key = `${deviceId ?? ''}|${type}`
    if (!groups.has(key)) groups.set(key, { deviceId: deviceId ?? null, type, before: 0, after: 0 })
    groups.get(key)[period] += n
  }
  if (seesSeveralBgs(req.scope)) {
    const rows = await prisma.alertEvent.findMany({
      where,
      select: { id: true, bgId: true, vehicleId: true, type: true, deviceId: true, occurredAt: true, readAt: true, vehicle: { select: { bgId: true } } },
    })
    for (const e of collapseTwins(rows)) add(e.deviceId, e.type, split && e.occurredAt < split ? 'before' : 'after', 1)
  } else {
    const count = extra => prisma.alertEvent.groupBy({ by: ['deviceId', 'type'], where: { AND: [where, extra] }, _count: { _all: true } })
    const [before, after] = await Promise.all([
      split ? count({ occurredAt: { lt: split } }) : [],
      count(split ? { occurredAt: { gte: split } } : {}),
    ])
    for (const g of before) add(g.deviceId, g.type, 'before', g._count._all)
    for (const g of after) add(g.deviceId, g.type, 'after', g._count._all)
  }
  return [...groups.values()].sort((a, b) => (a.deviceId ?? 0) - (b.deviceId ?? 0) || a.type.localeCompare(b.type))
}

router.get(
  '/counts',
  validate(countsQuery, 'query'),
  asyncHandler(async (req, res) => {
    const { types, from, split } = req.validatedQuery
    const typeList = [...new Set(types.split(','))].sort().slice(0, 30)
    const { value, cachedAt } = await cachedResponse(
      'alert-counts', req.scope, `${typeList.join(',')}|${from}|${split ?? ''}`, { ttlMs: COUNTS_TTL_MS },
      () => countEvents(req, typeList, new Date(from), split ? new Date(split) : null),
    )
    res.set('Cache-Control', 'no-store')
    res.json({ data: { from, split: split ?? null, groups: value }, cachedAt: new Date(cachedAt).toISOString() })
  })
)

router.post(
  '/read',
  validate(readBody),
  asyncHandler(async (req, res) => {
    const scope = visibleEvents(req)
    // The same happening raised in another BG the caller also sees is read with it.
    const ids = req.body.ids && seesSeveralBgs(req.scope) ? await withTwinIds(scope, req.body.ids) : req.body.ids
    const { count } = await prisma.alertEvent.updateMany({
      where: { AND: [scope, { readAt: null }, ids ? { id: { in: ids } } : {}] },
      data: { readAt: new Date() },
    })
    res.json({ data: { updated: count } })
  })
)

export default router
