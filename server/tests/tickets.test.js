/**
 * Support tickets (routes/tickets.js, lib/tickets.js): who sees what, the rules for
 * who may change what, the update log, the bell notices and the e-mail.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import prisma from '../src/prisma.js'
import { auth, resetDb, seedFixture } from './factories.js'
import { levelOf, isSupportStaff } from '../src/lib/permissions.js'
import { sendNotice } from '../src/lib/mailer.js'
import { buildTicketMail, eventJson, notifyTicket, parseTicketNumber, ticketJson, ticketNumber } from '../src/lib/tickets.js'

const app = createApp()
let fx

const NEW = { type: 'ISSUE', impact: 'HIGH', title: 'The map is blank', description: 'The Live Map shows no vehicles since this morning.' }

const api = (method, who, path) => request(app)[method](`/api/tickets${path}`).set(auth(fx.tokens[who]))
const raise = (who = 'bgUserA1a', body = {}) => api('post', who, '').send({ ...NEW, ...body })
const detail = (who, id) => api('get', who, `/${id}`)
const comment = (who, id, body, internal = false) => api('post', who, `/${id}/comments`).send({ body, internal })
const change = (who, id, body) => api('patch', who, `/${id}`).send(body)
const notices = (where = {}) => prisma.alertEvent.findMany({ where: { type: { startsWith: 'ticket_' }, ...where }, orderBy: { occurredAt: 'asc' } })
const noticesFor = async who => (await notices({ userId: fx.users[who].id }))

/** Give an account the Support tickets screen (it becomes support staff) and a readable name. */
const makeStaff = async (who, level = 'modify') => {
  await prisma.user.update({ where: { id: fx.users[who].id }, data: { screenAccess: { tickets: level }, shortName: `${who} (support)` } })
}

beforeEach(async () => {
  await resetDb()
  fx = await seedFixture()
  await prisma.user.update({ where: { id: fx.users.superAdmin.id }, data: { shortName: 'Sana (Support)' } })
})

describe('numbers', () => {
  it('formats and parses the human number', () => {
    expect(ticketNumber(1)).toBe('TKT-0001')
    expect(ticketNumber(12345)).toBe('TKT-12345')
    expect(parseTicketNumber('TKT-0012')).toBe(12)
    expect(parseTicketNumber('tkt12')).toBe(12)
    expect(parseTicketNumber('12')).toBe(12)
    expect(parseTicketNumber('map')).toBeNull()
    expect(parseTicketNumber('')).toBeNull()
  })

  it('numbers the tickets one after another', async () => {
    const a = await raise()
    const b = await raise('bgUserB1a')
    expect(a.status).toBe(201)
    expect(a.body.data.number).toBe('TKT-0001')
    expect(b.body.data.number).toBe('TKT-0002')
  })
})

describe('POST /api/tickets', () => {
  it('raises a ticket as the signed-in account, with a CREATED entry in its log', async () => {
    const res = await raise('bgUserA1a', { vehicleId: fx.vehicles.v1.id, area: 'Live Map' })
    expect(res.status).toBe(201)
    expect(res.body.data).toMatchObject({
      type: 'ISSUE', impact: 'HIGH', status: 'OPEN', title: NEW.title, area: 'Live Map', mine: true,
      createdByName: 'hassan@alhabtoorlog.ae', assignedToName: null, vehicle: { id: fx.vehicles.v1.id, label: 'FL-01 - PLATE-1' },
    })
    const row = await prisma.ticket.findUnique({ where: { id: res.body.data.id }, include: { events: true } })
    expect(row.createdById).toBe(fx.users.bgUserA1a.id)
    expect(row.events.map(e => e.kind)).toEqual(['CREATED'])
    expect(row.resolvedAt).toBeNull()
  })

  it('needs no screen permission and no password change beyond the usual: a sub-user can raise one', async () => {
    expect((await raise('subUserA1a')).status).toBe(201)
    expect((await raise('ggbAdminA')).status).toBe(201)
  })

  it('refuses a vehicle outside the account', async () => {
    const res = await raise('bgUserA1a', { vehicleId: fx.vehicles.v8.id })
    expect(res.status).toBe(400)
    expect(res.body.error.details.vehicleId).toBeTruthy()
    expect(await prisma.ticket.count()).toBe(0)
  })

  it('checks every field and says which', async () => {
    const bad = await raise('bgUserA1a', { type: 'COMPLAINT', title: '  ', description: '', impact: 'URGENT' })
    expect(bad.status).toBe(400)
    expect(Object.keys(bad.body.error.details).sort()).toEqual(['description', 'impact', 'title', 'type'])
  })

  it('keeps the title to 100 characters, the text to 5000 and the place to 80', async () => {
    expect((await raise('bgUserA1a', { title: 'x'.repeat(101) })).body.error.details.title).toMatch(/100/)
    expect((await raise('bgUserA1a', { title: 'x'.repeat(100) })).status).toBe(201)
    expect((await raise('bgUserA1a', { description: 'x'.repeat(5001) })).status).toBe(400)
    expect((await raise('bgUserA1a', { description: 'x'.repeat(5000) })).status).toBe(201)
    expect((await raise('bgUserA1a', { area: 'x'.repeat(81) })).status).toBe(400)
  })

  it('treats an empty vehicle and place as none', async () => {
    const res = await raise('bgUserA1a', { vehicleId: '', area: '  ' })
    expect(res.status).toBe(201)
    expect(res.body.data.vehicle).toBeNull()
    expect(res.body.data.area).toBeNull()
  })

  it('refuses the 21st ticket in an hour with a clear message, for that account only', async () => {
    const me = fx.users.bgUserA1a
    await prisma.ticket.createMany({
      data: Array.from({ length: 20 }, (_, i) => ({ type: 'ISSUE', title: `t${i}`, description: 'd', createdById: me.id, createdByName: 'x' })),
    })
    const res = await raise('bgUserA1a')
    expect(res.status).toBe(429)
    expect(res.body.error.message).toMatch(/20 tickets in the last hour/)
    expect(await prisma.ticket.count()).toBe(20)
    expect((await raise('bgUserB1a')).status).toBe(201)
    // Older tickets do not count.
    await prisma.ticket.updateMany({ where: { createdById: me.id }, data: { createdAt: new Date(Date.now() - 2 * 3_600_000) } })
    expect((await raise('bgUserA1a')).status).toBe(201)
  })

  it('needs a signed-in account', async () => {
    expect((await request(app).post('/api/tickets').send(NEW)).status).toBe(401)
    expect((await request(app).get('/api/tickets')).status).toBe(401)
  })
})

