import { describe, expect, it } from 'vitest'
import {
  cleanSeries, detectFuelEvents, fuelSummary, downsample, medianOf3, rawSummary, removeDropouts,
  readingState, contextText, isSettled, eventContext, HOLD_MS, HOLD_READINGS, MOVING_KMH,
  noReadingMask, NO_READING_MAX_L, SUDDEN_FROM_L,
} from './fuelEvents'

// Invented series: a reading every 2 min unless a test says otherwise.
const T0 = Date.UTC(2026, 10, 20, 4, 0, 0)
const MIN = 60_000
const driving = () => ({ ign: true, speed: 55 })
const idling = () => ({ ign: true, speed: 0 })
const parked = () => ({ ign: false, speed: 0 })
/** Readings every 2 min from `levels`; `state(i)` gives ign/speed; `at(i)` may move the time. */
const series = (levels, state = driving, at = i => T0 + i * 2 * MIN) =>
  levels.map((litres, i) => ({ ts: at(i), litres, lat: 24 + i / 1000, lng: 54, ...state(i) }))
const run = (levels, state, opts) => detectFuelEvents(cleanSeries(series(levels, state)), opts)

describe('cleanSeries', () => {
  it('drops readings without litres and smooths single spikes', () => {
    const s = cleanSeries([
      { ts: 3, litres: 100 }, { ts: 1, litres: 100 }, { ts: 2, litres: null }, { ts: 4, litres: 160 }, { ts: 5, litres: 100 }, { ts: 6, litres: 99 },
    ])
    expect(s.map(r => r.ts)).toEqual([1, 3, 5, 6])
    expect(s.map(r => r.litres)).toEqual([100, 100, 100, 99])
  })
  it('median of 3 keeps the ends', () => {
    expect(medianOf3([{ litres: 5 }, { litres: 1 }, { litres: 9 }, { litres: 2 }]).map(r => r.litres)).toEqual([5, 5, 2, 2])
  })
  it('takes out a dropout of up to 3 readings that comes back, keeps a real change', () => {
    const lv = l => l.map((litres, ts) => ({ ts, litres }))
    expect(removeDropouts(lv([120, 0, 0, 119])).map(r => r.litres)).toEqual([120, 119])
    expect(removeDropouts(lv([120, 0, 0, 0, 121])).map(r => r.litres)).toEqual([120, 121])
    expect(removeDropouts(lv([120, 0, 0, 0, 0, 121])).map(r => r.litres)).toEqual([120, 0, 0, 0, 0, 121])
    expect(removeDropouts(lv([150, 100, 100, 100])).map(r => r.litres)).toEqual([150, 100, 100, 100])
    expect(removeDropouts(lv([120, 250, 121])).map(r => r.litres)).toEqual([120, 121])
    // Still out at the end: may be real, kept.
    expect(removeDropouts(lv([120, 120, 0, 0])).map(r => r.litres)).toEqual([120, 120, 0, 0])
  })
})

