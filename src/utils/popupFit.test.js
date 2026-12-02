import { describe, expect, it } from 'vitest'
import { isSettling, popupDensity, popupPads, popupPanDelta } from './popupFit'

const box = h => ({ left: 0, right: 800, top: 100, bottom: 100 + h })
const rect = (l, t, w, h) => ({ left: l, top: t, right: l + w, bottom: t + h })

describe('popupDensity', () => {
  it('picks a density that fits the visible map height', () => {
    expect(popupDensity(115)).toBe('mini')
    expect(popupDensity(199)).toBe('mini')
    expect(popupDensity(200)).toBe('medium')
    expect(popupDensity(300)).toBe('medium')
    expect(popupDensity(330)).toBe('full')
    expect(popupDensity(700)).toBe('full')
  })
  it('does not shrink the card before the box is measured', () => {
    expect(popupDensity(0)).toBe('full')
    expect(popupDensity(NaN)).toBe('full')
  })
})

describe('popupPads', () => {
  it('scales the top with a short box and caps it at the toggle', () => {
    expect(popupPads(115).top).toBeCloseTo(16.1, 1)
    expect(popupPads(600).top).toBe(50)
  })
  it('uses tighter pads for the mini card', () => {
    expect(popupPads(100, { mini: true }).top).toBeCloseTo(14, 5)
    expect(popupPads(40, { mini: true }).top).toBeCloseTo(8, 5)
  })
  it('never lets the bottom pad exceed half the box', () => {
    expect(popupPads(20, { bottomInset: 150 }).bottom).toBe(10)
  })
})

describe('popupPanDelta', () => {
  const pads = { top: 16, bottom: 14 }
  it('is zero when the popup is inside', () => {
    expect(popupPanDelta(rect(300, 130, 200, 60), box(115 + 100), pads)).toEqual({ dx: 0, dy: 0 })
  })
  it('moves a popup that overhangs the top down into the box', () => {
    const { dy } = popupPanDelta(rect(300, 90, 200, 60), box(300), pads)
    expect(dy).toBe(90 - (100 + 16))
  })
  it('moves a popup that overhangs the bottom up', () => {
    const { dy } = popupPanDelta(rect(300, 330, 200, 60), box(300), pads)
    expect(dy).toBe(390 - (400 - 14))
  })
  it('pulls a popup in from the left and right edges', () => {
    expect(popupPanDelta(rect(-20, 150, 200, 60), box(300), pads).dx).toBe(-20 - 14)
    expect(popupPanDelta(rect(700, 150, 200, 60), box(300), pads).dx).toBe(900 - (800 - 14))
  })
  it('does not push the marker out of the box when both can stay', () => {
    // popup top 8 px above the box top; marker bottom at 100 px of a 115 px box
    const r = popupPanDelta(rect(300, 92, 200, 50), box(115), pads, { markerBottom: 100 })
    // the plain pan would be -24 (marker bottom 124 > box); capped to lo = 100 - 113 = -13
    expect(r.dy).toBe(-13)
  })
  it('keeps the popup first when both cannot fit', () => {
    const r = popupPanDelta(rect(300, 60, 200, 90), box(115), pads, { markerBottom: 100 })
    // lo = -13, hi = -42: no overlap, so the popup pan (-56) stands
    expect(r.dy).toBe(60 - 116)
  })
})

describe('isSettling', () => {
  it('allows a re-fit only until the settle deadline', () => {
    expect(isSettling(1000, 900)).toBe(true)
    expect(isSettling(1000, 1000)).toBe(true)
    expect(isSettling(1000, 1001)).toBe(false)
  })
})