describe('who sees which ticket', () => {
  let a, b
  beforeEach(async () => {
    a = (await raise('bgUserA1a', { title: 'Alpha ticket' })).body.data
    b = (await raise('bgUserB1a', { title: 'Beta ticket' })).body.data
  })

  it('shows an account only its own tickets', async () => {
    const mine = await api('get', 'bgUserA1a', '')
    expect(mine.body.data.map(t => t.id)).toEqual([a.id])
    expect(mine.body.total).toBe(1)
    expect(mine.body.staff).toBe(false)
    expect((await api('get', 'bgUserB1a', '')).body.data.map(t => t.id)).toEqual([b.id])
  })

  it("answers 404 for somebody else's ticket on every route, like a ticket that does not exist", async () => {
    const t = fx.tokens.bgUserB1a
    const h = { Authorization: `Bearer ${t}` }
    expect((await request(app).get(`/api/tickets/${a.id}`).set(h)).status).toBe(404)
    expect((await request(app).post(`/api/tickets/${a.id}/comments`).set(h).send({ body: 'hi' })).status).toBe(404)
    expect((await request(app).patch(`/api/tickets/${a.id}`).set(h).send({ status: 'CLOSED' })).status).toBe(404)
    expect((await request(app).get('/api/tickets/nope').set(h)).status).toBe(404)
    expect(await prisma.ticketComment.count()).toBe(0)
    expect((await prisma.ticket.findUnique({ where: { id: a.id } })).status).toBe('OPEN')
  })

  it('does not widen to an account higher in the same tree', async () => {
    for (const who of ['ggbAdminA', 'groupAdminA1', 'subUserA1a']) {
      expect((await api('get', who, '')).body.data).toEqual([])
      expect((await detail(who, a.id)).status).toBe(404)
    }
  })

  it('shows a Super Admin every ticket, and tells the app so', async () => {
    const all = await api('get', 'superAdmin', '')
    expect(all.body.data.map(t => t.id).sort()).toEqual([a.id, b.id].sort())
    expect(all.body.staff).toBe(true)
    expect((await detail('superAdmin', b.id)).status).toBe(200)
  })

  it('shows an account given the Support tickets screen (Edit or Full) every ticket, but not View', async () => {
    await prisma.user.update({ where: { id: fx.users.ggbAdminB.id }, data: { screenAccess: { tickets: 'view' } } })
    expect((await api('get', 'ggbAdminB', '')).body.data).toEqual([])
    await makeStaff('ggbAdminB', 'modify')
    expect((await api('get', 'ggbAdminB', '')).body.total).toBe(2)
    await makeStaff('ggbAdminB', 'addDelete')
    expect((await api('get', 'ggbAdminB', '')).body.total).toBe(2)
  })

  it('is closed by default: an account with no permission map is not staff', () => {
    expect(levelOf(null, 'tickets')).toBe('none')
    expect(levelOf({ '/tracking': 'view' }, 'tickets')).toBe('none')
    expect(isSupportStaff({ screenAccess: null }, 'BG_USER')).toBe(false)
    expect(isSupportStaff({ screenAccess: { tickets: 'modify' } }, 'BG_USER')).toBe(true)
    expect(isSupportStaff({ screenAccess: { tickets: 'none' } }, 'SUPER_ADMIN')).toBe(true)
  })

  it('does not let an editor hand out the staff right it does not hold', async () => {
    const res = await request(app).post('/api/users').set(auth(fx.tokens.ggbAdminA)).send({
      email: 'new.bg@example.test', role: 'BG_USER', bgId: fx.bgA1a.id, screenAccess: { tickets: 'modify' },
    })
    expect(res.status).toBe(201)
    const row = await prisma.user.findUnique({ where: { email: 'new.bg@example.test' } })
    expect(row.screenAccess.tickets).toBe('none')
  })
})

