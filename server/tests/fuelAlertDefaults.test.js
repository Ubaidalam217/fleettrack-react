/**
 * The default fuel alerts (lib/fuelAlertDefaults.js, 2026-12-07): every BG with a calibration gets
 * one drain / theft, one fill and one (inactive) low-fuel rule, once; thresholds as the rules say;
 * no flood on the first pass; one alert per episode, even after the rule is edited. Every
 * reading here is invented.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import prisma from '../src/prisma.js'
import { runFuelAlertPass, lastFuelAlertPass } from '../src/lib/fuelAlerts.js'
import { ensureFuelAlertRules, ensureFuelDefaultRules, ALERT_DEFAULTS_KEY } from '../src/lib/fuelAlertDefaults.js'
import { auth, resetDb, seedFixture } from './factories.js'

const app = createApp()
let fx

const PORT = 'BLE Fuel Level 1'
// 0 L at 500 mV … 100 L at 2500 mV.
const mvOf = litres => 500 + litres * 20
const NOW = Date.UTC(2026, 10, 20, 12, 0, 0)
const MIN = 60_000

async function calibrate(vehicleId, tankCapacityL = 100) {
  await prisma.fuelCalibration.create({
    data: { vehicleId, method: 'PORT', port: PORT, tankCapacityL, points: [{ litres: 0, mv: 500 }, { litres: 100, mv: 2500 }] },
  })
}
/** Parked readings every 2 min, the last `endMinAgo` before NOW. */
async function readings(vehicleId, levels, { endMinAgo = 0 } = {}) {
  const n = levels.length
  await prisma.fuelReading.createMany({
    data: levels.map((l, i) => ({ vehicleId, port: PORT, raw: mvOf(l), ts: new Date(NOW - (endMinAgo + (n - 1 - i) * 2) * MIN), ign: false, speed: 0, lat: 24.3, lng: 54.4 })),
  })
}
// The fuel rules only (the fixture has a temperature rule of its own).
const rulesOf = bgId => prisma.alert.findMany({ where: { bgId, type: { in: ['fuel_fault', 'fuel_theft', 'fuel_fill', 'low_fuel'] } }, orderBy: { type: 'asc' } })
const events = type => prisma.alertEvent.findMany({ where: { type }, orderBy: { occurredAt: 'asc' } })
const ruleOf = (bgId, type) => prisma.alert.findFirst({ where: { bgId, type } })
/** The rule as the Settings › Fuel panel saves it (PUT /api/alerts/:id, the whole rule). */
const save = (token, r, patch) => request(app).put(`/api/alerts/${r.id}`).set(auth(token)).send({
  name: r.name, type: r.type, severity: r.severity, params: r.params, allVehicles: r.allVehicles, vehicleIds: [],
  notify: r.notify, emails: r.emails, status: r.status, ...patch,
})

beforeEach(async () => {
  await resetDb()
  fx = await seedFixture()
})

