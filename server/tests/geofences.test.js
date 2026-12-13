/**
 * /api/geofences — scope (BG-wide, sub-user read-only) and the geometry
 * validation lib/geofences.js enforces.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import prisma from '../src/prisma.js'
import { auth, resetDb, seedFixture } from './factories.js'

const app = createApp()
let fx

const TRIANGLE = [
  { lat: 24.4, lng: 54.4 },
  { lat: 24.4, lng: 54.5 },
  { lat: 24.5, lng: 54.45 },
]

// Classic bowtie: edge (1)-(2) and edge (3)-(0) cross in the middle.
const BOWTIE = [
  { lat: 0, lng: 0 },
  { lat: 0, lng: 1 },
  { lat: 1, lng: 0 },
  { lat: 1, lng: 1 },
]

const polygonBody = (overrides = {}) => ({
  name: 'Kizad Yard',
  kind: 'GEOFENCE',
  shape: 'POLYGON',
  points: TRIANGLE,
  ...overrides,
})

const circleBody = (overrides = {}) => ({
  name: 'NFPC Depot',
  kind: 'ADDRESS',
  shape: 'CIRCLE',
  centerLat: 25.0,
  centerLng: 55.0,
  radius: 200,
  category: 'Depot',
  ...overrides,
})

beforeEach(async () => {
  await resetDb()
  fx = await seedFixture()
})

async function seedGeofence(bgId, overrides = {}) {
  return prisma.geofence.create({
    data: {
      bgId,
      name: 'Seed Zone',
      kind: 'GEOFENCE',
      shape: 'POLYGON',
      points: TRIANGLE,
      active: true,
      ...overrides,
    },
  })
}

describe('GET /api/geofences — scope', () => {
  it('a BG-wide row, not narrowed by vehicle assignment: sub-user sees exactly its BG’s geofences', async () => {
    const gA1 = await seedGeofence(fx.bgA1a.id, { name: 'A1a Zone 1' })
    const gA2 = await seedGeofence(fx.bgA1a.id, { name: 'A1a Zone 2' })
    await seedGeofence(fx.bgB1a.id, { name: 'B1a Zone' })

    const res = await request(app).get('/api/geofences').set(auth(fx.tokens.subUserA1a))
    expect(res.status).toBe(200)
    expect(res.body.data.map(r => r.id).sort()).toEqual([gA1.id, gA2.id].sort())
  })

  it('SUPER_ADMIN sees every BG’s geofences; a BG user sees only its own', async () => {
    const gA = await seedGeofence(fx.bgA1a.id, { name: 'A Zone' })
    const gB = await seedGeofence(fx.bgB1a.id, { name: 'B Zone' })

    const su = await request(app).get('/api/geofences').set(auth(fx.tokens.superAdmin))
    expect(su.body.data.map(r => r.id).sort()).toEqual([gA.id, gB.id].sort())

    const bg = await request(app).get('/api/geofences').set(auth(fx.tokens.bgUserA1a))
    expect(bg.body.data.map(r => r.id)).toEqual([gA.id])
  })

  it('a GROUP_ADMIN of an empty group sees none, even though rows exist elsewhere in the GGB', async () => {
    await seedGeofence(fx.bgA2.id, { name: 'A2 Zone' })
    const res = await request(app).get('/api/geofences').set(auth(fx.tokens.groupAdminA2))
    expect(res.body.data).toEqual([])
  })

  it('GET /:id on another tenant’s geofence is a 404, not a 403', async () => {
    const gB = await seedGeofence(fx.bgB1a.id, { name: 'B Zone' })
    const res = await request(app).get(`/api/geofences/${gB.id}`).set(auth(fx.tokens.bgUserA1a))
    expect(res.status).toBe(404)
  })

  it('filters by kind', async () => {
    await seedGeofence(fx.bgA1a.id, { name: 'Fence', kind: 'GEOFENCE' })
    await seedGeofence(fx.bgA1a.id, {
      name: 'Addr', kind: 'ADDRESS', shape: 'CIRCLE', points: null,
      centerLat: 24.4, centerLng: 54.4, radius: 150,
    })
    const res = await request(app)
      .get('/api/geofences')
      .query({ bgId: fx.bgA1a.id, kind: 'ADDRESS' })
      .set(auth(fx.tokens.bgUserA1a))
    expect(res.body.data).toHaveLength(1)
    expect(res.body.data[0].name).toBe('Addr')
  })
})

describe('write permission', () => {
  it('SUB_USER cannot create, update or delete', async () => {
    const existing = await seedGeofence(fx.bgA1a.id)

    const create = await request(app)
      .post('/api/geofences')
      .set(auth(fx.tokens.subUserA1a))
      .send({ ...polygonBody(), bgId: fx.bgA1a.id })
    expect(create.status).toBe(403)

    const update = await request(app)
      .put(`/api/geofences/${existing.id}`)
      .set(auth(fx.tokens.subUserA1a))
      .send(polygonBody({ name: 'Renamed' }))
    expect(update.status).toBe(403)

    const del = await request(app)
      .delete(`/api/geofences/${existing.id}`)
      .set(auth(fx.tokens.subUserA1a))
    expect(del.status).toBe(403)
  })

  it('a BG user creates and edits its own BG’s geofences', async () => {
    const create = await request(app)
      .post('/api/geofences')
      .set(auth(fx.tokens.bgUserA1a))
      .send({ ...polygonBody(), bgId: fx.bgA1a.id })
    expect(create.status).toBe(201)
    expect(create.body.data.bgId).toBe(fx.bgA1a.id)

    const update = await request(app)
      .put(`/api/geofences/${create.body.data.id}`)
      .set(auth(fx.tokens.bgUserA1a))
      .send(polygonBody({ name: 'Kizad Yard — East' }))
    expect(update.status).toBe(200)
    expect(update.body.data.name).toBe('Kizad Yard — East')
  })

  it('keeps a speed limit and grace per zone; no limit means no grace', async () => {
    const send = body => request(app).post('/api/geofences').set(auth(fx.tokens.bgUserA1a)).send({ ...polygonBody(), bgId: fx.bgA1a.id, ...body })
    const zone = await send({ name: 'Slow Zone', speedLimitKmh: '40', speedGraceSec: '10' })
    expect(zone.status).toBe(201)
    expect(zone.body.data).toMatchObject({ speedLimitKmh: 40, speedGraceSec: 10 })
    const plain = await send({ name: 'Open Zone', speedLimitKmh: '', speedGraceSec: '25' })
    expect(plain.body.data).toMatchObject({ speedLimitKmh: null, speedGraceSec: 0 })
    const bad = await send({ name: 'Bad Zone', speedLimitKmh: 500, speedGraceSec: -1 })
    expect(bad.status).toBe(400)
    expect(Object.keys(bad.body.error.details).sort()).toEqual(['speedGraceSec', 'speedLimitKmh'])
  })

  it('a BG user cannot create a geofence naming another BG — 404, not 403', async () => {
    const res = await request(app)
      .post('/api/geofences')
      .set(auth(fx.tokens.bgUserA1a))
      .send({ ...polygonBody(), bgId: fx.bgB1a.id })
    expect(res.status).toBe(404)
  })
})

describe('geometry validation', () => {
  it('rejects a polygon with fewer than 3 points', async () => {
    const res = await request(app)
      .post('/api/geofences')
      .set(auth(fx.tokens.bgUserA1a))
      .send({ ...polygonBody(), points: TRIANGLE.slice(0, 2), bgId: fx.bgA1a.id })
    expect(res.status).toBe(400)
    expect(res.body.error.details.points).toBeTruthy()
  })

  it('rejects a self-intersecting polygon', async () => {
    const res = await request(app)
      .post('/api/geofences')
      .set(auth(fx.tokens.bgUserA1a))
      .send({ ...polygonBody(), points: BOWTIE, bgId: fx.bgA1a.id })
    expect(res.status).toBe(400)
    expect(res.body.error.details.points).toBeTruthy()
  })

  it('rejects a degenerate (collinear) polygon', async () => {
    const collinear = [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 0, lng: 2 }]
    const res = await request(app)
      .post('/api/geofences')
      .set(auth(fx.tokens.bgUserA1a))
      .send({ ...polygonBody(), points: collinear, bgId: fx.bgA1a.id })
    expect(res.status).toBe(400)
  })

  it('accepts a valid circle', async () => {
    const res = await request(app)
      .post('/api/geofences')
      .set(auth(fx.tokens.bgUserA1a))
      .send({ ...circleBody(), bgId: fx.bgA1a.id })
    expect(res.status).toBe(201)
    expect(res.body.data.radius).toBe(200)
    expect(res.body.data.points).toBeNull()
  })

  it('rejects a circle with radius 0', async () => {
    const res = await request(app)
      .post('/api/geofences')
      .set(auth(fx.tokens.bgUserA1a))
      .send({ ...circleBody(), radius: 0, bgId: fx.bgA1a.id })
    expect(res.status).toBe(400)
    expect(res.body.error.details.radius).toBeTruthy()
  })

  it('rejects a circle whose radius exceeds the sane maximum', async () => {
    const res = await request(app)
      .post('/api/geofences')
      .set(auth(fx.tokens.bgUserA1a))
      .send({ ...circleBody(), radius: 200_000, bgId: fx.bgA1a.id })
    expect(res.status).toBe(400)
  })

  it('clears the polygon fields when a row is switched from POLYGON to CIRCLE', async () => {
    const create = await request(app)
      .post('/api/geofences')
      .set(auth(fx.tokens.bgUserA1a))
      .send({ ...polygonBody(), bgId: fx.bgA1a.id })

    const update = await request(app)
      .put(`/api/geofences/${create.body.data.id}`)
      .set(auth(fx.tokens.bgUserA1a))
      .send(circleBody({ name: polygonBody().name }))
    expect(update.status).toBe(200)
    expect(update.body.data.shape).toBe('CIRCLE')
    expect(update.body.data.points).toBeNull()
    expect(update.body.data.radius).toBe(200)
  })
})

describe('unique name per BG', () => {
  it('rejects a duplicate name within the same BG', async () => {
    await request(app)
      .post('/api/geofences')
      .set(auth(fx.tokens.bgUserA1a))
      .send({ ...polygonBody(), bgId: fx.bgA1a.id })

    const res = await request(app)
      .post('/api/geofences')
      .set(auth(fx.tokens.bgUserA1a))
      .send({ ...polygonBody(), bgId: fx.bgA1a.id })
    expect(res.status).toBe(409)
    expect(res.body.error.details.name).toBeTruthy()
  })

  it('treats a name that differs only in capitals as the same name', async () => {
    await request(app).post('/api/geofences').set(auth(fx.tokens.bgUserA1a)).send({ ...polygonBody(), bgId: fx.bgA1a.id })
    const res = await request(app)
      .post('/api/geofences')
      .set(auth(fx.tokens.bgUserA1a))
      .send({ ...polygonBody({ name: '  kizad YARD ' }), bgId: fx.bgA1a.id })
    expect(res.status).toBe(409)
  })

  it('allows the same name in a different BG', async () => {
    await seedGeofence(fx.bgA1a.id, { name: 'Main Gate' })
    const res = await request(app)
      .post('/api/geofences')
      .set(auth(fx.tokens.superAdmin))
      .send({ ...polygonBody({ name: 'Main Gate' }), bgId: fx.bgB1a.id })
    expect(res.status).toBe(201)
  })

  it('lets a row keep its own name on update', async () => {
    const g = await seedGeofence(fx.bgA1a.id, { name: 'Main Gate' })
    const res = await request(app)
      .put(`/api/geofences/${g.id}`)
      .set(auth(fx.tokens.bgUserA1a))
      .send(polygonBody({ name: 'Main Gate', description: 'Updated' }))
    expect(res.status).toBe(200)
  })
})

describe('DELETE /api/geofences/:id', () => {
  it('removes the row', async () => {
    const g = await seedGeofence(fx.bgA1a.id)
    const res = await request(app).delete(`/api/geofences/${g.id}`).set(auth(fx.tokens.bgUserA1a))
    expect(res.status).toBe(200)
    expect(await prisma.geofence.findUnique({ where: { id: g.id } })).toBeNull()
  })

  it('cascades when the owning BG is deleted', async () => {
    const g = await seedGeofence(fx.bgA1a.id)
    await request(app).delete(`/api/bgs/${fx.bgA1a.id}`).set(auth(fx.tokens.superAdmin))
    expect(await prisma.geofence.findUnique({ where: { id: g.id } })).toBeNull()
  })
})

// Client, 2026-12-10: a zone can be shared with other BGs (read-only there),
// and every zone says who created it.
describe('sharing zones with other Business Groups', () => {
  const share = (geofenceId, ...bgIds) => prisma.geofenceShare.createMany({ data: bgIds.map(bgId => ({ geofenceId, bgId })) })

  it('owner BG sees it; a BG it is shared with sees it read-only; a sibling it is not shared with does not', async () => {
    const g = await seedGeofence(fx.bgA1a.id, { name: 'Port Gate' })
    await share(g.id, fx.bgB1a.id)

    const owner = await request(app).get('/api/geofences').set(auth(fx.tokens.bgUserA1a))
    expect(owner.body.data).toHaveLength(1)
    expect(owner.body.data[0]).toMatchObject({ id: g.id, shared: false, bg: { id: fx.bgA1a.id, name: 'Al Habtoor Logistics' } })
    // A BG user cannot see the other tenant's BG, so its name is not leaked.
    expect(owner.body.data[0].sharedWith).toEqual([])

    const su = await request(app).get('/api/geofences').set(auth(fx.tokens.superAdmin))
    expect(su.body.data[0].sharedWith).toEqual([{ id: fx.bgB1a.id, name: 'Emirates Cold Chain' }])

    const receiver = await request(app).get('/api/geofences').set(auth(fx.tokens.bgUserB1a))
    expect(receiver.body.data.map(r => r.id)).toEqual([g.id])
    expect(receiver.body.data[0]).toMatchObject({ shared: true, bg: { id: fx.bgA1a.id, name: 'Al Habtoor Logistics' } })
    // ?bgId= is "the zones this BG may use": its own and those shared with it.
    const forBg = await request(app).get('/api/geofences').query({ bgId: fx.bgB1a.id }).set(auth(fx.tokens.bgUserB1a))
    expect(forBg.body.data.map(r => r.id)).toEqual([g.id])
    expect((await request(app).get(`/api/geofences/${g.id}`).set(auth(fx.tokens.bgUserB1a))).status).toBe(200)

    const put = await request(app).put(`/api/geofences/${g.id}`).set(auth(fx.tokens.bgUserB1a)).send(polygonBody({ name: 'Hijacked' }))
    expect(put.status).toBe(404)
    const del = await request(app).delete(`/api/geofences/${g.id}`).set(auth(fx.tokens.bgUserB1a))
    expect(del.status).toBe(404)
    expect((await prisma.geofence.findUnique({ where: { id: g.id } })).name).toBe('Port Gate')

    // The GGB admin of the receiving side sees it shared, too; a sibling BG user does not.
    const ggbB = await request(app).get('/api/geofences').set(auth(fx.tokens.ggbAdminB))
    expect(ggbB.body.data).toMatchObject([{ id: g.id, shared: true }])
    const sibling = await request(app).get('/api/geofences').set(auth(fx.tokens.groupAdminA2))
    expect(sibling.body.data).toEqual([])
    expect((await request(app).get(`/api/geofences/${g.id}`).set(auth(fx.tokens.groupAdminA2))).status).toBe(404)
  })

  it('POST shares and records the creator; PUT replaces the share set; PUT without sharedBgIds keeps it', async () => {
    const created = await request(app)
      .post('/api/geofences')
      .set(auth(fx.tokens.groupAdminA1))
      .send({ ...polygonBody({ name: 'Shared Yard' }), bgId: fx.bgA1a.id, sharedBgIds: [fx.bgA1b.id, fx.bgA1a.id] })
    expect(created.status).toBe(201)
    expect(created.body.data).toMatchObject({
      createdById: fx.users.groupAdminA1.id,
      createdByName: 'groupa1@fleetmax.test',
      shared: false,
      // The owner's own BG in the list is ignored.
      sharedWith: [{ id: fx.bgA1b.id, name: 'Desert Rose Transport' }],
    })
    const id = created.body.data.id

    // Desert Rose sees it through the share.
    const viaShare = await request(app).get('/api/geofences').set(auth(fx.tokens.groupAdminA1)).query({ bgId: fx.bgA1b.id })
    expect(viaShare.body.data.map(r => r.id)).toEqual([id])

    const kept = await request(app).put(`/api/geofences/${id}`).set(auth(fx.tokens.groupAdminA1)).send(polygonBody({ name: 'Shared Yard' }))
    expect(kept.body.data.sharedWith.map(b => b.id)).toEqual([fx.bgA1b.id])

    // GGB admin replaces the set: A1b out, A2 in.
    const replaced = await request(app).put(`/api/geofences/${id}`).set(auth(fx.tokens.ggbAdminA)).send(polygonBody({ name: 'Shared Yard', sharedBgIds: [fx.bgA2.id] }))
    expect(replaced.status).toBe(200)
    expect(replaced.body.data.sharedWith).toEqual([{ id: fx.bgA2.id, name: 'Northern Gulf Haulage' }])
    const rows = await prisma.geofenceShare.findMany({ where: { geofenceId: id } })
    expect(rows.map(r => r.bgId)).toEqual([fx.bgA2.id])

    // Clearing.
    const cleared = await request(app).put(`/api/geofences/${id}`).set(auth(fx.tokens.ggbAdminA)).send(polygonBody({ name: 'Shared Yard', sharedBgIds: [] }))
    expect(cleared.body.data.sharedWith).toEqual([])
    expect(await prisma.geofenceShare.count()).toBe(0)
  })

  it('a share the caller cannot see survives the caller replacing the set it can see', async () => {
    const g = await seedGeofence(fx.bgA1a.id, { name: 'Gate' })
    await share(g.id, fx.bgB1a.id, fx.bgA1b.id)
    const res = await request(app).put(`/api/geofences/${g.id}`).set(auth(fx.tokens.groupAdminA1)).send(polygonBody({ name: 'Gate', sharedBgIds: [] }))
    expect(res.status).toBe(200)
    const rows = await prisma.geofenceShare.findMany({ where: { geofenceId: g.id } })
    expect(rows.map(r => r.bgId)).toEqual([fx.bgB1a.id])
  })

  it('cannot share with a BG outside the caller’s scope (400), on create or update', async () => {
    const post = await request(app)
      .post('/api/geofences')
      .set(auth(fx.tokens.bgUserA1a))
      .send({ ...polygonBody(), bgId: fx.bgA1a.id, sharedBgIds: [fx.bgA1b.id] })
    expect(post.status).toBe(400)
    expect(post.body.error.details).toHaveProperty('sharedBgIds')
    expect(await prisma.geofence.count()).toBe(0)

    const g = await seedGeofence(fx.bgA1a.id)
    const put = await request(app).put(`/api/geofences/${g.id}`).set(auth(fx.tokens.groupAdminA1)).send(polygonBody({ sharedBgIds: [fx.bgB1a.id] }))
    expect(put.status).toBe(400)
    expect(await prisma.geofenceShare.count()).toBe(0)
  })

  it('a zone made before creators were recorded reads createdByName null, not a guess', async () => {
    await seedGeofence(fx.bgA1a.id)
    const res = await request(app).get('/api/geofences').set(auth(fx.tokens.bgUserA1a))
    expect(res.body.data[0]).toMatchObject({ createdById: null, createdByName: null })
  })

  it('an alert rule may name a zone shared with its BG, not one that is not', async () => {
    const g = await seedGeofence(fx.bgA1a.id, { name: 'Shared' })
    const other = await seedGeofence(fx.bgA1a.id, { name: 'Private' })
    await share(g.id, fx.bgA1b.id)
    const body = ids => ({ name: 'Zone rule', type: 'geofence', bgId: fx.bgA1b.id, allVehicles: true, params: { geofenceIds: ids, direction: 'both' } })
    const ok = await request(app).post('/api/alerts').set(auth(fx.tokens.groupAdminA1)).send(body([g.id]))
    expect(ok.status).toBe(201)
    const bad = await request(app).post('/api/alerts').set(auth(fx.tokens.groupAdminA1)).send(body([other.id]))
    expect(bad.status).toBe(400)
  })

  it('shares go when the zone is deleted', async () => {
    const g = await seedGeofence(fx.bgA1a.id)
    await share(g.id, fx.bgA1b.id)
    await request(app).delete(`/api/geofences/${g.id}`).set(auth(fx.tokens.bgUserA1a))
    expect(await prisma.geofenceShare.count()).toBe(0)
  })
})

// The per-user screen level ('/settings/geofence', set by the Super Admin) is
// unchanged: it governs writes only. Reads stay open because the Live Map, the
// alert rule form, the reports and journeys all read the same list.
describe('screen permission /settings/geofence', () => {
  const setAccess = level => prisma.user.update({ where: { id: fx.users.bgUserA1a.id }, data: { screenAccess: { '/settings/geofence': level } } })

  it('none: the list is still readable; create, edit and delete are refused', async () => {
    const g = await seedGeofence(fx.bgA1a.id)
    await setAccess('none')
    expect((await request(app).get('/api/geofences').set(auth(fx.tokens.bgUserA1a))).status).toBe(200)
    expect((await request(app).post('/api/geofences').set(auth(fx.tokens.bgUserA1a)).send({ ...polygonBody({ name: 'New' }), bgId: fx.bgA1a.id })).status).toBe(403)
    expect((await request(app).put(`/api/geofences/${g.id}`).set(auth(fx.tokens.bgUserA1a)).send(polygonBody({ sharedBgIds: [] }))).status).toBe(403)
    expect((await request(app).delete(`/api/geofences/${g.id}`).set(auth(fx.tokens.bgUserA1a))).status).toBe(403)
  })

  it('view: read only, so no share changes either', async () => {
    const g = await seedGeofence(fx.bgA1a.id)
    await setAccess('view')
    expect((await request(app).post('/api/geofences').set(auth(fx.tokens.bgUserA1a)).send({ ...polygonBody({ name: 'New' }), bgId: fx.bgA1a.id })).status).toBe(403)
    expect((await request(app).put(`/api/geofences/${g.id}`).set(auth(fx.tokens.bgUserA1a)).send(polygonBody({ sharedBgIds: [] }))).status).toBe(403)
  })
})
