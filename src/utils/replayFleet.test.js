import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fetchFleetMessages } from './replay'
import { fetchTodayMessages } from './todayMessages'
import { keyOf, splitIds } from '../hooks/useLiveHeat'

// Invented devices: 1, 2, 3 exist; 99 does not (Flespi answers 404 for the whole list).
const REAL = new Set([1, 2, 3])
const msg = id => ({ 'device.id': id, timestamp: 1000 + id })

let calls
beforeEach(() => {
  calls = []
  globalThis.fetch = vi.fn(async url => {
    const ids = String(url).match(/devices\/([^/]+)\/messages/)[1].split(',').map(Number)
    calls.push(ids)
    if (ids.some(i => !REAL.has(i))) return { ok: false, status: 404, json: async () => ({}) }
    return { ok: true, status: 200, json: async () => ({ result: ids.map(msg) }) }
  })
})
afterEach(() => { vi.restoreAllMocks() })

const FROM = 1_700_000_000, TO = FROM + 100

describe('fetchFleetMessages with a bad id', () => {
  it('still returns data for the good ids, empty for the bad one', async () => {
    const r = await fetchFleetMessages([1, 99, 2, 3], FROM, TO)
    expect(r.get(1).messages).toHaveLength(1)
    expect(r.get(2).messages).toHaveLength(1)
    expect(r.get(3).messages).toHaveLength(1)
    expect(r.get(99)).toEqual({ messages: [], truncated: false })
  })

  it('single-device 404 is an empty result, not an error', async () => {
    const r = await fetchFleetMessages([99], FROM, TO)
    expect(r.get(99)).toEqual({ messages: [], truncated: false })
  })

  it('a selected vehicle alone succeeds (heat read)', async () => {
    const r = await fetchFleetMessages([2], FROM, TO)
    expect(r.get(2).messages).toHaveLength(1)
    expect(calls).toHaveLength(1)
  })

  it('a real error on a single device still surfaces', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }))
    await expect(fetchFleetMessages([1], FROM, TO)).rejects.toThrow(/500/)
  })

  it('de-duplicates ids and drops NaN', async () => {
    const r = await fetchFleetMessages([2, 1, 2, NaN, 1], FROM, TO)
    expect(calls).toEqual([[1, 2]])
    expect([...r.keys()].sort()).toEqual([1, 2])
  })

  it('valid ids: one request, no behaviour change', async () => {
    const r = await fetchFleetMessages([3, 1, 2], FROM, TO)
    expect(calls).toEqual([[1, 2, 3]])
    expect(r.get(3).messages).toHaveLength(1)
  })
})

describe('fetchTodayMessages', () => {
  it('survives a bad id in the fleet', async () => {
    const r = await fetchTodayMessages([1, 99, 2, 2])
    expect(r.get(1).messages.length).toBe(1)
    expect(r.get(99).messages).toEqual([])
  })
})

describe('heat id keys', () => {
  it('keeps Uffizio ids as strings, never NaN', () => {
    const key = keyOf([5, 'uffizio:7', 3])
    expect(key).toBe('3,5,uffizio:7')
    expect(splitIds(key)).toEqual([3, 5, 'uffizio:7'])
  })
})
