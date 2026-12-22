/**
 * The road route of a journey (client 2026-11-24): "point A to point B, it
 * should draw the route and tell how long it takes". The best ROAD route
 * through the journey's stops: its line, and each leg's distance and driving
 * time. Like Google Maps (owner 2026-12-22, "Level A"), a start and a
 * destination also get up to two alternatives, and the planner can ask for the
 * fastest or the shortest road and avoid tolls, highways or ferries.
 *
 * Same providers as the Route Optimization matrix (lib/distanceProvider.js,
 * picked in Journey settings › routing):
 *
 *   ORS     OpenRouteService directions; OPENROUTESERVICE_API_KEY on the server.
 *           Free key. Also what an "Estimate" setting upgrades to when the key
 *           exists, because the key is only ever set to get road routes.
 *           Alternatives (`alternative_routes`), `preference` and
 *           `options.avoid_features` are all ORS features.
 *   OSRM    the client's own OSRM server (the address in Journey settings).
 *           Alternatives for a start and a destination; no route options.
 *   GOOGLE  Google Directions; GOOGLE_MAPS_API_KEY. Paid per request, so only
 *           when the client picks it in the settings AND sets the key. One route.
 *
 * Nothing set up, or the service fails: the ESTIMATE (straight legs × the road
 * factor, minutes at the planned speed) and `estimated: true`, so the form keeps
 * working and says so. Keys never leave the server.
 *
 * Answers are cached by the stops' rounded coordinates and the route options
 * (an edit that does not move a stop costs no call), so a free key's daily
 * limit lasts.
 */

import { haversineKm } from './routeOptimizer.js'
import { getJson, providerStatus, ORS_BASE } from './distanceProvider.js'
import { simplifyPath } from '../../../src/utils/journeyGeo.js'

/** Most points one request carries, by provider (a longer journey is estimated). */
export const MAX_POINTS = Object.freeze({ ORS: 50, OSRM: 100, GOOGLE: 27 })

/** Route options, as Google's: which road counts as best, and what to stay off. */
export const PREFERENCES = Object.freeze(['recommended', 'fastest', 'shortest'])
export const AVOIDABLE = Object.freeze(['tolls', 'highways', 'ferries'])
const ORS_AVOID = Object.freeze({ tolls: 'tollways', highways: 'highways', ferries: 'ferries' })

/** At most this many routes (the best one + alternatives), as ORS allows. */
export const MAX_ROUTES = 3
/**
 * The public ORS computes alternatives only when the straight line between the
 * two points is within 100 km (its "maximum distance for alternative routes").
 * Asking past that only costs a call and an error, so it is not asked. A
 * self-hosted ORS (OPENROUTESERVICE_URL) has its own limit and is always asked.
 */
export const ORS_ALT_MAX_KM = 100
const PUBLIC_ORS = /api\.heigit\.org|api\.openrouteservice\.org/.test(ORS_BASE)

export const NOTE_VIA_STOPS = 'Alternatives are shown for a start and destination only.'
export const NOTE_TOO_LONG = `Alternatives are offered for routes up to about ${ORS_ALT_MAX_KM} km.`

const CACHE_TTL_MS = 6 * 3600_000
const CACHE_MAX = 300
const cache = new Map() // key -> { at, value }

export function __clearRoadRouteCache() {
  cache.clear()
}

const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d

/** Which provider a road route uses for these settings, or null (estimate). */
export function routeProvider(routing) {
  const ready = providerStatus(routing)
  const want = routing?.provider ?? 'ESTIMATE'
  if (want === 'ESTIMATE') return ready.ORS ? 'ORS' : null
  return ready[want] ? want : null
}

