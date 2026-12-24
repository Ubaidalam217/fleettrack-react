import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './http'
import {
  IMPACTS, MAX_AREA, MAX_DESCRIPTION, MAX_TITLE, STATUSES, TICKET_TYPES,
  addTicketComment, canClose, canReopen, checkTicketForm, createTicket, emptyTicketForm, getTicket, impactLabel,
  listQuery, listTicketStaff, listTickets, pageCount, statusLabel, ticketChips, ticketErrorMessage, ticketPath, titleCounter,
  typeLabel, updateTicket,
} from './tickets'

const filled = over => ({ ...emptyTicketForm(), type: 'ISSUE', impact: 'HIGH', title: 'Map is blank', description: 'Nothing shows up', ...over })

describe('the words', () => {
  it('names the three kinds, the four impacts and the five statuses in plain English', () => {
    expect(TICKET_TYPES.map(t => t.label)).toEqual(['Issue report', 'Service request', 'Technical question'])
    expect(TICKET_TYPES.every(t => t.help.length > 10)).toBe(true)
    expect(IMPACTS.map(i => i.label)).toEqual(['Low', 'Medium', 'High', 'Critical'])
    expect(STATUSES.map(s => s.label)).toEqual(['Open', 'In progress', 'Waiting on customer', 'Resolved', 'Closed'])
    expect(typeLabel('SERVICE_REQUEST')).toBe('Service request')
    expect(impactLabel('CRITICAL')).toBe('Critical')
    expect(statusLabel('WAITING_ON_CUSTOMER')).toBe('Waiting on customer')
    expect(statusLabel('NOPE')).toBe('')
  })

  it('names no vendor or internal system anywhere a client reads', () => {
    const all = JSON.stringify([TICKET_TYPES, IMPACTS, STATUSES])
    expect(all).not.toMatch(/flespi|uffizio|revofleet|prisma|teltonika/i)
  })
})

describe('checking the new-ticket form', () => {
  it('accepts a complete form and returns what to send', () => {
    const { errors, values } = checkTicketForm(filled({ title: '  Map is blank  ', vehicleId: 'v1', area: ' Live Map ' }))
    expect(errors).toEqual({})
    expect(values).toEqual({ type: 'ISSUE', impact: 'HIGH', title: 'Map is blank', description: 'Nothing shows up', vehicleId: 'v1', area: 'Live Map' })
  })

  it('sends no vehicle and no place when they are left empty', () => {
    expect(checkTicketForm(filled()).values).toMatchObject({ vehicleId: null, area: null })
    expect(checkTicketForm(filled({ vehicleId: '', area: '   ' })).values).toMatchObject({ vehicleId: null, area: null })
  })

  it('says in plain words what is missing, field by field', () => {
    const { errors } = checkTicketForm(emptyTicketForm())
    expect(errors).toEqual({
      type: 'Choose what kind of ticket this is',
      title: 'Enter a title',
      description: 'Describe what happened or what you need',
    })
    expect(checkTicketForm(filled({ title: '   ' })).errors.title).toBe('Enter a title')
    expect(checkTicketForm(filled({ impact: '' })).errors.impact).toBe('Choose the impact')
  })

  it('holds the title to 100 characters, the text to 5000 and the place to 80', () => {
    expect(checkTicketForm(filled({ title: 'x'.repeat(MAX_TITLE) })).errors).toEqual({})
    expect(checkTicketForm(filled({ title: 'x'.repeat(MAX_TITLE + 1) })).errors.title).toBe('The title can be at most 100 characters')
    expect(checkTicketForm(filled({ description: 'x'.repeat(MAX_DESCRIPTION + 1) })).errors.description).toMatch(/5000/)
    expect(checkTicketForm(filled({ area: 'x'.repeat(MAX_AREA + 1) })).errors.area).toMatch(/80/)
  })

  it('counts the title as the portal does: "n / 100"', () => {
    expect(titleCounter('')).toBe('0 / 100')
    expect(titleCounter(undefined)).toBe('0 / 100')
    expect(titleCounter('Map is blank')).toBe('12 / 100')
  })
})

