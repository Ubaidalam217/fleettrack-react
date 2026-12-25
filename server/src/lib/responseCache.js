/**
 * A short in-memory cache for the heavy READ endpoints the Dashboard opens with
 * (live Uffizio list, Uffizio daywise month, alert counts).
 *
 * Server memory only: the browser still gets `Cache-Control: no-store`, and a
 * restart empties it. It sits INSIDE the route handler, after the auth and
 * permission middleware, so a caller who may not read an endpoint never reaches
 * it.
 *
 * ── Keys: the caller's scope, never wider ───────────────────────────────────
 *
 * Every entry is keyed by the namespace, the caller's scope AND an extra key
 * (the route's own query). The scope part is scopeKey(): the user id first,
 * then the role, the GGB / Group / BG links and, for a sub-user, a hash of the
 * vehicles and branches assigned to it. Keying by the user id as well as the
 * scope is deliberate ("when unsure, key by user id"): two accounts never share
 * an answer, so a Super Admin's list can never be served to a scoped user, and
 * an account whose role or assignments change gets a new key at once.
 *
 * ── Stale-while-revalidate ──────────────────────────────────────────────────
 *
 * ttlMs      the answer is fresh for this long.
 * staleMs    after that, for this much longer, the old answer is still served
 *            at once while ONE background refresh replaces it (the caller is
 *            told the answer's age through `cachedAt`). 0 = never serve stale.
 *
 * A failed load is never kept: the next call asks again (and a failed
 * background refresh keeps the old answer until it expires).
 *
 * ── Tests ───────────────────────────────────────────────────────────────────
 *
 * Off under NODE_ENV=test (every test file rebuilds its data and would read the
 * previous test's answer); a test of the cache itself calls
 * setResponseCacheEnabled(true), and clearResponseCache() empties it.
 */

import { createHash } from 'node:crypto'
import env from '../env.js'

const MAX_ENTRIES = 400

const entries = new Map() // key -> { at, value, promise }
let enabled = !env.isTest

export function setResponseCacheEnabled(on) {
  enabled = !!on
}

export function clearResponseCache() {
  entries.clear()
}

export function responseCacheSize() {
  return entries.size
}

const hash = list => createHash('sha1').update([...list].map(String).sort().join(',')).digest('hex').slice(0, 16)

/** What an answer depends on for one caller (see the header). */
export function scopeKey(scope) {
  return [
    scope?.userId ?? 'anon',
    scope?.role ?? '-',
    scope?.ggbId ?? '-',
    scope?.groupId ?? '-',
    scope?.bgId ?? '-',
    scope?.assignedVehicleIds ? `v${scope.assignedVehicleIds.length}:${hash(scope.assignedVehicleIds)}` : '-',
    scope?.assignedBranchIds ? `b${scope.assignedBranchIds.length}:${hash(scope.assignedBranchIds)}` : '-',
  ].join('|')
}

function evict(now) {
  if (entries.size < MAX_ENTRIES) return
  for (const [k, e] of entries) if (e.expiresAt <= now && !e.promise) entries.delete(k)
  while (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value)
}

/**
 * The answer for (namespace, scope, extra): from memory while it is fresh (or
 * stale within the window), else from `load()`.
 *
 * @returns {Promise<{ value: any, cachedAt: number, cached: boolean }>}
 *   `cachedAt` is when the value was computed (ms); `cached` says it was not
 *   computed for this call.
 */
export async function cachedResponse(namespace, scope, extra, { ttlMs, staleMs = 0 }, load) {
  if (!enabled) return { value: await load(), cachedAt: Date.now(), cached: false }
  const key = `${namespace}#${scopeKey(scope)}#${extra ?? ''}`
  const now = Date.now()
  const hit = entries.get(key)

  if (hit && hit.value !== undefined) {
    const age = now - hit.at
    if (age < ttlMs) return { value: hit.value, cachedAt: hit.at, cached: true }
    if (age < ttlMs + staleMs) {
      if (!hit.promise) refresh(key, hit, load, ttlMs + staleMs)
      return { value: hit.value, cachedAt: hit.at, cached: true }
    }
  }
  // A load already running for this key is shared, whoever asked first.
  if (hit?.promise) {
    const done = await hit.promise
    return { value: done.value, cachedAt: done.at, cached: false }
  }

  evict(now)
  const entry = { at: now, value: undefined, promise: null, expiresAt: now + ttlMs + staleMs }
  entry.promise = load().then(
    value => {
      entry.value = value
      entry.at = Date.now()
      entry.expiresAt = entry.at + ttlMs + staleMs
      entry.promise = null
      return { value, at: entry.at }
    },
    err => {
      if (entries.get(key) === entry) entries.delete(key)
      throw err
    },
  )
  entries.set(key, entry)
  const done = await entry.promise
  return { value: done.value, cachedAt: done.at, cached: false }
}

/** One background refresh of a stale entry; its failure keeps the old value. */
function refresh(key, entry, load, windowMs) {
  entry.promise = load().then(
    value => {
      entry.value = value
      entry.at = Date.now()
      entry.expiresAt = entry.at + windowMs
      entry.promise = null
      return { value, at: entry.at }
    },
    () => {
      entry.promise = null
      return { value: entry.value, at: entry.at }
    },
  )
  entry.promise.catch(() => {})
}