describe('internal notes stay with staff', () => {
  let t
  beforeEach(async () => {
    t = (await raise('bgUserA1a')).body.data
    await comment('superAdmin', t.id, 'Customer has an old browser, check the logs', true)
    await comment('superAdmin', t.id, 'Looking into it now.')
    await comment('bgUserA1a', t.id, 'Thank you')
  })

  it('shows staff the note, marked internal', async () => {
    const res = await detail('superAdmin', t.id)
    expect(res.body.data.comments.map(c => [c.body, c.internal])).toEqual([
      ['Customer has an old browser, check the logs', true],
      ['Looking into it now.', false],
      ['Thank you', false],
    ])
    expect(res.body.data.events.filter(e => e.internal)).toHaveLength(1)
    expect(res.body.data.viewer).toEqual({ staff: true, creator: false })
  })

  it('never shows the person who raised the ticket the note, its log entry, or who the staff are', async () => {
    const res = await detail('bgUserA1a', t.id)
    const json = JSON.stringify(res.body)
    expect(json).not.toContain('old browser')
    expect(json).not.toContain('Sana')
    expect(json).not.toContain('super@fleetmax.test')
    expect(res.body.data.comments.map(c => c.body)).toEqual(['Looking into it now.', 'Thank you'])
    expect(res.body.data.comments.map(c => c.authorName)).toEqual(['Support team', 'hassan@alhabtoorlog.ae'])
    // CREATED, the staff comment, the creator's comment; the note is not there.
    expect(res.body.data.events.map(e => e.text).sort()).toEqual([
      'Support team added a comment',
      'hassan@alhabtoorlog.ae added a comment',
      'hassan@alhabtoorlog.ae created the ticket',
    ])
    expect(res.body.data.viewer).toEqual({ staff: false, creator: true })
  })

  it('does not let anyone but staff add one', async () => {
    const res = await comment('bgUserA1a', t.id, 'sneaky', true)
    expect(res.status).toBe(403)
    expect(await prisma.ticketComment.count({ where: { body: 'sneaky' } })).toBe(0)
  })

  it('shows a customer "Support team" for the assignee, never the name', async () => {
    await change('superAdmin', t.id, { assignedToId: fx.users.superAdmin.id })
    const mine = (await detail('bgUserA1a', t.id)).body.data
    expect(mine.assignedToName).toBe('Support team')
    expect(mine.assignedToId).toBeNull()
    expect(JSON.stringify(mine)).not.toContain('Sana')
    const staff = (await detail('superAdmin', t.id)).body.data
    expect(staff.assignedToName).toBe('Sana (Support)')
    expect(staff.assignedToId).toBe(fx.users.superAdmin.id)
  })
})

describe('comments', () => {
  it('rejects an empty or over-long comment', async () => {
    const t = (await raise()).body.data
    expect((await comment('bgUserA1a', t.id, '  ')).status).toBe(400)
    expect((await comment('bgUserA1a', t.id, 'x'.repeat(5001))).status).toBe(400)
    expect((await comment('bgUserA1a', t.id, 'x'.repeat(5000))).status).toBe(201)
  })

  it('writes a COMMENT entry and keeps the status as it was (only a change of status changes it)', async () => {
    const t = (await raise()).body.data
    await change('superAdmin', t.id, { status: 'WAITING_ON_CUSTOMER' })
    expect((await comment('superAdmin', t.id, 'Which vehicle?')).status).toBe(201)
    expect((await comment('bgUserA1a', t.id, 'The first one')).status).toBe(201)
    const row = await prisma.ticket.findUnique({ where: { id: t.id }, include: { events: true } })
    expect(row.status).toBe('WAITING_ON_CUSTOMER')
    expect(row.events.filter(e => e.kind === 'COMMENT')).toHaveLength(2)
  })

  it("reopens a resolved or closed ticket when the person who raised it writes again, with one log entry", async () => {
    for (const closed of ['RESOLVED', 'CLOSED']) {
      const t = (await raise()).body.data
      await change('superAdmin', t.id, { status: closed })
      const before = await prisma.ticketEvent.count({ where: { ticketId: t.id, kind: 'STATUS' } })
      expect((await comment('bgUserA1a', t.id, 'It is still broken')).status).toBe(201)
      const row = await prisma.ticket.findUnique({ where: { id: t.id }, include: { events: { orderBy: { createdAt: 'asc' } } } })
      expect(row.status).toBe('OPEN')
      expect(row.resolvedAt).toBeNull()
      expect(row.closedAt).toBeNull()
      const statusEvents = row.events.filter(e => e.kind === 'STATUS')
      expect(statusEvents).toHaveLength(before + 1)
      expect(statusEvents.at(-1)).toMatchObject({ fromValue: closed, toValue: 'OPEN' })
    }
  })

  it('leaves a finished ticket finished when staff comment on it', async () => {
    const t = (await raise()).body.data
    await change('superAdmin', t.id, { status: 'CLOSED' })
    expect((await comment('superAdmin', t.id, 'For the record')).status).toBe(201)
    expect((await prisma.ticket.findUnique({ where: { id: t.id } })).status).toBe('CLOSED')
  })
})

