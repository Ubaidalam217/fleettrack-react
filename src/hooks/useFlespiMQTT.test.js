import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { liveBadgeState } from '../utils/liveBadge'

// Each test imports the whole hook module afresh; on a busy machine the first import can pass the 5 s default.
vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 })
// These tests are written for mock mode; a local .env with VITE_API_URL must not switch them to real mode.
vi.stubEnv('VITE_API_URL', '')

// Who is signed in is the one thing the store reads from the session here.
let uid = null
vi.mock('../data/cacheUser', () => ({ cacheUserId: () => uid }))

class FakeStorage {
  constructor() { this.map = new Map() }
  get length() { return this.map.size }
  key(i) { return [...this.map.keys()][i] ?? null }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null }
  setItem(k, v) { this.map.set(k, String(v)) }
  removeItem(k) { this.map.delete(k) }
}

let ls
let device // what the fake Flespi answers
let failing

function fakeFetch(url) {
  if (failing) return Promise.resolve({ ok: false, status: 503, statusText: 'Service Unavailable', json: async () => ({}) })
  const body = String(url).includes('/telemetry/')
    ? { result: [{ id: device.id, telemetry: { 'position.latitude': { value: 25.1, ts: device.ts }, 'position.longitude': { value: 55.2, ts: device.ts }, 'position.speed': { value: 40, ts: device.ts }, 'engine.ignition.status': { value: true, ts: device.ts }, timestamp: { value: device.ts } } }] }
    : { result: [{ id: device.id, name: device.name, configuration: { ident: '359990000000001' }, metadata: {} }] }
  return Promise.resolve({ ok: true, status: 200, json: async () => body })
}

const nowSec = () => Math.floor(Date.now() / 1000)
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

async function load() {
  vi.resetModules()
  const mod = await import('./useFlespiMQTT')
  const snap = await import('../data/liveSnapshot')
  return { store: mod.__liveStore, snap }
}

const kept = (userId, snap, vehicles = [{ id: 7, name: 'Kept 7', ident: '111', lat: 1, lng: 2, speed: 0, ignition: false, lastTs: nowSec() - 120, status: 'Running', master: { plateNo: 'K-7' } }]) =>
  snap.saveLiveVehicles(userId, snap.SNAP_FLESPI, vehicles, Date.now() - 60_000)