describe('default fuel alert rules', () => {
  it('each BG with a calibration gets drain / theft, fill and an inactive low fuel, once', async () => {
    const { v1, v2, v5 } = fx.vehicles
    await calibrate(v1.id)
    await calibrate(v2.id) // same BG as v1
    await calibrate(v5.id) // another BG
    const made = await ensureFuelAlertRules()
    expect(made).toHaveLength(6)
    const mine = await rulesOf(v1.bgId)
    expect(mine.map(r => [r.type, r.name, r.severity, r.status, r.allVehicles])).toEqual([
      ['fuel_fill', 'Fuel fill', 'Medium', 'Active', true],
      ['fuel_theft', 'Fuel drain / theft', 'High', 'Active', true],
      ['low_fuel', 'Low fuel', 'Medium', 'Inactive', true],
    ])
    expect(mine.find(r => r.type === 'fuel_theft').params).toEqual({ litres: null, allowanceLph: 0 })
    expect(mine.find(r => r.type === 'fuel_fill').params).toEqual({ litres: null })
    expect(mine.find(r => r.type === 'low_fuel').params).toEqual({ litres: null, percent: 15 })
    expect(mine.every(r => r.notify.inApp === true && r.notify.email === false)).toBe(true)

    // Again, and two at once: nothing new.
    await Promise.all([ensureFuelAlertRules(), ensureFuelAlertRules(), ensureFuelDefaultRules()])
    expect((await prisma.alert.findMany({ where: { type: { in: ['fuel_theft', 'fuel_fill', 'low_fuel'] } } }))).toHaveLength(6)

    // Deleted, or edited: never made again.
    await prisma.alert.delete({ where: { id: mine.find(r => r.type === 'fuel_fill').id } })
    await prisma.alert.update({ where: { id: mine.find(r => r.type === 'fuel_theft').id }, data: { name: 'Drain', params: { litres: 30, allowanceLph: 0 } } })
    expect(await ensureFuelDefaultRules()).toEqual([])
    expect((await rulesOf(v1.bgId)).map(r => r.type)).toEqual(['fuel_fault', 'fuel_theft', 'low_fuel'])
    const setting = await prisma.appSetting.findUnique({ where: { key: ALERT_DEFAULTS_KEY } })
    expect(Object.keys(setting.value.bgs).sort()).toEqual([v1.bgId, v5.bgId].sort())
  })

  it('a BG that already has a rule of a type gets none of that type, the others still', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id)
    await prisma.alert.create({ data: { name: 'Own drain', type: 'fuel_theft', bgId: v.bgId, params: { litres: 20 } } })
    const made = await ensureFuelAlertRules()
    expect(made.map(r => r.type).sort()).toEqual(['fuel_fill', 'low_fuel'])
    expect((await rulesOf(v.bgId)).filter(r => r.type === 'fuel_theft').map(r => r.name)).toEqual(['Own drain'])
  })

  it('a BG without a calibration gets none; saving a calibration adds all four', async () => {
    expect(await ensureFuelDefaultRules()).toEqual([])
    const v = fx.vehicles.v1
    const res = await request(app).post('/api/fuel/calibrations').set(auth(fx.tokens.bgUserA1a))
      .send({ vehicleIds: [v.id], method: 'PORT', port: PORT, tankCapacityL: 100, points: [{ litres: 0, mv: 500 }, { litres: 100, mv: 2500 }] })
    expect(res.status).toBe(201)
    expect((await rulesOf(v.bgId)).map(r => r.type)).toEqual(['fuel_fault', 'fuel_fill', 'fuel_theft', 'low_fuel'])
  })
})