/** Straight legs × the road factor, minutes at `speedKmh`. */
export function estimateRoute(points, { roadFactor = 1.3, speedKmh = 70 } = {}) {
  const legs = []
  for (let i = 1; i < points.length; i++) {
    const km = haversineKm(points[i - 1], points[i]) * roadFactor
    legs.push({ distanceKm: round(km, 2), durationMin: km > 0 ? Math.max(1, Math.round((km / Math.max(5, speedKmh)) * 60)) : 0 })
  }
  return {
    geometry: points.map(p => [p.lat, p.lng]),
    legs,
    distanceKm: round(legs.reduce((s, l) => s + l.distanceKm, 0), 1),
    durationMin: legs.reduce((s, l) => s + l.durationMin, 0),
  }
}

/** The options as the cache and the answer see them: known values only, sorted, no repeats. */
export function normaliseOptions({ preference, avoid } = {}) {
  return {
    preference: PREFERENCES.includes(preference) ? preference : 'recommended',
    avoid: [...new Set((Array.isArray(avoid) ? avoid : []).filter(a => AVOIDABLE.includes(a)))].sort(),
  }
}

/**
 * "via <main road>": the named road a route drives longest on, from ORS's
 * steps (they come with every answer, so this costs nothing). Only a name in
 * Latin letters (OpenStreetMap often names UAE roads in Arabic only) or a road
 * number such as "E 11". null when there is nothing readable.
 */
export function mainRoad(segments) {
  const km = new Map()
  for (const seg of segments ?? []) {
    for (const st of seg?.steps ?? []) {
      const name = typeof st?.name === 'string' ? st.name.trim() : ''
      if (!name || name === '-' || !Number.isFinite(st.distance)) continue
      km.set(name, (km.get(name) ?? 0) + st.distance)
    }
  }
  const readable = name => {
    if (/^[\x20-\x7eÀ-ɏ]+$/.test(name)) return name
    const ref = name.match(/\b[EDS]\s?\d{1,3}\b/)
    return ref ? ref[0] : null
  }
  let best = null, bestKm = 0
  for (const [name, d] of km) {
    const r = readable(name)
    if (r && d > bestKm) { best = r; bestKm = d }
  }
  return best ? best.slice(0, 48) : null
}

// ── providers: each returns [{ geometry: [[lat, lng]], legs: [{ distanceKm, durationMin }], via? }],
//    the provider's own best route first ──

const orsFeature = f => {
  const segs = f?.properties?.segments
  if (!f || !Array.isArray(f.geometry?.coordinates) || !Array.isArray(segs)) return null
  return {
    geometry: f.geometry.coordinates.map(c => [c[1], c[0]]),
    legs: segs.map(s => ({ distanceKm: (s.distance ?? 0) / 1000, durationMin: (s.duration ?? 0) / 60 })),
    via: mainRoad(segs),
  }
}

/** The request body ORS gets (exported for the tests: what is sent is the contract). */
export function orsBody(points, { preference, avoid }, alternatives) {
  return {
    coordinates: points.map(p => [p.lng, p.lat]),
    // Snap every stop to the nearest road, however far (a stop in a yard or a field).
    radiuses: points.map(() => -1),
    preference,
    ...(avoid.length ? { options: { avoid_features: avoid.map(a => ORS_AVOID[a]) } } : {}),
    ...(alternatives ? { alternative_routes: { target_count: MAX_ROUTES, share_factor: 0.6, weight_factor: 1.6 } } : {}),
    // No `instructions: false`: ORS then leaves out `segments`, the per-leg distance and time.
  }
}

