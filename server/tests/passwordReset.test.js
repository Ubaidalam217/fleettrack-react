/**
 * "Forgot password" by e-mail (routes/passwordReset.js, lib/passwordReset.js): the same answer for every address,
 * a mail only for an active account, a link that works once, dies with the password, expires after 30 minutes
 * and cannot be swapped with a login token. The mailer is a fake: nothing is sent.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

const mail = vi.hoisted(() => ({ configured: true, sent: [] }))
vi.mock('../src/lib/mailer.js', async importOriginal => ({
  ...(await importOriginal()),
  isMailConfigured: () => mail.configured,
  sendNotice: async (recipients, m) => { mail.sent.push({ to: recipients, ...m }); return true },
}))

import { createApp } from '../src/app.js'
import prisma from '../src/prisma.js'
import { signToken } from '../src/lib/jwt.js'
import { verifyPassword } from '../src/lib/password.js'
import { resetDb, seedFixture, TEST_PASSWORD, auth } from './factories.js'
import { readResetToken, signResetToken, tokenMatches } from '../src/lib/passwordReset.js'
import { FORGOT_ANSWER } from '../src/routes/passwordReset.js'

const app = createApp()
let fx

beforeEach(async () => {
  await resetDb()
  fx = await seedFixture()
  mail.configured = true
  mail.sent.length = 0
})
afterEach(() => vi.useRealTimers())

const forgot = email => request(app).post('/api/auth/forgot-password').send({ email })
const reset = (token, password) => request(app).post('/api/auth/reset-password').send({ token, password })
const login = (email, password) => request(app).post('/api/auth/login').send({ email, password })
/** The token in the link of the last mail sent. */
const tokenFromMail = () => {
  const m = mail.sent.at(-1)
  const link = /(https?:\/\/\S+\/reset-password\?token=\S+)/.exec(m.text)?.[1]
  return link ? decodeURIComponent(new URL(link).searchParams.get('token')) : null
}

describe('asking for a link', () => {
  it('answers the same for an unknown address and for a real one', async () => {
    const unknown = await forgot('nobody@nowhere.test')
    const real = await forgot(fx.users.bgUserA1a.email)
    expect(unknown.status).toBe(200)
    expect(real.status).toBe(200)
    expect(unknown.body).toEqual(real.body)
    expect(real.body.data.message).toBe(FORGOT_ANSWER)
  })

  it('sends one mail, to the account, with a link, only for an active account', async () => {
    await forgot(fx.users.bgUserA1a.email)
    await forgot(fx.users.inactiveUser.email)
    await forgot('nobody@nowhere.test')
    await new Promise(r => setTimeout(r, 20))
    expect(mail.sent).toHaveLength(1)
    expect(mail.sent[0].to).toEqual([fx.users.bgUserA1a.email])
    expect(mail.sent[0].subject).toMatch(/Reset your FleetmaXx password/)
    expect(mail.sent[0].html).toMatch(/Choose a new password/)
    expect(tokenFromMail()).toBeTruthy()
  })

  it('is case-insensitive about the address', async () => {
    await forgot(fx.users.bgUserA1a.email.toUpperCase())
    await new Promise(r => setTimeout(r, 20))
    expect(mail.sent).toHaveLength(1)
  })

  it('says so honestly when the server has no mailbox set up', async () => {
    mail.configured = false
    const res = await forgot(fx.users.bgUserA1a.email)
    expect(res.status).toBe(503)
    expect(mail.sent).toHaveLength(0)
  })

  it('needs an address', async () => {
    expect((await request(app).post('/api/auth/forgot-password').send({})).status).toBe(400)
  })
})

describe('using the link', () => {
  it('sets the new password, ends the first-login flag, mails a confirmation and kills the old password', async () => {
    const u = fx.users.freshUser
    await forgot(u.email)
    await new Promise(r => setTimeout(r, 20))
    const token = tokenFromMail()
    const res = await reset(token, 'A-brand-new-pass-1')
    expect(res.status).toBe(200)
    const row = await prisma.user.findUnique({ where: { id: u.id } })
    expect(row.mustChangePassword).toBe(false)
    expect(await verifyPassword('A-brand-new-pass-1', row.passwordHash)).toBe(true)
    expect((await login(u.email, 'Aa@123456')).status).toBe(401)
    const ok = await login(u.email, 'A-brand-new-pass-1')
    expect(ok.status).toBe(200)
    expect(ok.body.mustChangePassword).toBe(false)
    await new Promise(r => setTimeout(r, 20))
    expect(mail.sent.at(-1).subject).toMatch(/was changed/)
    expect(mail.sent.at(-1).to).toEqual([u.email])
  })

  it('works only once', async () => {
    await forgot(fx.users.bgUserA1a.email)
    await new Promise(r => setTimeout(r, 20))
    const token = tokenFromMail()
    expect((await reset(token, 'First-new-pass-1')).status).toBe(200)
    const again = await reset(token, 'Second-new-pass-2')
    expect(again.status).toBe(400)
    expect((await login(fx.users.bgUserA1a.email, 'First-new-pass-1')).status).toBe(200)
  })

  it('is dead once the password was changed another way', async () => {
    const u = fx.users.bgUserA1a
    await forgot(u.email)
    await new Promise(r => setTimeout(r, 20))
    const token = tokenFromMail()
    const change = await request(app).post('/api/auth/change-password').set(auth(fx.tokens.bgUserA1a)).send({ currentPassword: TEST_PASSWORD, newPassword: 'Changed-another-way-1' })
    expect(change.status).toBe(200)
    expect((await reset(token, 'Should-not-work-1')).status).toBe(400)
  })

  it('expires after 30 minutes', async () => {
    const u = await prisma.user.findUnique({ where: { id: fx.users.bgUserA1a.id } })
    const token = signResetToken(u)
    expect(readResetToken(token)).toBeTruthy()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 31 * 60 * 1000)
    expect(readResetToken(token)).toBeNull()
    expect((await reset(token, 'Too-late-password-1')).status).toBe(400)
  })

  it('refuses garbage, a login token, and a token of a deactivated account', async () => {
    expect((await reset('x'.repeat(40), 'Some-password-123')).status).toBe(400)
    expect((await reset(signToken(fx.users.bgUserA1a), 'Some-password-123')).status).toBe(400)
    const inactive = await prisma.user.findUnique({ where: { id: fx.users.inactiveUser.id } })
    expect((await reset(signResetToken(inactive), 'Some-password-123')).status).toBe(400)
  })

  it('will not take a short password, and a reset token is no login token', async () => {
    const u = await prisma.user.findUnique({ where: { id: fx.users.bgUserA1a.id } })
    const token = signResetToken(u)
    const short = await reset(token, 'short')
    expect(short.status).toBe(400)
    expect(short.body.error.details.password).toMatch(/at least/)
    const me = await request(app).get('/api/auth/me').set(auth(token))
    expect(me.status).toBe(401)
  })
})

describe('the token helpers', () => {
  it('match only the account and the password they were made for', async () => {
    const u = await prisma.user.findUnique({ where: { id: fx.users.bgUserA1a.id } })
    const p = readResetToken(signResetToken(u))
    expect(tokenMatches(p, u)).toBe(true)
    expect(tokenMatches(p, { ...u, passwordHash: '$2b$10$somethingelse' })).toBe(false)
    expect(tokenMatches(p, { ...u, id: 'other' })).toBe(false)
  })
})
