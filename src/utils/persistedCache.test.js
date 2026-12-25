import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearPersisted, readPersisted, removePersisted, writePersisted } from './persistedCache'

class FakeStorage {
  constructor() { this.map = new Map(); this.failWrites = false }
  get length() { return this.map.size }
  key(i) { return [...this.map.keys()][i] ?? null }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null }
  setItem(k, v) {
    if (this.failWrites) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' })
    this.map.set(k, String(v))
  }
  removeItem(k) { this.map.delete(k) }
}

let ls
const HOUR = 3600_000
const KEY = u => `fleetmax.cache.v1:${u}:live`

beforeEach(() => {
  ls = new FakeStorage()
  vi.stubGlobal('localStorage', ls)
  clearPersisted()
})
afterEach(() => vi.unstubAllGlobals())

describe('persistedCache', () => {
  it('round-trips a value for the same user', () => {
    expect(writePersisted('u1', 'live', { vehicles: [{ id: 1 }] }, { now: 1000 })).toBe(true)
    clearMemoryOnly()
    expect(readPersisted('u1', 'live', { maxAgeMs: HOUR, now: 2000 })).toEqual({ value: { vehicles: [{ id: 1 }] }, at: 1000 })
  })

  it('never reads another user\'s entry, even when its key is copied over', () => {
    writePersisted('u1', 'live', { secret: 1 }, { now: 1000 })
    expect(readPersisted('u2', 'live', { maxAgeMs: HOUR, now: 2000 })).toBeNull()
    clearMemoryOnly()
    ls.setItem(KEY('u2'), ls.getItem(KEY('u1')))
    expect(readPersisted('u2', 'live', { maxAgeMs: HOUR, now: 2000 })).toBeNull()
  })

  it('treats an expired or future-dated entry as absent and removes it', () => {
    writePersisted('u1', 'live', 1, { now: 1000 })
    clearMemoryOnly()
    expect(readPersisted('u1', 'live', { maxAgeMs: HOUR, now: 1000 + HOUR + 1 })).toBeNull()
    expect(ls.getItem(KEY('u1'))).toBeNull()
    writePersisted('u1', 'live', 1, { now: 10 * HOUR })
    clearMemoryOnly()
    expect(readPersisted('u1', 'live', { maxAgeMs: HOUR, now: 1000 })).toBeNull()
  })

  it('survives corrupt JSON and a wrong shape', () => {
    ls.setItem(KEY('u1'), '{not json')
    expect(readPersisted('u1', 'live', { maxAgeMs: HOUR })).toBeNull()
    expect(ls.getItem(KEY('u1'))).toBeNull()
    ls.setItem(KEY('u1'), JSON.stringify({ v: 2, userId: 'u1', at: Date.now(), value: 1 }))
    expect(readPersisted('u1', 'live', { maxAgeMs: HOUR })).toBeNull()
  })

  it('does not throw when the quota is full or storage is blocked', () => {
    ls.failWrites = true
    expect(writePersisted('u1', 'live', { a: 1 })).toBe(false)
    vi.stubGlobal('localStorage', { get length() { throw new Error('blocked') }, getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') }, removeItem() { throw new Error('blocked') }, key() { return null } })
    expect(writePersisted('u1', 'x', { a: 1 })).toBe(false)
    clearMemoryOnly()
    expect(readPersisted('u1', 'y', { maxAgeMs: HOUR })).toBeNull()
    expect(() => clearPersisted()).not.toThrow()
  })

  it('skips a value over the size cap', () => {
    expect(writePersisted('u1', 'live', 'x'.repeat(500), { maxBytes: 100 })).toBe(false)
    expect(ls.getItem(KEY('u1'))).toBeNull()
  })

  it('stores nothing without a user id', () => {
    expect(writePersisted(null, 'live', 1)).toBe(false)
    expect(readPersisted(undefined, 'live', { maxAgeMs: HOUR })).toBeNull()
    expect(ls.length).toBe(0)
  })

  it('clearPersisted() removes every entry (sign-out); clearPersisted(user) keeps only that user\'s', () => {
    writePersisted('u1', 'live', 1)
    writePersisted('u2', 'live', 2)
    ls.setItem('fleetmax.token', 'keep-me-not-ours')
    clearPersisted('u1')
    expect(ls.getItem(KEY('u2'))).toBeNull()
    expect(readPersisted('u2', 'live', { maxAgeMs: HOUR })).toBeNull()
    expect(readPersisted('u1', 'live', { maxAgeMs: HOUR })?.value).toBe(1)
    clearPersisted()
    expect(readPersisted('u1', 'live', { maxAgeMs: HOUR })).toBeNull()
    expect(ls.getItem(KEY('u1'))).toBeNull()
    expect(ls.getItem('fleetmax.token')).toBe('keep-me-not-ours')
  })

  it('decode turns the stored JSON back; memoryValue is what this visit gets', () => {
    writePersisted('u1', 'month', [['a', 1]], { memoryValue: new Map([['a', 1]]) })
    expect(readPersisted('u1', 'month', { maxAgeMs: HOUR }).value).toBeInstanceOf(Map)
    clearMemoryOnly()
    expect(readPersisted('u1', 'month', { maxAgeMs: HOUR, decode: e => new Map(e) }).value.get('a')).toBe(1)
    removePersisted('u1', 'month')
    expect(readPersisted('u1', 'month', { maxAgeMs: HOUR })).toBeNull()
  })
})

// The in-memory copy is internal; a user switch of page reload is simulated by clearing it
// through the public API for a user with nothing in storage... simpler: re-import is overkill,
// so entries are re-read from storage by writing through the fake and dropping memory.
function clearMemoryOnly() {
  const snapshot = new Map(ls.map)
  clearPersisted() // clears memory and storage
  for (const [k, v] of snapshot) ls.map.set(k, v)
}
