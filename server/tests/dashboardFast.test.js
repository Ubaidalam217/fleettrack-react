/**
 * The Dashboard's fast first load, server side: the one-call violation counts
 * (GET /api/alert-events/counts), the per-account response cache
 * (lib/responseCache.js) and where it is used (live Uffizio list, whole-fleet
 * Uffizio daywise month). Every name, number and IMEI is invented.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

const { createApp } = await import('../src/app.js')
const { default: prisma } = await import('../src/prisma.js')
const { __resetUffizioReports } = await import('../src/lib/uffizioReports.js')
const { cachedResponse, clearResponseCache, scopeKey, setResponseCacheEnabled } = await import('../src/lib/responseCache.js')
import { auth, resetDb, seedFixture } from './factories.js'

const app = createApp()
let fx

// Counted types of the Dashboard's safety score (src/utils/dashboardStats.js SAFETY_WEIGHTS).
const TYPES = ['overspeed', 'geofence_speed', 'harsh_braking', 'harsh_acceleration', 'idle']
const FROM = '2026-11-01T00:00:00.000Z'
const SPLIT = '2026-12-01T00:00:00.000Z'

const event = (vehicle, deviceId, type, at, extra = {}) => ({
  bgId: vehicle.bgId, vehicleId: vehicle.id, deviceId, type, severity: 'Medium', title: type, message: 'x', occurredAt: new Date(at), ...extra,
})

beforeEach(async () => {
  await resetDb()
  __resetUffizioReports()
  clearResponseCache()
  fx = await seedFixture()
})

afterEach(() => {
  setResponseCacheEnabled(false)
  clearResponseCache()
  vi.useRealTimers()
})

/** What the Dashboard did before: one list call per counted type, folded the way useDashboardStats did. */
async function viaSevenCalls(token) {
  const lists = await Promise.all(TYPES.map(type =>
    request(app).get('/api/alert-events').query({ type, limit: 2000, from: FROM }).set(auth(token)).then(r => r.body.data)))
  const out = new Map()
  for (const e of lists.flat()) {
    if (e.deviceId == null) continue
    const key = `${e.deviceId}|${e.type}`
    if (!out.has(key)) out.set(key, { deviceId: e.deviceId, type: e.type, before: 0, after: 0 })
    out.get(key)[Date.parse(e.occurredAt) >= Date.parse(SPLIT) ? 'after' : 'before'] += 1
  }
  return [...out.values()].sort((a, b) => a.deviceId - b.deviceId || a.type.localeCompare(b.type))
}

async function viaCounts(token) {
  const res = await request(app).get('/api/alert-events/counts').query({ types: TYPES.join(','), from: FROM, split: SPLIT }).set(auth(token))
  expect(res.status).toBe(200)
  return res.body.data.groups.filter(g => g.deviceId != null)
}

async function seedEvents() {
  const { v1, v2, v3, v5, v8 } = fx.vehicles
  await prisma.alertEvent.createMany({ data: [
    // v1 (BG A1a, tracker 101)
    event(v1, 101, 'overspeed', '2026-11-05T08:00:00Z'),
    event(v1, 101, 'overspeed', '2026-11-20T08:00:00Z'),
    event(v1, 101, 'overspeed', '2026-12-02T08:00:00Z'),
    event(v1, 101, 'idle', '2026-12-03T08:00:00Z'),
    event(v1, 101, 'harsh_braking', '2026-12-03T09:00:00Z'),
    event(v1, 101, 'ignition_on', '2026-12-03T09:30:00Z'), // not a counted type
    event(v1, 101, 'overspeed', '2026-10-20T08:00:00Z'),   // before FROM
    // v2 (BG A1a, tracker 102)
    event(v2, 102, 'harsh_acceleration', '2026-12-04T08:00:00Z'),
    event(v2, 102, 'geofence_speed', '2026-11-30T23:59:59Z'),
    event(v2, 102, 'geofence_speed', '2026-12-01T00:00:00Z'), // exactly on the split: this month
    // v3 (BG A1a, not assigned to the sub-user)
    event(v3, 103, 'overspeed', '2026-12-05T08:00:00Z'),
    // v5 (BG A1b)
    event(v5, 105, 'overspeed', '2026-12-06T08:00:00Z'),
    event(v5, 105, 'idle', '2026-11-11T08:00:00Z'),
    // v8 (BG B1a)
    event(v8, 108, 'overspeed', '2026-12-07T08:00:00Z'),
    // a system event with no tracker
    { bgId: fx.bgA1a.id, type: 'overspeed', severity: 'Low', title: 'x', message: 'x', occurredAt: new Date('2026-12-08T08:00:00Z') },
    // The same drain of a vehicle shared into a second BG, raised in both (twins).
    event(v1, 101, 'overspeed', '2026-12-09T08:00:00Z'),
    event(v1, 101, 'overspeed', '2026-12-09T08:00:00Z', { bgId: fx.bgA1b.id }),
  ] })
}