describe('changing a ticket', () => {
  let t
  beforeEach(async () => { t = (await raise()).body.data })

  it('sets the timestamps with the status and logs each change', async () => {
    const resolved = await change('superAdmin', t.id, { status: 'RESOLVED' })
    expect(resolved.status).toBe(200)
    expect(resolved.body.data.status).toBe('RESOLVED')
    let row = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect(row.resolvedAt).toBeInstanceOf(Date)
    expect(row.closedAt).toBeNull()

    await change('superAdmin', t.id, { status: 'CLOSED' })
    row = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect(row.status).toBe('CLOSED')
    expect(row.closedAt).toBeInstanceOf(Date)
    expect(row.resolvedAt).toBeInstanceOf(Date)

    await change('superAdmin', t.id, { status: 'IN_PROGRESS' })
    row = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect(row.resolvedAt).toBeNull()
    expect(row.closedAt).toBeNull()

    const log = await prisma.ticketEvent.findMany({ where: { ticketId: t.id, kind: 'STATUS' }, orderBy: { createdAt: 'asc' } })
    expect(log.map(e => [e.fromValue, e.toValue, e.actorName])).toEqual([
      ['OPEN', 'RESOLVED', 'Sana (Support)'],
      ['RESOLVED', 'CLOSED', 'Sana (Support)'],
      ['CLOSED', 'IN_PROGRESS', 'Sana (Support)'],
    ])
  })

  it('logs a status, an assignee and an impact change made together as three entries, and does nothing for a change that changes nothing', async () => {
    const res = await change('superAdmin', t.id, { status: 'IN_PROGRESS', assignedToId: fx.users.superAdmin.id, impact: 'CRITICAL' })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ status: 'IN_PROGRESS', impact: 'CRITICAL', assignedToName: 'Sana (Support)' })
    const kinds = (await prisma.ticketEvent.findMany({ where: { ticketId: t.id } })).map(e => e.kind).sort()
    expect(kinds).toEqual(['ASSIGNEE', 'CREATED', 'IMPACT', 'STATUS'])
    const before = await prisma.ticketEvent.count()
    expect((await change('superAdmin', t.id, { status: 'IN_PROGRESS', impact: 'CRITICAL' })).status).toBe(200)
    expect(await prisma.ticketEvent.count()).toBe(before)
  })

  it('moves the ticket to the top of the list on any change or comment', async () => {
    const other = (await raise('bgUserA1a', { title: 'Second' })).body.data
    let list = (await api('get', 'bgUserA1a', '')).body.data
    expect(list.map(x => x.id)).toEqual([other.id, t.id])
    await comment('bgUserA1a', t.id, 'ping')
    list = (await api('get', 'bgUserA1a', '')).body.data
    expect(list.map(x => x.id)).toEqual([t.id, other.id])
    await change('superAdmin', other.id, { impact: 'LOW' })
    expect((await api('get', 'superAdmin', '')).body.data[0].id).toBe(other.id)
  })

  it('validates what it is given', async () => {
    expect((await change('superAdmin', t.id, {})).status).toBe(400)
    expect((await change('superAdmin', t.id, { status: 'DONE' })).status).toBe(400)
    expect((await change('superAdmin', t.id, { impact: 'URGENT' })).status).toBe(400)
  })

  it('assigns only to support staff, and can take the assignee off', async () => {
    await makeStaff('ggbAdminB')
    const ok = await change('superAdmin', t.id, { assignedToId: fx.users.ggbAdminB.id })
    expect(ok.status).toBe(200)
    expect(ok.body.data.assignedToName).toBe('ggbAdminB (support)')

    for (const who of ['bgUserA1a', 'bgUserB1a', 'ggbAdminA']) {
      const no = await change('superAdmin', t.id, { assignedToId: fx.users[who].id })
      expect(no.status, who).toBe(400)
      expect(no.body.error.details.assignedToId).toBeTruthy()
    }
    expect((await change('superAdmin', t.id, { assignedToId: 'missing' })).status).toBe(400)
    // Staff who was switched off cannot be given a ticket.
    await prisma.user.update({ where: { id: fx.users.ggbAdminB.id }, data: { status: 'Inactive' } })
    expect((await change('superAdmin', t.id, { assignedToId: fx.users.ggbAdminB.id })).status).toBe(400)

    const off = await change('superAdmin', t.id, { assignedToId: null })
    expect(off.body.data.assignedToName).toBeNull()
    const log = await prisma.ticketEvent.findMany({ where: { ticketId: t.id, kind: 'ASSIGNEE' }, orderBy: { createdAt: 'asc' } })
    expect(log.map(e => [e.fromValue, e.toValue])).toEqual([[null, 'ggbAdminB (support)'], ['ggbAdminB (support)', null]])
  })

  it('lets an account given the screen change tickets too', async () => {
    await makeStaff('ggbAdminB')
    expect((await change('ggbAdminB', t.id, { status: 'IN_PROGRESS' })).status).toBe(200)
    expect((await change('ggbAdminB', t.id, { assignedToId: fx.users.ggbAdminB.id })).status).toBe(200)
  })

  it('lets the person who raised it close it and open it again, and nothing else', async () => {
    const closed = await change('bgUserA1a', t.id, { status: 'CLOSED' })
    expect(closed.status).toBe(200)
    let row = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect(row.status).toBe('CLOSED')
    expect(row.closedAt).toBeInstanceOf(Date)

    const reopened = await change('bgUserA1a', t.id, { status: 'OPEN' })
    expect(reopened.status).toBe(200)
    row = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect(row.status).toBe('OPEN')
    expect(row.closedAt).toBeNull()

    for (const body of [{ status: 'IN_PROGRESS' }, { status: 'RESOLVED' }, { status: 'WAITING_ON_CUSTOMER' }, { impact: 'LOW' }, { assignedToId: fx.users.superAdmin.id }, { status: 'CLOSED', impact: 'LOW' }]) {
      const res = await change('bgUserA1a', t.id, body)
      expect(res.status, JSON.stringify(body)).toBe(403)
    }
    // An open ticket cannot be "reopened".
    expect((await change('bgUserA1a', t.id, { status: 'OPEN' })).status).toBe(200)
    row = await prisma.ticket.findUnique({ where: { id: t.id } })
    expect([row.status, row.impact, row.assignedToId]).toEqual(['OPEN', 'HIGH', null])
    const logged = (await prisma.ticketEvent.findMany({ where: { ticketId: t.id, kind: 'STATUS' } })).map(e => e.toValue)
    expect(logged.sort()).toEqual(['CLOSED', 'OPEN'])
  })
})

