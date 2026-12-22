/**
 * Reverse geocoding with a shared Postgres cache (the GeocodeCache table).
 *
 * The browser used to call Nominatim directly and cache in its own
 * localStorage, so every new machine — the client's included — re-did a
 * fleet-day's ~2,000 lookups at 1 per second. Here the cache is shared by
 * every user, and the throttle is process-wide, so the public Nominatim's
 * 1 request/second policy holds no matter how many people generate reports at
 * once.
 *
 * The geocoder is configurable (env GEOCODER_*): pointing it at a self-hosted
 * Nominatim/Photon with no interval and a few lanes is what turns "fill in the
 * addresses" from minutes into seconds.
 */

import env from '../env.js'
import prisma from '../prisma.js'

/** Same rounding as the frontend's geocodeKey(): 4 dp, ~11 m. */
export function geocodeKey(lat, lng) {
  return `${Number(lat).toFixed(4)},${Number(lng).toFixed(4)}`
}

// ── process-wide throttle ────────────────────────────────────────────────────
//
// Up to GEOCODER_CONCURRENCY lookups run at once, and no two START closer than
// GEOCODER_MIN_INTERVAL_MS apart. With the defaults (1 lane, 1100 ms) that is
// Nominatim's policy exactly.

let active = 0
let lastStart = 0
const waiting = []

function pump() {
  while (active < env.GEOCODER_CONCURRENCY && waiting.length) {
    const wait = lastStart + env.GEOCODER_MIN_INTERVAL_MS - Date.now()
    if (wait > 0) {
      setTimeout(pump, wait)
      return
    }
    lastStart = Date.now()
    active += 1
    const { task, resolve, reject } = waiting.shift()
    task().then(resolve, reject).finally(() => {
      active -= 1
      pump()
    })
  }
}

/** `front`: a person is waiting on this one (an address search), so it jumps the report queue. */
function throttled(task, { front = false } = {}) {
  return new Promise((resolve, reject) => {
    waiting[front ? 'unshift' : 'push']({ task, resolve, reject })
    pump()
  })
}

/**
 * A Photon feature's properties as one comma-separated address, most specific
 * first — the same shape as Nominatim's display_name ("3, Al Awsimah Street,
 * Mussafah, Abu Dhabi, United Arab Emirates"), so cached rows from either
 * geocoder read alike and the frontend's shortenAddress() trims both the same.
 */
export function formatPhotonAddress(p) {
  if (!p) return null
  const parts = [
    p.housenumber,
    p.name && p.name !== p.street ? p.name : null,
    p.street,
    p.locality,
    p.district,
    p.city,
    p.county,
    p.state,
    p.postcode,
    p.country,
  ]
  const seen = new Set()
  const out = []
  for (const part of parts) {
    const v = typeof part === 'string' ? part.trim() : ''
    if (!v || seen.has(v.toLowerCase())) continue
    seen.add(v.toLowerCase())
    out.push(v)
  }
  return out.length ? out.join(', ') : null
}

/** How far a Photon lookup that found nothing within its default 1 km reaches. */
const PHOTON_WIDE_RADIUS_KM = 5

/**
 * One lookup against the configured geocoder.
 *
 * GEOCODER_KIND picks the API: `nominatim` (the public default) or `photon` —
 * the self-hosted one on the VPS, which answers in milliseconds with no usage
 * limit, so a report's addresses fill in at once instead of at 1 per second.
 *
 * @returns {Promise<string|null>} the address, or null when the geocoder
 *          answered but has nothing for the point
 * @throws  on a network error, timeout or non-2xx — never cached
 */
async function lookup(lat, lng) {
  if (env.GEOCODER_KIND !== 'photon') return askNominatim(env.GEOCODER_URL, lat, lng)
  // GEOCODER_URL may list several Photon instances, one per region (the fleet
  // drives in the UAE and in The Gambia, and each regional dump is its own
  // database). Each is asked in turn — first at Photon's default 1 km, then
  // widened — and the first address wins. A miss costs milliseconds.
  for (const base of geocoderUrls()) {
    const found = (await askPhoton(base, lat, lng, false)) ?? (await askPhoton(base, lat, lng, true))
    if (found) return found
  }
  return null
}

/**
 * Last resort for what the regional Photon extracts do not cover: rural Gambia
 * has only ~5,000 places in OpenStreetMap's Photon dump (1,158 points of one day
 * came back empty), and a route can cross into Senegal. The public Nominatim
 * has the full map; it is asked only for these leftovers, one lookup at a time
 * at its 1-per-second policy, and only while a report is waiting for them —
 * never from the background job — so it never sees bulk traffic.
 */
const hasFallback = () => env.GEOCODER_KIND === 'photon' && !!env.GEOCODER_FALLBACK_URL