describe('detectFuelEvents — any fall or rise that reaches the threshold', () => {
  it('a drain while moving', () => {
    const levels = [200, 199.6, 199.2, 175, 150, 149.6, 149.2, 148.8]
    const [e, ...rest] = run(levels, driving)
    expect(rest).toEqual([])
    // Before / after: the median of 3 readings each side (rule 7).
    expect(e).toMatchObject({ kind: 'drain', before: 199.6, after: 149.6, litres: 50, context: 'moving', gapMin: null })
  })

  it('a drain at idle', () => {
    const ev = run([150, 150, 130, 110, 100, 100, 100, 100], idling)
    expect(ev).toEqual([expect.objectContaining({ kind: 'drain', before: 150, after: 100, litres: 50, context: 'idle' })])
  })

  it('a drain while parked, including a slow one (engine off uses no fuel)', () => {
    expect(run([150, 150, 149.8, 140, 125, 110, 100, 100, 99.9], parked)).toEqual([expect.objectContaining({ kind: 'drain', before: 150, after: 100, litres: 50, context: 'stopped' })])
    const slow = Array.from({ length: 20 }, (_, i) => 150 - i * 1.5) // 1.5 L per reading, 28.5 L
    expect(run(slow, parked)).toEqual([expect.objectContaining({ kind: 'drain', litres: 28.5, context: 'stopped' })])
  })

  it('a drain between trips, after a gap: the old trip’s last reading against the new trip’s first', () => {
    // Trip 1 until 08:00, nothing overnight, trip 2 from 06:00 next day with 40 L less.
    const at = i => (i < 4 ? T0 + i * 2 * MIN : T0 + 22 * 3600_000 + (i - 4) * 2 * MIN)
    const state = i => (i < 3 ? driving() : i === 3 ? parked() : driving())
    const pts = cleanSeries(series([180, 179.6, 179.2, 179.2, 139, 138.6, 138.2, 137.8], state, at))
    const ev = detectFuelEvents(pts)
    expect(ev).toEqual([expect.objectContaining({ kind: 'drain', before: 179.2, after: 138.6, litres: 40.6, context: 'between_trips' })])
    expect(ev[0].gapMin).toBe(22 * 60 - 6)
    expect(contextText(ev[0])).toBe('Between trips (no data for 21 h 54 min)')
  })

  it('a drop after the device was offline while driving reads as a gap', () => {
    const at = i => (i < 3 ? T0 + i * 2 * MIN : T0 + 90 * MIN + (i - 3) * 2 * MIN)
    const ev = detectFuelEvents(cleanSeries(series([180, 179.6, 179.2, 150, 149.6, 149.2], driving, at)))
    expect(ev).toEqual([expect.objectContaining({ kind: 'drain', litres: 30, context: 'gap', gapMin: 86 })])
    expect(contextText(ev[0])).toBe('After 1 h 26 min without data')
    // The optional allowance takes the litres the engine may have used meanwhile off: 20 L/h x 86 min.
    const allowed = detectFuelEvents(cleanSeries(series([180, 179.6, 179.2, 150, 149.6, 149.2], driving, at)), { allowanceLph: 20 })
    expect(allowed).toEqual([])
  })

  it('a fill, from the low before it to the high after it', () => {
    const levels = [80, 79.6, 79.2, 79, 95, 130, 160, 180, 180, 179.7]
    const ev = run(levels, parked)
    expect(ev).toHaveLength(1)
    expect(ev[0]).toMatchObject({ kind: 'fill', before: 79.2, after: 180, litres: 100.8, context: 'stopped' })
    expect(ev[0].startTs).toBe(T0 + 3 * 2 * MIN)
  })

  it('normal consumption while driving is never a drain', () => {
    const levels = Array.from({ length: 240 }, (_, i) => 200 - i * 0.5) // 120 L over 8 h of driving
    expect(run(levels, driving)).toEqual([])
    expect(fuelSummary(cleanSeries(series(levels)), [])).toMatchObject({ used: 119.5, drains: 0 })
  })

  it('a noise spike is no event', () => {
    expect(run([120, 121, 119.5, 145, 120.5, 120, 118.9, 121.2, 120, 119.8], parked)).toEqual([])
  })

  it('a dropout to 0 and back makes no drain + fill pair', () => {
    expect(run([120, 120, 0, 0, 0, 119.5, 119.4], parked)).toEqual([])
    expect(run([120, 120, 0, 0, 119.5, 119.4], driving)).toEqual([])
  })

  it('exactly at the threshold counts; just under does not', () => {
    expect(run([150, 150, 135, 135, 135], idling)).toEqual([expect.objectContaining({ kind: 'drain', litres: 15 })])
    expect(run([150, 150, 135.1, 135.1, 135.1], idling)).toEqual([])
    expect(run([100, 100, 120, 120, 120], parked, { fillThreshold: 20, drainThreshold: 50 })).toEqual([expect.objectContaining({ kind: 'fill', litres: 20 })])
    expect(run([100, 100, 119.9, 119.9, 119.9], parked, { fillThreshold: 20 })).toEqual([])
  })

  it('one episode across consecutive readings, a small step inside it does not split it', () => {
    const ev = run([150, 150, 140, 130, 129.5, 119, 109, 109, 109], idling)
    expect(ev).toEqual([expect.objectContaining({ kind: 'drain', before: 150, after: 109, litres: 41, readings: 6 })])
  })

  it('a fill and a later drain on one day, with separate thresholds', () => {
    const levels = [60, 60, 100, 140, 140, 139, 138, 120, 105, 104, 104]
    const ev = run(levels, parked)
    expect(ev.map(e => [e.kind, e.litres])).toEqual([['fill', 80], ['drain', 36]])
    expect(run(levels, parked, { drainThreshold: 40 }).map(e => e.kind)).toEqual(['fill'])
    const sum = fuelSummary(cleanSeries(series(levels, parked)), ev)
    expect(sum).toMatchObject({ start: 60, end: 104, min: 60, max: 140, filled: 80, drained: 36, fills: 1, drains: 1, used: 0 })
    expect(sum.drainsByContext).toMatchObject({ stopped: 1, moving: 0 })
  })
})