describe('GET /api/tickets filters', () => {
  beforeEach(async () => {
    await raise('bgUserA1a', { title: 'Report will not open', type: 'ISSUE' })
    await raise('bgUserA1a', { title: 'Add a new driver field', type: 'SERVICE_REQUEST' })
    await raise('bgUserB1a', { title: 'How do I share a replay?', type: 'QUESTION' })
    const rows = await prisma.ticket.findMany({ orderBy: { number: 'asc' } })
    await prisma.ticket.update({ where: { id: rows[1].id }, data: { status: 'WAITING_ON_CUSTOMER', assignedToId: fx.users.superAdmin.id, assignedToName: 'Sana (Support)' } })
  })

  it('filters by status, type, who raised it, who it is assigned to, and a search', async () => {
    const titles = async (who, qs) => (await api('get', who, `?${qs}`)).body.data.map(t => t.title).sort()
    expect(await titles('superAdmin', '')).toHaveLength(3)
    expect(await titles('superAdmin', 'status=WAITING_ON_CUSTOMER')).toEqual(['Add a new driver field'])
    expect(await titles('superAdmin', 'status=OPEN')).toHaveLength(2)
    expect(await titles('superAdmin', 'type=QUESTION')).toEqual(['How do I share a replay?'])
    expect(await titles('superAdmin', 'assigned=me')).toEqual(['Add a new driver field'])
    expect(await titles('superAdmin', 'assigned=none')).toHaveLength(2)
    expect(await titles('superAdmin', `assigned=${fx.users.superAdmin.id}`)).toEqual(['Add a new driver field'])
    expect(await titles('superAdmin', 'mine=true')).toEqual([])
    expect(await titles('superAdmin', 'q=replay')).toEqual(['How do I share a replay?'])
    expect(await titles('superAdmin', 'q=REPLAY')).toEqual(['How do I share a replay?'])
    expect(await titles('superAdmin', 'q=TKT-0002')).toEqual(['Add a new driver field'])
    expect(await titles('superAdmin', 'q=2')).toEqual(['Add a new driver field'])
    expect(await titles('superAdmin', 'q=nothing-like-this')).toEqual([])
    expect(await titles('bgUserA1a', 'mine=true')).toHaveLength(2)
    expect(await titles('bgUserA1a', 'status=WAITING_ON_CUSTOMER')).toEqual(['Add a new driver field'])
    expect((await api('get', 'bgUserA1a', '?status=NOPE')).status).toBe(400)
  })

  it('does not let a customer filter on who staff assigned, or search outside their own', async () => {
    expect((await api('get', 'bgUserB1a', '?assigned=me')).body.data).toHaveLength(1)
    expect((await api('get', 'bgUserB1a', '?q=driver')).body.data).toEqual([])
    expect((await api('get', 'bgUserB1a', '?q=TKT-0001')).body.data).toEqual([])
  })

  it('pages the list', async () => {
    const p1 = await api('get', 'superAdmin', '?pageSize=2&page=1')
    const p2 = await api('get', 'superAdmin', '?pageSize=2&page=2')
    expect(p1.body).toMatchObject({ total: 3, page: 1, pageSize: 2 })
    expect(p1.body.data).toHaveLength(2)
    expect(p2.body.data).toHaveLength(1)
    expect(new Set([...p1.body.data, ...p2.body.data].map(t => t.id)).size).toBe(3)
  })
})

