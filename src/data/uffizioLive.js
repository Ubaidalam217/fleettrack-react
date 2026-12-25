/**
 * The Uffizio vehicles' live rows (GET /api/live/uffizio), shared by every
 * caller of useUffizioLive(): one request a minute for the whole list while
 * any page needs it, none while the tab is hidden. The server's own data
 * moves every ~2 minutes (the Uffizio poll), so a minute is plenty.
 *
 * Real mode only: mock / demo mode has no Uffizio feed and gets [].
 */

import { useSyncExternalStore } from 'react'
import { IS_REAL } from './mode.js'
import { request } from './http.js'
import { getToken } from './session.js'
import { normalizeMaster } from '../services/vehicleMaster'
import { liveStatus, uffizioToLive } from '../utils/uffizioLive'
import { cacheUserId } from './cacheUser.js'
import { SNAP_UFFIZIO, loadLiveVehicles, saveLiveVehicles } from './liveSnapshot.js'

const POLL_MS = 60_000
const RETRY_MS = 3 * 60_000
const GRACE_MS = 300

let snapshot = { vehicles: [], loaded: false, error: null }
const listeners = new Set()
let refCount = 0
let timer = null
let teardown = null
let running = false

function publish(patch) {
  snapshot = { ...snapshot, ...patch }
  listeners.forEach(l => l())
}

function schedule(ms) {
  if (timer) clearTimeout(timer)
  timer = running ? setTimeout(pollOnce, ms) : null
}

// Last-known list (data/liveSnapshot.js), kept per signed-in user so the Dashboard
// and the Live Map list have these vehicles at once instead of after the first
// answer of the server (seconds on a large fleet). `storeUser` is whose list the
// store holds; another user (or a sign-out) drops it before anything else is
// read, and `epoch` makes an answer that was on its way for the old user land nowhere.
let storeUser = null
let epoch = 0

function syncUser() {
  const uid = cacheUserId()
  if (uid === storeUser) return
  const hadData = storeUser !== null || snapshot.vehicles.length > 0
  storeUser = uid
  if (hadData) {
    epoch += 1
    publish({ vehicles: [], loaded: false, error: null })
  }
  if (uid === null) return
  const hit = loadLiveVehicles(uid, SNAP_UFFIZIO)
  if (!hit) return
  const now = Date.now() / 1000
  // Not `loaded`: no real answer yet. The status is worked out again for NOW (a list kept
  // for hours must not still say Running).
  publish({
    vehicles: hit.vehicles.map(v => ({ ...v, status: liveStatus({ lastTs: v.lastTs, ignition: v.ignition, speed: v.speed, uffizioStatus: v.uffizio?.status }, now) })),
    loaded: false, error: null,
  })
}

async function pollOnce() {
  timer = null
  if (!running) return
  if (typeof document !== 'undefined' && document.hidden) return schedule(POLL_MS)
  syncUser()
  if (!getToken()) return schedule(POLL_MS)
  const mine = epoch
  try {
    const rows = await request('/api/live/uffizio')
    if (mine !== epoch) return schedule(0)
    const base = normalizeMaster(null)
    const now = Date.now() / 1000
    const vehicles = (Array.isArray(rows) ? rows : []).map(r => uffizioToLive(r, base, now))
    publish({ vehicles, loaded: true, error: null })
    saveLiveVehicles(storeUser, SNAP_UFFIZIO, vehicles)
    schedule(POLL_MS)
  } catch (err) {
    if (mine !== epoch) return schedule(0)
    // An older server without the endpoint (404), or a network error: keep
    // what we had and try again later. Never blocks the Flespi vehicles.
    publish({ loaded: true, error: err?.message ?? String(err) })
    schedule(RETRY_MS)
  }
}

function onVisible() {
  if (running && typeof document !== 'undefined' && !document.hidden) schedule(0)
}

function subscribe(cb) {
  listeners.add(cb)
  refCount += 1
  if (teardown) { clearTimeout(teardown); teardown = null }
  if (IS_REAL && !running) {
    running = true
    syncUser() // the kept list shows from the first render
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
    schedule(0)
  }
  return () => {
    listeners.delete(cb)
    refCount -= 1
    if (refCount === 0) {
      teardown = setTimeout(() => {
        if (refCount !== 0) return
        running = false
        if (timer) { clearTimeout(timer); timer = null }
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
      }, GRACE_MS)
    }
  }
}

// The first render of a page reads the kept list at once (no listener to disturb yet).
const getSnapshot = () => {
  if (!listeners.size && cacheUserId() !== storeUser) syncUser()
  return snapshot
}
const EMPTY = { vehicles: [], loaded: true, error: null }

/**
 * { vehicles, loaded, error } — the Uffizio vehicles in the live-store shape
 * (utils/uffizioLive.js). `enabled` false: nothing is fetched.
 */
export function useUffizioLive(enabled = true) {
  const snap = useSyncExternalStore(enabled ? subscribe : noopSubscribe, enabled ? getSnapshot : getEmpty)
  return snap
}
const noopSubscribe = () => () => {}
const getEmpty = () => EMPTY

/** Ask for a fresh read now (e.g. after the Uffizio card polled). */
export function refreshUffizioLive() {
  if (running) schedule(0)
}
