/**
 * The sidebar's ERP entry: POST /api/erp-launch and POST /api/erp/redeem
 * (routes/erpLaunch.js), and the erpAccess flag on the account's own session.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import prisma from '../src/prisma.js'
import { auth, resetDb, seedFixture, TEST_PASSWORD } from './factories.js'
import { ERP_LAUNCH_TTL_MS, ticketHash } from '../src/routes/erpLaunch.js'

const TOKEN = 'erp-test-token-0123456789abcdef0123456789abcdef'
const SSO_URL = 'https://erp.example.test/api/auth/fleetmax-sso'
const app = createApp()
let fx

const launch = (a, who) => request(a).post('/api/erp-launch').set(auth(fx.tokens[who]))
const redeem = (a, ticket, token = TOKEN, extra = {}) => {
  const r = request(a).post('/api/erp/redeem').send(ticket === undefined ? {} : { ticket })
  if (token !== null) r.set('X-ERP-Token', token)
  for (const [k, v] of Object.entries(extra)) r.set(k, v)
  return r
}

async function grantErp(email, { role = 'employee', modules = ['dashboard', 'finance_invoices'], access = true } = {}) {
  await prisma.user.update({ where: { email }, data: { erpAccess: access, erpRole: role, erpModules: modules } })
}

beforeEach(async () => {
  process.env.ERP_SHARED_TOKEN = TOKEN
  process.env.ERP_SSO_URL = SSO_URL
  await resetDb()
  fx = await seedFixture()
})

afterEach(() => {
  delete process.env.ERP_SHARED_TOKEN
  delete process.env.ERP_SSO_URL
})

describe('POST /api/erp-launch', () => {
  it('gives a Super Admin a ticket without any ERP setting, and the ERP gets master_admin', async () => {
    const res = await launch(app, 'superAdmin')
    expect(res.status).toBe(200)
    expect(res.headers['cache-control']).toContain('no-store')
    const { action, ticket, expiresInSeconds } = res.body.data
    expect(action).toBe(SSO_URL)
    expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(expiresInSeconds).toBe(ERP_LAUNCH_TTL_MS / 1000)

    // Only the hash is stored, bound to the account.
    const rows = await prisma.erpLaunchTicket.findMany()
    expect(rows).toHaveLength(1)
    expect(rows[0].userId).toBe(fx.users.superAdmin.id)
    expect(rows[0].tokenHash).toBe(ticketHash(ticket))
    expect(JSON.stringify(rows)).not.toContain(ticket)
    const ttl = rows[0].expiresAt.getTime() - rows[0].createdAt.getTime()
    expect(ttl).toBeGreaterThan(ERP_LAUNCH_TTL_MS - 5000)
    expect(ttl).toBeLessThanOrEqual(ERP_LAUNCH_TTL_MS + 5000)

    const r = await redeem(app, ticket)
    expect(r.status).toBe(200)
    expect(r.body).toEqual({
      ok: true,
      email: 'super@fleetmax.test',
      name: 'super@fleetmax.test',
      role: 'master_admin',
      modules: [],
      superAdmin: true,
      // A Super Admin prints the ERP's own default company.
      profile: null,
    })
  })

  it('gives an account with ERP access its own role and modules', async () => {
    await grantErp('ggba@fleetmax.test', { modules: ['finance_invoices', 'dashboard', 'nope'] })
    const res = await launch(app, 'ggbAdminA')
    expect(res.status).toBe(200)
    const r = await redeem(app, res.body.data.ticket)
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({
      ok: true,
      email: 'ggba@fleetmax.test',
      name: 'ggba@fleetmax.test',
      role: 'employee',
      modules: ['dashboard', 'finance_invoices'],
      superAdmin: false,
    })
    // No profile saved yet: the GGB's own name, everything else blank, no images.
    expect(r.body.profile).toMatchObject({
      key: fx.ggbA.id, configured: false, legalName: 'Gulf Telematics', trn: null, bankIban: null, logo: null, stamp: null,
    })
  })

  it('a BG user, Group admin or sub-user with a stored flag is still refused (GGB accounts only)', async () => {
    for (const email of ['hassan@alhabtoorlog.ae', 'groupa1@fleetmax.test', 'dispatch@alhabtoorlog.ae']) await grantErp(email)
    for (const who of ['bgUserA1a', 'groupAdminA1', 'subUserA1a']) {
      const res = await launch(app, who)
      expect(res.status, who).toBe(403)
      expect(res.body.error.code).toBe('NO_ERP_ACCESS')
    }
    expect(await prisma.erpLaunchTicket.count()).toBe(0)
  })

  it('a ticket of an account demoted from GGB admin after the launch is refused at redeem', async () => {
    await grantErp('ggba@fleetmax.test')
    const { ticket } = (await launch(app, 'ggbAdminA')).body.data
    await prisma.user.update({ where: { email: 'ggba@fleetmax.test' }, data: { role: 'BG_USER', ggbId: null, bgId: fx.bgA1a.id } })
    const r = await redeem(app, ticket)
    expect(r.status).toBe(401)
    expect(r.body).toEqual({ ok: false })
  })

  it('an ERP master_admin set on a normal account is not a Super Admin', async () => {
    await grantErp('ggba@fleetmax.test', { role: 'master_admin' })
    const res = await launch(app, 'ggbAdminA')
    const r = await redeem(app, res.body.data.ticket)
    expect(r.body).toMatchObject({ ok: true, role: 'master_admin', modules: [], superAdmin: false })
  })

  it('refuses every account without ERP access with 403, and creates nothing', async () => {
    await grantErp('dispatch@alhabtoorlog.ae', { access: false })
    await prisma.user.update({ where: { email: 'y.kareem@emiratescold.ae' }, data: { erpAccess: true, erpRole: null } })
    for (const who of ['ggbAdminA', 'ggbAdminB', 'groupAdminA1', 'bgUserA1a', 'bgUserB1a', 'subUserA1a']) {
      const res = await launch(app, who)
      expect(res.status, who).toBe(403)
      expect(res.body.error).toEqual({ message: 'You do not have ERP access', code: 'NO_ERP_ACCESS' })
      expect(res.body.data).toBeUndefined()
    }
    expect(await prisma.erpLaunchTicket.count()).toBe(0)
  })

  it('refuses an inactive account and one still on a handed-over password', async () => {
    // Made GGB admins first, so the refusal is the status / password, not the role.
    for (const email of ['retired@alhabtoorlog.ae', 'fresh@alhabtoorlog.ae']) {
      await prisma.user.update({ where: { email }, data: { role: 'GGB_ADMIN', bgId: null, ggbId: fx.ggbA.id } })
      await grantErp(email)
    }
    expect((await launch(app, 'inactiveUser')).status).toBe(403)
    expect((await launch(app, 'freshUser')).status).toBe(428)
    expect(await prisma.erpLaunchTicket.count()).toBe(0)
  })

  it('needs a signed-in session', async () => {
    const res = await request(app).post('/api/erp-launch')
    expect(res.status).toBe(401)
    // The ERP's shared token is not a session either.
    const res2 = await request(app).post('/api/erp-launch').set('X-ERP-Token', TOKEN)
    expect(res2.status).toBe(401)
  })

  it('answers 503 "not available" while the ERP is not configured, and creates nothing', async () => {
    for (const unset of ['ERP_SHARED_TOKEN', 'ERP_SSO_URL']) {
      const saved = process.env[unset]
      delete process.env[unset]
      const res = await launch(app, 'superAdmin')
      expect(res.status, unset).toBe(503)
      expect(res.body.error).toEqual({ message: 'ERP is not available right now', code: 'ERP_UNAVAILABLE' })
      process.env[unset] = saved
    }
    process.env.ERP_SSO_URL = 'javascript:alert(1)'
    expect((await launch(app, 'superAdmin')).status).toBe(503)
    process.env.ERP_SHARED_TOKEN = 'short'
    process.env.ERP_SSO_URL = SSO_URL
    expect((await launch(app, 'superAdmin')).status).toBe(503)
    expect(await prisma.erpLaunchTicket.count()).toBe(0)
  })

  it('is rate limited per account', async () => {
    const limited = createApp({ erpLaunchLimits: { perUser: 2, windowMs: 60_000 } })
    expect((await launch(limited, 'superAdmin')).status).toBe(200)
    expect((await launch(limited, 'superAdmin')).status).toBe(200)
    expect((await launch(limited, 'superAdmin')).status).toBe(429)
    await grantErp('ggba@fleetmax.test')
    expect((await launch(limited, 'ggbAdminA')).status).toBe(200)
  })

  it('deletes tickets that expired long ago when a new one is made', async () => {
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000)
    await prisma.erpLaunchTicket.create({ data: { tokenHash: 'old', userId: fx.users.superAdmin.id, expiresAt: old } })
    await launch(app, 'superAdmin')
    expect(await prisma.erpLaunchTicket.findUnique({ where: { tokenHash: 'old' } })).toBeNull()
    expect(await prisma.erpLaunchTicket.count()).toBe(1)
  })
})

describe('POST /api/erp/redeem', () => {
  it('opens the ERP once: a replay is refused', async () => {
    const { ticket } = (await launch(app, 'superAdmin')).body.data
    expect((await redeem(app, ticket)).status).toBe(200)
    const again = await redeem(app, ticket)
    expect(again.status).toBe(401)
    expect(again.body).toEqual({ ok: false })
  })

  it('two redeems of one ticket at the same moment: exactly one wins', async () => {
    const { ticket } = (await launch(app, 'superAdmin')).body.data
    const results = await Promise.all([redeem(app, ticket), redeem(app, ticket), redeem(app, ticket)])
    expect(results.map(r => r.status).sort()).toEqual([200, 401, 401])
  })

  it('refuses an expired ticket', async () => {
    const { ticket } = (await launch(app, 'superAdmin')).body.data
    await prisma.erpLaunchTicket.update({ where: { tokenHash: ticketHash(ticket) }, data: { expiresAt: new Date(Date.now() - 1000) } })
    const r = await redeem(app, ticket)
    expect(r.status).toBe(401)
    expect(r.body).toEqual({ ok: false })
  })

  it('refuses an unknown or malformed ticket identically', async () => {
    for (const t of ['A'.repeat(43), 'short', '', 42, undefined, 'A'.repeat(42) + '=']) {
      const r = await redeem(app, t)
      expect(r.status, String(t)).toBe(401)
      expect(r.body).toEqual({ ok: false })
    }
  })

  it('checks the account again at redeem time', async () => {
    await grantErp('ggba@fleetmax.test')
    const changes = [
      { erpAccess: false },
      { status: 'Inactive' },
      { mustChangePassword: true },
      { erpRole: null },
    ]
    for (const data of changes) {
      await prisma.user.update({
        where: { email: 'ggba@fleetmax.test' },
        data: { erpAccess: true, erpRole: 'employee', status: 'Active', mustChangePassword: false },
      })
      const { ticket } = (await launch(app, 'ggbAdminA')).body.data
      await prisma.user.update({ where: { email: 'ggba@fleetmax.test' }, data })
      const r = await redeem(app, ticket)
      expect(r.status, JSON.stringify(data)).toBe(401)
      expect(r.body).toEqual({ ok: false })
    }
  })

  it('refuses a ticket whose account was deleted', async () => {
    await grantErp('ggba@fleetmax.test')
    const { ticket } = (await launch(app, 'ggbAdminA')).body.data
    await prisma.user.delete({ where: { email: 'ggba@fleetmax.test' } })
    expect((await redeem(app, ticket)).status).toBe(401)
  })

  it('needs the token: missing or wrong is 401 and does not use the ticket up', async () => {
    const { ticket } = (await launch(app, 'superAdmin')).body.data
    for (const token of [null, '', 'wrong', TOKEN.slice(0, -1)]) {
      const r = await redeem(app, ticket, token)
      expect(r.status).toBe(401)
      expect(r.body).toEqual({ ok: false })
    }
    // A user's own session is not the token either.
    const r = await redeem(app, ticket, null, { Authorization: auth(fx.tokens.superAdmin).Authorization })
    expect(r.status).toBe(401)
    expect((await redeem(app, ticket)).status).toBe(200)
  })

  it('does not exist while ERP_SHARED_TOKEN is unset', async () => {
    const { ticket } = (await launch(app, 'superAdmin')).body.data
    delete process.env.ERP_SHARED_TOKEN
    const r = await redeem(app, ticket, TOKEN)
    expect(r.status).toBe(404)
    expect(r.body.ok).toBeUndefined()
  })

  it('answers only POST', async () => {
    const r = await request(app).get('/api/erp/redeem').set('X-ERP-Token', TOKEN)
    expect(r.status).toBe(404)
    expect(r.body).toEqual({ ok: false })
  })

  it('limits failed redeems per end-user IP and token failures per caller', async () => {
    const limited = createApp({ erpVerifyLimits: { perEmail: 100, perIp: 100, badToken: 2, redeemPerIp: 2, windowMs: 60_000 } })
    const ip = { 'X-ERP-Client-IP': '203.0.113.7' }
    expect((await redeem(limited, 'A'.repeat(43), TOKEN, ip)).status).toBe(401)
    expect((await redeem(limited, 'B'.repeat(43), TOKEN, ip)).status).toBe(401)
    const blocked = await redeem(limited, 'C'.repeat(43), TOKEN, ip)
    expect(blocked.status).toBe(429)
    expect(blocked.body).toEqual({ ok: false })
    // Another end user is not blocked, and a good ticket still works for them.
    const { ticket } = (await launch(limited, 'superAdmin')).body.data
    expect((await redeem(limited, ticket, TOKEN, { 'X-ERP-Client-IP': '203.0.113.8' })).status).toBe(200)

    expect((await redeem(limited, 'A'.repeat(43), 'bad')).status).toBe(401)
    expect((await redeem(limited, 'A'.repeat(43), 'bad')).status).toBe(401)
    expect((await redeem(limited, 'A'.repeat(43), 'bad')).status).toBe(429)
  })
})

describe('erpAccess on the account\'s own session', () => {
  it('is true for a Super Admin and for an account with ERP access, false otherwise', async () => {
    await grantErp('ggba@fleetmax.test')
    const me = async who => (await request(app).get('/api/auth/me').set(auth(fx.tokens[who]))).body.user
    // A flag stored on a non-GGB account (only possible by hand) reads as off.
    await grantErp('hassan@alhabtoorlog.ae')
    expect((await me('superAdmin')).erpAccess).toBe(true)
    expect((await me('ggbAdminA')).erpAccess).toBe(true)
    for (const who of ['ggbAdminB', 'groupAdminA1', 'bgUserA1a', 'bgUserB1a', 'subUserA1a']) {
      const u = await me(who)
      expect(u.erpAccess, who).toBe(false)
      // Only the flag: the role and modules stay with the Super Admin's forms.
      expect(u.erp, who).toBeUndefined()
      expect(u.erpRole, who).toBeUndefined()
    }
  })

  it('comes with the login answer, and access with no role counts as none', async () => {
    await prisma.user.update({ where: { email: 'ggba@fleetmax.test' }, data: { erpAccess: true, erpRole: null } })
    let res = await request(app).post('/api/auth/login').send({ email: 'ggba@fleetmax.test', password: TEST_PASSWORD })
    expect(res.status).toBe(200)
    expect(res.body.user.erpAccess).toBe(false)
    res = await request(app).post('/api/auth/login').send({ email: 'super@fleetmax.test', password: TEST_PASSWORD })
    expect(res.body.user.erpAccess).toBe(true)
  })

  it('is never on the users list, even for a Super Admin reading it', async () => {
    await grantErp('ggba@fleetmax.test')
    const list = await request(app).get('/api/users').set(auth(fx.tokens.superAdmin))
    for (const u of list.body.data) expect(u.erpAccess).toBeUndefined()
  })
})
