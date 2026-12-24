/**
 * Per-vehicle fuel limits (2026-11-30, routes/fuel.js PUT /limits, src/utils/fuelLimits.js):
 * the default 15 L, the vehicle's own value, a drain value different from the fill one, the Fuel report
 * and the series using each vehicle's own value, the alerts using it, validation, rights and
 * the history of changes. Every value here is invented.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import prisma from '../src/prisma.js'
import { signToken } from '../src/lib/jwt.js'
import { runFuelAlertPass } from '../src/lib/fuelAlerts.js'
import { auth, resetDb, seedFixture } from './factories.js'

const app = createApp()
let fx

const PORT = 'BLE Fuel Level 1'
// 0 L at 500 mV … 1000 L at 10500 mV: litres = (mv - 500) / 10.
const TABLE = [{ litres: 0, mv: 500 }, { litres: 1000, mv: 10500 }]
const mvOf = litres => 500 + litres * 10
const NOW = Date.UTC(2026, 10, 20, 12, 0, 0)
const MIN = 60_000

const put = (token, body) => request(app).put('/api/fuel/limits').set(auth(token)).send(body)
const calibrate = (vehicleId, tankCapacityL) => prisma.fuelCalibration.create({ data: { vehicleId, method: 'PORT', port: PORT, tankCapacityL, points: TABLE } })
/** Parked readings every 2 min, the last one `endMinAgo` before NOW. */
const readings = (vehicleId, levels, endMinAgo = 0) => prisma.fuelReading.createMany({
  data: levels.map((l, i) => ({ vehicleId, port: PORT, raw: mvOf(l), ts: new Date(NOW - (endMinAgo + (levels.length - 1 - i) * 2) * MIN), ign: false, speed: 0, lat: 24.3, lng: 54.4 })),
})
const rule = (type, params) => prisma.alert.create({ data: { name: `Rule ${type}`, type, bgId: fx.bgA1a.id, allVehicles: true, params, severity: 'High' } })

beforeEach(async () => {
  await resetDb()
  fx = await seedFixture()
})

describe('saving the limits', () => {
  it('saves, reads back with the default 15 L and keeps who changed what', async () => {
    const { v1 } = fx.vehicles
    await calibrate(v1.id, 500)
    const before = await request(app).get(`/api/fuel/vehicles/${v1.id}`).set(auth(fx.tokens.bgUserA1a))
    expect(before.body.data.limits).toMatchObject({ fillThresholdL: null, autoL: 15, thresholds: { fillL: 15, drainL: 15, source: 'auto' }, expected: null })

    const res = await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], fillThresholdL: 8, drainThresholdL: 6, expectedLPer100Km: 30, tolerancePct: null })
    expect(res.status).toBe(200)
    expect(res.body.data[0].limits).toMatchObject({ fillThresholdL: 8, drainThresholdL: 6, expectedLPer100Km: 30, tolerancePct: null, thresholds: { fillL: 8, drainL: 6, source: 'own' }, expected: { lPer100: 30, tolerancePct: 20, limitLPer100: 36 } })

    // A field left out is not changed; null clears one.
    await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], drainThresholdL: null })
    const after = await request(app).get(`/api/fuel/vehicles/${v1.id}`).set(auth(fx.tokens.bgUserA1a))
    expect(after.body.data.limits).toMatchObject({ fillThresholdL: 8, drainThresholdL: null, expectedLPer100Km: 30, thresholds: { fillL: 8, drainL: 8 } })
    expect(after.body.data.limitsHistory).toHaveLength(2)
    expect(after.body.data.limitsHistory[0]).toMatchObject({ byName: expect.any(String), before: { drainThresholdL: 6 }, after: { drainThresholdL: null } })

    // The same values again: no new history row.
    await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], fillThresholdL: 8 })
    expect(await prisma.vehicleFuelSettingChange.count()).toBe(2)

    // The overview carries them too, and a new calibration does not touch them.
    await prisma.fuelCalibration.updateMany({ where: { vehicleId: v1.id }, data: { active: false } })
    await calibrate(v1.id, 100)
    const ov = await request(app).get('/api/fuel/overview').set(auth(fx.tokens.bgUserA1a))
    expect(ov.body.data.find(o => o.vehicleId === v1.id).limits).toMatchObject({ fillThresholdL: 8, autoL: 15 })
  })

  it('validates each field; a blank stays null, never 0', async () => {
    const { v1 } = fx.vehicles
    const bad = await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], fillThresholdL: 0.5, expectedLPer100Km: 250, tolerancePct: 0 })
    expect(bad.status).toBe(400)
    expect(Object.keys(bad.body.error.details).sort()).toEqual(['expectedLPer100Km', 'fillThresholdL', 'tolerancePct'])
    const tooMuch = await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], drainThresholdL: 501 })
    expect(tooMuch.status).toBe(400)
    const blank = await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], fillThresholdL: null, expectedLPer100Km: '12.5' })
    expect(blank.status).toBe(200)
    expect(blank.body.data[0].limits).toMatchObject({ fillThresholdL: null, expectedLPer100Km: 12.5 })
  })

  it('needs the vehicle as one’s own and the Fuel screen at Edit', async () => {
    const other = await put(fx.tokens.bgUserA1a, { vehicleIds: [fx.vehicles.v1.id, fx.vehicles.v5.id], fillThresholdL: 9 })
    expect(other.status).toBe(404)
    expect(await prisma.vehicleFuelSetting.count()).toBe(0)
    const sub = await put(fx.tokens.subUserA1a, { vehicleIds: [fx.vehicles.v1.id], fillThresholdL: 9 })
    expect(sub.status).toBe(403)
    const viewer = await prisma.user.update({ where: { id: fx.users.bgUserA1a.id }, data: { screenAccess: { '/settings/fuel': 'view' } } })
    const res = await put(signToken(viewer), { vehicleIds: [fx.vehicles.v1.id], fillThresholdL: 9 })
    expect(res.status).toBe(403)
  })
})

