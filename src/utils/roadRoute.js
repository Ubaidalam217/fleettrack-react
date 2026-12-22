/**
 * Pure helpers of "Road route" in New Journey (client 2026-11-24): the best
 * road route through the stops comes from POST /api/journeys/route
 * (server/src/lib/roadRoute.js); these map its answer onto the form's stops.
 *
 * Owner 2026-12-22 ("like Google Maps", Level A): a start and a destination
 * get alternatives to pick from, the route options (fastest / shortest, avoid
 * tolls / highways / ferries), the routes' time labels on the map, and
 * dragging the line adds a via stop.
 */

import { closestOnSegment, cumulativeKm, distM, pointAt, project, stopsAlong } from './journeyGeo.js'

export const PROVIDER_LABEL = Object.freeze({ ORS: 'OpenRouteService', OSRM: 'OSRM', GOOGLE: 'Google Maps', ESTIMATE: 'estimate' })

// ── route options ──

export const PREFERENCE_LABEL = Object.freeze({ recommended: 'Recommended', fastest: 'Fastest', shortest: 'Shortest' })
export const AVOID_LABEL = Object.freeze({ tolls: 'Tolls', highways: 'Highways', ferries: 'Ferries' })
export const DEFAULT_ROUTE_OPTIONS = Object.freeze({ preference: 'recommended', avoid: Object.freeze([]) })

/** The options as the server takes them: known values only, sorted, no repeats. */
export function cleanRouteOptions(o) {
  return {
    preference: PREFERENCE_LABEL[o?.preference] ? o.preference : 'recommended',
    avoid: [...new Set((Array.isArray(o?.avoid) ? o.avoid : []).filter(a => AVOID_LABEL[a]))].sort(),
  }
}

/** Changes only when an option does (the form asks for a new route then). */
export const routeOptionsKey = o => { const c = cleanRouteOptions(o); return `${c.preference}|${c.avoid.join(',')}` }

export const isDefaultRouteOptions = o => routeOptionsKey(o) === routeOptionsKey(DEFAULT_ROUTE_OPTIONS)

// ── alternatives ──

/**
 * The routes to choose from in a route answer, fastest first. An answer from
 * before the alternatives (no `alternatives` field) is its one route. The
 * estimate has none.
 */
export function routeChoices(route) {
  if (!route || route.estimated) return []
  const alts = Array.isArray(route.alternatives)
    ? route.alternatives.filter(a => Array.isArray(a?.geometry) && a.geometry.length >= 2 && Array.isArray(a.legs))
    : []
  if (alts.length) return alts
  if (!Array.isArray(route.geometry) || route.geometry.length < 2) return []
  return [{ id: 'r0', label: 'Fastest', via: null, geometry: route.geometry, legs: route.legs ?? [], distanceKm: route.distanceKm, durationMin: route.durationMin }]
}

/**
 * The answer with route `index` as the selected one: its line, legs and totals
 * in the top-level fields, which is what the form applies and saves (as the
 * single-route answer always was). An index out of range keeps the server's pick.
 */
export function selectRoute(route, index) {
  const list = routeChoices(route)
  if (!list.length) return route
  const i = Number.isInteger(index) && index >= 0 && index < list.length ? index
    : Number.isInteger(route.selected) && route.selected >= 0 && route.selected < list.length ? route.selected : 0
  const r = list[i]
  return { ...route, alternatives: list, selected: i, geometry: r.geometry, legs: r.legs, distanceKm: r.distanceKm, durationMin: r.durationMin }
}

// ── the label bubble of each route ──

/** Closest distance in metres from point p to a line. */
function distToLine(p, line) {
  let best = Infinity
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i]
    // Cheap pre-check on the segment's ends; the exact projection only when it can matter.
    if (distM(a, p) - distM(a, b) > best) continue
    const { m } = closestOnSegment(a, b, p)
    if (m < best) best = m
  }
  return best
}

/**
 * Where a route's label goes: its midpoint, or (when that is on road the other
 * routes share) the nearest point around the middle that is its own, so two
 * labels never sit on the same stretch of road.
 */
export function labelPoint(geometry, others = [], { apartM = 300 } = {}) {
  if (!Array.isArray(geometry) || geometry.length < 2) return null
  const cum = cumulativeKm(geometry)
  const total = cum[cum.length - 1]
  const at = f => pointAt(geometry, total * f)
  const lines = others.filter(o => Array.isArray(o) && o.length >= 2)
  if (!lines.length) return at(0.5)
  for (const f of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
    const p = at(f)
    if (lines.every(l => distToLine(p, l) > apartM)) return p
  }
  return at(0.5)
}

/**
 * Which labels fit, in priority order (the selected route first): a label is
 * left out when its route is too small on screen to read (zoomed far out), when
 * it would sit under the map's controls or off the edge, or when it would
 * overlap a label already shown.
 *
 * items: [{ x, y, w, h, spanPx }] (x, y = the label's anchor in container pixels,
 * the box centred above it; spanPx = the route's size on screen).
 * reserved: [{ x, y, w, h }] boxes to keep clear (top-left x, y).
 * Returns the indices of the labels to show.
 */
