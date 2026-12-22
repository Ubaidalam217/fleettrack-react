import { describe, expect, it } from 'vitest'
import {
  applyRoadLegs, clearRoadLegs, estimateBanner, routeKey, routePoints,
  cleanRouteOptions, routeOptionsKey, isDefaultRouteOptions, routeChoices, selectRoute,
  labelPoint, pickLabels, viaInsertIndex, insertViaStop,
} from './roadRoute'

const stop = (lat, lng, over = {}) => ({ name: 's', lat, lng, legDriveMin: null, legSource: 'SPEED', ...over })
const road = { estimated: false, legs: [{ distanceKm: 52, durationMin: 45 }, { distanceKm: 51, durationMin: 40 }] }

describe('routePoints / routeKey', () => {
  it('needs two or more placed stops', () => {
    expect(routePoints([stop(24, 54)])).toBeNull()
    expect(routePoints([stop(24, 54), stop(null, null)])).toBeNull()
    expect(routePoints([stop(24, 54), stop(25, 55)])).toEqual([{ lat: 24, lng: 54 }, { lat: 25, lng: 55 }])
  })
  it('the key moves with a stop, not with a name or a stay', () => {
    const a = [stop(24, 54), stop(25, 55)]
    expect(routeKey(a)).toBe(routeKey([{ ...a[0], name: 'Yard', stayMin: 20 }, a[1]]))
    expect(routeKey(a)).not.toBe(routeKey([a[0], stop(25.001, 55)]))
    expect(routeKey([stop(24, 54), stop(null, null)])).toBe('')
  })
})

describe('applyRoadLegs', () => {
  const stops = [stop(24, 54), stop(24, 55), stop(24, 56)]
  it('fills each leg from the route as ROUTING', () => {
    const out = applyRoadLegs(stops, road)
    expect(out.map(s => [s.legDriveMin, s.legSource])).toEqual([[null, 'SPEED'], [45, 'ROUTING'], [40, 'ROUTING']])
  })
  it('keeps a leg the user typed', () => {
    const out = applyRoadLegs([stops[0], { ...stops[1], legDriveMin: 99, legSource: 'MANUAL' }, stops[2]], road)
    expect(out[1]).toMatchObject({ legDriveMin: 99, legSource: 'MANUAL' })
    expect(out[2]).toMatchObject({ legDriveMin: 40, legSource: 'ROUTING' })
  })
  it('returns the same array when nothing changes', () => {
    const once = applyRoadLegs(stops, road)
    expect(applyRoadLegs(once, road)).toBe(once)
  })
  it('an estimated route (or none) sets nothing and undoes earlier road legs', () => {
    const once = applyRoadLegs(stops, road)
    const back = applyRoadLegs(once, { estimated: true, legs: [] })
    expect(back.map(s => s.legSource)).toEqual(['SPEED', 'SPEED', 'SPEED'])
    expect(back[1].legDriveMin).toBeNull()
    expect(applyRoadLegs(stops, { estimated: true })).toBe(stops)
    expect(clearRoadLegs(stops)).toBe(stops)
  })
  it('does not touch trip legs when an estimate comes back', () => {
    const t = [stops[0], { ...stops[1], legDriveMin: 30, legSource: 'TRIP' }, stops[2]]
    expect(applyRoadLegs(t, null)).toBe(t)
  })
})

describe('estimateBanner', () => {
  it('says the road routing is not set up', () => {
    expect(estimateBanner('Road routing is not set up')).toBe('Estimated route - road routing is not set up')
    expect(estimateBanner('GOOGLE is not set up on the server')).toBe('Estimated route - road routing is not set up')
    expect(estimateBanner(null)).toBe('Estimated route - road routing is not set up')
  })
  it('says when the service did not answer', () => {
    expect(estimateBanner('ORS did not answer (answered 503), so the route is estimated')).toBe('Estimated route - the road service did not answer')
  })
})