describe('"No fuel sensor" (client, 2026-12-24)', () => {
  it('is saved with an expected value, read back in the limits and the overview, and kept in the history', async () => {
    const { v1 } = fx.vehicles
    const res = await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], expectedLPer100Km: 17, noFuelSensor: true })
    expect(res.status).toBe(200)
    expect(res.body.data[0].limits).toMatchObject({ noFuelSensor: true, expectedLPer100Km: 17, expected: { lPer100: 17, noSensor: true } })
    expect((await prisma.vehicleFuelSetting.findUnique({ where: { vehicleId: v1.id } })).noFuelSensor).toBe(true)

    // The change is kept with the flag before and after.
    const one = await request(app).get(`/api/fuel/vehicles/${v1.id}`).set(auth(fx.tokens.bgUserA1a))
    expect(one.body.data.limits.noFuelSensor).toBe(true)
    expect(one.body.data.limitsHistory[0]).toMatchObject({ before: { noFuelSensor: false, expectedLPer100Km: null }, after: { noFuelSensor: true, expectedLPer100Km: 17 } })

    // A vehicle with neither a calibration nor a reading is in the overview because of the flag.
    const ov = await request(app).get('/api/fuel/overview').set(auth(fx.tokens.bgUserA1a))
    expect(ov.body.data.find(o => o.vehicleId === v1.id).limits).toMatchObject({ noFuelSensor: true })

    // Switching it off keeps the expected value and writes another history row.
    const off = await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], noFuelSensor: false })
    expect(off.body.data[0].limits).toMatchObject({ noFuelSensor: false, expectedLPer100Km: 17 })
    expect(off.body.data[0].limits.expected).not.toHaveProperty('noSensor')
    expect(await prisma.vehicleFuelSettingChange.count({ where: { vehicleId: v1.id } })).toBe(2)
    // The same again: no new row.
    await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], noFuelSensor: false })
    expect(await prisma.vehicleFuelSettingChange.count({ where: { vehicleId: v1.id } })).toBe(2)
  })

  it('is refused without an expected value (nothing saved, for any of the vehicles), and the expected value cannot be cleared under it', async () => {
    const { v1, v2 } = fx.vehicles
    const bad = await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], noFuelSensor: true })
    expect(bad.status).toBe(400)
    expect(bad.body.error.message).toBe('Enter the expected L/100 km first: fuel is estimated from it.')
    expect(bad.body.error.details).toEqual({ noFuelSensor: 'Enter the expected L/100 km first: fuel is estimated from it.' })
    expect(await prisma.vehicleFuelSetting.count()).toBe(0)

    // Two vehicles, one without an expected value: neither is saved.
    await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], expectedLPer100Km: 17 })
    const two = await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id, v2.id], noFuelSensor: true })
    expect(two.status).toBe(400)
    expect((await prisma.vehicleFuelSetting.findUnique({ where: { vehicleId: v1.id } })).noFuelSensor).toBe(false)

    // Clearing the expected value while the flag is on is refused too; blank in the same request as the flag also.
    await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], noFuelSensor: true })
    expect((await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], expectedLPer100Km: null })).status).toBe(400)
    expect((await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], expectedLPer100Km: null, noFuelSensor: true })).status).toBe(400)
    expect((await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], expectedLPer100Km: null, noFuelSensor: false })).status).toBe(200)
    const notBool = await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], noFuelSensor: 'yes' })
    expect(notBool.status).toBe(400)
  })

  it('the Fuel report lists a flagged vehicle with no calibration and no reading only for Fuel Consumption (estimated=1), with its expected value marked', async () => {
    const { v1 } = fx.vehicles
    await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], expectedLPer100Km: 17, noFuelSensor: true })
    const q = `from=${new Date(NOW - 3600_000).toISOString()}&to=${new Date(NOW).toISOString()}`
    const plain = await request(app).get(`/api/fuel/report?${q}`).set(auth(fx.tokens.bgUserA1a))
    expect(plain.body.data.vehicles.find(x => x.vehicleId === v1.id)).toBeUndefined()
    const res = await request(app).get(`/api/fuel/report?${q}&estimated=1`).set(auth(fx.tokens.bgUserA1a))
    const v = res.body.data.vehicles.find(x => x.vehicleId === v1.id)
    expect(v).toMatchObject({ calibrated: false, events: [], limits: { expected: { lPer100: 17, noSensor: true } } })
  })
})

