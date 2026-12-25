import { describe, expect, it } from 'vitest'
import { liveBadgeState } from './liveBadge'

const label = s => liveBadgeState(s).label

describe('header connection badge', () => {
  it('says LIVE only when a real read answered', () => {
    expect(label({ isConnected: true })).toBe('LIVE')
    expect(label({ isConnected: true, cached: true })).toBe('LIVE')
  })

  it('shows a calm "Updating…" while the last-known data is on screen', () => {
    const b = liveBadgeState({ cached: true, connecting: false })
    expect(b).toEqual({ label: 'Updating…', tone: 'neutral', blink: false })
    // Never "Reconnecting" or "Connecting" for kept data, whatever else is set.
    expect(label({ cached: true, connecting: true })).toBe('Updating…')
    expect(label({ cached: true, noVehicles: true })).toBe('Updating…')
  })

  it('keeps the other states as they were', () => {
    expect(label({ connecting: true })).toBe('Connecting...')
    expect(label({ connecting: false })).toBe('Reconnecting...')
    expect(label({ noVehicles: true })).toBe('Offline · No vehicles')
    expect(liveBadgeState({ connecting: false }).tone).toBe('warn')
  })

  it('a real failure (cached cleared by the store) shows the fault', () => {
    expect(label({ isConnected: false, cached: false, connecting: false })).toBe('Reconnecting...')
  })
})
