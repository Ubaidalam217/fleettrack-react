import { describe, expect, it } from 'vitest'
import { daysInMonth, deriveDeviceMonth, uaeDayStart } from './daywiseCore.js'
import {
  MAX_MERGE_DAYS, completeServerMonth, mergeMissingDays, planMissingDays, windowDayStarts,
} from './daywiseMerge.js'

// Invented data only. "Now" is 2026-12-25 15:00 UAE.
const Y = 2026, M = 12
const NOW = (uaeDayStart(Y, M, 25) + 15 * 3600) * 1000
const key = d => `${Y}-${String(M).padStart(2, '0')}-${String(d).padStart(2, '0')}`

const msg = (id, ts, odo, ign = true) => ({
  'device.id': id, timestamp: ts, 'engine.ignition.status': ign, 'vehicle.mileage': odo,
  'position.latitude': 25, 'position.longitude': 55, 'position.speed': 30, 'position.valid': true,
})

/** Every 10 minutes from day 1 to 25 15:00, ignition on, 1 km per step; one vehicle drives through midnight. */
function fixture(id, startOdo) {
  const out = []
  let odo = startOdo
  const from = uaeDayStart(Y, M, 1)
  const to = uaeDayStart(Y, M, 25) + 15 * 3600
  for (let t = from + 120; t <= to; t += 600) {
    const hour = ((t - from) / 3600) % 24
    const on = hour >= 6 && hour < 23.9 // parked overnight except the end: crosses midnight at 23:50 -> 00:00
    if (on) odo += 1
    out.push(msg(id, t, odo, on))
  }
  return out
}

const IDS = [101, 102]
const ALL = new Map(IDS.map((id, i) => [id, fixture(id, 1000 * (i + 1))]))
const FULL = new Map(IDS.map(id => [id, deriveDeviceMonth(ALL.get(id), Y, M)]))

/** What the server would hold: every day except `missing`, rounded engine seconds. */
function serverData(missing) {
  const devices = IDS.map(id => {
    const f = FULL.get(id)
    const dev = { deviceId: id, distanceKm: f.distanceKm.slice(), ignitionSec: f.ignitionSec.map(Math.round), totalKm: 0, totalSec: 0 }
    for (let d = 1; d <= daysInMonth(Y, M); d++) {
      if (d > 25 || missing.includes(d)) { dev.distanceKm[d] = 0; dev.ignitionSec[d] = 0 }
    }
    dev.totalKm = dev.distanceKm.reduce((a, b) => a + b, 0)
    dev.totalSec = dev.ignitionSec.reduce((a, b) => a + b, 0)
    return dev
  })
  return { year: Y, month: M, devices, missingDays: missing.map(key), capped: false }
}

/** A fake Flespi: the messages of the asked day starts, grouped by device; counts the calls. */
function fakeFetch(calls = []) {
  return async dayStarts => {
    const byDevice = new Map()
    for (const ds of dayStarts) {
      calls.push(ds)
      for (const [id, msgs] of ALL) {
        const part = msgs.filter(m => m.timestamp >= ds && m.timestamp < ds + 86400)
        byDevice.set(id, [...(byDevice.get(id) ?? []), ...part])
      }
    }
    return { byDevice, capped: false }
  }
}

describe('planMissingDays', () => {
  it('nothing missing -> none', () => {
    expect(planMissingDays([], Y, M, NOW)).toEqual({ mode: 'none', days: [] })
  })
  it('today and/or yesterday -> merge', () => {
    expect(planMissingDays([key(25)], Y, M, NOW)).toEqual({ mode: 'merge', days: [25] })
    expect(planMissingDays([key(24), key(25)], Y, M, NOW)).toEqual({ mode: 'merge', days: [24, 25] })
    expect(MAX_MERGE_DAYS).toBe(2)
  })
  it('three missing days, or one old day, or a day of another month -> full', () => {
    expect(planMissingDays([key(23), key(24), key(25)], Y, M, NOW).mode).toBe('full')
    expect(planMissingDays([key(3)], Y, M, NOW).mode).toBe('full')
    expect(planMissingDays([key(23)], Y, M, NOW).mode).toBe('full') // two days back is no longer "recent"
    expect(planMissingDays(['2026-11-30'], Y, M, NOW).mode).toBe('full')
    expect(planMissingDays(['nonsense'], Y, M, NOW).mode).toBe('full')
  })
  it('an old month with all its days missing is a full fallback', () => {
    const all = Array.from({ length: 30 }, (_, i) => `2026-09-${String(i + 1).padStart(2, '0')}`)
    expect(planMissingDays(all, 2026, 9, NOW).mode).toBe('full')
  })
})