describe('the Fuel report uses each vehicle’s own threshold', () => {
  // Both vehicles lose 8 L while parked; the default is 15 L whatever the tank (2026-12-02).
  const levels = [500, 500, 500, 492, 492, 492, 492]
  const q = `from=${new Date(NOW - 3600_000).toISOString()}&to=${new Date(NOW).toISOString()}`

  it('own 6 L sees the drain, the default (15 L) does not, "for all vehicles" overrides both', async () => {
    const { v1, v2 } = fx.vehicles
    await calibrate(v1.id, 1000)
    await calibrate(v2.id, 1000)
    await readings(v1.id, levels)
    await readings(v2.id, levels)
    await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], fillThresholdL: 6 })

    const res = await request(app).get(`/api/fuel/report?${q}&vehicleIds=${v1.id},${v2.id}`).set(auth(fx.tokens.bgUserA1a))
    expect(res.body.data.threshold).toBeNull()
    const byId = new Map(res.body.data.vehicles.map(v => [v.vehicleId, v]))
    expect(byId.get(v1.id).thresholds).toMatchObject({ fillL: 6, drainL: 6, source: 'own' })
    expect(byId.get(v1.id).events.map(e => [e.kind, e.litres])).toEqual([['drain', 8]])
    expect(byId.get(v2.id).thresholds).toMatchObject({ fillL: 15, drainL: 15, source: 'auto' })
    expect(byId.get(v2.id).events).toEqual([])

    const all = await request(app).get(`/api/fuel/report?${q}&vehicleIds=${v1.id},${v2.id}&threshold=7`).set(auth(fx.tokens.bgUserA1a))
    expect(all.body.data.threshold).toBe(7)
    for (const v of all.body.data.vehicles) {
      expect(v.thresholds.source).toBe('report')
      expect(v.events).toHaveLength(1)
    }

    // The series (vehicle panel, replay) and the trip figures use the own value too.
    const series = await request(app).get(`/api/fuel/series?vehicleId=${v1.id}&${q}`).set(auth(fx.tokens.bgUserA1a))
    expect(series.body.data.events).toHaveLength(1)
    const w = `${Math.floor((NOW - 30 * MIN) / 1000)}-${Math.floor(NOW / 1000)}`
    const trips = await request(app).get(`/api/fuel/trips?vehicleId=${v1.id}&windows=${w}`).set(auth(fx.tokens.bgUserA1a))
    expect(trips.body.data.windows[0]).toMatchObject({ drains: 1, drainL: 8 })
  })

  it('a drain threshold different from the fill one', async () => {
    const { v1 } = fx.vehicles
    await calibrate(v1.id, 1000)
    // +9 L fill, then -8 L drain (each held for 4+ readings, so no dropout): fill threshold 12 (not a fill), drain 7 (a drain).
    await readings(v1.id, [400, 400, 400, 409, 409, 409, 409, 401, 401, 401, 401])
    await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], fillThresholdL: 12, drainThresholdL: 7 })
    const res = await request(app).get(`/api/fuel/report?${q}&vehicleIds=${v1.id}`).set(auth(fx.tokens.bgUserA1a))
    const v = res.body.data.vehicles[0]
    expect(v.thresholds).toMatchObject({ fillL: 12, drainL: 7 })
    expect(v.events.map(e => e.kind)).toEqual(['drain'])
  })
})

