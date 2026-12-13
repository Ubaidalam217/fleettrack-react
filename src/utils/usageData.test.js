import { describe, expect, it } from 'vitest'
import { computeUsage } from './usageData'

// Invented samples; the clock is 10:00 UAE (06:00 UTC) on 13 Dec 2026.
const NOW = Date.UTC(2026, 11, 13, 6, 0)
const T0 = Date.UTC(2026, 11, 13, 4, 0) / 1000 // 08:00 UAE
const msg = (dt, speed) => ({ timestamp: T0 + dt, 'position.speed': speed, 'engine.ignition.status': true, 'position.latitude': 25.2 + dt / 1e5, 'position.longitude': 55.3 })

describe('computeUsage', () => {
  it('max speed today is whole km/h (a decimal speed printed 79.00033012383241 km/h)', () => {
    const u = computeUsage([msg(0, 10), msg(60, 79.00033012383241), msg(120, 40.6)], NOW)
    expect(u.maxSpeed).toBe(79)
  })

  it('a day with no messages is all stopped, counted from 00:00 UAE (10 h at 10:00 UAE)', () => {
    expect(computeUsage([], NOW).stopSec).toBe(10 * 3600)
  })
})