async function orsCall(points, options, alternatives) {
  const j = await getJson(`${ORS_BASE}/v2/directions/driving-car/geojson`, {
    method: 'POST',
    headers: { Authorization: process.env.OPENROUTESERVICE_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(orsBody(points, options, alternatives)),
  })
  const routes = (j?.features ?? []).map(orsFeature)
  if (!routes[0]) throw new Error('no route in the answer')
  return routes.filter(Boolean)
}

/**
 * Did ORS refuse the alternatives themselves (too long, more than two points,
 * not with these options) rather than fail? Then the same request without them
 * is the answer. A refused key, a spent quota or a service that is down is not
 * asked twice: that is the estimate.
 */
const altRefused = err => Number.isFinite(err?.status) && ![401, 403, 429].includes(err.status) && err.status < 502

async function orsRoute(points, options, alternatives) {
  if (!alternatives) return orsCall(points, options, false)
  try {
    return await orsCall(points, options, true)
  } catch (err) {
    if (!altRefused(err)) throw err
    // Silently the one best route, as before: no error for the planner.
    return orsCall(points, options, false)
  }
}

async function osrmRoute(points, url, alternatives) {
  const coords = points.map(p => `${p.lng},${p.lat}`).join(';')
  // OSRM finds alternatives for two points only (and may find none).
  const j = await getJson(`${url}/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=false&alternatives=${alternatives ? MAX_ROUTES - 1 : 'false'}`)
  if (j.code !== 'Ok' || !j.routes?.[0]) throw new Error(j.message || j.code || 'no route in the answer')
  return j.routes.map(r => ({
    geometry: (r.geometry?.coordinates ?? []).map(c => [c[1], c[0]]),
    legs: (r.legs ?? []).map(l => ({ distanceKm: (l.distance ?? 0) / 1000, durationMin: (l.duration ?? 0) / 60 })),
    via: null,
  }))
}

/** Google's encoded polyline (precision 5) → [[lat, lng]]. */
export function decodePolyline(str) {
  const out = []
  let i = 0, lat = 0, lng = 0
  while (i < str.length) {
    for (const axis of [0, 1]) {
      let shift = 0, result = 0, b
      do {
        b = str.charCodeAt(i++) - 63
        result |= (b & 0x1f) << shift
        shift += 5
      } while (b >= 0x20 && i < str.length)
      const d = result & 1 ? ~(result >> 1) : result >> 1
      if (axis === 0) lat += d; else lng += d
    }
    out.push([lat / 1e5, lng / 1e5])
  }
  return out
}

async function googleRoute(points) {
  const key = process.env.GOOGLE_MAPS_API_KEY
  const at = p => `${p.lat},${p.lng}`
  const mid = points.slice(1, -1).map(at).join('|')
  const j = await getJson(
    `https://maps.googleapis.com/maps/api/directions/json?origin=${at(points[0])}&destination=${at(points[points.length - 1])}`
    + `${mid ? `&waypoints=${encodeURIComponent(mid)}` : ''}&mode=driving&key=${encodeURIComponent(key)}`
  )
  if (j.status !== 'OK' || !j.routes?.[0]) throw new Error(j.status || 'no route in the answer')
  const legs = j.routes[0].legs
  const geometry = []
  for (const leg of legs) for (const s of leg.steps ?? []) geometry.push(...decodePolyline(s.polyline?.points ?? ''))
  if (geometry.length < 2) geometry.push(...decodePolyline(j.routes[0].overview_polyline?.points ?? ''))
  return [{ geometry, legs: legs.map(l => ({ distanceKm: (l.distance?.value ?? 0) / 1000, durationMin: (l.duration?.value ?? 0) / 60 })), via: null }]
}

/** One provider route as the answer carries it: a light line and whole minutes. */
function tidy(r) {
  const geometry = simplifyPath(r.geometry, 15).map(p => [round(p[0], 5), round(p[1], 5)])
  const legs = r.legs.map(l => ({ distanceKm: round(l.distanceKm, 2), durationMin: Math.max(l.distanceKm > 0 ? 1 : 0, Math.round(l.durationMin)) }))
  return {
    geometry, legs, via: r.via ?? null,
    distanceKm: round(legs.reduce((s, l) => s + l.distanceKm, 0), 1),
    durationMin: legs.reduce((s, l) => s + l.durationMin, 0),
  }
}

/**
 * The routes in Google's order: fastest first. The provider's own best route
 * (the one the preference picked) is the selected one, wherever it lands; when
 * another road is quicker it says why it was picked ("Shortest" or
 * "Recommended") instead of being an "Alternative".
 * Returns { alternatives: [{ id, label, via, geometry, legs, distanceKm, durationMin }], selected }.
 */
const PICKED_LABEL = Object.freeze({ shortest: 'Shortest', recommended: 'Recommended' })

export function rankRoutes(routes, preference = 'recommended') {
  const list = routes.map((r, i) => ({ ...r, primary: i === 0 }))
  list.sort((a, b) => a.durationMin - b.durationMin || a.distanceKm - b.distanceKm)
  let n = 0
  const alternatives = list.map((r, i) => {
    const label = i === 0 ? 'Fastest' : r.primary && PICKED_LABEL[preference] ? PICKED_LABEL[preference] : `Alternative ${++n}`
    const { primary: _p, ...rest } = r
    return { id: `r${i}`, label, ...rest }
  })
  return { alternatives, selected: Math.max(0, list.findIndex(r => r.primary)) }
}

const cacheKey = (provider, points, options, alternatives) =>
  `${provider}|${options ? `${options.preference}|${options.avoid.join(',')}` : '-'}|${alternatives ? 'alt' : 'one'}|`
  + points.map(p => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join(';')

/**
 * The route through `points` ([{ lat, lng }, …] in order, 2 or more).
 *
 * Returns { geometry, legs, distanceKm, durationMin, provider, estimated, note,
 *           alternatives, selected, alternativesNote, options }:
 *   geometry … durationMin  the SELECTED route (what the single-route answer was)
 *   alternatives            every road route found, fastest first ([] for the estimate)
 *   selected                its index in `alternatives`
 *   alternativesNote        why there are none to choose from, when the planner should know
 *   options                 the route options the provider used (ORS), or null
 * Never throws for a provider problem: that is the estimate, with a note.
 */
export async function roadRoute(points, { routing, speedKmh = 70, preference, avoid } = {}) {
  const est = note => ({
    ...estimateRoute(points, { roadFactor: routing?.roadFactor ?? 1.3, speedKmh }),
    provider: 'ESTIMATE', estimated: true, note,
    alternatives: [], selected: 0, alternativesNote: null, options: null,
  })
  const provider = routeProvider(routing)
  if (!provider) {
    const want = routing?.provider ?? 'ESTIMATE'
    return est(want === 'ESTIMATE' ? 'Road routing is not set up' : `${want} is not set up on the server`)
  }
  if (points.length > MAX_POINTS[provider]) return est(`More than ${MAX_POINTS[provider]} points: the route is estimated`)

  // Only ORS takes the route options; for the others they would only split the cache.
  const options = provider === 'ORS' ? normaliseOptions({ preference, avoid }) : null
  const two = points.length === 2
  const tooLong = provider === 'ORS' && PUBLIC_ORS && two && haversineKm(points[0], points[1]) > ORS_ALT_MAX_KM
  const alternatives = two && provider !== 'GOOGLE' && !tooLong
  const alternativesNote = provider === 'GOOGLE' ? null : !two ? NOTE_VIA_STOPS : tooLong ? NOTE_TOO_LONG : null

  const key = cacheKey(provider, points, options, alternatives)
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return { ...hit.value, cached: true }

  try {
    const found = provider === 'ORS' ? await orsRoute(points, options, alternatives)
      : provider === 'OSRM' ? await osrmRoute(points, routing.osrmUrl, alternatives)
        : await googleRoute(points)
    const fits = x => x.geometry.length >= 2 && x.legs.length === points.length - 1
    // The provider's best route must match the stops; an odd alternative is only dropped.
    if (!fits(found[0])) throw new Error('the answer does not match the stops')
    const routes = found.filter(fits).slice(0, MAX_ROUTES).map(tidy)
    const ranked = rankRoutes(routes, options?.preference)
    const sel = ranked.alternatives[ranked.selected]
    const value = {
      geometry: sel.geometry, legs: sel.legs, distanceKm: sel.distanceKm, durationMin: sel.durationMin,
      provider, estimated: false, note: null,
      alternatives: ranked.alternatives, selected: ranked.selected,
      alternativesNote, options,
    }
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value)
    cache.set(key, { at: Date.now(), value })
    return value
  } catch (err) {
    return est(`${provider} did not answer (${err.message}), so the route is estimated`)
  }
}
