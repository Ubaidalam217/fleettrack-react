// Replay/History: fetch a device's raw message history from Flespi and turn it
// into a plottable, playable track. Same BASE_URL/HEADERS + defensive field
// reads as VehicleActivity.jsx's /messages call, scoped to one device.
import { BASE_URL, HEADERS } from '../hooks/flespiConfig'
import { API_URL } from '../data/mode'
import { statusColor } from './vehicleStatus'
import { isUffizioId, uffizioVehicleId } from './uffizioLive'

// Hard cap so one request can't ask Flespi for an unbounded reply. If a range
// hits the cap the track is silently incomplete, so callers should surface
// `truncated` rather than assume they got everything.
const MAX_MESSAGES = 3000

// Only the fields the track actually needs. Flespi otherwise returns every
// parameter the device reports (~29-34 per message) — on a 6h range that is
// 247KB of JSON to deliver 51KB of useful data.
const TRACK_FIELDS = [
  'position.latitude',
  'position.longitude',
  'position.speed',
  // Course over ground — rotates the replay car and feeds the Heading field on
  // the floating info card.
  'position.direction',
  'engine.ignition.status',
  'timestamp',
  // The trip list's restart-glitch check (usageReports.js ignitionGlitches).
  'external.powersource.voltage',
].join(',')

// Flespi's REST rate limit is per-account/per-minute, not per-endpoint, so a
// wide range can trip it purely from the number of chunk requests below. Fixed
// backoff schedule rather than a computed one — predictable wait times are
// easier to show the user than a jittered/computed value.
const RETRY_DELAYS_SEC = [30, 60, 120]

// One request per calendar day of range, sequential. Keeps each request's
// response small and, more importantly, keeps our own request rate low
// enough to avoid re-triggering the 429 that chunking exists to survive.
const CHUNK_SECONDS = 86400

// Thrown on cancel so callers can tell "the user pressed Cancel" apart from a
// real failure and stay silent instead of showing an error.
export function isAbortError(err) {
  return err?.name === 'AbortError'
}

function abortError() {
  const err = new Error('Cancelled')
  err.name = 'AbortError'
  return err
}

// Abortable sleep — the rate-limit countdown can run for two minutes, and a
// Cancel press has to land during it, not after it.
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      reject(abortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

// Mirrors useFlespiMQTT's vehicleStatus() classifier (Running/Idle/Stopped),
// minus the "Inactive" branch — that's a live-staleness concept that doesn't
// apply to a historic point that already has a timestamp in range.
export function pointStatus(ignition, speed) {
  if (ignition === true && (speed ?? 0) > 0) return 'Running'
  if (ignition === true && (speed ?? 0) === 0) return 'Idle'
  if (ignition === false) return 'Stopped'
  return 'NoData'
}

// Fetches one page, retrying on 429 with the fixed backoff schedule above.
// onStatus(text) is called with a user-friendly progress line for the UI —
// including a second-by-second retry countdown — never the raw HTTP error.
async function fetchWithRetry(url, onStatus, signal) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: HEADERS, signal })
    if (res.status !== 429) {
      if (!res.ok) {
        const err = new Error(`Could not load the data (error ${res.status}). Please try again.`)
        err.status = res.status
        throw err
      }
      return res.json()
    }

    if (attempt >= RETRY_DELAYS_SEC.length) {
      throw new Error('The server is busy. Please try again in a minute, or choose a shorter date range.')
    }
    const waitSec = RETRY_DELAYS_SEC[attempt]
    for (let remaining = waitSec; remaining > 0; remaining--) {
      onStatus?.(`Server busy — retrying in ${remaining}s...`)
      await sleep(1000, signal)
    }
  }
}

/**
 * Chunked, rate-limit-surviving raw /messages fetch for one device.
 *
 * Split out of fetchDeviceTrack so callers that need different fields — the
 * Movement Report wants mileage and GPS validity, which a map track does not —
 * reuse the same chunking and 429 backoff instead of copying it a third time.
 *
 * @param {number} deviceId
 * @param {number} fromTs    unix seconds, inclusive
 * @param {number} toTs      unix seconds, inclusive
 * @param {object} [opts]
 * @param {string} [opts.fields]     comma-separated Flespi field list
 * @param {function} [opts.onStatus] receives human-readable progress, never raw errors
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{messages: object[], truncated: boolean}>} ascending by timestamp
 */