beforeEach(() => {
  uid = 'u1'
  ls = new FakeStorage()
  device = { id: 7, name: 'Truck 7', ts: nowSec() }
  failing = false
  vi.stubGlobal('localStorage', ls)
  vi.stubGlobal('fetch', vi.fn(fakeFetch))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('live store: starts from the last-known snapshot', () => {
  it('shows the kept vehicles at once, calm "Updating…", not LIVE and not Reconnecting', async () => {
    const { store, snap } = await load()
    expect(kept('u1', snap)).toBe(true)
    store.syncUser()
    const s = store.snapshot()
    expect(s.vehicles.map(v => v.id)).toEqual([7])
    expect(s).toMatchObject({ cached: true, connecting: false, isConnected: false, error: null })
    expect(s.lastUpdated).toBeInstanceOf(Date)
    expect(liveBadgeState(s).label).toBe('Updating…')
    // the status is worked out again for now: a report two minutes old with the ignition off is Stopped
    expect(s.vehicles[0].status).toBe('Stopped')
  })

  it('with nothing kept it is "Connecting..." with no vehicles', async () => {
    const { store } = await load()
    store.syncUser()
    const s = store.snapshot()
    expect(s.vehicles).toEqual([])
    expect(liveBadgeState(s).label).toBe('Connecting...')
  })

  it('never shows another user\'s snapshot', async () => {
    const { store, snap } = await load()
    kept('u1', snap)
    uid = 'u2'
    store.syncUser()
    expect(store.snapshot().vehicles).toEqual([])
    expect(store.snapshot().cached).toBe(false)
  })

  it('does not use a snapshot older than 24 hours', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-24T08:00:00Z'))
    const { store, snap } = await load()
    kept('u1', snap)
    vi.setSystemTime(new Date('2026-12-25T09:00:00Z'))
    store.syncUser()
    expect(store.snapshot().vehicles).toEqual([])
  })

  it('ignores corrupt data without throwing', async () => {
    const { store } = await load()
    ls.setItem('fleetmax.cache.v1:u1:live-flespi', '{broken')
    expect(() => store.syncUser()).not.toThrow()
    expect(store.snapshot().vehicles).toEqual([])
  })

  it('drops the vehicles when the user signs out or another signs in', async () => {
    const { store, snap } = await load()
    kept('u1', snap)
    store.syncUser()
    expect(store.vehicleCount()).toBe(1)
    uid = null
    store.syncUser()
    expect(store.vehicleCount()).toBe(0)
    expect(store.snapshot()).toMatchObject({ vehicles: [], cached: false, connecting: true })
    uid = 'u2'
    store.syncUser()
    expect(store.vehicleCount()).toBe(0)
  })
})

describe('live store: the first real read', () => {
  async function started(setup) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const { store, snap } = await load()
    setup?.(snap)
    store.start()
    return { store, snap }
  }

  it('turns "Updating…" into LIVE, replaces the kept reading and keeps a fresh copy', async () => {
    const { store } = await started(snap => kept('u1', snap))
    expect(liveBadgeState(store.snapshot()).label).toBe('Updating…')
    await vi.advanceTimersByTimeAsync(0)
    await flush()
    const s = store.snapshot()
    expect(s).toMatchObject({ isConnected: true, cached: false, connecting: false, error: null })
    expect(liveBadgeState(s).label).toBe('LIVE')
    const v = s.vehicles.find(x => x.id === 7)
    expect(v).toMatchObject({ name: 'Truck 7', speed: 40, status: 'Running' })
    // a fresh copy was kept for the next visit
    const saved = JSON.parse(ls.getItem('fleetmax.cache.v1:u1:live-flespi'))
    expect(saved.userId).toBe('u1')
    expect(saved.value.vehicles[0].name).toBe('Truck 7')
    store.stop()
  })

  it('a vehicle that left the account disappears once the real device list is read', async () => {
    const { store } = await started(snap => kept('u1', snap, [
      { id: 7, name: 'Kept 7', ident: '1', lat: 1, lng: 2, speed: 0, ignition: false, lastTs: nowSec() - 60, master: {} },
      { id: 99, name: 'Gone', ident: '2', lat: 1, lng: 2, speed: 0, ignition: false, lastTs: nowSec() - 60, master: {} },
    ]))
    expect(store.vehicleCount()).toBe(2)
    await vi.advanceTimersByTimeAsync(0)
    await flush()
    expect(store.snapshot().vehicles.map(v => v.id)).toEqual([7])
    store.stop()
  })

  it('a real failure ends "Updating…" and shows the fault state, vehicles kept', async () => {
    failing = true
    const { store } = await started(snap => kept('u1', snap))
    await vi.advanceTimersByTimeAsync(0)
    await flush()
    const s = store.snapshot()
    expect(s).toMatchObject({ isConnected: false, cached: false, connecting: false })
    expect(s.error).toBeTruthy()
    expect(liveBadgeState(s).label).toBe('Reconnecting...')
    expect(s.vehicles).toHaveLength(1)
    store.stop()
  })

  it('without a snapshot the first load never says Reconnecting', async () => {
    const { store } = await started()
    expect(liveBadgeState(store.snapshot()).label).toBe('Connecting...')
    await vi.advanceTimersByTimeAsync(0)
    await flush()
    expect(liveBadgeState(store.snapshot()).label).toBe('LIVE')
    store.stop()
  })

  it('asks for the device list and the telemetry together', async () => {
    const { store } = await started()
    await vi.advanceTimersByTimeAsync(0)
    const urls = fetch.mock.calls.map(c => String(c[0]))
    expect(urls.filter(u => u.includes('/gw/devices/all')).length).toBe(2)
    await flush()
    store.stop()
  })
})