describe('the list', () => {
  it('has the six chips, and words the waiting one for who is reading', () => {
    expect(ticketChips(false).map(c => c.label)).toEqual(['All', 'Open', 'In progress', 'Waiting on me', 'Resolved', 'Closed'])
    expect(ticketChips(true).map(c => c.label)).toEqual(['All', 'Open', 'In progress', 'Waiting on customer', 'Resolved', 'Closed'])
    expect(ticketChips(false).map(c => c.status)).toEqual(['', 'OPEN', 'IN_PROGRESS', 'WAITING_ON_CUSTOMER', 'RESOLVED', 'CLOSED'])
  })

  it('turns the chip, scope and search into the query', () => {
    expect(listQuery()).toEqual({ status: '', assigned: '', q: '', page: 1, pageSize: 25 })
    expect(listQuery({ chip: 'waiting', q: '  map ', page: 3 })).toMatchObject({ status: 'WAITING_ON_CUSTOMER', q: 'map', page: 3 })
    // "Mine" is for staff only: it means assigned to them.
    expect(listQuery({ scope: 'mine', staff: true }).assigned).toBe('me')
    expect(listQuery({ scope: 'mine', staff: false }).assigned).toBe('')
    expect(listQuery({ chip: 'nonsense' }).status).toBe('')
  })

  it('pages and links', () => {
    expect(pageCount(0, 25)).toBe(1)
    expect(pageCount(25, 25)).toBe(1)
    expect(pageCount(26, 25)).toBe(2)
    expect(pageCount('x', 25)).toBe(1)
    expect(ticketPath('abc')).toBe('/support/tickets/abc')
  })
})

describe('what the person who raised a ticket can do', () => {
  const creator = { staff: false, creator: true }
  it('closes an unclosed ticket and reopens a resolved or closed one', () => {
    expect(canClose({ status: 'OPEN' }, creator)).toBe(true)
    expect(canClose({ status: 'CLOSED' }, creator)).toBe(false)
    expect(canReopen({ status: 'RESOLVED' }, creator)).toBe(true)
    expect(canReopen({ status: 'CLOSED' }, creator)).toBe(true)
    expect(canReopen({ status: 'IN_PROGRESS' }, creator)).toBe(false)
  })
  it('leaves staff to their controls, and offers nothing to anyone else', () => {
    expect(canClose({ status: 'OPEN' }, { staff: true, creator: true })).toBe(false)
    expect(canReopen({ status: 'CLOSED' }, { staff: true, creator: true })).toBe(false)
    expect(canClose({ status: 'OPEN' }, { staff: false, creator: false })).toBe(false)
    expect(canClose({ status: 'OPEN' }, undefined)).toBe(false)
  })
})

describe('errors', () => {
  it("shows the server's own message, and a plain one for anything else", () => {
    expect(ticketErrorMessage(new ApiError(429, 'You have raised 20 tickets in the last hour.'))).toBe('You have raised 20 tickets in the last hour.')
    expect(ticketErrorMessage(new TypeError('x is undefined'))).toBe('Could not reach the server. Please try again.')
    expect(ticketErrorMessage(null, 'Could not load this ticket.')).toBe('Could not load this ticket.')
  })
})

describe('the calls', () => {
  afterEach(() => vi.unstubAllGlobals())
  const stub = (body = { data: {} }) => {
    const fetch = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify(body) }))
    vi.stubGlobal('fetch', fetch)
    return fetch
  }
  const last = fetch => {
    const [url, init] = fetch.mock.calls.at(-1)
    // The address without the server origin, so the test reads the same with or without VITE_API_URL in a local .env.
    return { url: String(url).replace(/^https?:\/\/[^/]+/, ''), method: init.method, body: init.body ? JSON.parse(init.body) : undefined }
  }

  it('lists with the whole answer, so the page gets the total and who is reading', async () => {
    const f = stub({ data: [{ id: 't1' }], total: 1, page: 1, pageSize: 25, staff: true })
    const res = await listTickets({ status: 'OPEN', q: '', page: 2 })
    expect(last(f)).toMatchObject({ method: 'GET', url: '/api/tickets?status=OPEN&page=2' })
    expect(res).toMatchObject({ total: 1, staff: true, data: [{ id: 't1' }] })
  })

  it('reads, creates, comments and changes', async () => {
    const f = stub({ data: { id: 't1', number: 'TKT-0001' } })
    expect(await getTicket('t1')).toMatchObject({ number: 'TKT-0001' })
    expect(last(f)).toMatchObject({ method: 'GET', url: '/api/tickets/t1' })

    await createTicket({ type: 'ISSUE', title: 'x' })
    expect(last(f)).toMatchObject({ method: 'POST', url: '/api/tickets', body: { type: 'ISSUE', title: 'x' } })

    await addTicketComment('t1', 'hello')
    expect(last(f)).toMatchObject({ method: 'POST', url: '/api/tickets/t1/comments', body: { body: 'hello', internal: false } })
    await addTicketComment('t1', 'note', true)
    expect(last(f).body.internal).toBe(true)

    await updateTicket('t1', { status: 'CLOSED' })
    expect(last(f)).toMatchObject({ method: 'PATCH', url: '/api/tickets/t1', body: { status: 'CLOSED' } })

    await listTicketStaff()
    expect(last(f)).toMatchObject({ method: 'GET', url: '/api/tickets/staff' })
  })

  it('keeps an odd id out of the address', async () => {
    const f = stub()
    await getTicket('a/b?c')
    expect(last(f).url).toBe('/api/tickets/a%2Fb%3Fc')
  })
})
