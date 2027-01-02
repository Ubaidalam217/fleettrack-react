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
// A 1x1 PNG and a minimal 1x1 JPEG header (SOI, APP0, SOF0): enough for the size check.
const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const JPEG_DATA_URL = `data:image/jpeg;base64,${Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9,
]).toString('base64')}`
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
    await grantErp('ggba@fleetmax.test', { modules: ['finance_invoices', 'dashboard', 'dashboard'] })
    const res = await verify(app, { email: '  GGBA@FleetMax.test ', password: TEST_PASSWORD })
    expect(res.status).toBe(200)
    expect(res.headers['cache-control']).toContain('no-store')
    const { profile, ...rest } = res.body
    expect(rest).toEqual({
      ok: true,
      email: 'ggba@fleetmax.test',
      name: 'ggba@fleetmax.test',
      role: 'employee',
      // De-duplicated, in registry order.
      modules: ['dashboard', 'finance_invoices'],
    })
    // The GGB's profile (none saved yet: its name only, never another company's details).
    expect(profile).toEqual({
      key: fx.ggbA.id, configured: false, legalName: 'Gulf Telematics',
      legalForm: null, addressLine1: null, addressLine2: null, city: null, country: null,
      trn: null, bankName: null, bankAccountNumber: null, bankSwift: null, bankIban: null, bankCurrency: null,
      tel: null, poBox: null, email: null, website: null, signatoryName: null, signatoryTitle: null,
      logo: null, stamp: null, signature: null, updatedAt: null,
    })
    expect(JSON.stringify(res.body)).not.toContain('$2')
  })

  it('refuses a BG user, Group admin or sub-user even with a stored flag (GGB accounts only)', async () => {
    for (const email of ['hassan@alhabtoorlog.ae', 'groupa1@fleetmax.test', 'dispatch@alhabtoorlog.ae']) {
      await grantErp(email)
      const res = await verify(app, { email, password: TEST_PASSWORD })
      expect(res.status, email).toBe(401)
      expect(res.body).toEqual({ ok: false, reason: 'no_erp_access' })
    }
  })

  it('gives a master admin no module list', async () => {
    await grantErp('ggba@fleetmax.test', { role: 'master_admin', modules: ['dashboard'] })
    const res = await verify(app, { email: 'ggba@fleetmax.test', password: TEST_PASSWORD })
    expect(res.status).toBe(200)
    expect(res.body.role).toBe('master_admin')
    expect(res.body.modules).toEqual([])
  })

  it('drops stored module keys the ERP does not know', async () => {
    await grantErp('ggba@fleetmax.test', { modules: ['dashboard', 'not_a_module', 'client_invoices'] })
    const res = await verify(app, { email: 'ggba@fleetmax.test', password: TEST_PASSWORD })
    expect(res.body.modules).toEqual(['dashboard'])
  })

  it('refuses a wrong password, an unknown email and a bad body identically, whatever state the account is in', async () => {
    await grantErp('ggba@fleetmax.test')
    // Made GGB admins first, so the refusal is the status / password, not the role.
    for (const email of ['retired@alhabtoorlog.ae', 'fresh@alhabtoorlog.ae']) {
      await prisma.user.update({ where: { email }, data: { role: 'GGB_ADMIN', bgId: null, ggbId: fx.ggbA.id } })
      await grantErp(email)
    }
    // bgUserB1a: correct password, ERP access never granted.
    const cases = [
      { email: 'ggba@fleetmax.test', password: 'wrong-password' },
      { email: 'nobody@nowhere.test', password: TEST_PASSWORD },
      { email: 'y.kareem@emiratescold.ae', password: 'wrong-password' },
      { email: 'retired@alhabtoorlog.ae', password: 'wrong-password' },
      { email: 'fresh@alhabtoorlog.ae', password: 'a-wrong-guess' },
      { email: 'ggba@fleetmax.test' },
      { email: 42, password: TEST_PASSWORD },
      {},
    ]
    for (const body of cases) {
      const res = await verify(app, body)
      expect(res.status, JSON.stringify(body)).toBe(401)
      expect(res.body, JSON.stringify(body)).toEqual({ ok: false })
    }
  })

  it('says WHY a handed-over password is refused, but only when it was typed correctly', async () => {
    await prisma.user.update({ where: { email: 'fresh@alhabtoorlog.ae' }, data: { role: 'GGB_ADMIN', bgId: null, ggbId: fx.ggbA.id } })
    await grantErp('fresh@alhabtoorlog.ae')
    const right = await verify(app, { email: 'fresh@alhabtoorlog.ae', password: 'Aa@123456' })
    expect(right.status).toBe(401)
    expect(right.body).toEqual({ ok: false, reason: 'must_change_password' })
    const wrong = await verify(app, { email: 'fresh@alhabtoorlog.ae', password: 'not-the-password' })
    expect(wrong.body).toEqual({ ok: false })
  })

  it('says why, after a CORRECT password: inactive, no ERP access, Super Admin, handed-over', async () => {
    await prisma.user.update({ where: { email: 'retired@alhabtoorlog.ae' }, data: { role: 'GGB_ADMIN', bgId: null, ggbId: fx.ggbA.id } })
    await grantErp('retired@alhabtoorlog.ae')
    expect((await verify(app, { email: 'retired@alhabtoorlog.ae', password: TEST_PASSWORD })).body).toEqual({ ok: false, reason: 'inactive' })
    // A business-group user never opens the ERP by password.
    expect((await verify(app, { email: 'y.kareem@emiratescold.ae', password: TEST_PASSWORD })).body).toEqual({ ok: false, reason: 'no_erp_access' })
    // The Super Admin enters the ERP from FleetmaxX's sidebar, not with a password.
    const sa = await verify(app, { email: fx.users.superAdmin.email, password: TEST_PASSWORD })
    expect(sa.status).toBe(401)
    expect(sa.body).toEqual({ ok: false, reason: 'super_admin_use_button' })
    // A wrong password for the same accounts gives nothing away.
    expect((await verify(app, { email: fx.users.superAdmin.email, password: 'nope-nope-nope' })).body).toEqual({ ok: false })
    expect((await verify(app, { email: 'retired@alhabtoorlog.ae', password: 'nope-nope-nope' })).body).toEqual({ ok: false })
  })

  it('refuses an account whose access was switched off', async () => {
    await grantErp('ggba@fleetmax.test', { access: false })
    const res = await verify(app, { email: 'ggba@fleetmax.test', password: TEST_PASSWORD })
    expect(res.status).toBe(401)
    expect(res.body).toEqual({ ok: false, reason: 'no_erp_access' })
  })

  it('refuses access on with no ERP role', async () => {
    await prisma.user.update({ where: { email: 'ggba@fleetmax.test' }, data: { erpAccess: true, erpRole: null } })
    const res = await verify(app, { email: 'ggba@fleetmax.test', password: TEST_PASSWORD })
    expect(res.status).toBe(401)
  })

  it('needs the token: missing or wrong is the same 401', async () => {
    await grantErp('ggba@fleetmax.test')
    const body = { email: 'ggba@fleetmax.test', password: TEST_PASSWORD }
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
    await grantErp('ggba@fleetmax.test')
    const body = { email: 'ggba@fleetmax.test', password: TEST_PASSWORD }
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

  it('works for a GGB admin once a Super Admin enables it', async () => {
    const g = fx.users.ggbAdminB
    const put = await request(app)
      .put(`/api/users/${g.id}`)
      .set(auth(fx.tokens.superAdmin))
      .send({ role: 'GGB_ADMIN', ggbId: fx.ggbB.id, shortName: 'Emirates Admin', erp: { access: true, role: 'employee', modules: ['activity'] } })
    expect(put.status).toBe(200)

    const res = await verify(app, { email: g.email, password: TEST_PASSWORD })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ ok: true, role: 'employee', modules: ['activity'], name: 'Emirates Admin' })
    expect(res.body.profile).toMatchObject({ key: fx.ggbB.id, legalName: 'Emirates Fleet Systems' })
  })

  it('carries the saved profile, logo and stamp of the account\'s own GGB', async () => {
    await grantErp('ggba@fleetmax.test')
    const put = await request(app)
      .put(`/api/ggbs/${fx.ggbA.id}/profile`)
      .set(auth(fx.tokens.superAdmin))
      .send({
        legalName: 'Gulf Telematics LLC', trn: '100200300400500', bankIban: 'AE07 0331 2345 6789 0123 456', tel: 'to be provided',
        signatoryName: 'Omar Haddad', signatoryTitle: 'Managing Director',
        logo: PNG_DATA_URL, stamp: JPEG_DATA_URL, signature: PNG_DATA_URL,
      })
    expect(put.status).toBe(200)
    const res = await verify(app, { email: 'ggba@fleetmax.test', password: TEST_PASSWORD })
    expect(res.body.profile).toMatchObject({
      key: fx.ggbA.id, configured: true, legalName: 'Gulf Telematics LLC', trn: '100200300400500',
      bankIban: 'AE07 0331 2345 6789 0123 456', tel: null,
      signatoryName: 'Omar Haddad', signatoryTitle: 'Managing Director',
      logo: { mime: 'image/png', base64: PNG_DATA_URL.split(',')[1] },
      stamp: { mime: 'image/jpeg', base64: JPEG_DATA_URL.split(',')[1] },
      signature: { mime: 'image/png', base64: PNG_DATA_URL.split(',')[1] },
    })
    expect(res.body.profile.logo.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(typeof res.body.profile.updatedAt).toBe('string')
    // The other GGB's admin never receives it.
    await grantErp('ggbb@fleetmax.test')
    const other = await verify(app, { email: 'ggbb@fleetmax.test', password: TEST_PASSWORD })
    expect(other.body.profile).toMatchObject({ key: fx.ggbB.id, configured: false, logo: null, stamp: null, signature: null })
  })

  it('a Super Admin with a stored flag gets no profile (the ERP default company)', async () => {
    await grantErp('super@fleetmax.test', { role: 'master_admin' })
    const res = await verify(app, { email: 'super@fleetmax.test', password: TEST_PASSWORD })
    expect(res.status).toBe(200)
    expect(res.body.profile).toBeNull()
  })

  it('takes a change in FleetmaxX at the next verify', async () => {
    await grantErp('ggba@fleetmax.test', { modules: ['dashboard'] })
    const body = { email: 'ggba@fleetmax.test', password: TEST_PASSWORD }
    expect((await verify(app, body)).body.modules).toEqual(['dashboard'])
    await grantErp('ggba@fleetmax.test', { modules: ['settings'] })
    expect((await verify(app, body)).body.modules).toEqual(['settings'])
    await prisma.user.update({ where: { email: body.email }, data: { status: 'Inactive' } })
    expect((await verify(app, body)).status).toBe(401)
  })
})