describe('the alerts use each vehicle’s own threshold', () => {
  it('a rule without litres: own value, else the default; a rule with litres still yields to the own value', async () => {
    const { v1, v2 } = fx.vehicles
    await calibrate(v1.id, 1000)
    await calibrate(v2.id, 1000)
    // 8 L gone while parked, then settled readings.
    const levels = [500, 500, 500, 492, 492, 492, 492]
    await readings(v1.id, levels)
    await readings(v2.id, levels)
    await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], drainThresholdL: 6 })
    await rule('fuel_theft', { litres: null, allowanceLph: 0 })
    const ev = await runFuelAlertPass(NOW + MIN)
    // v1: own drain 6 L -> raised. v2: the default 15 L -> nothing.
    expect(ev.map(e => [e.vehicleId, e.value])).toEqual([[v1.id, 8]])

    // A rule saved with 15 L (as before 2026-11-30): v1 keeps its own 6 L, v2 uses the rule's 15 L.
    await prisma.alert.deleteMany({})
    await prisma.alertEvent.deleteMany({})
    await rule('fuel_theft', { litres: 15, allowanceLph: 0 })
    const ev2 = await runFuelAlertPass(NOW + MIN)
    expect(ev2.map(e => e.vehicleId)).toEqual([v1.id])
  })

  it('the fill rule reads the fill threshold, not the drain one', async () => {
    const { v1 } = fx.vehicles
    await calibrate(v1.id, 100) // default 15 L
    await readings(v1.id, [40, 40, 40, 47, 47, 47, 47])
    await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], fillThresholdL: 10, drainThresholdL: 3 })
    await rule('fuel_fill', { litres: null })
    expect(await runFuelAlertPass(NOW + MIN)).toEqual([])
    await put(fx.tokens.bgUserA1a, { vehicleIds: [v1.id], fillThresholdL: 6 })
    const ev = await runFuelAlertPass(NOW + 2 * MIN)
    expect(ev.map(e => [e.type, e.value])).toEqual([['fuel_fill', 7]])
  })

  it('a rule may be saved without litres', async () => {
    const ok = await request(app).post('/api/alerts').set(auth(fx.tokens.bgUserA1a)).send({ bgId: fx.bgA1a.id, name: 'Theft', type: 'fuel_theft', params: { litres: null }, allVehicles: true })
    expect(ok.status).toBe(201)
    expect(ok.body.data.params).toEqual({ litres: null, allowanceLph: 0 })
    const fill = await request(app).post('/api/alerts').set(auth(fx.tokens.bgUserA1a)).send({ bgId: fx.bgA1a.id, name: 'Fill', type: 'fuel_fill', params: {}, allVehicles: true })
    expect(fill.body.data.params).toEqual({ litres: null })
    const bad = await request(app).post('/api/alerts').set(auth(fx.tokens.bgUserA1a)).send({ bgId: fx.bgA1a.id, name: 'Fill', type: 'fuel_fill', params: { litres: 0.2 }, allVehicles: true })
    expect(bad.status).toBe(400)
  })
})
