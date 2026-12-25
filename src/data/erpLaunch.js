/**
 * The sidebar's ERP entry: who sees it, and what a click does.
 *
 *   1. POST /api/erp-launch (server/src/routes/erpLaunch.js) answers a one-time
 *      ticket and the ERP address to send it to.
 *   2. The ticket goes to the ERP in a form POST, into the browser tab NAMED "erp"
 *      (client, 2026-12-24: the ERP opens in its own tab, and a second click
 *      comes back to that same tab instead of opening another). The tab is
 *      opened on the click itself, before the ticket call, so no popup blocker
 *      can swallow it; when the browser still refuses, the ERP opens in this tab.
 *      The ticket is in no address bar, history or Referer. The ERP redeems it
 *      with FleetmaxX and opens with its own session.
 *
 * The entry is only a convenience: the server refuses an account without ERP
 * access whatever the menu shows.
 */

import { ApiError, request } from './http.js'

export const ERP_NO_ACCESS = 'You do not have ERP access'
export const ERP_UNAVAILABLE = 'ERP is not available right now'
export const ERP_TOO_MANY = 'Too many attempts. Try again in a minute.'

/**
 * Show the entry? Only in real mode (the demo has no ERP behind it), and only
 * when the account's own session says so (erpAccess, worked out by the server:
 * a Super Admin always, a Group Global Admin when a Super Admin gave it ERP
 * access). Any other role never sees it, whatever the flag says (owner,
 * 2026-12-24; the server reads a stray flag as off too).
 */
export function showErpEntry({ isReal, user }) {
  return isReal === true && user?.erpAccess === true && (user.role === 'SUPER_ADMIN' || user.role === 'GGB_ADMIN')
}

/** The message to show under the entry for a failed launch. */
export function erpLaunchErrorMessage(err) {
  if (err instanceof ApiError) {
    if (err.status === 403 && err.code !== 'ACCOUNT_INACTIVE') return ERP_NO_ACCESS
    if (err.status === 429) return ERP_TOO_MANY
  }
  return ERP_UNAVAILABLE
}

/** An http(s) address, or null. Anything else is never navigated to. */
export function safeErpAction(action) {
  if (typeof action !== 'string' || !action) return null
  try {
    const u = new URL(action)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null
  } catch {
    return null
  }
}

/** The name of the browser tab the ERP lives in (the ERP's own links back use "fleetmaxx"). */
export const ERP_WINDOW = 'erp'

/**
 * Open (or find) the ERP tab. Called straight from the click so it counts as the user's own action.
 * An empty address leaves an existing "erp" tab alone and only brings it forward. null = the
 * browser refused or there is no window (tests).
 */
export function openErpWindow(win = typeof window === 'undefined' ? null : window) {
  try {
    const w = win?.open('', ERP_WINDOW)
    w?.focus?.()
    return w || null
  } catch {
    return null
  }
}

/** Post the ticket to the ERP, into the "erp" tab (or this tab when there is none). */
export function submitErpTicket(action, ticket, doc = document, intoErpTab = false) {
  const form = doc.createElement('form')
  form.method = 'POST'
  form.action = action
  form.target = intoErpTab ? ERP_WINDOW : '_self'
  form.style.display = 'none'
  const input = doc.createElement('input')
  input.type = 'hidden'
  input.name = 'ticket'
  input.value = ticket
  form.appendChild(input)
  doc.body.appendChild(form)
  form.submit()
  form.remove?.()
}

/** A tab we opened just now and could not use: close it only when it is still empty. */
function closeIfBlank(w) {
  try { if (w && w.location.href === 'about:blank') w.close() } catch { /* an existing ERP tab is cross-origin: leave it */ }
}

/**
 * Ask for a ticket and go. Resolves once the browser is on its way to the
 * ERP; throws an Error whose message is safe to show.
 */
export async function launchErp({ post = path => request(path, { method: 'POST' }), submit = submitErpTicket, open = openErpWindow } = {}) {
  const tab = open()
  let data
  try {
    data = await post('/api/erp-launch')
  } catch (err) {
    closeIfBlank(tab)
    throw new Error(erpLaunchErrorMessage(err))
  }
  const action = safeErpAction(data?.action)
  if (!action || typeof data?.ticket !== 'string' || !data.ticket) {
    closeIfBlank(tab)
    throw new Error(ERP_UNAVAILABLE)
  }
  submit(action, data.ticket, undefined, !!tab)
}