describe('GET /api/tickets/staff', () => {
  it('lists the support staff for staff only', async () => {
    await makeStaff('ggbAdminB')
    await makeStaff('ggbAdminA', 'view')
    const res = await api('get', 'superAdmin', '/staff')
    expect(res.status).toBe(200)
    expect(res.body.data.map(u => u.name).sort()).toEqual(['Sana (Support)', 'ggbAdminB (support)'])
    expect(Object.keys(res.body.data[0]).sort()).toEqual(['id', 'name'])
    expect((await api('get', 'bgUserA1a', '/staff')).status).toBe(403)
    expect((await api('get', 'ggbAdminA', '/staff')).status).toBe(403)
    expect((await api('get', 'ggbAdminB', '/staff')).status).toBe(200)
  })
})

describe('bell notices', () => {
  const textsFor = async who => (await noticesFor(who)).map(n => `${n.type}: ${n.title} | ${n.message}`)

  it('tells every staff account about a new ticket, and nobody else, not even the one who raised it', async () => {
    await makeStaff('ggbAdminB')
    await makeStaff('ggbAdminA', 'none')
    const t = (await raise('bgUserA1a', { impact: 'CRITICAL' })).body.data
    const all = await notices()
    expect(all.map(n => n.userId).sort()).toEqual([fx.users.superAdmin.id, fx.users.ggbAdminB.id].sort())
    expect(all.every(n => n.type === 'ticket_new' && n.ticketId === t.id && n.bgId === null && n.severity === 'Critical')).toBe(true)
    expect(all[0].title).toBe('New ticket TKT-0001')
    expect(all[0].message).toContain(NEW.title)
    expect(await noticesFor('bgUserA1a')).toEqual([])
  })

  it('does not tell staff about a ticket they raised themselves', async () => {
    await raise('superAdmin')
    expect(await notices()).toEqual([])
  })

  it('tells the person who raised it, and the assignee, about a staff comment or change, but not the one acting', async () => {
    await makeStaff('ggbAdminB')
    const t = (await raise('bgUserA1a')).body.data
    await prisma.alertEvent.deleteMany()
    await change('superAdmin', t.id, { assignedToId: fx.users.ggbAdminB.id })
    // The new assignee and the creator hear of it; the actor does not.
    expect((await textsFor('ggbAdminB')).length).toBe(1)
    expect((await noticesFor('bgUserA1a')).length).toBe(1)
    expect(await noticesFor('superAdmin')).toEqual([])
    await prisma.alertEvent.deleteMany()

    // The assignee comments: the creator hears, the assignee (the actor) does not.
    await comment('ggbAdminB', t.id, 'On it')
    expect((await noticesFor('bgUserA1a')).map(n => n.type)).toEqual(['ticket_update'])
    expect(await noticesFor('ggbAdminB')).toEqual([])
    expect(await noticesFor('superAdmin')).toEqual([])
    await prisma.alertEvent.deleteMany()

    // Somebody else on staff changes the status: creator and assignee both.
    await change('superAdmin', t.id, { status: 'WAITING_ON_CUSTOMER' })
    const [mine] = await noticesFor('bgUserA1a')
    expect(mine.title).toBe('Ticket TKT-0001 updated')
    expect(mine.message).toContain('Support team changed the status from Open to Waiting on customer')
    expect(mine.message).not.toContain('Sana')
    const [theirs] = await noticesFor('ggbAdminB')
    expect(theirs.message).toContain('Sana (Support) changed the status')
    expect(await noticesFor('superAdmin')).toEqual([])
  })

  it('never tells the person who raised it about a staff-only note', async () => {
    const t = (await raise('bgUserA1a')).body.data
    await makeStaff('ggbAdminB')
    await change('superAdmin', t.id, { assignedToId: fx.users.ggbAdminB.id })
    await prisma.alertEvent.deleteMany()
    await comment('superAdmin', t.id, 'Private: the customer is on the old plan', true)
    expect(await noticesFor('bgUserA1a')).toEqual([])
    const [forStaff] = await noticesFor('ggbAdminB')
    expect(forStaff.message).toContain('added an internal note')
    expect(forStaff.message).not.toContain('old plan')
  })

  it('tells the assignee when the creator writes or closes, and with nobody assigned all staff', async () => {
    await makeStaff('ggbAdminB')
    const t = (await raise('bgUserA1a')).body.data
    await prisma.alertEvent.deleteMany()

    await comment('bgUserA1a', t.id, 'Any news?')
    expect((await noticesFor('superAdmin')).length).toBe(1)
    expect((await noticesFor('ggbAdminB')).length).toBe(1)
    expect(await noticesFor('bgUserA1a')).toEqual([])
    await prisma.alertEvent.deleteMany()

    await change('superAdmin', t.id, { assignedToId: fx.users.ggbAdminB.id })
    await prisma.alertEvent.deleteMany()
    await comment('bgUserA1a', t.id, 'Hello?')
    expect((await noticesFor('ggbAdminB')).map(n => n.message)).toEqual([expect.stringContaining('hassan@alhabtoorlog.ae added a comment')])
    expect(await noticesFor('superAdmin')).toEqual([])
    await prisma.alertEvent.deleteMany()

    await change('bgUserA1a', t.id, { status: 'CLOSED' })
    expect((await noticesFor('ggbAdminB')).length).toBe(1)
    expect(await noticesFor('superAdmin')).toEqual([])
  })

  it('announces a reopening once, with the comment, and an impact change on its own not at all', async () => {
    const t = (await raise('bgUserA1a')).body.data
    await change('superAdmin', t.id, { status: 'RESOLVED' })
    await prisma.alertEvent.deleteMany()
    await comment('bgUserA1a', t.id, 'Still broken')
    const got = await noticesFor('superAdmin')
    expect(got).toHaveLength(1)
    expect(got[0].message).toContain('added a comment. hassan@alhabtoorlog.ae changed the status from Resolved to Open')
    await prisma.alertEvent.deleteMany()
    await change('superAdmin', t.id, { impact: 'LOW' })
    expect(await notices()).toEqual([])
  })

  it("puts a notice in its own account's bell only", async () => {
    const t = (await raise('bgUserA1a')).body.data
    await change('superAdmin', t.id, { status: 'IN_PROGRESS' })
    const bell = who => request(app).get('/api/alert-events?limit=50').set(auth(fx.tokens[who]))

    const mine = await bell('bgUserA1a')
    expect(mine.body.data.map(e => e.type)).toEqual(['ticket_update'])
    expect(mine.body.data[0]).toMatchObject({ ticketId: t.id, userId: fx.users.bgUserA1a.id, readAt: null })
    expect(mine.body.unreadCount).toBe(1)

    // Another account in the same BG, a sub-user, the BG's admins above, another BG: none of it is theirs.
    for (const who of ['subUserA1a', 'bgUserB1a', 'groupAdminA1', 'ggbAdminA', 'ggbAdminB']) {
      const res = await bell(who)
      expect(res.body.data.filter(e => e.type.startsWith('ticket_')), who).toEqual([])
      expect(res.body.unreadCount, who).toBe(0)
    }
    // A Super Admin sees its own (the new ticket), not the one made for the creator.
    const sa = await bell('superAdmin')
    expect(sa.body.data.map(e => e.type)).toEqual(['ticket_new'])

    // Reading is the account's own, too.
    const read = await request(app).post('/api/alert-events/read').set(auth(fx.tokens.bgUserB1a)).send({})
    expect(read.body.data.updated).toBe(0)
    expect((await bell('bgUserA1a')).body.unreadCount).toBe(1)
    const own = await request(app).post('/api/alert-events/read').set(auth(fx.tokens.bgUserA1a)).send({})
    expect(own.body.data.updated).toBe(1)
    expect((await bell('bgUserA1a')).body.unreadCount).toBe(0)
  })

  it('does not break the BG alerts the bell already showed', async () => {
    await prisma.alertEvent.create({ data: { bgId: fx.bgA1a.id, type: 'overspeed', severity: 'High', title: 'Over speed', message: 'x' } })
    await raise('bgUserA1a')
    const res = await request(app).get('/api/alert-events').set(auth(fx.tokens.bgUserA1a))
    expect(res.body.data.map(e => e.type)).toEqual(['overspeed'])
    const other = await request(app).get('/api/alert-events').set(auth(fx.tokens.bgUserB1a))
    expect(other.body.data).toEqual([])
  })
})