describe('the default rules at work', () => {
  it('drain: the default 15 L, or the vehicle’s own limit; the rule’s threshold when set', async () => {
    const { v1, v2 } = fx.vehicles
    await calibrate(v1.id)
    await calibrate(v2.id)
    await prisma.vehicleFuelSetting.create({ data: { vehicleId: v2.id, drainThresholdL: 8 } })
    // v1: a 10 L drop (under 15 L, nothing) ; v2: the same 10 L drop (over its own 8 L).
    await readings(v1.id, [80, 80, 80, 80, 70, 70, 70, 70, 70])
    await readings(v2.id, [80, 80, 80, 80, 70, 70, 70, 70, 70])
    await ensureFuelAlertRules()
    const first = await runFuelAlertPass(NOW)
    expect(first.map(e => [e.type, e.vehicleId, e.value, e.severity])).toEqual([['fuel_theft', v2.id, 10, 'High']])
    expect(lastFuelAlertPass()).toMatchObject({ at: NOW })

    // A 20 L drain on v1 is raised by the default rule; with the rule set to 25 L it is not.
    await prisma.fuelReading.deleteMany({})
    await prisma.alertState.deleteMany({})
    await prisma.alertEvent.deleteMany({})
    await readings(v1.id, [80, 80, 80, 80, 60, 60, 60, 60, 60])
    const theft = await ruleOf(v1.bgId, 'fuel_theft')
    expect((await save(fx.tokens.bgUserA1a, theft, { params: { litres: 25, allowanceLph: 0 } })).status).toBe(200)
    expect(await runFuelAlertPass(NOW)).toEqual([])
    expect((await save(fx.tokens.bgUserA1a, theft, { params: { litres: null, allowanceLph: 0 } })).status).toBe(200)
    const again = await runFuelAlertPass(NOW)
    expect(again.map(e => [e.type, e.value])).toEqual([['fuel_theft', 20]])
  })

  it('fill: Medium, one per fill', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id)
    await readings(v.id, [20, 20, 20, 20, 60, 60, 60, 60, 60])
    await ensureFuelAlertRules()
    const first = await runFuelAlertPass(NOW)
    expect(first.map(e => [e.type, e.value, e.severity, e.title])).toEqual([['fuel_fill', 40, 'Medium', 'Fuel fill']])
    expect(await runFuelAlertPass(NOW + MIN)).toEqual([])
  })

  it('low fuel stays off until turned on, then raises once', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id)
    await readings(v.id, [10, 10, 10, 10, 10])
    await ensureFuelAlertRules()
    expect(await runFuelAlertPass(NOW)).toEqual([])
    const low = await ruleOf(v.bgId, 'low_fuel')
    expect((await save(fx.tokens.bgUserA1a, low, { status: 'Active' })).status).toBe(200)
    const on = await runFuelAlertPass(NOW)
    expect(on).toHaveLength(1)
    expect(on[0]).toMatchObject({ type: 'low_fuel', value: 10, severity: 'Medium' })
    expect(on[0].message).toMatch(/Low fuel, 10 L \(under 15% of the 100 L tank\)/)
    expect(await runFuelAlertPass(NOW + MIN)).toEqual([])
  })

  it('no flood: the first pass raises only what is recent, not the past', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id)
    // A 30 L drain 5 h ago, then level; a 20 L drain 30 min ago.
    await readings(v.id, [80, 80, 80, 80, 50, 50, 50, 50], { endMinAgo: 300 })
    await readings(v.id, Array(60).fill(50), { endMinAgo: 32 + 2 })
    await readings(v.id, Array(16).fill(30), { endMinAgo: 0 })
    await ensureFuelDefaultRules()
    const first = await runFuelAlertPass(NOW)
    expect(first.map(e => [e.type, e.value])).toEqual([['fuel_theft', 20]])
    expect(first[0].occurredAt.getTime()).toBeGreaterThan(NOW - 40 * MIN)
    expect(await events('fuel_theft')).toHaveLength(1)
  })

  it('editing a rule (its memory cleared) does not raise the same drain twice', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id)
    await readings(v.id, [80, 80, 80, 80, 60, 60, 60, 60, 60])
    await ensureFuelAlertRules()
    expect(await runFuelAlertPass(NOW)).toHaveLength(1)
    const theft = await ruleOf(v.bgId, 'fuel_theft')
    expect((await save(fx.tokens.bgUserA1a, theft, { severity: 'Critical' })).status).toBe(200)
    expect(await prisma.alertState.count({ where: { alertId: theft.id } })).toBe(0)
    expect(await runFuelAlertPass(NOW + MIN)).toEqual([])
    expect(await events('fuel_theft')).toHaveLength(1)
  })

  it('a viewer cannot change the rules', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id)
    await ensureFuelAlertRules()
    const theft = await ruleOf(v.bgId, 'fuel_theft')
    const res = await save(fx.tokens.subUserA1a, theft, { status: 'Inactive' })
    expect([403, 404]).toContain(res.status)
    expect((await ruleOf(v.bgId, 'fuel_theft')).status).toBe('Active')
  })
})
