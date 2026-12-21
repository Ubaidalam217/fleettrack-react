/**
 * ERP sign-in: POST /api/erp/verify (routes/erpVerify.js) and the Super-Admin-only
 * ERP fields on /api/users.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import prisma from '../src/prisma.js'
import { auth, resetDb, seedFixture, TEST_PASSWORD } from './factories.js'
import { ERP_MODULE_KEYS } from '../src/lib/erpModules.js'

const TOKEN = 'erp-test-token-0123456789abcdef0123456789abcdef'
const app = createApp()
let fx

const verify = (a, body, token = TOKEN, extra = {}) => {
  const r = request(a).post('/api/erp/verify').send(body)
  if (token !== null) r.set('X-ERP-Token', token)
  for (const [k, v] of Object.entries(extra)) r.set(k, v)
  return r
}

async function grantErp(email, { role = 'employee', modules = ['dashboard', 'finance_invoices'], access = true } = {}) {
  await prisma.user.update({ where: { email }, data: { erpAccess: access, erpRole: role, erpModules: modules } })
}

beforeEach(async () => {
  process.env.ERP_SHARED_TOKEN = TOKEN
  await resetDb()
  fx = await seedFixture()
})

afterEach(() => {
  delete process.env.ERP_SHARED_TOKEN
})

describe('POST /api/erp/verify', () => {
  it('returns the role and modules for an account with ERP access', async () => {
    await grantErp('hassan@alhabtoorlog.ae', { modules: ['finance_invoices', 'dashboard', 'dashboard'] })
    const res = await verify(app, { email: '  Hassan@AlHabtoorLog.ae ', password: TEST_PASSWORD })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      ok: true,
      email: 'hassan@alhabtoorlog.ae',
      name: 'hassan@alhabtoorlog.ae',
      role: 'employee',
      // De-duplicated, in registry order.
      modules: ['dashboard', 'finance_invoices'],
    })
    expect(JSON.stringify(res.body)).not.toContain('$2')
  })

  it('gives a master admin no module list', async () => {
    await grantErp('hassan@alhabtoorlog.ae', { role: 'master_admin', modules: ['dashboard'] })
    const res = await verify(app, { email: 'hassan@alhabtoorlog.ae', password: TEST_PASSWORD })
    expect(res.status).toBe(200)
    expect(res.body.role).toBe('master_admin')
    expect(res.body.modules).toEqual([])
  })

  it('drops stored module keys the ERP does not know', async () => {
    await grantErp('hassan@alhabtoorlog.ae', { modules: ['dashboard', 'not_a_module', 'client_invoices'] })
    const res = await verify(app, { email: 'hassan@alhabtoorlog.ae', password: TEST_PASSWORD })
    expect(res.body.modules).toEqual(['dashboard'])
  })

  it('refuses a wrong password, an unknown email, no ERP access, an inactive or handed-over account and a bad body identically', async () => {
    await grantErp('hassan@alhabtoorlog.ae')
    await grantErp('retired@alhabtoorlog.ae')
    await grantErp('fresh@alhabtoorlog.ae')
    // bgUserB1a: correct password, ERP access never granted.
    const cases = [
      { email: 'hassan@alhabtoorlog.ae', password: 'wrong-password' },
      { email: 'nobody@nowhere.test', password: TEST_PASSWORD },
      { email: 'y.kareem@emiratescold.ae', password: TEST_PASSWORD },
      { email: 'retired@alhabtoorlog.ae', password: TEST_PASSWORD },
      { email: 'fresh@alhabtoorlog.ae', password: 'Aa@123456' },
      { email: 'hassan@alhabtoorlog.ae' },
      { email: 42, password: TEST_PASSWORD },
      {},
    ]
    for (const body of cases) {
      const res = await verify(app, body)
      expect(res.status, JSON.stringify(body)).toBe(401)
      expect(res.body, JSON.stringify(body)).toEqual({ ok: false })
    }
  })

  it('refuses an account whose access was switched off', async () => {
    await grantErp('hassan@alhabtoorlog.ae', { access: false })
    const res = await verify(app, { email: 'hassan@alhabtoorlog.ae', password: TEST_PASSWORD })
    expect(res.status).toBe(401)
    expect(res.body).toEqual({ ok: false })
  })

  it('refuses access on with no ERP role', async () => {
    await prisma.user.update({ where: { email: 'hassan@alhabtoorlog.ae' }, data: { erpAccess: true, erpRole: null } })
    const res = await verify(app, { email: 'hassan@alhabtoorlog.ae', password: TEST_PASSWORD })
    expect(res.status).toBe(401)
  })

  it('needs the token: missing or wrong is the same 401', async () => {
    await grantErp('hassan@alhabtoorlog.ae')
    const body = { email: 'hassan@alhabtoorlog.ae', password: TEST_PASSWORD }
    for (const token of [null, '', 'wrong', TOKEN.slice(0, -1), `${TOKEN}x`]) {
      const res = await verify(app, body, token)
      expect(res.status).toBe(401)
      expect(res.body).toEqual({ ok: false })
    }
    // A user's own login JWT is not the token either.
    const res = await verify(app, body, null, { Authorization: auth(fx.tokens.superAdmin).Authorization })
    expect(res.status).toBe(401)
  })

  it('does not exist while ERP_SHARED_TOKEN is unset or too short', async () => {
    await grantErp('hassan@alhabtoorlog.ae')
    const body = { email: 'hassan@alhabtoorlog.ae', password: TEST_PASSWORD }
    delete process.env.ERP_SHARED_TOKEN
    let res = await verify(app, body, TOKEN)
    expect(res.status).toBe(404)
    expect(res.body.ok).toBeUndefined()

    process.env.ERP_SHARED_TOKEN = 'short'
    res = await verify(app, body, 'short')
    expect(res.status).toBe(404)
  })

  it('answers only POST /verify', async () => {
    const res = await request(app).get('/api/erp/verify').set('X-ERP-Token', TOKEN)
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ ok: false })
  })

  it('works for a sub-user and a BG user once a Super Admin enables it', async () => {
    const sub = fx.users.subUserA1a
    const put = await request(app)
      .put(`/api/users/${sub.id}`)
      .set(auth(fx.tokens.superAdmin))
      .send({ role: 'SUB_USER', bgId: fx.bgA1a.id, shortName: 'Mussafah Dispatch', erp: { access: true, role: 'employee', modules: ['activity'] } })
    expect(put.status).toBe(200)

    let res = await verify(app, { email: sub.email, password: TEST_PASSWORD })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ ok: true, role: 'employee', modules: ['activity'], name: 'Mussafah Dispatch' })

    const bg = fx.users.bgUserA1a
    await request(app)
      .put(`/api/users/${bg.id}`)
      .set(auth(fx.tokens.superAdmin))
      .send({ role: 'BG_USER', bgId: fx.bgA1a.id, erp: { access: true, role: 'master_admin' } })
    res = await verify(app, { email: bg.email, password: TEST_PASSWORD })
    expect(res.body).toMatchObject({ ok: true, role: 'master_admin', modules: [] })
  })

  it('takes a change in FleetmaxX at the next verify', async () => {
    await grantErp('hassan@alhabtoorlog.ae', { modules: ['dashboard'] })
    const body = { email: 'hassan@alhabtoorlog.ae', password: TEST_PASSWORD }
    expect((await verify(app, body)).body.modules).toEqual(['dashboard'])
    await grantErp('hassan@alhabtoorlog.ae', { modules: ['settings'] })
    expect((await verify(app, body)).body.modules).toEqual(['settings'])
    await prisma.user.update({ where: { email: body.email }, data: { status: 'Inactive' } })
    expect((await verify(app, body)).status).toBe(401)
  })
})

describe('POST /api/erp/verify rate limits', () => {
  it('blocks an email after too many failed attempts, even with the right password', async () => {
    const limited = createApp({ erpVerifyLimits: { perEmail: 3, perIp: 100, badToken: 100, windowMs: 60_000 } })
    await grantErp('hassan@alhabtoorlog.ae')
    const good = { email: 'hassan@alhabtoorlog.ae', password: TEST_PASSWORD }
    // Correct sign-ins are not counted.
    for (let i = 0; i < 5; i++) expect((await verify(limited, good)).status).toBe(200)
    for (let i = 0; i < 3; i++) {
      expect((await verify(limited, { ...good, password: 'wrong-password' })).status).toBe(401)
    }
    const res = await verify(limited, good)
    expect(res.status).toBe(429)
    expect(res.body).toEqual({ ok: false })
    // Another email is unaffected.
    await grantErp('y.kareem@emiratescold.ae')
    expect((await verify(limited, { email: 'y.kareem@emiratescold.ae', password: TEST_PASSWORD })).status).toBe(200)
  })

  it('limits failures per end-user IP as forwarded by the ERP', async () => {
    const limited = createApp({ erpVerifyLimits: { perEmail: 100, perIp: 2, badToken: 100, windowMs: 60_000 } })
    const ip = { 'X-ERP-Client-IP': '203.0.113.7' }
    expect((await verify(limited, { email: 'a@x.test', password: 'p1' }, TOKEN, ip)).status).toBe(401)
    expect((await verify(limited, { email: 'b@x.test', password: 'p2' }, TOKEN, ip)).status).toBe(401)
    expect((await verify(limited, { email: 'c@x.test', password: 'p3' }, TOKEN, ip)).status).toBe(429)
    // A different end user behind the same ERP is not blocked.
    expect((await verify(limited, { email: 'c@x.test', password: 'p3' }, TOKEN, { 'X-ERP-Client-IP': '203.0.113.8' })).status).toBe(401)
  })

  it('limits token failures per caller', async () => {
    const limited = createApp({ erpVerifyLimits: { perEmail: 100, perIp: 100, badToken: 2, windowMs: 60_000 } })
    const body = { email: 'hassan@alhabtoorlog.ae', password: TEST_PASSWORD }
    expect((await verify(limited, body, 'bad')).status).toBe(401)
    expect((await verify(limited, body, 'bad')).status).toBe(401)
    expect((await verify(limited, body, 'bad')).status).toBe(429)
  })
})

describe('ERP fields on /api/users', () => {
  const erp = { access: true, role: 'employee', modules: ['dashboard', 'vehicles'] }

  it('a Super Admin sets them on create and sees them back', async () => {
    const res = await request(app)
      .post('/api/users')
      .set(auth(fx.tokens.superAdmin))
      .send({ email: 'erp.user@alhabtoorlog.ae', role: 'BG_USER', bgId: fx.bgA1a.id, erp })
    expect(res.status).toBe(201)
    expect(res.body.data.erp).toEqual(erp)

    const list = await request(app).get('/api/users').set(auth(fx.tokens.superAdmin))
    const row = list.body.data.find(u => u.email === 'erp.user@alhabtoorlog.ae')
    expect(row.erp).toEqual(erp)
    expect(list.body.data.find(u => u.email === 'hassan@alhabtoorlog.ae').erp).toEqual({ access: false, role: null, modules: [] })
  })

  it('every other role is refused with 403 and nothing is written', async () => {
    for (const who of ['ggbAdminA', 'groupAdminA1', 'bgUserA1a']) {
      const create = await request(app)
        .post('/api/users')
        .set(auth(fx.tokens[who]))
        .send({ email: `x-${who}@alhabtoorlog.ae`, role: 'SUB_USER', bgId: fx.bgA1a.id, erp })
      expect(create.status, who).toBe(403)
      expect(await prisma.user.findUnique({ where: { email: `x-${who}@alhabtoorlog.ae` } })).toBeNull()
    }
    const sub = fx.users.subUserA1a
    const put = await request(app)
      .put(`/api/users/${sub.id}`)
      .set(auth(fx.tokens.bgUserA1a))
      .send({ role: 'SUB_USER', bgId: fx.bgA1a.id, erp })
    expect(put.status).toBe(403)
    expect((await prisma.user.findUnique({ where: { id: sub.id } })).erpAccess).toBe(false)
  })

  it('other roles never see the ERP section', async () => {
    await grantErp('dispatch@alhabtoorlog.ae')
    const list = await request(app).get('/api/users').set(auth(fx.tokens.bgUserA1a))
    expect(list.status).toBe(200)
    for (const u of list.body.data) expect(u.erp).toBeUndefined()
    const one = await request(app).get(`/api/users/${fx.users.subUserA1a.id}`).set(auth(fx.tokens.ggbAdminA))
    expect(one.body.data.erp).toBeUndefined()
    const me = await request(app).get('/api/auth/me').set(auth(fx.tokens.subUserA1a))
    expect(me.body.user.erp).toBeUndefined()
  })

  it('rejects unknown module keys, a missing role and an employee with no modules', async () => {
    const send = body => request(app)
      .post('/api/users')
      .set(auth(fx.tokens.superAdmin))
      .send({ email: 'erp.bad@alhabtoorlog.ae', role: 'BG_USER', bgId: fx.bgA1a.id, ...body })
    let res = await send({ erp: { access: true, role: 'employee', modules: ['dashboard', 'drop_tables'] } })
    expect(res.status).toBe(400)
    expect(JSON.stringify(res.body)).toContain('drop_tables')
    res = await send({ erp: { access: true, role: 'employee', modules: ['client_invoices'] } })
    expect(res.status).toBe(400)
    res = await send({ erp: { access: true } })
    expect(res.status).toBe(400)
    res = await send({ erp: { access: true, role: 'employee', modules: [] } })
    expect(res.status).toBe(400)
    res = await send({ erp: { access: true, role: 'owner' } })
    expect(res.status).toBe(400)
    res = await send({ erp: { access: true, role: 'master_admin', extra: 1 } })
    expect(res.status).toBe(400)
    expect(await prisma.user.findUnique({ where: { email: 'erp.bad@alhabtoorlog.ae' } })).toBeNull()
  })

  it('an update without the field leaves ERP access as it was', async () => {
    await grantErp('hassan@alhabtoorlog.ae', { modules: ['settings'] })
    const res = await request(app)
      .put(`/api/users/${fx.users.bgUserA1a.id}`)
      .set(auth(fx.tokens.superAdmin))
      .send({ role: 'BG_USER', bgId: fx.bgA1a.id, shortName: 'Hassan' })
    expect(res.status).toBe(200)
    expect(res.body.data.erp).toEqual({ access: true, role: 'employee', modules: ['settings'] })
  })

  it('switching access off keeps the role and modules for later', async () => {
    await grantErp('hassan@alhabtoorlog.ae', { modules: ['settings'] })
    const res = await request(app)
      .put(`/api/users/${fx.users.bgUserA1a.id}`)
      .set(auth(fx.tokens.superAdmin))
      .send({ role: 'BG_USER', bgId: fx.bgA1a.id, erp: { access: false, role: 'employee', modules: ['settings'] } })
    expect(res.body.data.erp).toEqual({ access: false, role: 'employee', modules: ['settings'] })
  })

  it('accepts every staff module key', async () => {
    const res = await request(app)
      .post('/api/users')
      .set(auth(fx.tokens.superAdmin))
      .send({ email: 'erp.all@alhabtoorlog.ae', role: 'BG_USER', bgId: fx.bgA1a.id, erp: { access: true, role: 'employee', modules: [...ERP_MODULE_KEYS] } })
    expect(res.status).toBe(201)
    expect(res.body.data.erp.modules).toEqual([...ERP_MODULE_KEYS])
  })
})