describe('GET /api/alert-events/counts', () => {
  it('gives the same numbers as the per-type list calls, for every kind of account', async () => {
    await seedEvents()
    for (const who of ['superAdmin', 'ggbAdminA', 'groupAdminA1', 'bgUserA1a', 'bgUserB1a', 'subUserA1a']) {
      const token = fx.tokens[who]
      const counts = await viaCounts(token)
      expect(counts, who).toEqual(await viaSevenCalls(token))
    }
  })

  it('counts a specific account correctly (a BG user sees its own BG only)', async () => {
    await seedEvents()
    const got = await viaCounts(fx.tokens.bgUserA1a)
    expect(got).toEqual([
      { deviceId: 101, type: 'harsh_braking', before: 0, after: 1 },
      { deviceId: 101, type: 'idle', before: 0, after: 1 },
      { deviceId: 101, type: 'overspeed', before: 2, after: 2 },
      { deviceId: 102, type: 'geofence_speed', before: 1, after: 1 },
      { deviceId: 102, type: 'harsh_acceleration', before: 0, after: 1 },
      { deviceId: 103, type: 'overspeed', before: 0, after: 1 },
    ])
  })

  it('collapses a twin pair for an account that sees both BGs, not for one that sees one', async () => {
    await seedEvents()
    const find = list => list.find(g => g.deviceId === 101 && g.type === 'overspeed')
    expect(find(await viaCounts(fx.tokens.superAdmin)).after).toBe(2)
    expect(find(await viaCounts(fx.tokens.bgUserA1a)).after).toBe(2)
    // The BG A1b user's own copy would be 1; it sees no vehicle-101 event of BG A1a.
    const b = await prisma.user.create({ data: { email: 'a1b-counts@example.test', passwordHash: 'x', role: 'BG_USER', bgId: fx.bgA1b.id, mustChangePassword: false } })
    const { signToken } = await import('../src/lib/jwt.js')
    expect(find(await viaCounts(signToken(b))).after).toBe(1)
  })

  it('keeps every other account out: the sub-user sees its two vehicles, another BG sees none of them', async () => {
    await seedEvents()
    const sub = await viaCounts(fx.tokens.subUserA1a)
    expect(new Set(sub.map(g => g.deviceId))).toEqual(new Set([101, 102]))
    const other = await viaCounts(fx.tokens.bgUserB1a)
    expect(other.map(g => g.deviceId)).toEqual([108])
  })

  it('counts everything as "after" without a split, and does not cut at 2000 rows', async () => {
    await seedEvents()
    const res = await request(app).get('/api/alert-events/counts').query({ types: 'overspeed', from: FROM }).set(auth(fx.tokens.bgUserA1a))
    expect(res.body.data.split).toBeNull()
    const g = res.body.data.groups.find(x => x.deviceId === 101)
    expect(g).toMatchObject({ before: 0, after: 4 })
    const v = fx.vehicles.v4
    await prisma.alertEvent.createMany({ data: Array.from({ length: 2105 }, (_, i) => event(v, 104, 'overspeed', new Date(Date.parse('2026-11-02T00:00:00Z') + i * 60_000))) })
    const big = await request(app).get('/api/alert-events/counts').query({ types: 'overspeed', from: FROM }).set(auth(fx.tokens.bgUserA1a))
    expect(big.body.data.groups.find(x => x.deviceId === 104).after).toBe(2105)
  })

  it('validates its query and needs a login', async () => {
    const get = q => request(app).get('/api/alert-events/counts').query(q).set(auth(fx.tokens.superAdmin))
    expect((await get({ from: FROM })).status).toBe(400)
    expect((await get({ types: 'overspeed' })).status).toBe(400)
    expect((await get({ types: 'over speed;', from: FROM })).status).toBe(400)
    expect((await request(app).get('/api/alert-events/counts').query({ types: 'idle', from: FROM })).status).toBe(401)
  })
})

