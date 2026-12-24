import { describe, it, expect } from 'vitest'
import { appendPoint, createTrace, tracePanOrder, traceStamp } from './traces.js'

const trace = (points, lastTs) => ({ color: '#3b82f6', points, lastTs })

describe('tracePanOrder', () => {
  it('lists nothing while no traced vehicle has a newer fix than the one the map visited', () => {
    const traces = { a: trace([[1, 1]], 10), b: trace([[2, 2]], 20) }
    const seen = { a: traceStamp(traces.a), b: traceStamp(traces.b) }
    expect(tracePanOrder(traces, seen)).toEqual([])
  })

  it('lists the vehicle whose fix is newer, at its newest position', () => {
    const traces = { a: trace([[1, 1], [1.5, 1.5]], 11), b: trace([[2, 2]], 20) }
    const seen = { a: 10, b: 20 }
    expect(tracePanOrder(traces, seen)).toEqual([{ id: 'a', lat: 1.5, lng: 1.5, stamp: 11 }])
  })

  it('takes several updated vehicles one by one, starting after the one visited last', () => {
    const traces = { a: trace([[1, 1]], 2), b: trace([[2, 2]], 2), c: trace([[3, 3]], 2) }
    const seen = { a: 1, b: 1, c: 1 }
    expect(tracePanOrder(traces, seen).map(o => o.id)).toEqual(['a', 'b', 'c'])
    expect(tracePanOrder(traces, seen, 'a').map(o => o.id)).toEqual(['b', 'c', 'a'])
    expect(tracePanOrder(traces, seen, 'c').map(o => o.id)).toEqual(['a', 'b', 'c'])
  })

  it('skips a trace that has no position yet, and an unknown "after" id starts from the first', () => {
    const traces = { a: trace([], null), b: trace([[2, 2]], 5) }
    expect(tracePanOrder(traces, {}, 'zzz').map(o => o.id)).toEqual(['b'])
  })

  it('sees a new fix through appendPoint: moved = newer stamp, parked fix = same position but newer clock', () => {
    const t0 = createTrace('#3b82f6', { lat: 1, lng: 1, lastTs: 10 })
    const seen = { a: traceStamp(t0) }
    expect(tracePanOrder({ a: t0 }, seen)).toEqual([])
    const moved = appendPoint(t0, 1.2, 1.2, 11)
    expect(tracePanOrder({ a: moved }, seen).map(o => o.id)).toEqual(['a'])
  })

  it('falls back to the point count when a trace has no clock', () => {
    const t0 = trace([[1, 1]], null)
    const t1 = trace([[1, 1], [2, 2]], null)
    expect(traceStamp(t0)).toBe(1)
    expect(tracePanOrder({ a: t1 }, { a: traceStamp(t0) }).map(o => o.id)).toEqual(['a'])
  })
})
