import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearRequestCache, configureHttp } from './http'
import { requestPasswordReset, resetPassword, MIN_PASSWORD_LENGTH } from './passwordReset'

let calls

beforeEach(() => {
  calls = []
  clearRequestCache()
  configureHttp({ getToken: () => 'tok-should-not-be-sent' })
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push({ url, method: init.method, auth: init.headers?.Authorization, body: init.body })
    return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify({ data: { message: 'sent', ok: true } })) })
  }))
})
afterEach(() => vi.unstubAllGlobals())

describe('password reset calls', () => {
  it('asks for a link with the trimmed address and no login token', async () => {
    const out = await requestPasswordReset('  me@company.com ')
    expect(out.message).toBe('sent')
    expect(calls[0].url).toMatch(/\/api\/auth\/forgot-password$/)
    expect(calls[0].method).toBe('POST')
    expect(calls[0].auth).toBeUndefined()
    expect(JSON.parse(calls[0].body)).toEqual({ email: 'me@company.com' })
  })

  it('sends the token and the chosen password to reset-password, without a login token', async () => {
    await resetPassword('TOKEN123', 'a-long-enough-password')
    expect(calls[0].url).toMatch(/\/api\/auth\/reset-password$/)
    expect(calls[0].auth).toBeUndefined()
    expect(JSON.parse(calls[0].body)).toEqual({ token: 'TOKEN123', password: 'a-long-enough-password' })
  })

  it('uses the same length floor as the server', () => {
    expect(MIN_PASSWORD_LENGTH).toBe(8)
  })
})