describe('rule 7: the new level must hold (client, 2026-12-02: sloshing is no fill or drain)', () => {
  const SEC30 = i => T0 + i * 30_000 // a reading every 30 s
  const runAt = (levels, state, at, opts) => detectFuelEvents(cleanSeries(series(levels, state, at)), opts)

  it('the defaults', () => {
    expect([HOLD_MS, HOLD_READINGS, MOVING_KMH]).toEqual([3 * MIN, 3, 3])
  })

  it('sloshing while driving (swings of ±35 L that come back within minutes) makes no event', () => {
    // 2 hours at 30 s: a slow 0.05 L per reading use, a 4-minute swing of ±35 L and ±4 L of jitter.
    const levels = Array.from({ length: 240 }, (_, i) => 300 - i * 0.05 + 35 * Math.sin((i * Math.PI) / 4) + ((i * 7) % 9) - 4)
    expect(runAt(levels, driving, SEC30)).toEqual([])
    expect(runAt(levels, driving, SEC30, { threshold: 10 })).toEqual([])
  })

  it('a swing up or down that holds 2 minutes and comes back is noise, moving or stopped', () => {
    const up = [...Array(10).fill(300), ...Array(4).fill(340), ...Array(10).fill(300)]
    const down = [...Array(10).fill(300), ...Array(4).fill(250), ...Array(10).fill(300)]
    for (const lv of [up, down]) {
      expect(runAt(lv, driving, SEC30)).toEqual([])
      expect(runAt(lv, parked, SEC30)).toEqual([])
    }
  })

  it('a real fill of 100 L while moving (sensor catching up after the pump) is one event with the right litres', () => {
    const levels = [...Array.from({ length: 10 }, (_, i) => 200 - i * 0.05), 250, ...Array.from({ length: 12 }, (_, i) => 300 - i * 0.05)]
    const ev = runAt(levels, driving, SEC30)
    expect(ev).toHaveLength(1)
    expect(ev[0]).toMatchObject({ kind: 'fill', context: 'moving' })
    expect(ev[0].litres).toBeGreaterThan(99)
    expect(ev[0].litres).toBeLessThanOrEqual(100.5)
  })

  it('while moving a change is only an event once it held 3 minutes and 3 readings', () => {
    const base = Array(10).fill(200)
    expect(runAt([...base, 150, 150], driving, SEC30)).toEqual([]) // 30 s at the new level: not yet
    expect(runAt([...base, 150, 150, 150, 150, 150], driving, SEC30)).toEqual([]) // 2 min: not yet
    expect(runAt([...base, ...Array(7).fill(150)], driving, SEC30)).toEqual([expect.objectContaining({ kind: 'drain', litres: 50 })]) // 3 min
  })

  it('a stationary drain is still found at once; one that comes back within 3 minutes is not', () => {
    const at1 = i => T0 + i * MIN
    expect(runAt([150, 150, 150, 110], parked, at1)).toEqual([expect.objectContaining({ kind: 'drain', litres: 40, context: 'stopped' })])
    expect(runAt([150, 150, 150, 110, 110, 110, 110, 110, 110], parked, at1)).toEqual([expect.objectContaining({ kind: 'drain', before: 150, after: 110, litres: 40 })])
    expect(runAt([150, 150, 150, 110, 110, 150, 150, 150], parked, at1)).toEqual([])
  })

  it('steps under the limit are ignored, however they line up', () => {
    expect(runAt([...Array(10).fill(200), ...Array(10).fill(190)], driving, SEC30)).toEqual([])
    expect(runAt([...Array(10).fill(200), ...Array(10).fill(190)], parked, SEC30)).toEqual([])
    expect(runAt([...Array(10).fill(200), ...Array(10).fill(214)], parked, SEC30, { threshold: 15 })).toEqual([])
  })
})

