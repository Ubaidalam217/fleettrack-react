/**
 * GET /api/fuel/dashboard (lib/fuelDashboard.js, 2026-12-03): the Dashboard's Fuel & Energy card.
 * Scoped like every fuel read; its litres / km / L/100 km are the Fuel Economy report's (the
 * page's own pipeline is rebuilt here: trips from the messages, GET /api/fuel/trips, tripFuelRow,
 * economyByDay) and its fills / drains the Fuel report's events. Every trip and level is invented.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import prisma from '../src/prisma.js'
import { __resetFuelDashboardCache, periodOf } from '../src/lib/fuelDashboard.js'
import { positionToMessage, liveIdOf } from '../src/lib/uffizioLive.js'
import { deriveTrips, visibleTrips } from '../../src/utils/usageReports.js'
import { tripFuelRow } from '../../src/utils/tripFuel.js'
import { economyByDay } from '../../src/utils/fuelEconomy.js'
import { auth, resetDb, seedFixture } from './factories.js'

const app = createApp()
let fx

const MIN = 60_000
const PORT = 'BLE Fuel Level 1'
// 0 L at 500 mV … 1000 L at 10500 mV (10 mV a litre).
const TABLE = [{ litres: 0, mv: 500 }, { litres: 1000, mv: 10500 }]

async function fuelVehicle(key) {
  const v = fx.vehicles[key]
  await prisma.vehicle.update({ where: { id: v.id }, data: { dataSource: 'UFFIZIO', flespiDeviceId: null } })
  await prisma.fuelCalibration.create({ data: { vehicleId: v.id, method: 'PORT', port: PORT, tankCapacityL: 1000, points: TABLE } })
  return v
}

/**
 * A day of an Uffizio vehicle ending `NOW` - 20 min: a 45 km trip using 25 L, a 100 L fill while
 * parked, a 45 km trip using 14 L. Samples 2 min apart; odometer and position agree.
 */
async function drivingDay(v, now, { first = 25, second = 14, fill = 100 } = {}) {
  const pos = []
  const rd = []
  let t = now - 320 * MIN
  let odo = 1000
  let level = 400
  const sample = (ign, speed, km = 0) => {
    odo += km
    const ts = new Date(t)
    pos.push({ vehicleId: v.id, ts, lat: 24 + (odo - 1000) / 111, lng: 54.4, speed, ign, odometerKm: odo })
    rd.push({ vehicleId: v.id, port: PORT, ts, raw: 500 + level * 10, ign, speed })
    t += 2 * MIN
  }
  const trip = litres => {
    for (let i = 0; i < 19; i++) { if (i) level -= litres / 18; sample(true, 60, i ? 2.5 : 0) }
    sample(false, 0)
  }
  const park = n => { for (let i = 0; i < n; i++) sample(false, 0) }
  park(3)
  trip(first)
  park(6)
  level += fill
  park(6)
  trip(second)
  park(3)
  await prisma.uffizioPosition.createMany({ data: pos })
  await prisma.fuelReading.createMany({ data: rd })
}

/** The Fuel Economy page's figures for one vehicle over [fromMs, toMs], built the page's way. */
async function economyOfReport(v, token, fromMs, toMs) {
  const rows = await prisma.uffizioPosition.findMany({ where: { vehicleId: v.id, ts: { gte: new Date(fromMs), lte: new Date(toMs) } }, orderBy: { ts: 'asc' } })
  const messages = rows.map(p => positionToMessage(p, liveIdOf(v.id)))
  const { trips } = visibleTrips(deriveTrips(messages), true)
  const windows = trips.map(t => `${t.startTs}-${t.endTs}`).join(',')
  const r = await request(app).get('/api/fuel/trips').query({ vehicleId: v.id, windows }).set(auth(token))
  expect(r.status).toBe(200)
  return economyByDay(trips.map((t, i) => ({ ...t, fuel: tripFuelRow(t, r.body.data.windows[i], messages) })), null)
}

beforeEach(async () => {
  await resetDb()
  __resetFuelDashboardCache()
  fx = await seedFixture()
})