describe('route options', () => {
  it('keeps known values, sorted, once', () => {
    expect(cleanRouteOptions({ preference: 'scenic', avoid: ['tolls', 'x', 'ferries', 'tolls'] })).toEqual({ preference: 'recommended', avoid: ['ferries', 'tolls'] })
    expect(cleanRouteOptions(undefined)).toEqual({ preference: 'recommended', avoid: [] })
  })
  it('the key ignores order; the default is recognised', () => {
    expect(routeOptionsKey({ preference: 'shortest', avoid: ['tolls', 'highways'] })).toBe(routeOptionsKey({ preference: 'shortest', avoid: ['highways', 'tolls'] }))
    expect(isDefaultRouteOptions({ preference: 'recommended', avoid: [] })).toBe(true)
    expect(isDefaultRouteOptions({ preference: 'fastest', avoid: [] })).toBe(false)
  })
})

describe('alternatives', () => {
  const fast = { id: 'r0', label: 'Fastest', geometry: [[24, 54], [24.2, 54.4]], legs: [{ distanceKm: 56, durationMin: 40 }], distanceKm: 56, durationMin: 40 }
  const rec = { id: 'r1', label: 'Recommended', geometry: [[24, 54], [24.1, 54.4]], legs: [{ distanceKm: 50, durationMin: 45 }], distanceKm: 50, durationMin: 45 }
  const answer = { estimated: false, provider: 'ORS', geometry: rec.geometry, legs: rec.legs, distanceKm: 50, durationMin: 45, alternatives: [fast, rec], selected: 1 }

  it('an answer from before the alternatives is its one route', () => {
    const old = { estimated: false, geometry: [[24, 54], [25, 55]], legs: [{ distanceKm: 140, durationMin: 95 }], distanceKm: 140, durationMin: 95 }
    expect(routeChoices(old)).toEqual([{ id: 'r0', label: 'Fastest', via: null, geometry: old.geometry, legs: old.legs, distanceKm: 140, durationMin: 95 }])
    expect(selectRoute(old, 5)).toMatchObject({ selected: 0, durationMin: 95 })
  })
  it('reads the alternatives even when the top-level line is missing', () => {
    expect(routeChoices({ estimated: false, alternatives: [fast, rec] })).toHaveLength(2)
    expect(selectRoute({ estimated: false, alternatives: [fast, rec], selected: 1 }).geometry).toBe(rec.geometry)
  })
  it('the estimate has nothing to choose', () => {
    expect(routeChoices({ estimated: true, geometry: [[1, 1], [2, 2]] })).toEqual([])
    const est = { estimated: true }
    expect(selectRoute(est, 1)).toBe(est)
  })
  it('selecting a route puts its line, legs and totals on top (what is applied and saved)', () => {
    const s = selectRoute(answer, 0)
    expect(s).toMatchObject({ selected: 0, geometry: fast.geometry, legs: fast.legs, distanceKm: 56, durationMin: 40, provider: 'ORS' })
    expect(selectRoute(answer, undefined).selected).toBe(1) // the server's pick
    expect(selectRoute(answer, 9).selected).toBe(1)
    // and the legs then go onto the stops as before
    const stops = [{ lat: 24, lng: 54, legSource: 'SPEED' }, { lat: 24.2, lng: 54.4, legSource: 'SPEED', legDriveMin: null }]
    expect(applyRoadLegs(stops, s)[1]).toMatchObject({ legDriveMin: 40, legSource: 'ROUTING' })
  })
})

describe('labelPoint', () => {
  const a = [[24, 54], [24, 54.2], [24, 54.4]]
  it('is the midpoint of a route on its own', () => {
    const p = labelPoint(a)
    expect(p[0]).toBeCloseTo(24, 5)
    expect(p[1]).toBeCloseTo(54.2, 2)
  })
  it('moves off road another route shares', () => {
    // b shares a's first half exactly, then leaves it
    const b = [[24, 54], [24, 54.2], [24.1, 54.3], [24, 54.4]]
    const p = labelPoint(b, [a])
    expect(p[0]).toBeGreaterThan(24.01) // on b's own stretch
  })
  it('null for no line', () => {
    expect(labelPoint(null)).toBeNull()
    expect(labelPoint([[1, 1]])).toBeNull()
  })
})