describe('rule 0: CAN zero / near-zero is no reading (client, 2026-12-02, SMART5)', () => {
  const D = driving, P = parked
  /** [litres, state] pairs, a reading every minute. */
  const can = pairs => pairs.map(([litres, st], i) => ({ ts: T0 + i * MIN, litres, ...st() }))
  const clean = (pairs, method = 'CAN_VOLUME') => cleanSeries(can(pairs), { method })

  it('the constants', () => {
    expect([NO_READING_MAX_L, SUDDEN_FROM_L]).toEqual([1, 5])
  })

  it('0 / 1 L while parked, then the real level again: no drain, no fill, no point', () => {
    const pairs = [[39, D], [39, D], [38.9, D], [1, P], [0, P], [0.5, P], [38, D], [38, D], [37.9, D], [37.9, D]]
    const s = clean(pairs)
    expect(s.every(p => p.litres > 30)).toBe(true)
    expect(detectFuelEvents(s)).toEqual([])
    // CAN percent: the same rule.
    expect(clean(pairs, 'CAN').every(p => p.litres > 30)).toBe(true)
  })

  it('a parked stretch off by the limit that is back when the engine starts (32 → 10 → 38) is no reading', () => {
    const pairs = [[32, D], [32, D], [31.9, D], [10, P], [10, P], [10, P], [10, P], [38, D], [38, D], [37.9, D], [37.9, D]]
    const s = clean(pairs)
    expect(s.map(p => p.litres)).not.toContain(10)
    expect(detectFuelEvents(s)).toEqual([])
  })

  it('a real drain while parked on the CAN stays one (the level does not come back)', () => {
    const pairs = [[40, D], [40, D], [40, D], [20, P], [20, P], [20, P], [20, D], [20, D], [20, D], [20, D]]
    expect(detectFuelEvents(clean(pairs))).toEqual([expect.objectContaining({ kind: 'drain', litres: 20 })])
  })

  it('a sudden 0 while driving that comes back within 3 minutes is no reading; at the very end it waits', () => {
    const mask = noReadingMask(can([[30, D], [30, D], [0, D], [0, D], [30, D], [29.9, D]]), { method: 'CAN_VOLUME' })
    expect(mask).toEqual([false, false, true, true, false, false])
    // Newest readings, the window not over yet: not shown as a level.
    expect(noReadingMask(can([[30, D], [30, D], [0, D]]), { method: 'CAN_VOLUME' })).toEqual([false, false, true])
    // 0 for longer than the window while driving, from 30 L: real (a drain, kept).
    const long = can([[30, D], [30, D], ...Array(6).fill([0, D])])
    expect(noReadingMask(long, { method: 'CAN_VOLUME' }).some(Boolean)).toBe(false)
  })

  it('a real empty tank after a gradual fall while driving is kept', () => {
    const pairs = Array.from({ length: 12 }, (_, i) => [Math.max(0, 5.5 - i * 0.5), D])
    const s = clean(pairs)
    expect(s[s.length - 1].litres).toBe(0)
    expect(detectFuelEvents(s)).toEqual([])
  })

  it('only the CAN methods: a table method keeps its readings as they are', () => {
    const list = can([[39, D], [1, P], [0, P], [38, D]])
    expect(noReadingMask(list, { method: 'PORT' })).toEqual([false, false, false, false])
    expect(noReadingMask(list, { method: null })).toEqual([false, false, false, false])
    expect(noReadingMask(list, { method: 'CAN_VOLUME' })).toEqual([false, true, true, false])
  })
})

describe('context and settling', () => {
  it('reading states', () => {
    expect(readingState({ ign: false, speed: 30 })).toBe('stopped')
    expect(readingState({ ign: true, speed: 30 })).toBe('moving')
    expect(readingState({ ign: null, speed: 30 })).toBe('moving')
    expect(readingState({ ign: true, speed: 0 })).toBe('idle')
    expect(readingState({ ign: null, speed: null })).toBe('unknown')
  })
  it('the context is where the level moved, not the reading before it', () => {
    // Drove in, switched off, refuelled.
    const ev = run([80, 79.6, 79.2, 120, 160, 160, 160], i => (i < 3 ? driving() : parked()))
    expect(ev).toEqual([expect.objectContaining({ kind: 'fill', context: 'stopped' })])
  })

  it('engine off then on inside the event is between trips', () => {
    const pts = series([100, 80, 60], i => (i === 0 ? parked() : driving()))
    expect(eventContext(pts, 0, 2)).toEqual({ context: 'between_trips', gapMin: null })
  })
  it('an event is settled once 3 readings follow it', () => {
    const pts = cleanSeries(series([150, 150, 100, 100, 100], parked))
    const [e] = detectFuelEvents(pts)
    expect(isSettled(e, pts)).toBe(false)
    expect(isSettled(e, cleanSeries(series([150, 150, 100, 100, 100, 100], parked)))).toBe(true)
  })
})

describe('summaries and the graph', () => {
  it('empty series', () => {
    expect(fuelSummary([], [])).toMatchObject({ readings: 0, start: null, used: null })
    expect(rawSummary([{ ts: 2, raw: 3000 }, { ts: 1, raw: 3100 }])).toEqual({ readings: 2, start: 3100, end: 3000, min: 3000, max: 3100 })
  })

  it('downsample keeps the highs and lows of each bucket', () => {
    const pts = Array.from({ length: 10_000 }, (_, i) => ({ ts: i, v: i === 5000 ? 500 : 100 }))
    const d = downsample(pts, 200)
    expect(d.length).toBeLessThanOrEqual(200)
    expect(d.some(p => p.v === 500)).toBe(true)
    expect(d.every((p, i) => i === 0 || p.ts >= d[i - 1].ts)).toBe(true)
  })
})
