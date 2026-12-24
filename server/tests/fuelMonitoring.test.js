/**
 * GET /api/fuel/monitoring (lib/fuelMonitoring.js, 2026-12-07): is fuel monitoring healthy? The
 * state rules with an injected clock, then the endpoint over invented vehicles and readings.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import prisma from '../src/prisma.js'
import {
  classifyFuelVehicle, needsActivity, movedOrIgnition, summarize, rulesState, REPORTING_MS, DELAYED_MS, SILENT_MS,
} from '../src/lib/fuelMonitoring.js'
import { __setLastFuelAlertPass } from '../src/lib/fuelAlerts.js'
import { ensureFuelDefaultRules } from '../src/lib/fuelAlertDefaults.js'
import { auth, resetDb, seedFixture } from './factories.js'

const app = createApp()
const MIN = 60_000
const H = 3600_000
const NOW = Date.UTC(2026, 11, 7, 10, 0, 0)

describe('the state of a fuel vehicle (injected clock)', () => {
  const at = (ageMs, extra = {}) => classifyFuelVehicle({ calibrated: true, lastTs: NOW - ageMs, faulty: false, active: null, ...extra }, NOW)

  it('reporting within 60 min; late or parked up to 24 h; delayed only when it moved; silent after 24 h', () => {
    expect(at(5 * MIN)).toEqual({ state: 'ok', detail: 'reporting' })
    expect(at(REPORTING_MS)).toEqual({ state: 'ok', detail: 'reporting' })
    expect(at(REPORTING_MS + MIN, { active: true })).toEqual({ state: 'ok', detail: 'late' })
    expect(at(DELAYED_MS + MIN, { active: true })).toEqual({ state: 'delayed', detail: 'delayed' })
    expect(at(DELAYED_MS + MIN, { active: false })).toEqual({ state: 'ok', detail: 'parked' })
    expect(at(10 * H)).toEqual({ state: 'ok', detail: 'parked' }) // unknown activity: not called delayed
    expect(at(SILENT_MS)).toEqual({ state: 'ok', detail: 'parked' })
    expect(at(SILENT_MS + MIN, { active: true })).toEqual({ state: 'silent', detail: 'silent' })
    expect(classifyFuelVehicle({ calibrated: true, lastTs: null, faulty: false }, NOW)).toEqual({ state: 'silent', detail: 'never' })
  })

  it('faulty and no calibration come first', () => {
    expect(at(5 * MIN, { faulty: true })).toEqual({ state: 'faulty', detail: 'faulty' })
    expect(at(30 * H, { faulty: true }).state).toBe('faulty')
    expect(classifyFuelVehicle({ calibrated: false, lastTs: NOW, faulty: true }, NOW).state).toBe('no_calibration')
  })

  it('the last hour is looked at only when it can change the answer', () => {
    const n = (ageMs, extra = {}) => needsActivity({ calibrated: true, lastTs: NOW - ageMs, faulty: false, ...extra }, NOW)
    expect(n(10 * MIN)).toBe(false)
    expect(n(3 * H)).toBe(true)
    expect(n(30 * H)).toBe(false)
    expect(n(3 * H, { faulty: true })).toBe(false)
    expect(n(3 * H, { calibrated: false })).toBe(false)
    expect(movedOrIgnition([{ 'engine.ignition.status': false, 'position.speed': 0 }])).toBe(false)
    expect(movedOrIgnition([{ 'engine.ignition.status': null, 'position.speed': 40 }])).toBe(true)
    expect(movedOrIgnition([{ 'engine.ignition.status': true, 'position.speed': 0 }])).toBe(true)
    expect(movedOrIgnition([])).toBe(false)
  })

  it('summary and rules', () => {
    expect(summarize([{ state: 'ok' }, { state: 'ok' }, { state: 'faulty' }, { state: 'no_calibration' }, { state: 'silent' }, { state: 'delayed' }]))
      .toEqual({ total: 6, ok: 2, delayed: 1, silent: 1, faulty: 1, noCalibration: 1 })
    const rules = rulesState([
      { type: 'fuel_theft', status: 'Inactive', params: { litres: 30 } },
      { type: 'fuel_theft', status: 'Active', params: { litres: null, allowanceLph: 0 } },
      { type: 'low_fuel', status: 'Inactive', params: { litres: null, percent: 15 } },
    ])
    expect(rules).toEqual([
      { type: 'fuel_fault', on: false, active: 0, total: 0, litres: null, percent: null },
      { type: 'fuel_theft', on: true, active: 1, total: 2, litres: null, percent: null },
      { type: 'fuel_fill', on: false, active: 0, total: 0, litres: null, percent: null },
      { type: 'low_fuel', on: false, active: 0, total: 1, litres: null, percent: 15 },
    ])
  })
})

describe('GET /api/fuel/monitoring', () => {
  const PORT = 'BLE Fuel Level 1'
  const mvOf = litres => 500 + litres * 20
  let fx

  async function fuelVehicle(key, { calibrated = true } = {}) {
    const v = fx.vehicles[key]
    await prisma.vehicle.update({ where: { id: v.id }, data: { dataSource: 'UFFIZIO', flespiDeviceId: null } })
    if (calibrated) await prisma.fuelCalibration.create({ data: { vehicleId: v.id, method: 'PORT', port: PORT, tankCapacityL: 100, points: [{ litres: 0, mv: 500 }, { litres: 100, mv: 2500 }] } })
    return v
  }
  /** Raw readings every 2 min, the last `endMinAgo` before now. */
  async function raws(vehicleId, values, endMinAgo, now) {
    const n = values.length
    await prisma.fuelReading.createMany({ data: values.map((raw, i) => ({ vehicleId, port: PORT, raw, ts: new Date(now - (endMinAgo + (n - 1 - i) * 2) * MIN), ign: false, speed: 0 })) })
  }
  const position = (vehicleId, ts, ign, speed) => prisma.uffizioPosition.create({ data: { vehicleId, ts: new Date(ts), lat: 24.3, lng: 54.4, speed, ign, odometerKm: 1000 } })

  beforeEach(async () => {
    await resetDb()
    fx = await seedFixture()
    __setLastFuelAlertPass(null)
  })

  it('classifies each visible fuel vehicle, with its last level, the counts and the rules', async () => {
    const now = Date.now()
    const ok = await fuelVehicle('v1')
    await raws(ok.id, [mvOf(52), mvOf(51), mvOf(50)], 10, now)
    const delayed = await fuelVehicle('v2')
    await raws(delayed.id, [mvOf(40), mvOf(40)], 180, now)
    await position(delayed.id, now - 20 * MIN, true, 50)
    const parked = await fuelVehicle('v3')
    await raws(parked.id, [mvOf(70), mvOf(70)], 300, now)
    await position(parked.id, now - 20 * MIN, false, 0)
    const faulty = await fuelVehicle('v4')
    await raws(faulty.id, [mvOf(33), mvOf(33), 30135, 30135, 30135], 0, now)
    const silent = await fuelVehicle('v6') // another BG
    await raws(silent.id, [mvOf(10), mvOf(10)], 30 * 60, now)
    const bare = await fuelVehicle('v5', { calibrated: false }) // another BG, readings, no calibration
    await raws(bare.id, [1200, 1210], 60, now)
    await ensureFuelDefaultRules()
    __setLastFuelAlertPass({ at: now - 3 * MIN, rules: 4 })

    const res = await request(app).get('/api/fuel/monitoring').set(auth(fx.tokens.bgUserA1a))
    expect(res.status).toBe(200)
    const d = res.body.data
    expect(d.summary).toEqual({ total: 4, ok: 2, delayed: 1, silent: 0, faulty: 1, noCalibration: 0 })
    const by = Object.fromEntries(d.vehicles.map(v => [v.vehicleId, v]))
    expect(by[ok.id]).toMatchObject({ state: 'ok', detail: 'reporting', level: { litres: 50 } })
    expect(by[ok.id].ageMin).toBeLessThanOrEqual(11)
    expect(by[delayed.id]).toMatchObject({ state: 'delayed', level: { litres: 40 } })
    expect(by[delayed.id].ageMin).toBeGreaterThanOrEqual(179)
    expect(by[parked.id]).toMatchObject({ state: 'ok', detail: 'parked', level: { litres: 70 } })
    expect(by[faulty.id]).toMatchObject({ state: 'faulty', level: { litres: 33 } })
    expect(typeof by[faulty.id].fault.since).toBe('string')
    // Most urgent first.
    expect(d.vehicles[0].vehicleId).toBe(faulty.id)
    expect(d.vehicles[1].vehicleId).toBe(delayed.id)
    expect(d.vehicles.every(v => typeof v.label === 'string' && v.label)).toBe(true)

    expect(d.rules.map(r => [r.type, r.on, r.litres, r.percent])).toEqual([
      ['fuel_fault', true, null, null], ['fuel_theft', true, null, null], ['fuel_fill', true, null, null], ['low_fuel', false, null, 15],
    ])
    expect(d.lastAlertCheckAt).toBe(new Date(now - 3 * MIN).toISOString())
    // Nothing in the answer says where the data comes from.
    expect(JSON.stringify(d)).not.toMatch(/flespi|uffizio/i)
  })

  it('scoped: the group admin sees the other BG too (silent, no calibration); the sub-user his two', async () => {
    const now = Date.now()
    const a = await fuelVehicle('v1')
    await raws(a.id, [mvOf(50), mvOf(50)], 5, now)
    const silent = await fuelVehicle('v6')
    await raws(silent.id, [mvOf(10), mvOf(10)], 30 * 60, now)
    const bare = await fuelVehicle('v5', { calibrated: false })
    await raws(bare.id, [1200, 1210], 60, now)
    const never = await fuelVehicle('v3') // calibrated, never a reading
    const g = (await request(app).get('/api/fuel/monitoring').set(auth(fx.tokens.groupAdminA1))).body.data
    expect(g.summary).toEqual({ total: 4, ok: 1, delayed: 0, silent: 2, faulty: 0, noCalibration: 1 })
    const by = Object.fromEntries(g.vehicles.map(v => [v.vehicleId, v]))
    expect(by[silent.id]).toMatchObject({ state: 'silent', detail: 'silent' })
    expect(by[never.id]).toMatchObject({ state: 'silent', detail: 'never', lastReadingAt: null, level: null })
    expect(by[bare.id]).toMatchObject({ state: 'no_calibration', level: null, raw: 1210 })
    const sub = (await request(app).get('/api/fuel/monitoring').set(auth(fx.tokens.subUserA1a))).body.data
    expect(sub.vehicles.map(v => v.vehicleId)).toEqual([a.id])
    expect(sub.lastAlertCheckAt).toBeNull()
    expect((await request(app).get('/api/fuel/monitoring')).status).toBe(401)
  })

  it('no fuel vehicle: empty, all rules off', async () => {
    const d = (await request(app).get('/api/fuel/monitoring').set(auth(fx.tokens.bgUserA1a))).body.data
    expect(d.summary).toEqual({ total: 0, ok: 0, delayed: 0, silent: 0, faulty: 0, noCalibration: 0 })
    expect(d.vehicles).toEqual([])
    expect(d.rules.every(r => !r.on)).toBe(true)
  })
})