describe('cachedResponse (lib/responseCache.js)', () => {
  const superScope = { userId: 'u-super', role: 'SUPER_ADMIN' }
  const bgScope = { userId: 'u-bg', role: 'BG_USER', bgId: 'bg1' }
  const opts = { ttlMs: 1000 }

  it('is off under test unless a test turns it on (the bypass)', async () => {
    let n = 0
    const load = async () => ++n
    expect((await cachedResponse('t', superScope, '', opts, load)).value).toBe(1)
    expect((await cachedResponse('t', superScope, '', opts, load)).value).toBe(2)
  })

  it('serves the same answer within the TTL and asks again after it', async () => {
    setResponseCacheEnabled(true)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-25T10:00:00Z'))
    let n = 0
    const load = async () => ++n
    const a = await cachedResponse('t', superScope, '', opts, load)
    vi.setSystemTime(Date.now() + 900)
    const b = await cachedResponse('t', superScope, '', opts, load)
    expect([a.value, a.cached, b.value, b.cached]).toEqual([1, false, 1, true])
    expect(b.cachedAt).toBe(a.cachedAt)
    vi.setSystemTime(Date.now() + 200)
    const c = await cachedResponse('t', superScope, '', opts, load)
    expect([c.value, c.cached]).toEqual([2, false])
  })

  it('never crosses accounts: a Super Admin answer is not served to a scoped user, nor the other way round', async () => {
    setResponseCacheEnabled(true)
    const all = await cachedResponse('t', superScope, '', opts, async () => ['everything'])
    const mine = await cachedResponse('t', bgScope, '', opts, async () => ['mine'])
    expect(all.value).toEqual(['everything'])
    expect(mine.value).toEqual(['mine'])
    expect((await cachedResponse('t', superScope, '', opts, async () => ['again'])).value).toEqual(['everything'])
    expect((await cachedResponse('t', bgScope, '', opts, async () => ['again'])).value).toEqual(['mine'])
    // Same role and BG but another user, or the same user with other assignments, is another key.
    expect(scopeKey({ ...bgScope, userId: 'u-other' })).not.toBe(scopeKey(bgScope))
    expect(scopeKey({ ...bgScope, bgId: 'bg2' })).not.toBe(scopeKey(bgScope))
    const sub = { userId: 'u-sub', role: 'SUB_USER', bgId: 'bg1', assignedVehicleIds: ['a', 'b'], assignedBranchIds: [] }
    expect(scopeKey({ ...sub, assignedVehicleIds: ['a', 'b', 'c'] })).not.toBe(scopeKey(sub))
    expect(scopeKey({ ...sub, assignedVehicleIds: ['b', 'a'] })).toBe(scopeKey(sub))
  })

  it('keys also on the route\'s own query, namespaces apart', async () => {
    setResponseCacheEnabled(true)
    expect((await cachedResponse('a', superScope, 'x', opts, async () => 1)).value).toBe(1)
    expect((await cachedResponse('a', superScope, 'y', opts, async () => 2)).value).toBe(2)
    expect((await cachedResponse('b', superScope, 'x', opts, async () => 3)).value).toBe(3)
  })

  it('shares one load between calls made at the same time, and keeps no failure', async () => {
    setResponseCacheEnabled(true)
    let n = 0
    let release
    const gate = new Promise(r => { release = r })
    const slow = async () => { n++; await gate; return 'ok' }
    const p = [cachedResponse('t', superScope, '', opts, slow), cachedResponse('t', superScope, '', opts, slow)]
    release()
    expect((await Promise.all(p)).map(r => r.value)).toEqual(['ok', 'ok'])
    expect(n).toBe(1)
    clearResponseCache()
    await expect(cachedResponse('t', superScope, '', opts, async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect((await cachedResponse('t', superScope, '', opts, async () => 'fine')).value).toBe('fine')
  })

  it('serves a stale answer at once while one refresh runs, then the new one', async () => {
    setResponseCacheEnabled(true)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-25T10:00:00Z'))
    let n = 0
    const load = async () => ++n
    const o = { ttlMs: 1000, staleMs: 5000 }
    await cachedResponse('t', superScope, '', o, load)
    vi.setSystemTime(Date.now() + 2000)
    const stale = await cachedResponse('t', superScope, '', o, load)
    expect([stale.value, stale.cached]).toEqual([1, true])
    await Promise.resolve(); await Promise.resolve()
    const fresh = await cachedResponse('t', superScope, '', o, load)
    expect(fresh.value).toBe(2)
    expect(n).toBe(2)
    // Past the stale window it waits for a real load.
    vi.setSystemTime(Date.now() + 10_000)
    expect((await cachedResponse('t', superScope, '', o, load)).value).toBe(3)
  })
})

describe('the cache on the routes', () => {
  let veh

  beforeEach(async () => {
    setResponseCacheEnabled(true)
    veh = await prisma.vehicle.create({ data: { bgId: fx.bgA2.id, imei: '359990000000201', plateNo: 'ZZ 8001 Q9', dataSource: 'UFFIZIO', uffizioName: 'ZZ 8001 Q9' } })
  })

  it('/api/live/uffizio is kept per account: a scoped user never gets the Super Admin\'s list', async () => {
    const get = token => request(app).get('/api/live/uffizio').set(auth(token))
    const first = await get(fx.tokens.superAdmin)
    expect(first.status).toBe(200)
    expect(first.body.data.map(v => v.vehicleId)).toEqual([veh.id])
    expect(typeof first.body.cachedAt).toBe('string')
    // Another vehicle appears: the cached answer is still served within the TTL...
    const two = await prisma.vehicle.create({ data: { bgId: fx.bgA2.id, imei: '359990000000202', plateNo: 'ZZ 8002 Q9', dataSource: 'UFFIZIO', uffizioName: 'ZZ 8002 Q9' } })
    expect((await get(fx.tokens.superAdmin)).body.data.map(v => v.vehicleId)).toEqual([veh.id])
    // ...a scoped user still gets its own (empty) list, not the cached one...
    expect((await get(fx.tokens.bgUserA1a)).body.data).toEqual([])
    // ...and after the cache is cleared (or expires) the new vehicle shows.
    clearResponseCache()
    expect((await get(fx.tokens.superAdmin)).body.data.map(v => v.vehicleId).sort()).toEqual([veh.id, two.id].sort())
  })

  it('the whole-fleet Uffizio month is kept and says when; a selection is always worked out fresh', async () => {
    const T0 = Date.parse('2026-10-05T04:00:00Z') / 1000
    await prisma.uffizioPosition.createMany({ data: [0, 1].map(k => ({ vehicleId: veh.id, ts: new Date((T0 + k * 120) * 1000), lat: 24.4, lng: 54.5, speed: 60, ign: true, odometerKm: 1000 + 2 * k })) })
    const all = () => request(app).get('/api/reports/uffizio-daywise?year=2026&month=10')
    const a = await all().set(auth(fx.tokens.superAdmin))
    expect(a.status).toBe(200)
    expect(typeof a.body.data.cachedAt).toBe('string')
    expect(a.body.data.devices[0].totalKm).toBeCloseTo(2, 6)
    // Samples change; the per-vehicle month is reset so only the response cache can hold the old number.
    await prisma.uffizioPosition.create({ data: { vehicleId: veh.id, ts: new Date((T0 + 240) * 1000), lat: 24.4, lng: 54.5, speed: 60, ign: true, odometerKm: 1004 } })
    __resetUffizioReports()
    const b = await all().set(auth(fx.tokens.superAdmin))
    expect(b.body.data.devices[0].totalKm).toBeCloseTo(2, 6)
    expect(b.body.data.cachedAt).toBe(a.body.data.cachedAt)
    // The report's own selection never reads it, and carries no cachedAt.
    const sel = await request(app).get(`/api/reports/uffizio-daywise?year=2026&month=10&vehicleIds=${veh.id}`).set(auth(fx.tokens.superAdmin))
    expect(sel.body.data.devices[0].totalKm).toBeCloseTo(4, 6)
    expect(sel.body.data.cachedAt).toBeUndefined()
    // Another account's whole-fleet answer is its own.
    const other = await all().set(auth(fx.tokens.bgUserA1a))
    expect(other.body.data.devices).toEqual([])
  })

  it('the counts are kept per account too', async () => {
    await seedEvents()
    const first = await viaCounts(fx.tokens.bgUserA1a)
    await prisma.alertEvent.create({ data: event(fx.vehicles.v1, 101, 'idle', '2026-12-10T08:00:00Z') })
    expect(await viaCounts(fx.tokens.bgUserA1a)).toEqual(first)
    // The Super Admin never got the BG user's cached numbers (it has its own key, and so more rows).
    const sup = await viaCounts(fx.tokens.superAdmin)
    expect(sup.find(g => g.deviceId === 101 && g.type === 'idle').after).toBe(2)
    expect(sup.some(g => g.deviceId === 108)).toBe(true)
  })
})
