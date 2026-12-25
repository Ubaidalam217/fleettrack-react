/**
 * The HTTP boundary. Every real-mode request goes through request().
 *
 * Responsibilities, all in one place so no caller has to remember them:
 *  - prefix the base URL and attach the bearer token
 *  - unwrap the backend's { data } / { error } envelope
 *  - turn a failure into an ApiError carrying status + per-field details
 *  - raise the two session-level conditions (401, 428) as app-wide signals
 */

import { API_URL } from './mode.js'

/**
 * A failed request, with everything a form needs to render it.
 *
 * `details` is the backend's { field: message } map — see middleware/errors.js on
 * the server. Carrying it on the error (rather than making callers re-read the
 * response) is what lets a page do `catch (e) { setErrors(e.details) }` and get
 * "Already in use" under the right input.
 */
export class ApiError extends Error {
  constructor(status, message, details, code) {
    super(message || 'Request failed')
    this.name = 'ApiError'
    this.status = status
    this.details = details ?? null
    this.code = code ?? null
  }

  /** Not-found and out-of-scope are the same 404 — see the server's notFound(). */
  get isMissing() {
    return this.status === 404
  }

  get isForbidden() {
    return this.status === 403
  }

  /** Duplicate email / IMEI. */
  get isConflict() {
    return this.status === 409
  }
}

// ── Session signals ─────────────────────────────────────────────────────────
// http.js must not import session.js: session.js calls request() to log in, and
// the cycle would leave one of them half-initialised at module load. So the two
// session-level conditions are published as callbacks that session.js registers.
// That also keeps this module testable without a session at all.

let getToken = () => null
let onUnauthorized = () => {}
let onPasswordChangeRequired = () => {}

export function configureHttp(handlers) {
  if (handlers.getToken) getToken = handlers.getToken
  if (handlers.onUnauthorized) onUnauthorized = handlers.onUnauthorized
  if (handlers.onPasswordChangeRequired) onPasswordChangeRequired = handlers.onPasswordChangeRequired
}

/**
 * One API call.
 *
 * @param path    e.g. '/api/vehicles' — always starts with a slash
 * @param options { method, body, query, auth, unwrap, signal, share }
 *                `auth: false`   for login, which has no token yet.
 *                `unwrap: false` to get the whole response envelope.
 *                `share`         GETs of a few list paths share one answer between
 *                                callers (see "Sharing identical reads" below);
 *                                `false` opts out, a number opts in with that TTL.
 *
 * ── On `unwrap` ─────────────────────────────────────────────────────────────
 *
 * By default this returns `payload.data`, because almost every endpoint answers
 * `{ data }` and every caller would otherwise write `.data` itself.
 *
 * But a few endpoints put meaningful fields BESIDE `data` — /api/me/vehicles
 * returns `{ data, count, role }`, and the `role` is what tells the Live Map
 * whether to apply a filter at all. Unwrapping silently discarded it, and the
 * symptom was a Super Admin seeing one vehicle instead of the whole account: the
 * role read as undefined, so the "no filter for a Super Admin" branch never ran.
 *
 * So the option is explicit at the call site rather than being inferred. A
 * convenience that quietly drops fields is only convenient until it isn't.
 */
export function request(path, options = {}) {
  const { method = 'GET', body, query, auth = true, unwrap = true, signal, share } = options
  const url = buildUrl(path, query)
  const ttl = shareTtl(method, path, share)
  const payload =
    ttl === null
      ? fetchPayload(url, path, { method, body, auth, signal })
      : sharedPayload(url, path, { method, body, auth, signal, ttl })
  return payload.then(p => {
    if (!unwrap) return p
    return p?.data !== undefined ? p.data : p
  })
}

function buildUrl(path, query) {
  let url = `${API_URL}${path}`
  if (query) {
    // Undefined and '' are dropped rather than sent: `?bgId=` would reach the
    // server as an empty string and fail its min(1) validation, when what the
    // caller meant was "no filter".
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') params.set(k, String(v))
    }
    const qs = params.toString()
    if (qs) url += `?${qs}`
  }
  return url
}

// ── Sharing identical reads ─────────────────────────────────────────────────
// The Dashboard and the pages around it ask for the same few lists from several
// places at once (the alert list, the users, the fuel card, "my vehicles"). A
// GET to one of these paths is therefore SHARED: a second identical call made
// while the first is on its way waits for that one answer, and for a few
// seconds afterwards the same answer is handed out again instead of a new
// request. Every caller gets its own copy, so one cannot change what another
// reads. A failure is never kept, a write (POST/PUT/DELETE) forgets every kept
// answer, and the key includes the login token, so one account's answer is
// never handed to another. `share: false` opts a call out; `share: <ms>` opts
// any other GET in.

