/**
 * Support tickets (client, 2026-12-24: "Ticketing system"). The rules, who is
 * told and the JSON for each audience are in lib/tickets.js.
 *
 *   POST  /api/tickets               raise one (any signed-in account)
 *   GET   /api/tickets               the list: ?status &type &mine=true &assigned=me|none|<id>
 *                                    &q (number or title) &page &pageSize; newest activity first
 *   GET   /api/tickets/staff         who a ticket can be assigned to (staff only)
 *   GET   /api/tickets/:id           one ticket, its comments and its update log
 *   POST  /api/tickets/:id/comments  add a comment (staff may mark it internal)
 *   PATCH /api/tickets/:id           staff: status, assignee, impact.
 *                                    The person who raised it: close or reopen, nothing else.
 *
 * An account sees only the tickets it raised; support staff (a Super Admin, or
 * an account given the Support tickets screen) see all. Someone else's ticket
 * answers 404, the same as one that does not exist.
 */

import { Router } from 'express'
import { z } from 'zod'
import prisma from '../prisma.js'
import { asyncHandler, badRequest, forbidden, HttpError, notFound } from '../lib/http.js'
import { booleanField, optionalId, optionalText, requiredText } from '../lib/fields.js'
import { scopedWhere } from '../lib/scope.js'
import { isSupportStaff } from '../lib/permissions.js'
import { validate } from '../middleware/validate.js'
import {
  commentJson, CREATE_LIMIT_PER_HOUR, displayName, eventJson, MAX_AREA, MAX_TEXT, MAX_TITLE, notifyTicket,
  parseTicketNumber, staffUsers, TICKET_IMPACTS, TICKET_INCLUDE, TICKET_STATUSES, TICKET_TYPES, ticketJson, visibleTo,
} from '../lib/tickets.js'

const router = Router()

const staffOf = req => isSupportStaff(req.user, req.scope.role)
const viewerOf = req => ({ staff: staffOf(req), id: req.user.id })
const BY_ACTIVITY = [{ lastActivityAt: 'desc' }, { id: 'desc' }]

const createBody = z.object({
  type: z.enum(TICKET_TYPES, { error: 'Choose what kind of ticket this is' }),
  impact: z.enum(TICKET_IMPACTS, { error: 'Choose the impact' }).default('LOW'),
  title: requiredText('Title', MAX_TITLE),
  description: requiredText('Description', MAX_TEXT),
  vehicleId: optionalId(),
  area: optionalText(MAX_AREA),
})

const commentBody = z.object({
  body: requiredText('Comment', MAX_TEXT),
  internal: booleanField(false),
})

const patchBody = z
  .object({
    status: z.enum(TICKET_STATUSES, { error: 'Choose a status' }).optional(),
    impact: z.enum(TICKET_IMPACTS, { error: 'Choose the impact' }).optional(),
    // null = nobody.
    assignedToId: z.union([z.string().trim().min(1), z.null()]).optional(),
  })
  .refine(b => b.status !== undefined || b.impact !== undefined || b.assignedToId !== undefined, 'Nothing to change')

const listQuery = z.object({
  status: z.enum(TICKET_STATUSES).optional(),
  type: z.enum(TICKET_TYPES).optional(),
  mine: z.enum(['true', 'false']).optional(),
  assigned: z.string().trim().min(1).max(60).optional(),
  q: z.string().trim().max(MAX_TITLE).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
})

/** The ticket, if this caller may see it: their own, or any for staff. Else 404. */
async function visibleTicket(req, id, args = {}) {
  const row = await prisma.ticket.findFirst({
    where: { id, ...(staffOf(req) ? {} : { createdById: req.user.id }) },
    ...args,
  })
  if (!row) throw notFound('Ticket')
  return row
}

/** Tell the right people, never failing the request: the ticket is already saved. */
async function tell(req, ticketId, events, isNew = false) {
  try {
    const { mailDone } = await notifyTicket({ ticketId, actor: { ...req.user, role: req.scope.role }, events, isNew })
    mailDone.catch(() => {})
  } catch (err) {
    console.error(`[fleetmax] ticket notification failed: ${err.message}`)
  }
}

