import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, clearRequestCache, configureHttp, get, post, request } from './http'

let token
let calls
let replies

/** A fake fetch: each call takes the next queued reply ({ status, body } or an Error), or answers 200 { data: n }. */
function fakeFetch(url, init = {}) {
  calls.push({ url, method: init.method ?? 'GET', auth: init.headers?.Authorization })
  const next = replies.shift()
  if (next instanceof Error) return Promise.reject(next)
  const { status = 200, body = { data: calls.length } } = next ?? {}
  return Promise.resolve({ ok: status >= 200 && status < 300, status, text: () => Promise.resolve(body === null ? '' : JSON.stringify(body)) })
}

beforeEach(() => {
  token = 'tok-a'
  calls = []
  replies = []
  clearRequestCache()
  configureHttp({ getToken: () => token })
  vi.stubGlobal('fetch', vi.fn(fakeFetch))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('request: identical in-flight GETs share one request', () => {
  it('two calls made together make one fetch and both get the answer', async () => {
    const [a, b] = await Promise.all([get('/api/alert-events', { limit: 5 }), get('/api/alert-events', { limit: 5 })])
    expect(calls).toHaveLength(1)
    expect(a).toEqual(b)
  })

  it('different query, different path or different token is a different request', async () => {
    await Promise.all([get('/api/alert-events', { limit: 5 }), get('/api/alert-events', { limit: 6 }), get('/api/users')])
    expect(calls).toHaveLength(3)
    calls = []
    clearRequestCache()
    const first = get('/api/me/vehicles')
    token = 'tok-b'
    const second = get('/api/me/vehicles')
    await Promise.all([first, second])
    expect(calls.map(c => c.auth)).toEqual(['Bearer tok-a', 'Bearer tok-b'])
  })

  it('each caller gets its own copy', async () => {
    replies.push({ body: { data: [{ id: 1 }] } })
    const [a, b] = await Promise.all([get('/api/users'), get('/api/users')])
    a.push({ id: 2 })
    a[0].id = 99
    expect(b).toEqual([{ id: 1 }])
    expect(await get('/api/users')).toEqual([{ id: 1 }])
  })

  it('a caller that aborts stops waiting without cancelling the shared request', async () => {
    const ctrl = new AbortController()
    const aborted = get('/api/fuel/dashboard', { days: 7 })
    const patient = request('/api/fuel/dashboard', { query: { days: 7 }, signal: ctrl.signal })
    ctrl.abort()
    await expect(patient).rejects.toMatchObject({ name: 'AbortError' })
    await expect(aborted).resolves.toBeDefined()
    expect(calls).toHaveLength(1)
  })
})

describe('request: a short TTL for the shared paths', () => {
  it('reuses a finished answer, then asks again once the TTL has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-25T10:00:00Z'))
    const first = await get('/api/fuel/dashboard', { days: 7 })
    vi.setSystemTime(Date.now() + 10_000)
    expect(await get('/api/fuel/dashboard', { days: 7 })).toEqual(first)
    expect(calls).toHaveLength(1)
    vi.setSystemTime(Date.now() + 15_000)
    await get('/api/fuel/dashboard', { days: 7 })
    expect(calls).toHaveLength(2)
  })

  it('does not keep an error, and the next call asks again', async () => {
    replies.push({ status: 500, body: { error: { message: 'Down' } } })
    await expect(get('/api/users')).rejects.toBeInstanceOf(ApiError)
    expect(await get('/api/users')).toBe(2)
    expect(calls).toHaveLength(2)
    replies.push(new Error('offline'))
    clearRequestCache()
    await expect(get('/api/users')).rejects.toMatchObject({ code: 'NETWORK' })
    await get('/api/users')
    expect(calls).toHaveLength(4)
  })

  it('a write forgets what was kept, so the next read is fresh', async () => {
    await get('/api/alert-events', { limit: 50 })
    await get('/api/alert-events', { limit: 50 })
    expect(calls).toHaveLength(1)
    await post('/api/alert-events/read', {})
    await get('/api/alert-events', { limit: 50 })
    expect(calls.map(c => c.method)).toEqual(['GET', 'POST', 'GET'])
  })

  it('a path that is not on the list is never shared, and share: false opts out', async () => {
    await Promise.all([get('/api/vehicles'), get('/api/vehicles')])
    expect(calls).toHaveLength(2)
    calls = []
    await Promise.all([request('/api/users', { share: false }), request('/api/users', { share: false })])
    expect(calls).toHaveLength(2)
    calls = []
    await Promise.all([request('/api/vehicles', { share: 5000 }), request('/api/vehicles', { share: 5000 })])
    expect(calls).toHaveLength(1)
  })

  it('writes are never shared', async () => {
    await Promise.all([post('/api/users', { a: 1 }), post('/api/users', { a: 1 })])
    expect(calls).toHaveLength(2)
  })

  it('keeps unwrap: false working on a shared read', async () => {
    replies.push({ body: { data: [1], role: 'SUPER_ADMIN', count: 1 } })
    const whole = await request('/api/me/vehicles', { unwrap: false })
    expect(whole).toEqual({ data: [1], role: 'SUPER_ADMIN', count: 1 })
    expect(await request('/api/me/vehicles')).toEqual([1])
    expect(calls).toHaveLength(1)
  })

  it('a different account never gets the kept answer of another', async () => {
    replies.push({ body: { data: 'mine' } }, { body: { data: 'theirs' } })
    expect(await get('/api/me/vehicles')).toBe('mine')
    token = 'tok-b'
    expect(await get('/api/me/vehicles')).toBe('theirs')
  })
})