/** Paths whose GETs are shared, and for how long a finished answer is reused. */
const SHARE_RULES = [
  { re: /^\/api\/alert-events(\/|\?|$)/, ttlMs: 10_000 },
  { re: /^\/api\/users(\/|\?|$)/, ttlMs: 20_000 },
  { re: /^\/api\/fuel\/dashboard(\?|$)/, ttlMs: 20_000 },
  { re: /^\/api\/me\//, ttlMs: 20_000 },
]
const MAX_SHARED = 60

const inflight = new Map() // key -> Promise<payload>
const settled = new Map() // key -> { at, payload }

/** Milliseconds a finished answer is reused, or null when this call is not shared. */
function shareTtl(method, path, share) {
  if (method !== 'GET' || share === false) return null
  if (typeof share === 'number') return share
  return SHARE_RULES.find(r => r.re.test(path))?.ttlMs ?? null
}

const copyOf = payload => {
  if (payload === null || typeof payload !== 'object') return payload
  return typeof structuredClone === 'function' ? structuredClone(payload) : JSON.parse(JSON.stringify(payload))
}

/** Forget every kept answer (a sign-in or sign-out, or a test). Requests already on their way still finish. */
export function clearRequestCache() {
  settled.clear()
  inflight.clear()
}

function untilAborted(promise, signal) {
  if (!signal) return promise
  const aborted = () => Object.assign(new Error('Aborted'), { name: 'AbortError' })
  if (signal.aborted) return Promise.reject(aborted())
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(aborted())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

function sharedPayload(url, path, { method, body, auth, signal, ttl }) {
  const key = `${auth ? getToken() ?? '' : ''}|${method}|${url}|${body === undefined ? '' : JSON.stringify(body)}`
  const hit = settled.get(key)
  if (hit && Date.now() - hit.at < ttl) return Promise.resolve(copyOf(hit.payload))
  let pending = inflight.get(key)
  if (!pending) {
    // The shared request is never aborted by one caller's signal: the others
    // still want it. A caller that aborts just stops waiting.
    pending = fetchPayload(url, path, { method, body, auth, signal: undefined })
      .then(payload => {
        if (inflight.get(key) === pending) {
          settled.set(key, { at: Date.now(), payload })
          while (settled.size > MAX_SHARED) settled.delete(settled.keys().next().value)
        }
        return payload
      })
      .finally(() => { if (inflight.get(key) === pending) inflight.delete(key) })
    inflight.set(key, pending)
  }
  return untilAborted(pending, signal).then(copyOf)
}

/** One HTTP call; the whole response body (the envelope included), or an ApiError. */
async function fetchPayload(url, path, { method, body, auth, signal }) {
  const headers = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'

  if (auth) {
    const token = getToken()
    if (token) headers.Authorization = `Bearer ${token}`
  }

  let res
  try {
    res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      // Optional AbortSignal (a card that unmounts cancels its request); an abort is rethrown as is.
      signal,
    })
  } catch (err) {
    if (signal?.aborted) throw err
    // fetch only rejects on a network-level failure, and its own message is always
    // the useless "Failed to fetch" — so the original is deliberately discarded in
    // favour of one a user can act on (no server address: users see this).
    throw new ApiError(
      0,
      'Cannot reach FleetmaxX. Check your internet connection and try again.',
      null,
      'NETWORK'
    )
  }

  // 204 and an empty body are both legitimate successes with nothing to parse.
  const text = await res.text()
  let payload = null
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }

  if (res.ok) {
    // A write may have changed what a kept read says.
    if (method !== 'GET') settled.clear()
    return payload
  }

  const error = payload?.error ?? {}
  const apiError = new ApiError(
    res.status,
    error.message || `${method} ${path} failed (${res.status})`,
    error.details,
    error.code
  )

  /**
   * 428 — the account is still on the password it was handed. Raised before 401
   * so the gate wins: an account in this state has a perfectly valid token and
   * bouncing it to the login screen would be a loop it could never escape.
   */
  if (res.status === 428 || error.code === 'PASSWORD_CHANGE_REQUIRED') {
    onPasswordChangeRequired()
    throw apiError
  }

  /**
   * 401 — no token, expired, or the account is gone. The session is dead, so
   * every caller gets bounced to login rather than each one handling it.
   *
   * 403 deliberately does NOT log out: it means "you are who you say you are and
   * you may not do this", which is an error to show in place, not a session
   * failure. Logging out on 403 would eject a sub-user from the app for clicking
   * a button they should not have been shown.
   */
  if (res.status === 401) {
    onUnauthorized()
  }
  // The one 403 that IS a session failure: the account was switched to
  // Inactive while signed in. Every request would fail from now on.
  if (res.status === 403 && error.code === 'ACCOUNT_INACTIVE') {
    onUnauthorized('This account has been switched off. Ask your administrator to turn it back on.')
  }

  throw apiError
}

export const get = (path, query) => request(path, { query })
export const post = (path, body) => request(path, { method: 'POST', body })
export const put = (path, body) => request(path, { method: 'PUT', body })
export const del = path => request(path, { method: 'DELETE' })

/**
 * The message to show a user for any thrown error.
 *
 * Centralised because a raw ApiError message is written for a developer in a few
 * cases, and because a non-ApiError (a bug in our own code) must not render as
 * "undefined" in a toast.
 */
export function errorMessage(err, fallback = 'Something went wrong') {
  if (err instanceof ApiError) return err.message
  if (err?.message) return err.message
  return fallback
}