const event = (ticketId, user, kind, fromValue = null, toValue = null, internal = false) => ({
  ticketId, actorId: user.id, actorName: displayName(user), kind, fromValue, toValue, internal,
})

// ── create ──────────────────────────────────────────────────────────────────

router.post(
  '/',
  validate(createBody),
  asyncHandler(async (req, res) => {
    const b = req.body
    if (b.vehicleId) {
      const v = await prisma.vehicle.findFirst({ where: scopedWhere('vehicle', req.scope, { id: b.vehicleId }), select: { id: true } })
      if (!v) throw badRequest('Please check the highlighted fields', { vehicleId: 'Choose one of your vehicles' })
    }
    // A simple brake against a stuck form or a script: counted from the tickets themselves.
    const recent = await prisma.ticket.count({ where: { createdById: req.user.id, createdAt: { gte: new Date(Date.now() - 3_600_000) } } })
    if (recent >= CREATE_LIMIT_PER_HOUR) {
      throw new HttpError(429, `You have raised ${CREATE_LIMIT_PER_HOUR} tickets in the last hour. Please try again later, or add to a ticket you already have.`)
    }

    const { ticket, created } = await prisma.$transaction(async tx => {
      const t = await tx.ticket.create({
        data: {
          type: b.type, impact: b.impact, title: b.title, description: b.description,
          vehicleId: b.vehicleId, area: b.area,
          createdById: req.user.id, createdByName: displayName(req.user),
        },
        include: TICKET_INCLUDE,
      })
      const e = await tx.ticketEvent.create({ data: event(t.id, req.user, 'CREATED') })
      return { ticket: t, created: e }
    })
    await tell(req, ticket.id, [created], true)
    res.status(201).json({ data: ticketJson(ticket, viewerOf(req)) })
  })
)

// ── reads ───────────────────────────────────────────────────────────────────

router.get(
  '/',
  validate(listQuery, 'query'),
  asyncHandler(async (req, res) => {
    const { status, type, mine, assigned, q, page, pageSize } = req.validatedQuery
    const staff = staffOf(req)
    const number = q ? parseTicketNumber(q) : null
    const where = {
      AND: [
        staff ? {} : { createdById: req.user.id },
        status ? { status } : {},
        type ? { type } : {},
        mine === 'true' ? { createdById: req.user.id } : {},
        // Who it is assigned to is for staff to filter on; a customer is only told "Support team".
        staff && assigned ? { assignedToId: assigned === 'me' ? req.user.id : assigned === 'none' ? null : assigned } : {},
        q
          ? { OR: [{ title: { contains: q, mode: 'insensitive' } }, ...(number != null ? [{ number }] : [])] }
          : {},
      ],
    }
    const [rows, total] = await Promise.all([
      prisma.ticket.findMany({ where, include: TICKET_INCLUDE, orderBy: BY_ACTIVITY, skip: (page - 1) * pageSize, take: pageSize }),
      prisma.ticket.count({ where }),
    ])
    res.set('Cache-Control', 'no-store')
    const viewer = viewerOf(req)
    res.json({ data: rows.map(t => ticketJson(t, viewer)), total, page, pageSize, staff })
  })
)

