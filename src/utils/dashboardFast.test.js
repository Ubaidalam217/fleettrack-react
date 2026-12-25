import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SAFETY_WEIGHTS, countsFromGroups, groupsFromEvents, monthFigures, normalizeAlertEvents,
  safetyScore, safetyScoreFromCounts, violationCounts,
} from './dashboardStats'
import { alertEventsCodec, expensesCodec, monthCodec, tripsCodec } from './dashboardKept'
import { UFFIZIO_DAYWISE_BATCH, uffizioFromServer } from './daywise'
import { clearRequestCache } from '../data/http'

describe('violation counts from the server groups', () => {
  // The events the old Dashboard fetched (one list call per type), as { ts, type, deviceId }.
  const split = 1_000_000
  const events = [
    { ts: 10, type: 'overspeed', deviceId: 1 }, { ts: split + 5, type: 'overspeed', deviceId: 1 },
    { ts: split + 6, type: 'overspeed', deviceId: 1 }, { ts: split + 7, type: 'idle', deviceId: 1 },
    { ts: split, type: 'harsh_braking', deviceId: 2 }, { ts: split - 1, type: 'geofence_speed', deviceId: 2 },
    { ts: split + 9, type: 'harsh_acceleration', deviceId: 3 },
  ]
  const idSet = new Set([1, 2])

  it('gives the same per-type counts and safety scores as counting the events themselves', () => {
    const groups = groupsFromEvents(events, split)
    const old = list => ({ cur: list.filter(e => e.ts >= split), prev: list.filter(e => e.ts < split) })
    const mine = old(events.filter(e => idSet.has(e.deviceId)))
    expect(countsFromGroups(groups, 'after', idSet)).toEqual(violationCounts(mine.cur))
    expect(countsFromGroups(groups, 'before', idSet)).toEqual(violationCounts(mine.prev))
    for (const km of [0, 20, 80, 1234.5]) {
      expect(safetyScoreFromCounts(countsFromGroups(groups, 'after', idSet), km)).toBe(safetyScore(mine.cur, km))
      expect(safetyScoreFromCounts(countsFromGroups(groups, 'before', idSet), km)).toBe(safetyScore(mine.prev, km))
    }
  })

  it('counts only the vehicles asked for, only the counted types, and ignores a vehicle without a tracker', () => {
    const groups = [
      { deviceId: 1, type: 'overspeed', before: 2, after: 3 },
      { deviceId: null, type: 'overspeed', before: 0, after: 9 },
      { deviceId: 1, type: 'ignition_on', before: 0, after: 50 },
      { deviceId: 4, type: 'idle', before: 1, after: 1 },
    ]
    expect(countsFromGroups(groups, 'after', new Set([1]))).toEqual({ overspeed: 3 })
    expect(countsFromGroups(groups, 'before', new Set([1, 4]))).toEqual({ overspeed: 2, idle: 1 })
    expect(countsFromGroups(null, 'after', new Set())).toEqual({})
    expect(Object.keys(SAFETY_WEIGHTS)).toContain('geofence_speed')
  })

  it('local alerts: a vehicle with no id never groups', () => {
    expect(groupsFromEvents([{ ts: 1, type: 'idle', deviceId: NaN }, { ts: 1, type: 'idle', deviceId: 0 }], 5)).toEqual([])
  })
})

