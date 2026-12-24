/**
 * Support tickets (client, 2026-12-24: "Ticketing system"): the words the pages
 * use, the checks the new-ticket form makes before it asks the server, and the
 * calls to /api/tickets (server/src/routes/tickets.js).
 *
 * The server decides who may see and change what; the page only hides what an
 * account cannot use. Real mode only: the demo build has no server to keep a
 * ticket (TICKETS_AVAILABLE).
 */

import { IS_REAL } from './mode.js'
import { ApiError, request } from './http.js'

export const TICKETS_AVAILABLE = IS_REAL

export const MAX_TITLE = 100
export const MAX_DESCRIPTION = 5000
export const MAX_AREA = 80

/** What the ticket is about: the three cards of the new-ticket form. */
export const TICKET_TYPES = [
  { value: 'ISSUE', label: 'Issue report', help: 'Something is not working or looks wrong.' },
  { value: 'SERVICE_REQUEST', label: 'Service request', help: 'You need something done or changed.' },
  { value: 'QUESTION', label: 'Technical question', help: 'You want to know how something works.' },
]

export const IMPACTS = [
  { value: 'LOW', label: 'Low', help: 'A general question. Nothing is stopped.' },
  { value: 'MEDIUM', label: 'Medium', help: 'Some work is slower or harder.' },
  { value: 'HIGH', label: 'High', help: 'An important task cannot be done.' },
  { value: 'CRITICAL', label: 'Critical', help: 'Your whole fleet is affected.' },
]

export const STATUSES = [
  { value: 'OPEN', label: 'Open', tone: 'blue' },
  { value: 'IN_PROGRESS', label: 'In progress', tone: 'violet' },
  { value: 'WAITING_ON_CUSTOMER', label: 'Waiting on customer', tone: 'amber' },
  { value: 'RESOLVED', label: 'Resolved', tone: 'green' },
  { value: 'CLOSED', label: 'Closed', tone: 'grey' },
]

const labelIn = (list, value) => list.find(x => x.value === value)?.label ?? ''
export const typeLabel = v => labelIn(TICKET_TYPES, v)
export const impactLabel = v => labelIn(IMPACTS, v)
export const statusLabel = v => labelIn(STATUSES, v)
export const statusTone = v => STATUSES.find(s => s.value === v)?.tone ?? 'grey'
export const impactTone = v => ({ LOW: 'grey', MEDIUM: 'blue', HIGH: 'amber', CRITICAL: 'red' })[v] ?? 'grey'

// ── the new-ticket form ──────────────────────────────────────────────────────

export const emptyTicketForm = () => ({ type: '', impact: 'LOW', vehicleId: '', area: '', title: '', description: '' })

/**
 * The form's values, checked. Returns { errors, values }: errors is a
 * { field: message } map (empty = fine) and values is what to send.
 */
export function checkTicketForm(form) {
  const errors = {}
  const title = String(form.title ?? '').trim()
  const description = String(form.description ?? '').trim()
  const area = String(form.area ?? '').trim()
  if (!TICKET_TYPES.some(t => t.value === form.type)) errors.type = 'Choose what kind of ticket this is'
  if (!IMPACTS.some(i => i.value === form.impact)) errors.impact = 'Choose the impact'
  if (!title) errors.title = 'Enter a title'
  else if (title.length > MAX_TITLE) errors.title = `The title can be at most ${MAX_TITLE} characters`
  if (!description) errors.description = 'Describe what happened or what you need'
  else if (description.length > MAX_DESCRIPTION) errors.description = `The description can be at most ${MAX_DESCRIPTION} characters`
  if (area.length > MAX_AREA) errors.area = `This can be at most ${MAX_AREA} characters`
  return {
    errors,
    values: { type: form.type, impact: form.impact, title, description, vehicleId: form.vehicleId || null, area: area || null },
  }
}

/** "12 / 100", for the counter under the title. */
export const titleCounter = title => `${String(title ?? '').length} / ${MAX_TITLE}`

// ── the list ────────────────────────────────────────────────────────────────

/**
 * The filter chips. A customer's "Waiting on me" is the status the staff set
 * when they need an answer; staff read the same status as "Waiting on customer".
 */
export function ticketChips(staff) {
  return [
    { key: 'all', label: 'All', status: '' },
    { key: 'open', label: 'Open', status: 'OPEN' },
    { key: 'progress', label: 'In progress', status: 'IN_PROGRESS' },
    { key: 'waiting', label: staff ? 'Waiting on customer' : 'Waiting on me', status: 'WAITING_ON_CUSTOMER' },
    { key: 'resolved', label: 'Resolved', status: 'RESOLVED' },
    { key: 'closed', label: 'Closed', status: 'CLOSED' },
  ]
}

/** What staff may narrow the list to: every ticket, or the ones assigned to them. */
export const STAFF_SCOPES = [
  { key: 'all', label: 'All tickets' },
  { key: 'mine', label: 'Mine' },
]

/** The chip, scope, search and page → the query of GET /api/tickets. */
export function listQuery({ chip = 'all', scope = 'all', q = '', page = 1, pageSize = 25, staff = false } = {}) {
  const status = ticketChips(staff).find(c => c.key === chip)?.status ?? ''
  return {
    status,
    // For staff, "Mine" is what is assigned to them.
    assigned: staff && scope === 'mine' ? 'me' : '',
    q: String(q ?? '').trim(),
    page,
    pageSize,
  }
}

export const ticketPath = id => `/support/tickets/${id}`
export const TICKETS_PATH = '/support/tickets'

/** How many pages of `pageSize` hold `total` rows (at least one). */
export const pageCount = (total, pageSize) => Math.max(1, Math.ceil((Number(total) || 0) / pageSize))

// ── what an account may do on a ticket ─────────────────────────────────────

/** The person who raised it (and not staff) may close an unclosed ticket. */
export const canClose = (ticket, viewer) => !viewer?.staff && !!viewer?.creator && ticket?.status !== 'CLOSED'
/** …and open a resolved or closed one again. */
export const canReopen = (ticket, viewer) => !viewer?.staff && !!viewer?.creator && (ticket?.status === 'RESOLVED' || ticket?.status === 'CLOSED')

/** The message to show for a failed call: the server's own, which is written for the person. */
export function ticketErrorMessage(err, fallback = 'Could not reach the server. Please try again.') {
  if (err instanceof ApiError && err.message) return err.message
  return fallback
}

// ── calls ───────────────────────────────────────────────────────────────────

/** @returns {Promise<{ data: object[], total: number, page: number, pageSize: number, staff: boolean }>} */
export const listTickets = (query, signal) => request('/api/tickets', { query, unwrap: false, signal })
export const getTicket = (id, signal) => request(`/api/tickets/${encodeURIComponent(id)}`, { signal })
export const createTicket = values => request('/api/tickets', { method: 'POST', body: values })
export const addTicketComment = (id, body, internal = false) =>
  request(`/api/tickets/${encodeURIComponent(id)}/comments`, { method: 'POST', body: { body, internal } })
export const updateTicket = (id, patch) => request(`/api/tickets/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch })
export const listTicketStaff = () => request('/api/tickets/staff')
