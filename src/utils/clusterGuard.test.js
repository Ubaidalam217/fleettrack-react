import { describe, it, expect } from 'vitest'
import { clustersAreStuck } from './clusterGuard'

describe('clustersAreStuck', () => {
  it('is fine with no bubbles', () => {
    expect(clustersAreStuck({ zoom: 17, disableAtZoom: 16, clusterCounts: [] })).toBe(false)
  })
  it('flags any bubble at or past the no-cluster zoom', () => {
    expect(clustersAreStuck({ zoom: 16, disableAtZoom: 16, clusterCounts: [3] })).toBe(true)
    expect(clustersAreStuck({ zoom: 18, disableAtZoom: 16, clusterCounts: [5, 2] })).toBe(true)
  })
  it('allows real bubbles when zoomed out', () => {
    expect(clustersAreStuck({ zoom: 8, disableAtZoom: 16, clusterCounts: [3, 12] })).toBe(false)
  })
  it('flags a bubble whose vehicles are also drawn on their own, at any zoom', () => {
    expect(clustersAreStuck({ zoom: 12, disableAtZoom: 16, clusterCounts: [4, 7], doubledMarkers: 4 })).toBe(true)
    expect(clustersAreStuck({ zoom: 12, disableAtZoom: 16, clusterCounts: [4, 7], doubledMarkers: 0 })).toBe(false)
  })
  it('flags bubbles of one or zero', () => {
    expect(clustersAreStuck({ zoom: 8, disableAtZoom: 16, clusterCounts: [3, 1] })).toBe(true)
    expect(clustersAreStuck({ zoom: 8, disableAtZoom: 16, clusterCounts: [0] })).toBe(true)
  })
})