describe('what is kept between visits', () => {
  const through = v => JSON.parse(JSON.stringify(v))

  it('a month keeps what the cards read, and the figures come out the same', () => {
    const live = new Map([
      [1, { distanceKm: [0, 12.3456, 0, 7.2], ignitionSec: [0, 3600.4, 0, 1800], estimatedKm: [0, 0, 0, 0], totalKm: 19.5 }],
      ['uffizio:9', { distanceKm: [0, 5, 6, 0], ignitionSec: [0, 100, 200, 0], noData: false }],
    ])
    const back = monthCodec.decode(through(monthCodec.encode(live)))
    const a = monthFigures(live, [1, 'uffizio:9'], 3)
    const b = monthFigures(back, [1, 'uffizio:9'], 3)
    expect(b.dailyKm[0]).toBeCloseTo(a.dailyKm[0], 1)
    expect(b.totalKm).toBeCloseTo(a.totalKm, 1)
    expect(b.usedDays).toBe(a.usedDays)
    expect(monthCodec.decode('nonsense')).toBeUndefined()
  })

  it('alert events keep the fields the cards use and drop the rest of each vehicle', () => {
    const rows = [{ id: 'a', occurredAt: '2026-12-24T08:00:00.000Z', type: 'overspeed', severity: 'High', readAt: null, title: 'Over speed', message: 'long text', deviceId: 5, vehicleId: 'v1', vehicle: { id: 'v1', plateNo: 'ZZ 1', fleetNo: 'F1', imei: '1', make: 'Volvo', raw: { big: 1 } }, lat: 1, lng: 2 }]
    const back = alertEventsCodec.decode(through(alertEventsCodec.encode({ rows, truncated: true })))
    expect(back.truncated).toBe(true)
    expect(back.rows[0].vehicle).toEqual({ id: 'v1', plateNo: 'ZZ 1', fleetNo: 'F1', imei: '1' })
    expect(back.rows[0].message).toBeUndefined()
    expect(normalizeAlertEvents(back.rows)).toEqual(normalizeAlertEvents(rows))
  })

  it('today\'s trips and expenses round-trip', () => {
    const trips = [{ deviceId: 1, vehicleId: 'ZZ 1', vehicle: { big: 1 }, trips: [{ distanceKm: 3, driveSec: 100, idleSec: 5, open: false, startTs: 1, endTs: 2, maxSpeed: 60, path: [[1, 2]] }] }]
    expect(tripsCodec.decode(through(tripsCodec.encode(trips)))).toEqual([{ deviceId: 1, vehicleId: 'ZZ 1', trips: [{ distanceKm: 3, driveSec: 100, idleSec: 5, open: false, startTs: 1, endTs: 2, maxSpeed: 60 }] }])
    const exp = [{ type: 'Fuel', category: 'Variable', amount: 10, expenseDate: '2026-12-01', vehicle: { id: 'v', imei: '1', plateNo: 'x' }, bills: [{ big: 1 }] }]
    expect(expensesCodec.decode(through(expensesCodec.encode(exp)))[0]).toMatchObject({ type: 'Fuel', amount: 10, vehicle: { id: 'v', imei: '1' } })
    expect(expensesCodec.decode(through(expensesCodec.encode(exp)))[0].bills).toBeUndefined()
  })

  it('a month for 700 vehicles fits far under the 2 MB cap', () => {
    const live = new Map(Array.from({ length: 700 }, (_, i) => [i < 300 ? i : `uffizio:v${i}`, { distanceKm: Array.from({ length: 32 }, () => Math.random() * 300), ignitionSec: Array.from({ length: 32 }, () => Math.floor(Math.random() * 40000)) }]))
    expect(JSON.stringify(monthCodec.encode(live)).length).toBeLessThan(600_000)
  })
})

describe('the Dashboard\'s Uffizio month is one server call', () => {
  afterEach(() => { vi.unstubAllGlobals(); clearRequestCache() })
  const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  const ids = Array.from({ length: UFFIZIO_DAYWISE_BATCH * 2 + 7 }, (_, i) => `uffizio:v${i}`)

  it('all: true asks once, with no vehicle list, and says when the server computed it', async () => {
    const urls = []
    vi.stubGlobal('fetch', vi.fn(async url => {
      urls.push(String(url))
      return json({ data: { year: 2026, month: 12, capped: false, cachedAt: '2026-12-25T10:00:00.000Z', devices: ids.map(id => ({ deviceId: id, totalKm: 1 })) } })
    }))
    const r = await uffizioFromServer(2026, 12, ids, { all: true })
    expect(urls).toHaveLength(1)
    expect(urls[0]).toContain('/api/reports/uffizio-daywise')
    expect(urls[0]).not.toContain('vehicleIds')
    expect(r.derived.size).toBe(ids.length)
    expect(r.cachedAt).toBe('2026-12-25T10:00:00.000Z')
  })

  it('without it (the reports) it still asks in batches, one after another', async () => {
    const urls = []
    vi.stubGlobal('fetch', vi.fn(async url => {
      urls.push(String(url))
      const got = decodeURIComponent(/vehicleIds=([^&]+)/.exec(String(url))[1]).split(',')
      return json({ data: { devices: got.map(id => ({ deviceId: `uffizio:${id}`, totalKm: 1 })) } })
    }))
    const r = await uffizioFromServer(2026, 12, ids)
    expect(urls).toHaveLength(3)
    expect(r.derived.size).toBe(ids.length)
  })

  it('a failed call gives null (the caller then falls back as before)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { message: 'x' } })).mockResolvedValue(new Response('{}', { status: 500 })))
    expect(await uffizioFromServer(2026, 12, ids, { all: true })).toBeNull()
  })
})