describe('GET /api/fuel/dashboard', () => {
  it('equals the Fuel Economy report (litres, km, L/100 km) and the Fuel report (fills, drains)', async () => {
    const now = Date.now()
    const v = await fuelVehicle('v1')
    await drivingDay(v, now)
    const res = await request(app).get('/api/fuel/dashboard').set(auth(fx.tokens.bgUserA1a))
    expect(res.status).toBe(200)
    const d = res.body.data
    expect(d.days).toHaveLength(7)
    expect(d.vehicles).toBe(1)
    expect(d.fuelVehicles).toBe(1)
    const p = periodOf(7, now)
    expect(d.from).toBe(p.fromDay)
    expect(d.to).toBe(p.toDay)

    // The report, run the page's way over the same period.
    const eco = await economyOfReport(v, fx.tokens.bgUserA1a, p.fromMs, now)
    expect(d.totals.usedL).toBe(eco.total.litres)
    expect(d.totals.km).toBe(eco.total.km)
    expect(d.totals.lPer100km).toBe(eco.total.lPer100)
    for (const day of eco.days) {
      const mine = d.days.find(x => x.date === day.day)
      expect(mine.usedL).toBe(day.litres ?? 0)
      expect(mine.km).toBe(day.km)
    }
    // Invented numbers: 25 L + 14 L over 2 x 45 km.
    expect(d.totals.usedL).toBe(39)
    expect(d.totals.km).toBe(90)
    expect(d.totals.lPer100km).toBe(43.3)

    const fr = await request(app).get('/api/fuel/report').query({ from: new Date(p.fromMs).toISOString(), to: new Date(now + MIN).toISOString(), vehicleIds: v.id }).set(auth(fx.tokens.bgUserA1a))
    expect(fr.status).toBe(200)
    const events = fr.body.data.vehicles[0].events
    const sum = kind => Math.round(events.filter(e => e.kind === kind).reduce((s, e) => s + e.litres, 0) * 10) / 10
    expect(d.totals.fillL).toBe(sum('fill'))
    expect(d.totals.drainL).toBe(sum('drain'))
    expect(d.totals.fillL).toBe(100)
    expect(d.totals.drainL).toBe(0)
    expect(d.totals.fills).toBe(events.filter(e => e.kind === 'fill').length)
    expect(d.totals.fills).toBe(1)
    expect(d.totals.drains).toBe(0)
    expect(d.days.reduce((s, x) => s + x.fills, 0)).toBe(1)
    expect(d.days.reduce((s, x) => s + x.fillL, 0)).toBe(100)

    expect(d.top).toEqual([{ vehicleId: v.id, label: expect.any(String), usedL: 39, lPer100km: 43.3 }])
    expect(d.top[0].label).not.toBe('')
    expect(typeof d.updatedAt).toBe('string')
  })

  it('a user sees only his own vehicles', async () => {
    const now = Date.now()
    const a = await fuelVehicle('v3') // A1a, not assigned to the sub-user
    const b = await fuelVehicle('v8') // B1a
    const mine = await fuelVehicle('v1') // A1a, assigned to the sub-user
    await drivingDay(a, now, { first: 30 })
    await drivingDay(b, now, { first: 40 })
    await drivingDay(mine, now, { first: 20 })

    const sub = (await request(app).get('/api/fuel/dashboard').set(auth(fx.tokens.subUserA1a))).body.data
    expect(sub.fuelVehicles).toBe(1)
    expect(sub.top.map(t => t.vehicleId)).toEqual([mine.id])
    expect(sub.totals.usedL).toBe(34)

    const other = (await request(app).get('/api/fuel/dashboard').set(auth(fx.tokens.bgUserB1a))).body.data
    expect(other.top.map(t => t.vehicleId)).toEqual([b.id])
    expect(other.totals.usedL).toBe(54)

    const all = (await request(app).get('/api/fuel/dashboard').set(auth(fx.tokens.superAdmin))).body.data
    expect(all.fuelVehicles).toBe(3)
    expect(all.top.map(t => t.vehicleId)).toEqual([b.id, a.id, mine.id]) // by litres: 54, 44, 34
    expect(all.totals.usedL).toBe(132)
    expect(all.totals.fillL).toBe(300)
  })

  it('an archived vehicle is left out', async () => {
    const v = await fuelVehicle('v1')
    await drivingDay(v, Date.now())
    await prisma.vehicle.update({ where: { id: v.id }, data: { deletedAt: new Date() } })
    const d = (await request(app).get('/api/fuel/dashboard').set(auth(fx.tokens.bgUserA1a))).body.data
    expect(d.fuelVehicles).toBe(0)
    expect(d.top).toEqual([])
  })

  it('empty when there is no fuel vehicle; a calibrated vehicle without readings is counted apart', async () => {
    const r = await request(app).get('/api/fuel/dashboard').set(auth(fx.tokens.bgUserA1a))
    expect(r.status).toBe(200)
    expect(r.body.data).toMatchObject({ vehicles: 0, fuelVehicles: 0, top: [], totals: { usedL: 0, fillL: 0, drainL: 0, km: 0, lPer100km: null } })
    expect(r.body.data.days.every(x => x.usedL === 0 && x.km === 0)).toBe(true)

    __resetFuelDashboardCache()
    await fuelVehicle('v2')
    const d = (await request(app).get('/api/fuel/dashboard').set(auth(fx.tokens.bgUserA1a))).body.data
    expect(d.fuelVehicles).toBe(1)
    expect(d.vehicles).toBe(0)
  })

  it('days: 1 to 31, default 7', async () => {
    expect((await request(app).get('/api/fuel/dashboard?days=3').set(auth(fx.tokens.bgUserA1a))).body.data.days).toHaveLength(3)
    expect((await request(app).get('/api/fuel/dashboard?days=40').set(auth(fx.tokens.bgUserA1a))).status).toBe(400)
    expect((await request(app).get('/api/fuel/dashboard?days=0').set(auth(fx.tokens.bgUserA1a))).status).toBe(400)
    expect((await request(app).get('/api/fuel/dashboard')).status).toBe(401)
  })

  it('the answer is kept for 2 minutes per set of vehicles', async () => {
    const v = await fuelVehicle('v1')
    const first = (await request(app).get('/api/fuel/dashboard').set(auth(fx.tokens.bgUserA1a))).body.data
    expect(first.totals.usedL).toBe(0)
    await drivingDay(v, Date.now())
    const again = (await request(app).get('/api/fuel/dashboard').set(auth(fx.tokens.bgUserA1a))).body.data
    expect(again).toEqual(first)
    __resetFuelDashboardCache()
    const fresh = (await request(app).get('/api/fuel/dashboard').set(auth(fx.tokens.bgUserA1a))).body.data
    expect(fresh.totals.usedL).toBe(39)
  })
})