describe('pickLabels', () => {
  const box = (x, y, spanPx = 300) => ({ x, y, w: 100, h: 24, spanPx })
  it('shows labels that fit, in priority order, and drops one that overlaps', () => {
    expect(pickLabels([box(200, 200), box(230, 210), box(400, 300)], { width: 600, height: 500 })).toEqual([0, 2])
  })
  it('hides labels when zoomed too far out, off the edge or under the controls', () => {
    const reserved = [{ x: 0, y: 0, w: 60, h: 100 }]
    expect(pickLabels([box(200, 200, 40)], { width: 600, height: 500 })).toEqual([])
    expect(pickLabels([box(590, 200)], { width: 600, height: 500 })).toEqual([])
    expect(pickLabels([box(50, 60)], { width: 600, height: 500, reserved })).toEqual([])
    expect(pickLabels([null, box(300, 300)], { width: 600, height: 500 })).toEqual([1])
  })
})

describe('drag the line to add a via stop', () => {
  // A → B → C along latitude 24, the line through them.
  const line = [[24, 54], [24, 54.1], [24, 54.2], [24, 54.3], [24, 54.4], [24, 54.5], [24, 54.6]]
  const A = { lat: 24, lng: 54 }, B = { lat: 24, lng: 54.3 }, C = { lat: 24, lng: 54.6 }

  it('the via goes into the leg that was grabbed', () => {
    expect(viaInsertIndex(line, [A, B, C], [24.001, 54.12])).toBe(1) // A–B
    expect(viaInsertIndex(line, [A, B, C], [23.999, 54.47])).toBe(2) // B–C
    expect(viaInsertIndex(line, [A, C], [24, 54.3])).toBe(1)
  })
  it('never before the start or after the destination', () => {
    expect(viaInsertIndex(line, [A, B, C], [24, 53.9])).toBe(1)
    expect(viaInsertIndex(line, [A, B, C], [24, 54.7])).toBe(2)
    expect(viaInsertIndex(null, [A, B, C], [24, 54.2])).toBe(2)
  })
  it('a round trip: the way back is the later leg', () => {
    const loop = [[24, 54], [24, 54.2], [24, 54.4], [24.01, 54.2], [24.01, 54]]
    const S = { lat: 24, lng: 54 }, T = { lat: 24, lng: 54.4 }, E = { lat: 24.01, lng: 54 }
    expect(viaInsertIndex(loop, [S, T, E], [24.0102, 54.25])).toBe(2)
    expect(viaInsertIndex(loop, [S, T, E], [23.9998, 54.25])).toBe(1)
  })
  it('inserts a named via with no stay, resetting typed minutes of the split leg only', () => {
    const list = [
      { name: 'Depot', lat: 24, lng: 54, legSource: 'SPEED' },
      { name: 'Via 1', lat: 24, lng: 54.3, legSource: 'MANUAL', legDriveMin: 99, stayMin: 0 },
      { name: 'Site', lat: 24, lng: 54.6, legSource: 'MANUAL', legDriveMin: 30 },
    ]
    const out = insertViaStop(list, 2, { lat: 24.05, lng: 54.45 }, o => ({ legSource: 'SPEED', legDriveMin: null, ...o }))
    expect(out.map(s => s.name)).toEqual(['Depot', 'Via 1', 'Via 2', 'Site'])
    expect(out[2]).toMatchObject({ lat: 24.05, lng: 54.45, stayMin: 0, legSource: 'SPEED' })
    expect(out[3]).toMatchObject({ legSource: 'SPEED', legDriveMin: null })
    expect(out[1]).toMatchObject({ legSource: 'MANUAL', legDriveMin: 99 })
    expect(list).toHaveLength(3) // not mutated
    expect(insertViaStop(list, 0, { lat: 1, lng: 1 }).findIndex(s => s.lat === 1)).toBe(1)
    expect(insertViaStop(list, 9, { lat: 1, lng: 1 }).findIndex(s => s.lat === 1)).toBe(2)
  })
})
