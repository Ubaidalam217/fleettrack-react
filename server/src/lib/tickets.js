/**
 * Support tickets (client, 2026-12-24: "Ticketing system", after a vendor's
 * partner portal, a helpdesk list and its "Ticket Update Notification" e-mail).
 *
 * The routes are in routes/tickets.js. Here: the words, who may see what, the
 * JSON each audience gets, and who is told when a ticket changes.
 *
 * ── Who sees what ───────────────────────────────────────────────────────────
 *
 * The person who raised a ticket sees it, its comments and its update log —
 * except the staff-only notes (comment.internal, and their log entries) — and
 * sees every staff member as "Support team". Support staff (permissions.js
 * isSupportStaff) see everything, with names. The same two views feed the e-mail,
 * so a customer's e-mail can never carry what the customer's screen would not.
 *
 * ── Who is told ─────────────────────────────────────────────────────────────
 *
 *   new ticket                   every staff account (and SUPPORT_NOTIFY_EMAIL)
 *   staff comment / status /     the person who raised it, and the assignee when
 *   assignee change              that is not the one acting
 *   the creator comments, or     the assignee; with no assignee, every staff
 *   closes / reopens             account
 *
 * Nobody is told about their own action, nor about an impact change on its own,
 * and the creator is never told about a staff-only note. In the app a notice is
 * an AlertEvent row for one account (type ticket_*, userId): it rings the same
 * bell as the alert engine's. E-mail only goes out when SMTP is set up
 * (lib/mailer.js), and a mail problem never fails the request.
 */

import prisma from '../prisma.js'
import env from '../env.js'
import { ROLES } from './scope.js'
import { isSupportStaff } from './permissions.js'
import { sendNotice, uaeTime } from './mailer.js'
import { vehicleLabel } from './vehicleLabel.js'