describe('e-mail', () => {
  it('is a no-op that never fails the request while SMTP is not set up', async () => {
    expect(await sendNotice(['someone@example.test'], { subject: 's', text: 't', html: '<p>t</p>' })).toBe(false)
    expect(await sendNotice([], { subject: 's', text: 't', html: '' })).toBe(false)
    const t = await raise('bgUserA1a')
    expect(t.status).toBe(201)
    expect((await comment('superAdmin', t.body.data.id, 'Hello')).status).toBe(201)
    expect((await change('superAdmin', t.body.data.id, { status: 'RESOLVED' })).status).toBe(200)
  })

  it('survives a mailer that throws, and still writes the bell entries', async () => {
    const t = (await raise('bgUserA1a')).body.data
    await prisma.alertEvent.deleteMany()
    const events = await prisma.ticketEvent.findMany({ where: { ticketId: t.id } })
    const boom = () => { throw new Error('SMTP down') }
    const out = await notifyTicket({ ticketId: t.id, actor: { ...fx.users.bgUserA1a, role: 'BG_USER' }, events, send: boom })
    expect(out.notified).toBe(1)
    await expect(out.mailDone).resolves.toBeDefined()
    expect(await notices()).toHaveLength(1)
  })

  it('sends staff and customer their own copy, with the extra address on a new ticket', async () => {
    await makeStaff('ggbAdminB')
    const t = (await raise('bgUserA1a')).body.data
    const created = await prisma.ticketEvent.findMany({ where: { ticketId: t.id } })
    const sent = []
    const send = async (to, mail) => { sent.push({ to, mail }); return true }

    const fresh = await notifyTicket({
      ticketId: t.id, actor: { ...fx.users.bgUserA1a, role: 'BG_USER' }, events: created, isNew: true, send, extra: ['desk@example.test'],
    })
    await fresh.mailDone
    expect(sent).toHaveLength(1)
    expect(sent[0].to.sort()).toEqual(['desk@example.test', 'ggbb@fleetmax.test', 'super@fleetmax.test'].sort())
    expect(sent[0].mail.subject).toBe(`New Ticket: TKT-0001 ${NEW.title}`)

    // A staff comment goes to the creator, who gets the customer's copy.
    sent.length = 0
    await comment('superAdmin', t.id, 'Internal: check the account', true)
    await comment('superAdmin', t.id, 'We are looking at it')
    const events = await prisma.ticketEvent.findMany({ where: { ticketId: t.id, kind: 'COMMENT', internal: false } })
    const out = await notifyTicket({ ticketId: t.id, actor: { ...fx.users.superAdmin, role: 'SUPER_ADMIN' }, events, send })
    await out.mailDone
    expect(sent.map(s => s.to)).toEqual([['hassan@alhabtoorlog.ae']])
    const mail = sent[0].mail
    expect(mail.subject).toBe(`Ticket Update: TKT-0001 ${NEW.title}`)
    for (const part of [mail.text, mail.html]) {
      expect(part).toContain('We are looking at it')
      expect(part).not.toContain('check the account')
      expect(part).not.toContain('Sana')
      expect(part).not.toContain('Internal')
      expect(part).not.toContain('internal')
    }
  })
})

