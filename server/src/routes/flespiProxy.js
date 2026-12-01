/**
 * /api/flespi/proxy/* — every Flespi call the app makes, through ONE token.
 *
 * Before this route each signed-in user was minted their own limited Flespi token
 * (lib/flespiGrant.js), so the Flespi account filled up with tokens — one per
 * login — and the client asked for a single key. Now the browser never holds a
 * Flespi token at all: it calls this route with its normal login JWT, and the
 * server forwards the request with the one Master token from server/.env.
 *
 * The scoping the per-user tokens used to give is enforced here instead:
 *   - only `gw/devices/...` paths are reachable;
 *   - `gw/devices/all/...` is rewritten to the caller's own device ids, so the
 *     answer never contains another tenant's vehicle (a Super Admin keeps `all`);
 *   - an explicit id list must be entirely inside the caller's scope, else 404 —
 *     the same "not found" any other out-of-scope record gets;
 *   - writes (PUT) are allowed only for roles that may write, and only to a device
 *     itself (vehicle master metadata) or one of its settings (the Poll command),
 *     of a vehicle the caller owns — not one merely shared into its scope.
 *
 * The device scope is the same one buildAcl() always computed for the token ACL,
 * so what each role can see through Flespi has not changed.
 *
 * Device Data Monitor (2026-11-16): every read answered here from our own copy
 * is counted as "local", and when our Flespi usage nears the plan's per-minute
 * limit (or Flespi has just answered 429) a browser read is held back with a
 * 429 "busy, retry" of our own — lib/trafficMonitor.js flespiGate — which the
 * browser already backs off on. Writes are never held back.
 */

import { Router } from 'express'
import { asyncHandler, HttpError, notFound } from '../lib/http.js'
import { buildAcl } from '../lib/flespiGrant.js'
import * as flespi from '../lib/flespi.js'
import { EXTRA_FIELDS, FIELD_MAP, messagesResponse, telemetryResponse } from '../lib/telemetry.js'
import { flespiGate, recordFlespiLocal, recordFlespiShed } from '../lib/trafficMonitor.js'

const router = Router()

const DEVICE_PATH = /^\/gw\/devices\/([^/]+)(\/.*)?$/
// PUT targets: the device object itself, or one named setting of it.
const WRITABLE_REST = /^(?:|\/settings\/[A-Za-z0-9_.-]+)$/

// The telemetry fields our copy holds. A request for any other field — or for
// `all`, as the vehicle panel's Parameters tab asks — goes to Flespi, which keeps
// every parameter the tracker sends.
const STORED_TELEMETRY = new Set(['timestamp', 'ident', ...Object.keys(FIELD_MAP), ...EXTRA_FIELDS])

function storedTelemetryOnly(rest) {
  const m = /^\/telemetry\/([^/]+)$/.exec(rest)
  if (!m) return false
  let fields
  try { fields = decodeURIComponent(m[1]).split(',') } catch { return false }
  return fields.every(f => STORED_TELEMETRY.has(f))
}

/** "all" or a comma list of numeric ids → null (all) or number[]; undefined if malformed. */
function parseSelector(selector) {
  if (selector === 'all') return null
  const parts = selector.split(',')
  const ids = parts.map(p => Number(p))
  if (!parts.length || ids.some(n => !Number.isInteger(n) || n <= 0)) return undefined
  return ids
}

router.use(
  asyncHandler(async (req, res) => {
    if (!flespi.isConfigured()) {
      throw new HttpError(503, 'Live tracking is not configured on this server')
    }

    const match = DEVICE_PATH.exec(req.path)
    if (!match) throw notFound('The tracker platform resource')
    const [, selector, rest = ''] = match

    const method = req.method.toUpperCase()
    if (method !== 'GET' && method !== 'PUT') throw new HttpError(405, 'Method not allowed')

    const requested = parseSelector(selector)
    if (requested === undefined) throw notFound('The tracker platform resource')

    const { deviceIds, writableDeviceIds, methods } = await buildAcl(req.scope)

    if (method === 'PUT') {
      if (!methods.includes('PUT')) throw new HttpError(403, 'Your account is read-only')
      if (!requested || requested.length !== 1 || !WRITABLE_REST.test(rest)) {
        throw new HttpError(403, 'This change is not allowed')
      }
    }

    // Narrow the selector to the caller's devices.
    let effective = selector
    if (deviceIds !== null) {
      if (requested === null) {
        if (deviceIds.length === 0) {
          // Nothing to show. Answered here rather than sent to Flespi, which has no
          // way to express "no devices" in a selector.
          res.json({ result: [] })
          return
        }
        effective = deviceIds.join(',')
      } else if (!requested.every(id => deviceIds.includes(id))) {
        throw notFound('Vehicle')
      }
    }
    // A vehicle shared into this account is seen, not changed: its tracker is
    // its owner's (lib/sharePolicy.js). Checked after the 404 above, so this
    // only ever names a vehicle the caller can already see.
    if (method === 'PUT' && writableDeviceIds && !writableDeviceIds.includes(requested[0])) {
      throw new HttpError(403, 'This vehicle is shared with you — only its owner can change it')
    }

    // Reads answered from our own copy when the Flespi webhook is delivering
    // (lib/telemetry.js): the live map's telemetry and the reports' messages.
    // Anything else, or our copy not covering it, still goes to Flespi.
    if (method === 'GET') {
      const ids = effective === 'all' ? null : effective.split(',').map(Number)
      let local = null
      if (storedTelemetryOnly(rest)) local = telemetryResponse(ids)
      else if (rest === '/messages') local = await messagesResponse(ids, req.query.data)
      if (local) {
        recordFlespiLocal(method, `/gw/devices/${effective}${rest}`)
        res.set('Cache-Control', 'no-store')
        res.set('X-FleetmaxX-Source', 'local')
        res.json(local)
        return
      }
      const busy = flespiGate(rest)
      if (busy) {
        recordFlespiShed(method, `/gw/devices/${effective}${rest}`)
        res.set('Retry-After', String(busy.retryAfter))
        res.set('Cache-Control', 'no-store')
        res.set('X-FleetmaxX-Source', 'held-back')
        res.status(429).json({ error: { message: busy.message, code: 'FLESPI_BUSY' } })
        return
      }
    }

    const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : ''
    const upstream = await flespi.forward(`/gw/devices/${effective}${rest}${query}`, {
      method,
      body: method === 'PUT' ? req.body ?? {} : undefined,
    })

    res.status(upstream.status)
    res.set('Content-Type', upstream.contentType)
    res.set('Cache-Control', 'no-store')
    res.send(upstream.text)
  })
)

export default router