export const TICKET_TYPES = Object.freeze(['ISSUE', 'SERVICE_REQUEST', 'QUESTION'])
export const TICKET_IMPACTS = Object.freeze(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
export const TICKET_STATUSES = Object.freeze(['OPEN', 'IN_PROGRESS', 'WAITING_ON_CUSTOMER', 'RESOLVED', 'CLOSED'])

export const TYPE_LABEL = Object.freeze({ ISSUE: 'Issue report', SERVICE_REQUEST: 'Service request', QUESTION: 'Technical question' })
export const IMPACT_LABEL = Object.freeze({ LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', CRITICAL: 'Critical' })
export const STATUS_LABEL = Object.freeze({
  OPEN: 'Open', IN_PROGRESS: 'In progress', WAITING_ON_CUSTOMER: 'Waiting on customer', RESOLVED: 'Resolved', CLOSED: 'Closed',
})

/** What a person who is not staff calls any staff member. */
export const SUPPORT_NAME = 'Support team'

export const MAX_TITLE = 100
export const MAX_TEXT = 5000
export const MAX_AREA = 80
/** Tickets one account may raise per hour; the 21st is refused. */
export const CREATE_LIMIT_PER_HOUR = 20

/** The bell's alert types for a ticket notice. */
export const NOTICE_TYPES = Object.freeze({ NEW: 'ticket_new', UPDATE: 'ticket_update' })
const IMPACT_SEVERITY = Object.freeze({ LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', CRITICAL: 'Critical' })

// ── Numbers ──────────────────────────────────────────────────────────────────

/** 12 → "TKT-0012". */
export const ticketNumber = n => `TKT-${String(n).padStart(4, '0')}`

/** "TKT-0012", "tkt12" or "12" → 12; anything else → null. */
export function parseTicketNumber(q) {
  const m = /^(?:tkt[-\s]?)?0*(\d{1,9})$/i.exec(String(q ?? '').trim())
  return m ? Number(m[1]) : null
}

// ── Names ────────────────────────────────────────────────────────────────────

const clean = s => (s == null ? '' : String(s).trim())

/** The name an account is known by in a ticket. */
export const displayName = user => clean(user?.shortName) || clean(user?.email) || 'Unknown'

/** A name as one audience may see it: staff see every name, a customer sees only their own. */
function shownName(staff, ticket, id, name) {
  if (staff || (id && id === ticket.createdById)) return name
  return SUPPORT_NAME
}

// ── Who is support staff ─────────────────────────────────────────────────────

const STAFF_SELECT = { id: true, email: true, shortName: true, role: true, screenAccess: true }

/** Every active account that is support staff: Super Admins, and those given the screen at Edit or Full. */
export function staffUsers(db = prisma) {
  return db.user.findMany({
    where: {
      status: 'Active',
      OR: [
        { role: ROLES.SUPER_ADMIN },
        ...['modify', 'addDelete', 'customize'].map(v => ({ screenAccess: { path: ['tickets'], equals: v } })),
      ],
    },
    select: STAFF_SELECT,
    orderBy: { createdAt: 'asc' },
  })
}

// ── JSON for the app and the e-mail ──────────────────────────────────────────

export const TICKET_INCLUDE = { vehicle: { select: { id: true, plateNo: true, fleetNo: true, imei: true } } }

/** One ticket as `viewer` ({ staff, id }) may see it. */
export function ticketJson(t, viewer) {
  const staff = viewer.staff === true
  const assigned = t.assignedToId || t.assignedToName
  return {
    id: t.id,
    number: ticketNumber(t.number),
    type: t.type,
    impact: t.impact,
    status: t.status,
    title: t.title,
    description: t.description,
    area: t.area,
    vehicle: t.vehicle ? { id: t.vehicle.id, label: vehicleLabel(t.vehicle) } : null,
    mine: !!viewer.id && t.createdById === viewer.id,
    createdByName: t.createdByName,
    // Who works on it: a customer is only told that somebody does.
    assignedToId: staff ? t.assignedToId : null,
    assignedToName: assigned ? (staff ? t.assignedToName : SUPPORT_NAME) : null,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    lastActivityAt: t.lastActivityAt,
    resolvedAt: t.resolvedAt,
    closedAt: t.closedAt,
  }
}

export function commentJson(c, ticket, viewer) {
  return {
    id: c.id,
    authorName: shownName(viewer.staff === true, ticket, c.authorId, c.authorName),
    body: c.body,
    internal: c.internal,
    mine: !!viewer.id && c.authorId === viewer.id,
    createdAt: c.createdAt,
  }
}

/** "Open" for OPEN, "High" for HIGH; a name stays as it is. */
function plain(kind, v) {
  if (v == null) return null
  if (kind === 'STATUS') return STATUS_LABEL[v] ?? v
  if (kind === 'IMPACT') return IMPACT_LABEL[v] ?? v
  return v
}

/** One update-log entry, with the sentence that describes it. */
export function eventJson(e, ticket, viewer) {
  const staff = viewer.staff === true
  const actorName = shownName(staff, ticket, e.actorId, e.actorName)
  // A customer is told that the ticket is assigned, not to whom.
  const side = v => (v == null ? null : (e.kind === 'ASSIGNEE' && !staff ? SUPPORT_NAME : v))
  const fromValue = side(e.fromValue)
  const toValue = side(e.toValue)
  const from = plain(e.kind, fromValue)
  const to = plain(e.kind, toValue)
  let text
  switch (e.kind) {
    case 'CREATED': text = `${actorName} created the ticket`; break
    case 'COMMENT': text = `${actorName} ${e.internal ? 'added an internal note' : 'added a comment'}`; break
    case 'STATUS': text = `${actorName} changed the status from ${from ?? 'none'} to ${to ?? 'none'}`; break
    case 'ASSIGNEE': text = `${actorName} changed the assignee from ${from ?? 'nobody'} to ${to ?? 'nobody'}`; break
    case 'IMPACT': text = `${actorName} changed the impact from ${from ?? 'none'} to ${to ?? 'none'}`; break
    default: text = actorName
  }
  return { id: e.id, kind: e.kind, actorName, fromValue, toValue, internal: e.internal, text, createdAt: e.createdAt }
}

/** A customer never sees a staff-only note or its log entry. */
export const visibleTo = (rows, staff) => (staff ? rows : rows.filter(r => !r.internal))

// ── Notifying ────────────────────────────────────────────────────────────────

const escapeHtml = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

/** The link to a ticket in the e-mail: APP_URL, else the first allowed origin; none when neither is set. */
export function ticketLink(id) {
  const base = clean(env.APP_URL || env.FRONTEND_ORIGINS?.[0]).replace(/\/+$/, '')
  return base ? `${base}/support/tickets/${id}` : null
}

/**
 * The e-mail, laid out like the Outlook "Ticket Update Notification" the client
 * showed: ticket information, the latest 3 comments, the latest 5 changes.
 * `ticket`, `comments` and `events` are already the audience's own JSON
 * (newest first); `headline` says what just happened.
 */
export function buildTicketMail({ ticket, comments, events, headline, isNew = false, link = null }) {
  const subject = `${isNew ? 'New Ticket' : 'Ticket Update'}: ${ticket.number} ${ticket.title}`
  const info = [
    ['ID', ticket.number],
    ['Title', ticket.title],
    ['Type', TYPE_LABEL[ticket.type] ?? ticket.type],
    ['Impact', IMPACT_LABEL[ticket.impact] ?? ticket.impact],
    ['Status', STATUS_LABEL[ticket.status] ?? ticket.status],
    ['Vehicle', ticket.vehicle?.label ?? null],
    ['Where', ticket.area],
    ['Created by', ticket.createdByName],
    ['Assigned to', ticket.assignedToName ?? 'Not assigned yet'],
  ].filter(([, v]) => v)
  const shortBody = b => (b.length > 600 ? `${b.slice(0, 600)}…` : b)
  const commentRows = comments.slice(0, 3)
  const eventRows = events.slice(0, 5)
  const commentLine = c => `${c.authorName}${c.internal ? ' (internal note)' : ''}, ${uaeTime(new Date(c.createdAt))}`

  const text = [
    headline,
    '',
    'Ticket Information',
    ...info.map(([k, v]) => `${k}: ${v}`),
    '',
    'Ticket Comment Log (latest 3)',
    ...(commentRows.length ? commentRows.flatMap(c => [commentLine(c), shortBody(c.body), '']) : ['No comments yet.', '']),
    'Ticket Update Log (latest 5)',
    ...(eventRows.length ? eventRows.map(e => `${uaeTime(new Date(e.createdAt))}  ${e.text}`) : ['No changes yet.']),
    ...(link ? ['', `Open the ticket: ${link}`] : []),
  ].join('\n')

  const th = 'padding:4px 12px 4px 0;color:#64748b;font-weight:600;text-align:left;vertical-align:top;white-space:nowrap'
  const h = t => `<div style="font-size:12px;font-weight:700;text-transform:uppercase;color:#475569;margin:18px 0 6px">${t}</div>`
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;font-size:14px;color:#0f172a">
  <p style="margin:0 0 4px;font-size:15px;font-weight:700">${escapeHtml(headline)}</p>
  ${h('Ticket Information')}
  <table style="border-collapse:collapse;font-size:13px">${info.map(([k, v]) => `<tr><th style="${th}">${escapeHtml(k)}</th><td style="padding:4px 0">${escapeHtml(v)}</td></tr>`).join('')}</table>
  ${h('Ticket Comment Log (latest 3)')}
  ${commentRows.length
    ? commentRows.map(c => `<div style="border-left:3px solid #cbd5e1;padding:2px 10px;margin:0 0 8px"><div style="font-size:12px;color:#64748b">${escapeHtml(commentLine(c))}</div><div style="white-space:pre-wrap">${escapeHtml(shortBody(c.body))}</div></div>`).join('')
    : '<div style="color:#64748b">No comments yet.</div>'}
  ${h('Ticket Update Log (latest 5)')}
  ${eventRows.length
    ? eventRows.map(e => `<div style="font-size:13px;margin:0 0 4px"><span style="color:#64748b">${escapeHtml(uaeTime(new Date(e.createdAt)))}</span> &nbsp;${escapeHtml(e.text)}</div>`).join('')
    : '<div style="color:#64748b">No changes yet.</div>'}
  ${link ? `<p style="margin:18px 0 0"><a href="${escapeHtml(link)}" style="color:#2563eb;font-weight:600">Open the ticket</a></p>` : ''}
  <p style="font-size:11px;color:#94a3b8;margin-top:18px">Sent by FleetmaX. Reply to this ticket in the app.</p>
</div>`
  return { subject, text, html }
}

/**
 * Tell the right people about what just happened to a ticket.
 *
 * @param {object}   p
 * @param {string}   p.ticketId
 * @param {object}   p.actor   the signed-in user who did it (id, role, screenAccess, …)
 * @param {object[]} p.events  the TicketEvent rows this action wrote
 * @param {boolean}  [p.isNew] a ticket just raised
 * @param {Function} [p.send]  the mailer, replaceable for a test
 * @param {string[]} [p.extra] extra addresses for a NEW ticket (SUPPORT_NOTIFY_EMAIL)
 * @returns {Promise<{ notified: number, mailDone: Promise }>} `notified` bell entries were
 *   written; `mailDone` settles when the e-mails are done (a caller need not wait for it).
 *   Rejects only for a database error: the route catches it, so a ticket is never lost to it.
 */
export async function notifyTicket({ ticketId, actor, events, isNew = false, send = sendNotice, extra = env.SUPPORT_NOTIFY_EMAIL }) {
  const ticket = await prisma.ticket.findUnique({ where: { id: ticketId }, include: TICKET_INCLUDE })
  if (!ticket) return { notified: 0, mailDone: Promise.resolve() }

  // An impact change on its own is logged, not announced.
  const announced = events.filter(e => e.kind !== 'IMPACT')
  if (!announced.length) return { notified: 0, mailDone: Promise.resolve() }

  const staff = await staffUsers()
  const staffIds = new Set(staff.map(u => u.id))
  const byId = new Map(staff.map(u => [u.id, u]))
  const want = new Map()
  const add = u => { if (u && u.id !== actor.id) want.set(u.id, u) }
  const load = async id => {
    if (!id) return null
    return byId.get(id) ?? prisma.user.findFirst({ where: { id, status: 'Active' }, select: STAFF_SELECT })
  }

  const creatorActs = actor.id === ticket.createdById
  if (isNew) {
    staff.forEach(add)
  } else if (creatorActs) {
    const assignee = await load(ticket.assignedToId)
    if (assignee) add(assignee)
    else staff.forEach(add)
  } else {
    add(await load(ticket.createdById))
    add(await load(ticket.assignedToId))
  }

  const recipients = [...want.values()]
  const recipientIsStaff = u => staffIds.has(u.id) || isSupportStaff(u, u.role)

  // What each audience may read, newest first.
  const [allComments, allEvents] = await Promise.all([
    prisma.ticketComment.findMany({ where: { ticketId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 12 }),
    prisma.ticketEvent.findMany({ where: { ticketId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 12 }),
  ])
  const view = isStaffView => {
    const v = { staff: isStaffView, id: null }
    return {
      ticket: ticketJson(ticket, v),
      comments: visibleTo(allComments, isStaffView).slice(0, 3).map(c => commentJson(c, ticket, v)),
      events: visibleTo(allEvents, isStaffView).slice(0, 5).map(e => eventJson(e, ticket, v)),
      news: visibleTo(announced, isStaffView).map(e => eventJson(e, ticket, v)),
    }
  }
  const views = { staff: view(true), customer: view(false) }

  const severity = IMPACT_SEVERITY[ticket.impact] ?? 'Low'
  const rows = []
  const mails = { staff: [], customer: [] }
  for (const u of recipients) {
    const audience = recipientIsStaff(u) ? 'staff' : 'customer'
    const v = views[audience]
    // A customer is told nothing of a staff-only note.
    if (!v.news.length) continue
    const headline = isNew
      ? `New ticket ${v.ticket.number} from ${v.ticket.createdByName}`
      : v.news.map(n => n.text).join('. ')
    rows.push({
      bgId: null,
      userId: u.id,
      ticketId,
      type: isNew ? NOTICE_TYPES.NEW : NOTICE_TYPES.UPDATE,
      severity,
      title: isNew ? `New ticket ${v.ticket.number}` : `Ticket ${v.ticket.number} updated`,
      message: isNew
        ? `${ticket.title} (${TYPE_LABEL[ticket.type]}, ${IMPACT_LABEL[ticket.impact].toLowerCase()} impact) from ${v.ticket.createdByName}`
        : `${ticket.title}: ${headline}`,
    })
    if (u.email) mails[audience].push({ email: u.email, headline })
  }

  if (rows.length) await prisma.alertEvent.createMany({ data: rows })

  // Extra recipients for a NEW ticket (SUPPORT_NOTIFY_EMAIL), told as staff.
  if (isNew) {
    const have = new Set(mails.staff.map(m => m.email.toLowerCase()))
    for (const email of extra ?? []) {
      if (!have.has(email.toLowerCase())) mails.staff.push({ email, headline: `New ticket ${views.staff.ticket.number} from ${views.staff.ticket.createdByName}` })
    }
  }

  const link = ticketLink(ticket.id)
  const mailDone = Promise.allSettled(
    ['staff', 'customer'].filter(a => mails[a].length).map(async audience => {
      const v = views[audience]
      const { subject, text, html } = buildTicketMail({ ...v, headline: mails[audience][0].headline, isNew, link })
      return send(mails[audience].map(m => m.email), { subject, text, html })
    })
  )
  return { notified: rows.length, mailDone }
}