export async function fetchDeviceMessages(deviceId, fromTs, toTs, opts = {}) {
  const { fields = TRACK_FIELDS, onStatus, signal } = opts
  // An Uffizio vehicle (client, 2026-11-25) has no Flespi device: its ~2-minute
  // samples come from our own copy, already in Flespi's message shape.
  if (isUffizioId(deviceId)) return fetchUffizioMessages(deviceId, fromTs, toTs, { onStatus, signal })

  const chunks = []
  for (let start = fromTs; start < toTs; start += CHUNK_SECONDS) {
    chunks.push([start, Math.min(start + CHUNK_SECONDS - 1, toTs)])
  }
  if (chunks.length === 0) chunks.push([fromTs, toTs])

  const allMsgs = []
  let truncated = false

  for (let i = 0; i < chunks.length; i++) {
    if (signal?.aborted) throw abortError()
    const [chunkFrom, chunkTo] = chunks[i]
    if (chunks.length > 1) onStatus?.(`Loading ${i + 1}/${chunks.length}...`)

    // Flespi takes from/to/count/fields inside a JSON `data` object. Passed as
    // top-level query params they are silently ignored — HTTP 200 with the
    // device's entire stored history (167 days / 37MB on this account), which
    // is what made every range behave identically and always look truncated.
    const data = JSON.stringify({
      from:   chunkFrom,
      to:     chunkTo,
      count:  MAX_MESSAGES,
      fields,
    })
    const url = `${BASE_URL}/gw/devices/${deviceId}/messages?data=${encodeURIComponent(data)}`
    const json = await fetchWithRetry(url, onStatus, signal)
    const msgs = json.result || []
    if (msgs.length >= MAX_MESSAGES) truncated = true
    allMsgs.push(...msgs)
  }

  allMsgs.sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))
  return { messages: allMsgs, truncated }
}

/**
 * An Uffizio vehicle's position samples (GET /api/live/uffizio/:id/messages):
 * about one every 2 minutes, in Flespi's message shape (timestamp,
 * position.*, engine.ignition.status, vehicle.mileage …). Up to 31 days a call.
 * @returns {Promise<{messages: object[], truncated: boolean}>}
 */
export async function fetchUffizioMessages(deviceId, fromTs, toTs, { onStatus, signal } = {}) {
  const id = encodeURIComponent(uffizioVehicleId(deviceId))
  const messages = []
  let truncated = false
  const SPAN = 31 * 86400
  for (let start = fromTs; start <= toTs; start += SPAN) {
    if (signal?.aborted) throw abortError()
    const end = Math.min(toTs, start + SPAN - 1)
    const json = await fetchWithRetry(`${API_URL}/api/live/uffizio/${id}/messages?from=${start}&to=${end}`, onStatus, signal)
    messages.push(...(json.result || []))
    if (json.truncated) truncated = true
  }
  return { messages, truncated }
}

/** Days fetched at once by fetchFleetMessages. */
const FLEET_CONCURRENCY = 4
/** Uffizio vehicles read at once by fetchFleetMessages (one request each). */
export const UFFIZIO_FLEET_CONCURRENCY = 4

/**
 * fetchDeviceMessages for a whole fleet: ONE request per day for every device.
 *
 * Flespi applies `count` per device on a multi-device selector, so a day of all
 * ten vehicles is a single request instead of ten. Measured on the Movement
 * Report: one day for ten vehicles took 6.9 s as ten sequential requests and
 * comes back in one ~1 s request. Days run FLEET_CONCURRENCY at a time — a day
 * for the whole fleet is ~1 MB, so four at once stays well inside Flespi's
 * 50 MiB/min account limit.
 *
 * @param {number[]} deviceIds
 * @returns {Promise<Map<number, {messages: object[], truncated: boolean}>>}
 *          every requested id is present, ascending by timestamp
 */
