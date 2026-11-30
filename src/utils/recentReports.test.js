import { describe, expect, it, beforeEach, vi } from 'vitest'
import { pushRecent, loadRecent, recordRecent, recentKey, RECENT_CAP } from './recentReports'

function fakeStorage() {
  const m = new Map()
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }
}

describe('recent reports', () => {
  beforeEach(() => { vi.stubGlobal('localStorage', fakeStorage()) })

  it('puts the newest first and caps at five', () => {
    let l = []
    for (const p of ['/a', '/b', '/c', '/d', '/e', '/f']) l = pushRecent(l, p)
    expect(l).toEqual(['/f', '/e', '/d', '/c', '/b'])
    expect(l).toHaveLength(RECENT_CAP)
  })

  it('moves a re-opened report to the front without duplicating it', () => {
    expect(pushRecent(['/a', '/b', '/c'], '/c')).toEqual(['/c', '/a', '/b'])
    expect(pushRecent(['/a', '/a', 3, null], '/b')).toEqual(['/b', '/a'])
  })

  it('stores per user and reads back', () => {
    const k = recentKey({ id: 'u1' })
    expect(k).not.toBe(recentKey({ id: 'u2' }))
    recordRecent(k, '/reports/trip')
    recordRecent(k, '/reports/movement')
    recordRecent(k, '/reports/trip')
    expect(loadRecent(k)).toEqual(['/reports/trip', '/reports/movement'])
    expect(loadRecent(recentKey({ id: 'u2' }))).toEqual([])
  })

  it('survives blocked or corrupt storage', () => {
    localStorage.setItem('k', '{not json')
    expect(loadRecent('k')).toEqual([])
    vi.stubGlobal('localStorage', { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } })
    expect(loadRecent('k')).toEqual([])
    expect(recordRecent('k', '/x')).toEqual(['/x'])
  })
})