export function pickLabels(items, { width, height, reserved = [], minSpanPx = 90, margin = 6 } = {}) {
  const shown = []
  const boxes = [...reserved]
  const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  items.forEach((it, i) => {
    if (!it || !Number.isFinite(it.x) || !Number.isFinite(it.y) || !(it.spanPx >= minSpanPx)) return
    const box = { x: it.x - it.w / 2, y: it.y - it.h - 4, w: it.w, h: it.h }
    if (box.x < margin || box.y < margin || box.x + box.w > width - margin || box.y + box.h > height - margin) return
    if (boxes.some(b => overlaps(box, b))) return
    boxes.push(box)
    shown.push(i)
  })
  return shown
}

// ── drag the line to add a via stop ──

/**
 * Where a via stop dragged off the route line goes in the stops list: in the
 * leg the line was grabbed on, so dragging the line between stop 2 and stop 3
 * puts the new stop between them (index 3). Never before the start or after
 * the destination: 1 … stops.length - 1.
 *
 * geometry: the route line [[lat, lng]]; stops: [{ lat, lng }] in order;
 * grab: [lat, lng] where the line was picked up.
 */
export function viaInsertIndex(geometry, stops, grab) {
  const n = Array.isArray(stops) ? stops.length : 0
  if (n < 2) return Math.max(1, n)
  if (!Array.isArray(geometry) || geometry.length < 2 || !Array.isArray(grab)) return n - 1
  const along = stopsAlong(geometry, stops)
  const g = project(geometry, cumulativeKm(geometry), grab, 0, { windowKm: Infinity, corridorM: Infinity }).alongKm
  for (let k = 1; k < n; k++) if (g < along[k]) return k
  return n - 1
}

/**
 * The stops with a via stop at `index` (from viaInsertIndex). It is passed
 * through, not visited for long: no stay. The leg it splits loses minutes the
 * planner typed for the whole leg (they no longer describe either half); road
 * minutes come back with the new route.
 */
export function insertViaStop(list, index, { lat, lng }, make = o => ({ ...o })) {
  const i = Math.max(1, Math.min(list.length - 1, index))
  const taken = new Set(list.map(s => String(s.name ?? '').trim()))
  let k = 1
  while (taken.has(`Via ${k}`)) k++
  const via = make({ lat, lng, name: `Via ${k}`, stayMin: 0 })
  const out = [...list.slice(0, i), via, ...list.slice(i)]
  const next = out[i + 1]
  if (next && next.legSource === 'MANUAL') out[i + 1] = { ...next, legDriveMin: null, legSource: 'SPEED' }
  return out
}

const finite = s => Number.isFinite(s?.lat) && Number.isFinite(s?.lng)

/** What a route needs: every stop placed, in order. null until then. */
export function routePoints(stops) {
  if (!Array.isArray(stops) || stops.length < 2 || !stops.every(finite)) return null
  return stops.map(s => ({ lat: s.lat, lng: s.lng }))
}

/** Changes only when a stop moves (about 1 m), not when a name, radius or stay is typed. */
export function routeKey(stops) {
  const pts = routePoints(stops)
  return pts ? pts.map(p => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join('|') : ''
}

const sameLeg = (s, min, src) => s.legDriveMin === min && s.legSource === src

/** Legs the road service set go back to the planned-speed estimate (the user's own minutes stay). */
export function clearRoadLegs(stops) {
  let changed = false
  const out = stops.map(s => {
    if (s.legSource !== 'ROUTING') return s
    changed = true
    return { ...s, legDriveMin: null, legSource: 'SPEED' }
  })
  return changed ? out : stops
}

/**
 * Each leg's drive minutes from the route (legSource ROUTING). A leg the user
 * typed (MANUAL) is kept. An estimated route sets nothing: the legs stay on
 * the planned speed, as before. Returns the same array when nothing changes.
 */
export function applyRoadLegs(stops, route) {
  if (!route || route.estimated || !Array.isArray(route.legs)) return clearRoadLegs(stops)
  let changed = false
  const out = stops.map((s, i) => {
    if (i === 0 || s.legSource === 'MANUAL') return s
    const leg = route.legs[i - 1]
    if (!leg || !Number.isFinite(leg.durationMin)) return s
    if (sameLeg(s, leg.durationMin, 'ROUTING')) return s
    changed = true
    return { ...s, legDriveMin: leg.durationMin, legSource: 'ROUTING' }
  })
  return changed ? out : stops
}

/** The small banner when the line is only straight legs: why, in the client's words. */
export function estimateBanner(note) {
  return `Estimated route - ${/not set up/i.test(note ?? 'not set up') ? 'road routing is not set up' : 'the road service did not answer'}`
}