/** One public-Nominatim request at a time, at least 1.1 s apart, process-wide. */
let nominatimChain = Promise.resolve()
let nominatimLast = 0
function nominatimSlot(task) {
  const run = nominatimChain.then(async () => {
    const wait = nominatimLast + 1100 - Date.now()
    if (wait > 0) await new Promise(r => setTimeout(r, wait))
    nominatimLast = Date.now()
    return task()
  })
  nominatimChain = run.catch(() => {})
  return run
}

const geocoderUrls = () => env.GEOCODER_URL.split(',').map(u => u.trim().replace(/\/+$/, '')).filter(Boolean)

async function getJson(url) {
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
      // Nominatim's usage policy requires an identifying User-Agent.
      'User-Agent': 'FleetmaX-tracking-backend/1.0',
    },
    signal: AbortSignal.timeout(env.GEOCODER_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`Geocoder answered ${res.status}`)
  return res.json()
}

// English either way: without it both answer in the local script, which for
// this fleet's region means Arabic in every row of the report.
async function askNominatim(base, lat, lng) {
  const json = await getJson(`${base.replace(/\/+$/, '')}/reverse?format=json&lat=${lat}&lon=${lng}&zoom=18&addressdetails=0&accept-language=en`)
  return typeof json?.display_name === 'string' ? json.display_name : null
}

/**
 * Photon only looks 1 km out by default, and the industrial and desert roads
 * this fleet drives (ICAD, truck routes) have nothing named that close —
 * measured, those rows came back empty and showed raw coordinates — so a miss
 * is asked again at PHOTON_WIDE_RADIUS_KM for the nearest named street or site.
 */
async function askPhoton(base, lat, lng, widened) {
  const radius = widened ? `&radius=${PHOTON_WIDE_RADIUS_KM}` : ''
  const json = await getJson(`${base}/reverse?lat=${lat}&lon=${lng}&lang=en&limit=1${radius}`)
  return formatPhotonAddress(json?.features?.[0]?.properties)
}

/**
 * Addresses for many points: cache first, then up to `resolve` live lookups
 * for the points the cache does not have, stopping early at `budgetMs`.
 *
 * @param {{lat:number,lng:number}[]} points  in the order the caller wants them resolved
 * @param {{resolve?: number, budgetMs?: number}} [opts]
 * @returns {Promise<{addresses: Record<string,string|null>, pending: number}>}
 *          `addresses` holds every key now known (null = no address exists);
 *          `pending` counts keys still unknown
 */
export async function reverseGeocodePoints(points, { resolve = 0, budgetMs = 20000, fallback = true } = {}) {
  const startedAt = Date.now()

  const order = []
  const coordsByKey = new Map()
  for (const { lat, lng } of points) {
    const key = geocodeKey(lat, lng)
    if (coordsByKey.has(key)) continue
    coordsByKey.set(key, { lat, lng })
    order.push(key)
  }

  const addresses = {}
  const store = async (key, address) => {
    addresses[key] = address
    await prisma.geocodeCache.upsert({ where: { key }, create: { key, address }, update: { address } })
  }
  const rows = await prisma.geocodeCache.findMany({ where: { key: { in: order } } })
  for (const r of rows) addresses[r.key] = r.address

  const missing = order.filter(k => !(k in addresses))
  const batch = missing.slice(0, resolve)

  const lookups = batch.map(key => throttled(async () => {
    // Out of time: leave the rest for the caller's next call rather than hold
    // this request open past what a browser fetch will wait for.
    if (Date.now() - startedAt > budgetMs) return
    const { lat, lng } = coordsByKey.get(key)
    try {
      const address = await lookup(lat, lng)
      // Nothing from Photon: leave it to the fallback below rather than caching
      // "no address" — the fallback may well have one.
      if (address === null && hasFallback()) return
      await store(key, address)
    } catch {
      // One failed lookup is not worth failing the report over: the row shows
      // its coordinates, nothing is cached, and a later call retries it.
    }
  }))
  await Promise.all(lookups)

  // The leftovers, outside the Photon lanes so they never hold up the fast
  // lookups of another report, and only for a caller that is waiting.
  if (fallback && hasFallback()) {
    const left = batch.filter(k => !(k in addresses))
    for (const key of left) {
      if (Date.now() - startedAt > budgetMs) break
      const { lat, lng } = coordsByKey.get(key)
      try {
        await store(key, await nominatimSlot(() => askNominatim(env.GEOCODER_FALLBACK_URL, lat, lng)))
      } catch {
        // Same as above: retried on the next call.
      }
    }
  }

  return { addresses, pending: order.filter(k => !(k in addresses)).length }
}

