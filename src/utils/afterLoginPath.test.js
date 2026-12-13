import { describe, expect, it } from 'vitest'
import { afterLoginPath } from './afterLoginPath'

describe('afterLoginPath', () => {
  it('returns to the deep link, with its query', () => {
    expect(afterLoginPath('/reports/movement?vehicle=1')).toBe('/reports/movement?vehicle=1')
    expect(afterLoginPath('/settings/vehicle')).toBe('/settings/vehicle')
  })
  it('falls back to the dashboard for nothing, the root and the login page', () => {
    expect(afterLoginPath(undefined)).toBe('/dashboard')
    expect(afterLoginPath('')).toBe('/dashboard')
    expect(afterLoginPath('/')).toBe('/dashboard')
    expect(afterLoginPath('/login')).toBe('/dashboard')
  })
  it('never leaves the app', () => {
    expect(afterLoginPath('https://evil.example/x')).toBe('/dashboard')
    expect(afterLoginPath('//evil.example/x')).toBe('/dashboard')
    expect(afterLoginPath('/\\evil.example')).toBe('/dashboard')
    expect(afterLoginPath({ pathname: '/x' })).toBe('/dashboard')
  })
})