export async function fetchFleetMessages(deviceIds, fromTs, toTs, opts = {}) {
  const { fields = TRACK_FIELDS, onStatus, signal } = opts
  // Uffizio vehicles are read one by one from our own copy; the Flespi ones as before.
  const uffizio = deviceIds.filter(isUffizioId)
  if (uffizio.length) {
    const flespiIds = deviceIds.filter(id => !isUffizioId(id))
    // A few at a time: a company with hundreds of them would otherwise fire
    // hundreds of requests at once and starve the API's database pool.
    const own = new Array(uffizio.length)
    let next = 0
    const worker = async () => {
      for (let i = next++; i < uffizio.length; i = next++) {
        if (signal?.aborted) throw abortError()
        own[i] = await fetchUffizioMessages(uffizio[i], fromTs, toTs, { signal })
      }
    }
    const [rest] = await Promise.all([
      fetchFleetMessages(flespiIds, fromTs, toTs, opts),
      ...Array.from({ length: Math.min(UFFIZIO_FLEET_CONCURRENCY, uffizio.length) }, worker),
    ])
    uffizio.forEach((id, i) => rest.set(id, own[i]))
    return rest
  }
  // Only real Flespi device ids go in the URL, each once. One NaN / placeholder
  // in a multi-device list makes Flespi answer 404 for the whole request.
  const seen = new Set()
  deviceIds = deviceIds.filter(id => {
    const ok = id !== '' && id != null && Number.isFinite(Number(id)) && !seen.has(Number(id))
    if (ok) seen.add(Number(id))
    return ok
  })
  const byDevice = new Map(deviceIds.map(id => [id, { messages: [], truncated: false }]))
  if (!deviceIds.length) return byDevice

  const chunks = []
  for (let start = fromTs; start < toTs; start += CHUNK_SECONDS) {
    chunks.push([start, Math.min(start + CHUNK_SECONDS - 1, toTs)])
  }
  if (chunks.length === 0) chunks.push([fromTs, toTs])

  // `device.id` tells the devices apart in a multi-device answer.
  const withId = fields.split(',').includes('device.id') ? fields : `device.id,${fields}`
  const sortedIds = [...deviceIds].sort((a, b) => a - b)

  // One chunk for a list of devices. Flespi answers 404 (or 400 "device not
  // found") for the WHOLE list when any id is not a device it knows, so a failed
  // list is split in halves until the culprit stands alone: that one yields no
  // messages, the others keep theirs. A single device's other errors surface.
  const readChunk = async (idList, data) => {
    try {
      const json = await fetchWithRetry(
        `${BASE_URL}/gw/devices/${idList.join(',')}/messages?data=${encodeURIComponent(data)}`,
        onStatus,
        signal
      )
      return json.result || []
    } catch (err) {
      if (err?.status !== 404 && err?.status !== 400) throw err
      if (idList.length === 1) {
        if (err.status === 404) return []
        throw err
      }
      const mid = Math.ceil(idList.length / 2)
      const parts = await Promise.all([readChunk(idList.slice(0, mid), data), readChunk(idList.slice(mid), data)])
      return parts.flat()
    }
  }

  let cursor = 0
  let done = 0
  const worker = async () => {
    for (;;) {
      if (signal?.aborted) throw abortError()
      const i = cursor++
      if (i >= chunks.length) return
      const [chunkFrom, chunkTo] = chunks[i]
      const data = JSON.stringify({ from: chunkFrom, to: chunkTo, count: MAX_MESSAGES, fields: withId })
      const result = await readChunk(sortedIds, data)
      const perDevice = new Map()
      for (const m of result) {
        const entry = byDevice.get(m['device.id'])
        if (!entry) continue
        entry.messages.push(m)
        perDevice.set(m['device.id'], (perDevice.get(m['device.id']) ?? 0) + 1)
      }
      for (const [id, n] of perDevice) if (n >= MAX_MESSAGES) byDevice.get(id).truncated = true
      done += 1
      if (chunks.length > 1) onStatus?.(`Loading ${done}/${chunks.length}...`)
    }
  }
  await Promise.all(Array.from({ length: Math.min(FLEET_CONCURRENCY, chunks.length) }, worker))

  // Days arrive out of order from the pool; every consumer walks consecutive pairs.
  for (const entry of byDevice.values()) {
    entry.messages.sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))
  }
  return byDevice
}