// Before /:id, so "staff" is not read as a ticket id.
router.get(
  '/staff',
  asyncHandler(async (req, res) => {
    if (!staffOf(req)) throw forbidden('Only support staff can see this')
    const list = await staffUsers()
    res.json({ data: list.map(u => ({ id: u.id, name: displayName(u) })) })
  })
)

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const t = await visibleTicket(req, req.params.id, { include: TICKET_INCLUDE })
    const viewer = viewerOf(req)
    const [comments, events] = await Promise.all([
      prisma.ticketComment.findMany({ where: { ticketId: t.id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
      prisma.ticketEvent.findMany({ where: { ticketId: t.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
    ])
    res.set('Cache-Control', 'no-store')
    res.json({
      data: {
        ...ticketJson(t, viewer),
        comments: visibleTo(comments, viewer.staff).map(c => commentJson(c, t, viewer)),
        events: visibleTo(events, viewer.staff).map(e => eventJson(e, t, viewer)),
        viewer: { staff: viewer.staff, creator: t.createdById === req.user.id },
      },
    })
  })
)

// ── comment ─────────────────────────────────────────────────────────────────

router.post(
  '/:id/comments',
  validate(commentBody),
  asyncHandler(async (req, res) => {
    const staff = staffOf(req)
    if (req.body.internal && !staff) throw forbidden('Only support staff can add an internal note')
    const t = await visibleTicket(req, req.params.id)
    const mine = t.createdById === req.user.id
    const now = new Date()
    // The person who raised it writing again on a finished ticket means it is not finished.
    const reopens = mine && !req.body.internal && (t.status === 'RESOLVED' || t.status === 'CLOSED')

    const { comment, events } = await prisma.$transaction(async tx => {
      const c = await tx.ticketComment.create({
        data: { ticketId: t.id, authorId: req.user.id, authorName: displayName(req.user), body: req.body.body, internal: req.body.internal },
      })
      const out = [await tx.ticketEvent.create({ data: event(t.id, req.user, 'COMMENT', null, null, req.body.internal) })]
      if (reopens) out.push(await tx.ticketEvent.create({ data: event(t.id, req.user, 'STATUS', t.status, 'OPEN') }))
      await tx.ticket.update({
        where: { id: t.id },
        data: { lastActivityAt: now, ...(reopens ? { status: 'OPEN', resolvedAt: null, closedAt: null } : {}) },
      })
      return { comment: c, events: out }
    })
    await tell(req, t.id, events)
    res.status(201).json({ data: commentJson(comment, t, viewerOf(req)) })
  })
)

// ── change ──────────────────────────────────────────────────────────────────

/** The timestamps that go with a status. */
function stamps(to, now) {
  if (to === 'RESOLVED') return { resolvedAt: now, closedAt: null }
  if (to === 'CLOSED') return { closedAt: now }
  return { resolvedAt: null, closedAt: null }
}

router.patch(
  '/:id',
  validate(patchBody),
  asyncHandler(async (req, res) => {
    const staff = staffOf(req)
    const b = req.body
    const t = await visibleTicket(req, req.params.id)

    if (!staff) {
      // The person who raised it: close it, or open it again. Nothing else.
      if (b.impact !== undefined || b.assignedToId !== undefined) throw forbidden('Only support staff can change that')
      const closing = b.status === 'CLOSED' && t.status !== 'CLOSED'
      const reopening = b.status === 'OPEN' && (t.status === 'RESOLVED' || t.status === 'CLOSED')
      if (b.status !== undefined && b.status !== t.status && !closing && !reopening) {
        throw forbidden('You can close your ticket, or reopen it once it is resolved or closed')
      }
    }

    let assignee = null
    if (b.assignedToId) {
      assignee = (await staffUsers()).find(u => u.id === b.assignedToId)
      if (!assignee) throw badRequest('Please check the highlighted fields', { assignedToId: 'Choose a member of the support staff' })
    }

    const now = new Date()
    const data = {}
    const logs = []
    if (b.status !== undefined && b.status !== t.status) {
      Object.assign(data, { status: b.status }, stamps(b.status, now))
      logs.push(event(t.id, req.user, 'STATUS', t.status, b.status))
    }
    if (b.assignedToId !== undefined && (b.assignedToId ?? null) !== t.assignedToId) {
      const to = assignee ? displayName(assignee) : null
      Object.assign(data, { assignedToId: assignee?.id ?? null, assignedToName: to })
      logs.push(event(t.id, req.user, 'ASSIGNEE', t.assignedToName, to))
    }
    if (b.impact !== undefined && b.impact !== t.impact) {
      data.impact = b.impact
      logs.push(event(t.id, req.user, 'IMPACT', t.impact, b.impact))
    }

    let events = []
    if (logs.length) {
      events = await prisma.$transaction(async tx => {
        const out = []
        for (const l of logs) out.push(await tx.ticketEvent.create({ data: l }))
        await tx.ticket.update({ where: { id: t.id }, data: { ...data, lastActivityAt: now } })
        return out
      })
      await tell(req, t.id, events)
    }
    const fresh = await prisma.ticket.findUnique({ where: { id: t.id }, include: TICKET_INCLUDE })
    res.json({ data: ticketJson(fresh, viewerOf(req)) })
  })
)

export default router