describe('POST /api/erp/verify rate limits', () => {
  it('blocks an email after too many failed attempts, even with the right password', async () => {
    const limited = createApp({ erpVerifyLimits: { perEmail: 3, perIp: 100, badToken: 100, windowMs: 60_000 } })
    await grantErp('ggba@fleetmax.test')
    const good = { email: 'ggba@fleetmax.test', password: TEST_PASSWORD }
    // Correct sign-ins are not counted.
    for (let i = 0; i < 5; i++) expect((await verify(limited, good)).status).toBe(200)
    for (let i = 0; i < 3; i++) {
      expect((await verify(limited, { ...good, password: 'wrong-password' })).status).toBe(401)
    }
    const res = await verify(limited, good)
    expect(res.status).toBe(429)
    expect(res.body).toEqual({ ok: false })
    // Another email is unaffected.
    await grantErp('ggbb@fleetmax.test')
    expect((await verify(limited, { email: 'ggbb@fleetmax.test', password: TEST_PASSWORD })).status).toBe(200)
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
    const body = { email: 'ggba@fleetmax.test', password: TEST_PASSWORD }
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
      .send({ email: 'erp.user@alhabtoorlog.ae', role: 'GGB_ADMIN', ggbId: fx.ggbA.id, erp })
    expect(res.status).toBe(201)
    expect(res.body.data.erp).toEqual(erp)

    const list = await request(app).get('/api/users').set(auth(fx.tokens.superAdmin))
    const row = list.body.data.find(u => u.email === 'erp.user@alhabtoorlog.ae')
    expect(row.erp).toEqual(erp)
    expect(list.body.data.find(u => u.email === 'ggba@fleetmax.test').erp).toEqual({ access: false, role: null, modules: [] })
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
      .send({ email: 'erp.bad@alhabtoorlog.ae', role: 'GGB_ADMIN', ggbId: fx.ggbA.id, ...body })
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
    await grantErp('ggba@fleetmax.test', { modules: ['settings'] })
    const res = await request(app)
      .put(`/api/users/${fx.users.ggbAdminA.id}`)
      .set(auth(fx.tokens.superAdmin))
      .send({ role: 'GGB_ADMIN', ggbId: fx.ggbA.id, shortName: 'Gulf Admin' })
    expect(res.status).toBe(200)
    expect(res.body.data.erp).toEqual({ access: true, role: 'employee', modules: ['settings'] })
  })

  it('refuses ERP access for every role but GGB admin (400), on create and on update', async () => {
    const cases = [
      { email: 'erp.bg@alhabtoorlog.ae', role: 'BG_USER', bgId: fx.bgA1a.id },
      { email: 'erp.sub@alhabtoorlog.ae', role: 'SUB_USER', bgId: fx.bgA1a.id },
      { email: 'erp.grp@alhabtoorlog.ae', role: 'GROUP_ADMIN', groupId: fx.groupA1.id },
    ]
    for (const body of cases) {
      const res = await request(app).post('/api/users').set(auth(fx.tokens.superAdmin)).send({ ...body, erp })
      expect(res.status, body.role).toBe(400)
      expect(res.body.error.details['erp.access']).toBeTruthy()
      expect(await prisma.user.findUnique({ where: { email: body.email } })).toBeNull()
    }
    const put = await request(app)
      .put(`/api/users/${fx.users.bgUserA1a.id}`)
      .set(auth(fx.tokens.superAdmin))
      .send({ role: 'BG_USER', bgId: fx.bgA1a.id, erp })
    expect(put.status).toBe(400)
    expect((await prisma.user.findUnique({ where: { id: fx.users.bgUserA1a.id } })).erpAccess).toBe(false)
    // Off is accepted for any role (the forms may still send it).
    const off = await request(app)
      .put(`/api/users/${fx.users.bgUserA1a.id}`)
      .set(auth(fx.tokens.superAdmin))
      .send({ role: 'BG_USER', bgId: fx.bgA1a.id, erp: { access: false, role: null, modules: [] } })
    expect(off.status).toBe(200)
  })

  it('a save of a non-GGB account switches a stored flag off; a demotion from GGB admin too', async () => {
    await grantErp('hassan@alhabtoorlog.ae')
    let res = await request(app)
      .put(`/api/users/${fx.users.bgUserA1a.id}`)
      .set(auth(fx.tokens.superAdmin))
      .send({ role: 'BG_USER', bgId: fx.bgA1a.id, shortName: 'Hassan' })
    expect(res.status).toBe(200)
    expect(res.body.data.erp.access).toBe(false)

    await grantErp('ggba@fleetmax.test')
    res = await request(app)
      .put(`/api/users/${fx.users.ggbAdminA.id}`)
      .set(auth(fx.tokens.superAdmin))
      .send({ role: 'GROUP_ADMIN', groupId: fx.groupA1.id })
    expect(res.status).toBe(200)
    expect((await prisma.user.findUnique({ where: { id: fx.users.ggbAdminA.id } })).erpAccess).toBe(false)
  })

  it('switching access off keeps the role and modules for later', async () => {
    await grantErp('ggba@fleetmax.test', { modules: ['settings'] })
    const res = await request(app)
      .put(`/api/users/${fx.users.ggbAdminA.id}`)
      .set(auth(fx.tokens.superAdmin))
      .send({ role: 'GGB_ADMIN', ggbId: fx.ggbA.id, erp: { access: false, role: 'employee', modules: ['settings'] } })
    expect(res.body.data.erp).toEqual({ access: false, role: 'employee', modules: ['settings'] })
  })

  it('accepts every staff module key', async () => {
    const res = await request(app)
      .post('/api/users')
      .set(auth(fx.tokens.superAdmin))
      .send({ email: 'erp.all@alhabtoorlog.ae', role: 'GGB_ADMIN', ggbId: fx.ggbA.id, erp: { access: true, role: 'employee', modules: [...ERP_MODULE_KEYS] } })
    expect(res.status).toBe(201)
    expect(res.body.data.erp.modules).toEqual([...ERP_MODULE_KEYS])
  })
})
