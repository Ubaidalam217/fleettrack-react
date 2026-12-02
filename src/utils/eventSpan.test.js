import { describe, expect, it } from 'vitest'
import { eventSpan, eventDistanceKm, formatKm, formatSpanDuration, spanText, toSec } from './eventSpan.js'
import { haversineMeters } from './distance.js'

const m = (ts, o = {}) => ({ 'device.id': 7, timestamp: ts, 'position.latitude': 24.4, 'position.longitude': 54.4, 'position.speed': 60, ...o })

describe('eventSpan', () => {
  it('counts only the intervals inside the window, odometer first', () => {
    const msgs = [
      m(100, { 'vehicle.mileage': 900 }),
      m(200, { 'vehicle.mileage': 901, 'position.latitude': 24.409 }),   // start
      m(260, { 'vehicle.mileage': 902.5, 'position.latitude': 24.42 }),
      m(320, { 'vehicle.mileage': 903, 'position.latitude': 24.425 }),   // end
      m(400, { 'vehicle.mileage': 910, 'position.latitude': 24.49 }),
    ]
    const s = eventSpan(msgs, 200, 320)
    expect(s).toEqual({ startLat: 24.409, startLng: 54.4, endLat: 24.425, endLng: 54.4, distanceKm: 2 })
  })

  it('falls back to GPS when there is no odometer, and skips invalid fixes for the places', () => {
    const msgs = [m(0), m(60, { 'position.latitude': 24.405 }), m(120, { 'position.latitude': 24.41, 'position.valid': false })]
    const s = eventSpan(msgs, 0, 120)
    expect(s.distanceKm).toBeCloseTo(haversineMeters(24.4, 54.4, 24.405, 54.4) / 1000, 2)
    expect(s.endLat).toBe(24.405)
  })

  it('a stationary type is 0 km; no message inside → null', () => {
    const msgs = [m(0, { 'position.speed': 2.5 }), m(60, { 'position.speed': 2.5, 'position.latitude': 24.401 })]
    expect(eventSpan(msgs, 0, 60, { stationary: true }).distanceKm).toBe(0)
    expect(eventSpan(msgs, 0, 60).distanceKm).toBeGreaterThan(0)
    expect(eventSpan(msgs, 100, 200)).toBeNull()
    expect(eventSpan(msgs, 60, 0)).toBeNull()
    expect(eventSpan(null, 0, 60)).toBeNull()
  })
})

describe('eventDistanceKm', () => {
  const msgs = [m(1000), m(1060, { 'position.latitude': 24.405 })]
  it('the stored value wins', () => {
    expect(eventDistanceKm({ distanceKm: 3.4, occurredAt: 1000, endedAt: 1060 }, msgs)).toBe(3.4)
  })
  it('else from the messages; idle 0; still open null', () => {
    expect(eventDistanceKm({ occurredAt: new Date(1000_000).toISOString(), endedAt: new Date(1060_000).toISOString() }, msgs)).toBeGreaterThan(0.5)
    expect(eventDistanceKm({ type: 'idle', occurredAt: 1000, endedAt: 1060 }, msgs)).toBe(0)
    expect(eventDistanceKm({ occurredAt: 1000, endedAt: null }, msgs)).toBeNull()
  })
})

describe('formatting', () => {
  it('km, duration and the "for … · … km" line', () => {
    expect(formatKm(3.44)).toBe('3.4 km')
    expect(formatKm(0)).toBe('0.0 km')
    expect(formatKm(null)).toBe('—')
    expect(formatSpanDuration(45)).toBe('45 s')
    expect(formatSpanDuration(720)).toBe('12 min')
    expect(formatSpanDuration(3900)).toBe('1 h 05 min')
    expect(spanText({ endedAt: 'x', durationSec: 720, distanceKm: 3.4 })).toBe('for 12 min · 3.4 km')
    expect(spanText({ endedAt: 'x', durationSec: 720 })).toBe('for 12 min')
    expect(spanText({ endedAt: null, durationSec: 720 })).toBe('')
  })
  it('toSec reads seconds, ms, ISO and Date', () => {
    expect(toSec(1700000000)).toBe(1700000000)
    expect(toSec(1700000000123)).toBe(1700000000)
    expect(toSec('2026-01-01T00:00:00Z')).toBe(1767225600)
    expect(toSec(new Date(5000))).toBe(5)
    expect(toSec(null)).toBeNull()
  })
})

describe('createSpanIndex', () => {
  it('gives the same span as eventSpan for any window', async () => {
    const { createSpanIndex } = await import('./eventSpan.js')
    const msgs = Array.from({ length: 40 }, (_, i) => m(i * 30, {
      'position.latitude': 24.4 + i * 0.002, 'position.speed': i % 7 === 0 ? 0 : 50,
      ...(i % 3 ? { 'vehicle.mileage': 1000 + i * 0.23 } : {}),
    }))
    const idx = createSpanIndex(msgs)
    for (const [a, b] of [[0, 1170], [45, 600], [300, 300], [610, 1000], [2000, 3000]]) {
      expect(idx(a, b)).toEqual(eventSpan(msgs, a, b))
    }
    expect(idx(0, 60, { stationary: true }).distanceKm).toBe(0)
  })
})
