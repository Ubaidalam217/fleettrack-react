import { describe, expect, it } from 'vitest'
import { markerVisible } from './liveMarkerVisibility'

describe('markerVisible', () => {
  it('shows everything by default', () => {
    expect(markerVisible({ id: 1 })).toBe(true)
  })
  it('hide vehicles only counts while the heat map is on', () => {
    expect(markerVisible({ id: 1, heatOn: false, hideVehicles: true })).toBe(true)
    expect(markerVisible({ id: 1, heatOn: true, hideVehicles: true })).toBe(false)
  })
  it('only-selected keeps just the selected vehicle, and nothing hides without a selection', () => {
    expect(markerVisible({ id: 1, onlyFocus: true, focusId: 1 })).toBe(true)
    expect(markerVisible({ id: 2, onlyFocus: true, focusId: 1 })).toBe(false)
    expect(markerVisible({ id: 2, onlyFocus: true, focusId: null })).toBe(true)
  })
})
