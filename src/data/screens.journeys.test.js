import { describe, it, expect, vi } from 'vitest'

// Real mode: the levels come from the signed-in account (mock mode opens everything).
vi.mock('./mode.js', () => ({ IS_REAL: true, API_URL: 'http://api.test' }))

const { pathOpen, journeysNeed } = await import('./screens')

const bg = screenAccess => ({ role: 'BG_USER', screenAccess })

describe('Journey pages need the Journeys screen too', () => {
  it('planning pages need Edit, Checkpoints and Alerts need View', () => {
    expect(journeysNeed('/journeys/new')).toBe('modify')
    expect(journeysNeed('/journeys/optimize')).toBe('modify')
    expect(journeysNeed('/journeys/abc123/edit')).toBe('modify')
    expect(journeysNeed('/journeys/checkpoints')).toBe('view')
    expect(journeysNeed('/journeys/alerts')).toBe('view')
    expect(journeysNeed('/journeys/abc123')).toBeNull()
    expect(journeysNeed('/journeys/settings')).toBeNull()
  })

  it('a viewer cannot open New journey by its address; a planner can', () => {
    expect(pathOpen(bg({ journeys: 'view' }), '/journeys/new')).toBe(false)
    expect(pathOpen(bg({ journeys: 'view' }), '/journeys/x/edit')).toBe(false)
    expect(pathOpen(bg({ journeys: 'view' }), '/journeys/x')).toBe(true)
    expect(pathOpen(bg({ journeys: 'modify' }), '/journeys/new')).toBe(true)
    // A sub-user is View on Journeys unless given more.
    expect(pathOpen({ role: 'SUB_USER' }, '/journeys/new')).toBe(false)
    expect(pathOpen({ role: 'SUB_USER', screenAccess: { journeys: 'modify' } }, '/journeys/new')).toBe(true)
  })

  it('Checkpoints and Alerts close with Journeys = No Access (their data needs it)', () => {
    expect(pathOpen(bg({ journeys: 'none' }), '/journeys/checkpoints')).toBe(false)
    expect(pathOpen(bg({ journeys: 'none' }), '/journeys/alerts')).toBe(false)
    expect(pathOpen(bg({ journeys: 'view', '/journeys/alerts': 'none' }), '/journeys/alerts')).toBe(false)
    expect(pathOpen(bg({ journeys: 'view' }), '/journeys/alerts')).toBe(true)
    // Journey settings has its own screen and its own API.
    expect(pathOpen(bg({ journeys: 'none' }), '/journeys/settings')).toBe(true)
    expect(pathOpen({ role: 'SUPER_ADMIN' }, '/journeys/new')).toBe(true)
  })
})