describe('windowDayStarts', () => {
  it('reads the day before, the day, and the day after once it has begun', () => {
    const t = d => uaeDayStart(Y, M, d)
    expect(windowDayStarts([25], Y, M, NOW)).toEqual([t(24), t(25)])
    expect(windowDayStarts([24, 25], Y, M, NOW)).toEqual([t(23), t(24), t(25)])
    expect(windowDayStarts([24], Y, M, NOW)).toEqual([t(23), t(24), t(25)])
  })
})

describe('server days + browser days = the full browser month', () => {
  for (const missing of [[25], [24, 25]]) {
    it(`missing ${missing.join(' and ')}: same per-day figures and totals as computing every day`, async () => {
      const calls = []
      const r = await completeServerMonth(serverData(missing), IDS, Y, M, fakeFetch(calls), NOW)
      expect(r.merged).toBe(true)
      expect(r.partial).toBe(false)
      for (const id of IDS) {
        const got = r.derived.get(id)
        const want = FULL.get(id)
        for (let d = 1; d <= 25; d++) {
          expect(got.distanceKm[d]).toBeCloseTo(want.distanceKm[d], 9)
          expect(got.ignitionSec[d]).toBe(Math.round(want.ignitionSec[d]))
        }
        expect(got.totalKm).toBeCloseTo(want.totalKm, 6)
        expect(Math.abs(got.totalSec - want.totalSec)).toBeLessThan(3) // the server rounds each day to whole seconds
      }
      // Days read: only the missing days and their neighbours, never the whole month.
      expect(calls.length).toBeLessThanOrEqual(3)
    })
  }

  it('the server answer is not changed (copied), and a device the server has no row for gets an entry', () => {
    const data = serverData([25])
    const before = JSON.stringify(data)
    const byDevice = new Map([[999, [msg(999, uaeDayStart(Y, M, 25) + 3600, 5), msg(999, uaeDayStart(Y, M, 25) + 3900, 7)]]])
    const merged = mergeMissingDays(data.devices, byDevice, [...IDS, 999], [25], Y, M)
    expect(JSON.stringify(data)).toBe(before)
    expect(merged.get(999).distanceKm[25]).toBeCloseTo(2, 9)
    expect(merged.get(999).distanceKm).toHaveLength(daysInMonth(Y, M) + 1)
    expect(merged.get(101).totalKm).toBe(data.devices[0].totalKm) // nothing new for it
  })

  it('no missing days: the server month is returned and nothing is fetched', async () => {
    const calls = []
    const r = await completeServerMonth(serverData([]), IDS, Y, M, fakeFetch(calls), NOW)
    expect(r.merged).toBe(false)
    expect(calls).toEqual([])
    expect(r.derived.get(101).totalKm).toBeCloseTo(serverData([]).devices[0].totalKm, 9)
  })

  it('many missing days: null (the caller computes the whole month) and no day is fetched', async () => {
    const calls = []
    const r = await completeServerMonth(serverData([1, 2, 3, 24, 25]), IDS, Y, M, fakeFetch(calls), NOW)
    expect(r).toBeNull()
    expect(calls).toEqual([])
  })

  it('the day read failing does not throw: the server part is returned, flagged partial', async () => {
    const data = serverData([25])
    const r = await completeServerMonth(data, IDS, Y, M, async () => { throw new Error('429') }, NOW)
    expect(r.partial).toBe(true)
    expect(r.derived.get(101).distanceKm[20]).toBeCloseTo(FULL.get(101).distanceKm[20], 9)
    expect(r.derived.get(101).distanceKm[25]).toBe(0)
  })

  it('a day read that hit the message cap marks the month capped', async () => {
    const f = fakeFetch()
    const r = await completeServerMonth(serverData([25]), IDS, Y, M, async ds => ({ ...(await f(ds)), capped: true }), NOW)
    expect(r.capped).toBe(true)
  })
})