// The replay also lists its trips (utils/replayTrips.js), measured with the
// Trip Report's distance rule — which wants the odometer and the fix validity
// to agree with that report's kilometres. Two small fields; the rest of
// TRACK_FIELDS' callers do not need them. ibutton.code names each trip's
// driver the way the Trip Report does (utils/driverAtTime.js).
// can.fuel.volume: the replay's fuel line for a tracker with no fuel set up (utils/replayFuel.js).
const REPLAY_TRACK_FIELDS = `${TRACK_FIELDS},vehicle.mileage,position.valid,ibutton.code,can.fuel.volume`

// fromTs/toTs are unix seconds. Returns { points, truncated }; points are
// sorted ascending by timestamp and filtered to those with a position.
// onStatus(text), if given, receives human-readable progress (chunk position
// and any rate-limit retry countdown) — not raw errors.
export async function fetchDeviceTrack(deviceId, fromTs, toTs, onStatus) {
  const { messages, truncated } = await fetchDeviceMessages(deviceId, fromTs, toTs, {
    fields: REPLAY_TRACK_FIELDS,
    onStatus,
  })

  const points = messages
    .map(m => {
      const lat = m['position.latitude'] ?? m.lat ?? null
      const lng = m['position.longitude'] ?? m.lng ?? null
      if (lat == null || lng == null) return null

      const speed    = m['position.speed'] ?? m['gps.speed'] ?? m.speed ?? 0
      const heading  = m['position.direction'] ?? m.direction ?? null
      const ignition = m['engine.ignition.status'] ?? m.ignition ?? null
      const ts       = m.timestamp ?? null
      // Only read by the trip list's distance; absent on devices without them.
      const mileage  = m['vehicle.mileage'] ?? null
      const valid    = m['position.valid']
      const volt     = m['external.powersource.voltage'] ?? null
      const ibutton  = typeof m['ibutton.code'] === 'string' ? m['ibutton.code'] : null

      const canFuel  = m['can.fuel.volume']
      const fuelL    = typeof canFuel === 'number' && canFuel > 0 ? canFuel : null

      return { lat, lng, speed, heading, ignition, ts, mileage, valid, volt, ibutton, fuelL, status: pointStatus(ignition, speed) }
    })
    .filter(Boolean)
    .sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0))

  return { points, truncated }
}

// react-leaflet has no multi-color single Polyline, so a colored trail means
// one <Polyline> per color run. One per *point pair* would also work but costs
// a Leaflet layer and an SVG path per pair — 385 of them on a routine 6h
// track. Merging consecutive same-status points into a single run drops that
// to 65 for identical output, and keeps the per-tick re-render cheap.
//
// Runs overlap by one point (each run ends on the first point of the next) so
// the trail has no visual gaps at the color boundaries.
export function buildSegments(points) {
  if (points.length < 2) return []

  const segments = []
  let start = 0

  for (let i = 1; i < points.length; i++) {
    if (points[i].status !== points[start].status) {
      // Pairs start..i-1 all carry points[start].status, so the run spans
      // points start..i — ending on i (not i-1) is what closes the gap.
      segments.push({
        key: start,
        positions: points.slice(start, i + 1).map(p => [p.lat, p.lng]),
        color: statusColor(points[start].status),
      })
      start = i
    }
  }

  // Trailing run. Skipped when start is already the last point, which happens
  // when the final point's status differs — that pair was emitted above, and a
  // one-point Polyline would be an invisible layer.
  if (start < points.length - 1) {
    segments.push({
      key: start,
      positions: points.slice(start).map(p => [p.lat, p.lng]),
      color: statusColor(points[start].status),
    })
  }

  return segments
}