// ── address search (New Journey's map, owner 2026-12-22) ─────────────────────
//
// A typed address or place name → a few places to put a stop on. Asked only on
// Enter or the Search button, never while typing: the public Nominatim's usage
// policy forbids autocomplete against it. Same geocoder as the reverse lookups
// (a self-hosted Photon answers in milliseconds), the same 1-per-second pacing
// for the public Nominatim (a search goes to the front of the queue, so a
// report filling in addresses never holds a planner up), the identifying
// User-Agent, and a process cache so the same search costs nothing twice.

/** The UAE, for "UAE first": Nominatim's countrycodes, Photon's bbox (minLon,minLat,maxLon,maxLat). */
const UAE_BBOX = '51.4,22.5,56.5,26.3'
export const SEARCH_LIMIT = 6
const SEARCH_TTL_MS = 24 * 3600_000
const SEARCH_MAX = 500
const searchCache = new Map() // normalised query -> { at, value }

export function __clearSearchCache() {
  searchCache.clear()
}

/** A long address as a short line: its first parts, without the name already shown. */
function shortAddress(full, name) {
  const parts = String(full ?? '').split(',').map(s => s.trim()).filter(Boolean)
  const rest = parts.filter(p => p.toLowerCase() !== String(name ?? '').trim().toLowerCase())
  return rest.slice(0, 3).join(', ') || null
}

const place = (name, address, lat, lng) => {
  const la = Number(lat), lo = Number(lng)
  if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) return null
  const n = String(name ?? '').trim().slice(0, 120)
  if (!n) return null
  return { name: n, address: address ? String(address).slice(0, 160) : null, lat: Math.round(la * 1e6) / 1e6, lng: Math.round(lo * 1e6) / 1e6 }
}

async function searchNominatim(base, q, uaeOnly, limit) {
  const url = `${base.replace(/\/+$/, '')}/search?format=jsonv2&q=${encodeURIComponent(q)}&limit=${limit}&addressdetails=0&accept-language=en${uaeOnly ? '&countrycodes=ae' : ''}`
  const json = await getJson(url)
  return (Array.isArray(json) ? json : []).map(r => {
    const name = r.name || String(r.display_name ?? '').split(',')[0]
    return place(name, shortAddress(r.display_name, name), r.lat, r.lon)
  })
}

async function searchPhoton(base, q, uaeOnly, limit) {
  const json = await getJson(`${base}/api?q=${encodeURIComponent(q)}&limit=${limit}&lang=en${uaeOnly ? `&bbox=${UAE_BBOX}` : ''}`)
  return (json?.features ?? []).map(f => {
    const p = f?.properties ?? {}
    const full = formatPhotonAddress(p)
    const name = p.name || [p.housenumber, p.street].filter(Boolean).join(' ') || String(full ?? '').split(',')[0]
    const [lng, lat] = f?.geometry?.coordinates ?? []
    return place(name, shortAddress(full, name), lat, lng)
  })
}

const dedupe = list => {
  const seen = new Set()
  return list.filter(p => {
    if (!p) return false
    const k = `${p.name.toLowerCase()}|${p.lat.toFixed(3)},${p.lng.toFixed(3)}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/**
 * Places for a typed search, UAE first: only if nothing in the UAE matches is
 * the whole map searched. Returns [{ name, address, lat, lng }] (at most
 * `limit`), [] when nothing matches. Throws when the geocoder cannot be asked
 * (the endpoint says so; nothing is cached).
 *
 * `config` is for the tests (env is frozen): { kind, urls, fallbackUrl }.
 */
export async function searchPlaces(query, { limit = SEARCH_LIMIT, config } = {}) {
  const q = String(query ?? '').trim().replace(/\s+/g, ' ')
  if (q.length < 2) return []
  const key = q.toLowerCase()
  const hit = searchCache.get(key)
  if (hit && Date.now() - hit.at < SEARCH_TTL_MS) return hit.value

  const kind = config?.kind ?? env.GEOCODER_KIND
  const urls = config?.urls ?? geocoderUrls()
  const fallbackUrl = config?.fallbackUrl ?? (env.GEOCODER_KIND === 'photon' ? env.GEOCODER_FALLBACK_URL : '')

  const ask = async uaeOnly => {
    if (kind !== 'photon') return throttled(() => searchNominatim(urls[0], q, uaeOnly, limit), { front: true })
    const out = []
    for (const base of urls) out.push(...await searchPhoton(base, q, uaeOnly, limit))
    if (!out.some(Boolean) && fallbackUrl) out.push(...await nominatimSlot(() => searchNominatim(fallbackUrl, q, uaeOnly, limit)))
    return out
  }
  let found = dedupe(await ask(true))
  if (!found.length) found = dedupe(await ask(false))
  const value = found.slice(0, limit)
  if (searchCache.size >= SEARCH_MAX) searchCache.delete(searchCache.keys().next().value)
  searchCache.set(key, { at: Date.now(), value })
  return value
}