describe('the e-mail text', () => {
  const ticket = { number: 'TKT-0007', title: 'Map <blank>', type: 'ISSUE', impact: 'HIGH', status: 'OPEN', vehicle: { label: 'FL-01 - PLATE-1' }, area: 'Live Map', createdByName: 'Hassan', assignedToName: null }
  const comments = Array.from({ length: 5 }, (_, i) => ({ authorName: `A${i}`, body: `body ${i}`, internal: i === 0, createdAt: new Date(2026, 11, 24, 10, i) }))
  const events = Array.from({ length: 8 }, (_, i) => ({ text: `entry ${i}`, createdAt: new Date(2026, 11, 24, 10, i) }))

  it('follows the Outlook layout: information, latest 3 comments, latest 5 changes, a link', () => {
    const m = buildTicketMail({ ticket, comments, events, headline: 'Sana added a comment', link: 'https://app.example.test/support/tickets/abc' })
    expect(m.subject).toBe('Ticket Update: TKT-0007 Map <blank>')
    const order = ['Ticket Information', 'Ticket Comment Log', 'Ticket Update Log', 'Open the ticket: https://app.example.test/support/tickets/abc']
    const at = order.map(s => m.text.indexOf(s))
    expect(at.every(i => i >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    for (const line of ['ID: TKT-0007', 'Type: Issue report', 'Impact: High', 'Status: Open', 'Vehicle: FL-01 - PLATE-1', 'Created by: Hassan', 'Assigned to: Not assigned yet']) expect(m.text).toContain(line)
    expect(m.text.match(/^body \d$/gm)).toHaveLength(3)
    expect(m.text.match(/^.* {2}entry \d$/gm)).toHaveLength(5)
    expect(m.text).toContain('(internal note)')
  })

  it('escapes what people typed and leaves the link out when the app address is unknown', () => {
    const m = buildTicketMail({ ticket, comments: [{ ...comments[1], body: '<script>alert(1)</script>' }], events, headline: 'h' })
    expect(m.html).not.toContain('<script>')
    expect(m.html).toContain('&lt;script&gt;')
    expect(m.html).toContain('Map &lt;blank&gt;')
    expect(m.text).not.toContain('Open the ticket')
    expect(m.html).not.toContain('Open the ticket')
  })

  it('writes the update log in plain words', () => {
    const t = { createdById: 'u1' }
    const staff = { staff: true }
    const e = (kind, fromValue, toValue, extra = {}) => eventJson({ id: 'e', kind, fromValue, toValue, actorId: 's', actorName: 'Sana', internal: false, createdAt: new Date(), ...extra }, t, staff).text
    expect(e('STATUS', 'IN_PROGRESS', 'WAITING_ON_CUSTOMER')).toBe('Sana changed the status from In progress to Waiting on customer')
    expect(e('IMPACT', 'LOW', 'CRITICAL')).toBe('Sana changed the impact from Low to Critical')
    expect(e('ASSIGNEE', null, 'Omar')).toBe('Sana changed the assignee from nobody to Omar')
    expect(e('COMMENT', null, null, { internal: true })).toBe('Sana added an internal note')
    expect(e('CREATED', null, null)).toBe('Sana created the ticket')
  })

  it('shows a customer the ticket without who is assigned', () => {
    const row = { id: 't', number: 7, type: 'ISSUE', impact: 'LOW', status: 'OPEN', title: 'x', description: 'y', createdById: 'u1', createdByName: 'Hassan', assignedToId: 's1', assignedToName: 'Sana', createdAt: new Date(), updatedAt: new Date(), lastActivityAt: new Date() }
    expect(ticketJson(row, { staff: false, id: 'u1' })).toMatchObject({ assignedToName: 'Support team', assignedToId: null, mine: true })
    expect(ticketJson(row, { staff: true, id: 's1' })).toMatchObject({ assignedToName: 'Sana', assignedToId: 's1', mine: false })
  })
})
