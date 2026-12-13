/**
 * One happening, raised once per Business Group that watches the vehicle.
 *
 * A vehicle shared into a second BG (VehicleShare) is covered by both BGs' rules
 * (lib/sharePolicy.js SHARED_BG_RULES_APPLY), and each rule raises its own event
 * in its own BG — so each BG's bell shows the drain once. An account that sees
 * BOTH BGs (a Super Admin, a GGB or Group admin) would see the same drain, over
 * speed or fault twice: in the bell, the Notifications page, the phone and every
 * report counting alerts. Here those "twins" read as one.
 *
 * Twins: the same vehicle, the same alert type and the same start (occurredAt),
 * raised in DIFFERENT BGs. Two rules of one BG (say over 80 and over 120 km/h)
 * that fire together are two alerts, and both stay.
 *
 * The one kept is the owner BG's (the vehicle's own bgId), else the first; it
 * reads unread while any twin is unread, and marking it read marks its twins
 * read too (only those the caller can see).
 */

import prisma from '../prisma.js'
import { ROLES } from './scope.js'

/** Only these roles see more than one BG; a BG user's or sub-user's list has no twins. */
export const seesSeveralBgs = scope => [ROLES.SUPER_ADMIN, ROLES.GGB_ADMIN, ROLES.GROUP_ADMIN].includes(scope?.role)

export const twinKey = e => (e.vehicleId ? `${e.vehicleId}|${e.type}|${new Date(e.occurredAt).getTime()}` : null)

/**
 * Rows (in any order) with their twins collapsed, order kept. Each row needs id,
 * bgId, vehicleId, type, occurredAt, readAt and, to prefer the owner's,
 * vehicle.bgId.
 */
export function collapseTwins(rows) {
  const groups = new Map()
  for (const r of rows) {
    const k = twinKey(r)
    if (k === null) continue
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(r)
  }
  const drop = new Set()
  const unreadKept = new Set()
  for (const list of groups.values()) {
    const bgs = new Set(list.map(r => r.bgId))
    if (bgs.size < 2) continue
    const owner = list.find(r => r.vehicle?.bgId && r.bgId === r.vehicle.bgId)?.bgId
    const keepBg = owner ?? list[0].bgId
    const anyUnread = list.some(r => !r.readAt)
    for (const r of list) {
      if (r.bgId !== keepBg) drop.add(r)
      else if (anyUnread && r.readAt) unreadKept.add(r)
    }
  }
  if (!drop.size && !unreadKept.size) return rows
  return rows.filter(r => !drop.has(r)).map(r => (unreadKept.has(r) ? { ...r, readAt: null } : r))
}

const TWIN_SELECT = { id: true, bgId: true, vehicleId: true, type: true, occurredAt: true, readAt: true, vehicle: { select: { bgId: true } } }
const CHUNK = 500

/** The rows of `where` that have a same-key row: the only ones that can be twins. */
async function candidates(where) {
  const groups = await prisma.alertEvent.groupBy({
    by: ['vehicleId', 'type', 'occurredAt'],
    where: { AND: [where, { vehicleId: { not: null } }] },
    having: { id: { _count: { gt: 1 } } },
  })
  const rows = []
  for (let i = 0; i < groups.length; i += CHUNK) {
    const keys = groups.slice(i, i + CHUNK).map(g => ({ vehicleId: g.vehicleId, type: g.type, occurredAt: g.occurredAt }))
    rows.push(...await prisma.alertEvent.findMany({ where: { AND: [where, { OR: keys }] }, select: TWIN_SELECT }))
  }
  return rows
}

/** How many rows of `where` are twins of another row of `where` (what a count must take off). */
export async function twinExcess(where) {
  const rows = await candidates(where)
  return rows.length - collapseTwins(rows).length
}

/** The ids, and those of their twins inside `where`: what "mark read" applies to. */
export async function withTwinIds(where, ids) {
  const picked = await prisma.alertEvent.findMany({ where: { AND: [where, { id: { in: ids } }, { vehicleId: { not: null } }, { bgId: { not: null } }] }, select: { vehicleId: true, type: true, occurredAt: true, bgId: true } })
  if (!picked.length) return ids
  const twins = await prisma.alertEvent.findMany({
    // Another BG's event only: a second rule of the same BG is an alert of its own.
    where: { AND: [where, { OR: picked.map(p => ({ vehicleId: p.vehicleId, type: p.type, occurredAt: p.occurredAt, bgId: { not: p.bgId } })) }] },
    select: { id: true },
  })
  return [...new Set([...ids, ...twins.map(t => t.id)])]
}
