/**
 * Fuel alerts (lib/fuelAlerts.js): drain / theft (any fall of the threshold,
 * moving or not — client, 2026-11-25), fill and low fuel, one event per
 * episode, muted vehicles skipped, and the rule form's
 * params. Every series here is invented.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import prisma from '../src/prisma.js'
import { runFuelAlertPass, evaluateLowFuel, lowFuelLimit, fuelSpan } from '../src/lib/fuelAlerts.js'
import { runAlertPass } from '../src/lib/alertEngine.js'
import { ensureFuelFaultRules, DEFAULT_FAULT_RULE_NAME } from '../src/lib/fuelFaultDefaults.js'
import { auth, resetDb, seedFixture } from './factories.js'

const app = createApp()
let fx

const PORT = 'BLE Fuel Level 1'
// 0 L at 500 mV … 100 L at 2500 mV: litres = (mv - 500) / 20.
const mvOf = litres => 500 + litres * 20
const NOW = Date.UTC(2026, 10, 20, 12, 0, 0)
const MIN = 60_000

async function calibrate(vehicleId, tankCapacityL = 100) {
  await prisma.fuelCalibration.create({
    data: { vehicleId, method: 'PORT', port: PORT, tankCapacityL, points: [{ litres: 0, mv: 500 }, { litres: 100, mv: 2500 }] },
  })
}
/** Readings every 2 min ending `endMinAgo` before NOW. */
async function readings(vehicleId, levels, { endMinAgo = 0, parked = true } = {}) {
  const n = levels.length
  await prisma.fuelReading.createMany({
    data: levels.map((l, i) => ({
      vehicleId, port: PORT, raw: mvOf(l), ts: new Date(NOW - (endMinAgo + (n - 1 - i) * 2) * MIN),
      ign: !(typeof parked === 'function' ? parked(i) : parked), speed: (typeof parked === 'function' ? parked(i) : parked) ? 0 : 60, lat: 24.3, lng: 54.4,
    })),
  })
}
const rule = (type, params, extra = {}) => prisma.alert.create({ data: { name: `Rule ${type}`, type, bgId: fx.bgA1a.id, allVehicles: true, params, severity: 'High', ...extra } })
const fuelEvents = type => prisma.alertEvent.findMany({ where: { type }, orderBy: { occurredAt: 'asc' } })

beforeEach(async () => {
  await resetDb()
  fx = await seedFixture()
})

describe('fuel theft', () => {
  it('raises ONE event for a drain while parked, once it has settled, never twice', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id)
    await rule('fuel_theft', { litres: 15 })
    // 80 L, then 30 L gone in 6 minutes while parked; only 2 readings after it yet.
    await readings(v.id, [80, 80, 80, 70, 60, 50, 50, 50], { endMinAgo: 2 })
    expect(await runFuelAlertPass(NOW)).toHaveLength(0) // a dropout could still come back
    await readings(v.id, [50], { endMinAgo: 0 })
    const first = await runFuelAlertPass(NOW + MIN)
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({ type: 'fuel_theft', vehicleId: v.id, bgId: fx.bgA1a.id, value: 30, severity: 'High' })
    expect(first[0].message).toMatch(/Fuel drained, 30 L \(80 → 50 L\) · Stopped \(engine off\)/)
    expect(first[0].endedAt.getTime() - first[0].occurredAt.getTime()).toBe(6 * MIN)
    // Nothing new: the same drain is not raised twice.
    expect(await runFuelAlertPass(NOW + 2 * MIN)).toHaveLength(0)
    expect(await fuelEvents('fuel_theft')).toHaveLength(1)
  })

  it('a drain while moving counts too, with its context', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id)
    await rule('fuel_theft', { litres: 15 })
    await readings(v.id, [90, 89.5, 89, 70, 69.5, 69, 68.5], { parked: false })
    const [e] = await runFuelAlertPass(NOW)
    // Before / after are the median of 3 readings each side (2026-12-02, sloshing filter).
    expect(e).toMatchObject({ type: 'fuel_theft', value: 20 })
    expect(e.message).toMatch(/Fuel drained, 20 L \(89.5 → 69.5 L\) · While moving/)
  })

  it('a drain between trips: the last reading of the old trip against the first of the new one', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id)
    await rule('fuel_theft', { litres: 15 })
    // Trip ends 5 h ago (engine off at 70 L), nothing while parked, the new trip starts with 45 L.
    await readings(v.id, [72, 71, 70], { endMinAgo: 300, parked: i => i === 2 })
    await readings(v.id, [45, 44.5, 44, 43.5], { parked: false })
    const [e] = await runFuelAlertPass(NOW)
    expect(e).toMatchObject({ type: 'fuel_theft', value: 26.5 })
    expect(e.message).toMatch(/26.5 L \(71 → 44.5 L\) · Between trips \(no data for 4 h 54 min\)/)
  })

  it('fuel used while driving is no theft, and a muted vehicle raises nothing', async () => {
    const { v1, v2 } = fx.vehicles
    await calibrate(v1.id)
    await calibrate(v2.id)
    await rule('fuel_theft', { litres: 15 })
    await readings(v1.id, Array.from({ length: 40 }, (_, i) => 90 - i * 1), { parked: false })
    await readings(v2.id, [80, 80, 60, 40, 40, 40])
    await prisma.vehicle.update({ where: { id: v2.id }, data: { mutedAlerts: ['fuel_theft'] } })
    expect(await runFuelAlertPass(NOW)).toHaveLength(0)
  })

  it('a vehicle without a calibration raises nothing', async () => {
    await rule('fuel_theft', { litres: 15 })
    await readings(fx.vehicles.v1.id, [80, 80, 60, 40, 40, 40])
    expect(await runFuelAlertPass(NOW)).toHaveLength(0)
  })
})

describe('a vehicle shared into a second BG (both BGs have a drain rule)', () => {
  it('each BG gets its event; an account that sees both BGs sees the drain ONCE and reads both at once', async () => {
    const v = fx.vehicles.v1 // owned by Al Habtoor (A1a), shared into Desert Rose (A1b)
    await prisma.vehicleShare.create({ data: { vehicleId: v.id, level: 'bg', targetId: fx.bgA1b.id, bgId: fx.bgA1b.id } })
    await calibrate(v.id)
    await rule('fuel_theft', { litres: 15 })
    await rule('fuel_theft', { litres: 15 }, { bgId: fx.bgA1b.id, name: 'Drain B' })
    await readings(v.id, [80, 80, 80, 70, 60, 50, 50, 50, 50])
    const raised = await runFuelAlertPass(NOW)
    expect(raised.map(e => e.bgId).sort()).toEqual([fx.bgA1a.id, fx.bgA1b.id].sort())

    const get = token => request(app).get('/api/alert-events').set(auth(token))
    // The owner BG's user: its own one.
    const own = await get(fx.tokens.bgUserA1a)
    expect(own.body.data).toHaveLength(1)
    expect(own.body.unreadCount).toBe(1)
    // The Group admin and the Super Admin see both BGs: one row, the owner's, one unread.
    for (const token of [fx.tokens.groupAdminA1, fx.tokens.superAdmin]) {
      const both = await get(token)
      expect(both.body.data.filter(e => e.type === 'fuel_theft')).toHaveLength(1)
      expect(both.body.data.find(e => e.type === 'fuel_theft').bgId).toBe(fx.bgA1a.id)
      expect(both.body.unreadCount).toBe(1)
    }
    // Reading it there reads the twin too.
    const kept = (await get(fx.tokens.groupAdminA1)).body.data.find(e => e.type === 'fuel_theft')
    const read = await request(app).post('/api/alert-events/read').set(auth(fx.tokens.groupAdminA1)).send({ ids: [kept.id] })
    expect(read.body.data.updated).toBe(2)
    expect((await get(fx.tokens.superAdmin)).body.unreadCount).toBe(0)
  })

  it('two rules of ONE BG firing together stay two alerts', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id)
    await rule('fuel_theft', { litres: 15 })
    await rule('fuel_theft', { litres: 20 }, { name: 'Big drain' })
    await readings(v.id, [80, 80, 80, 70, 60, 50, 50, 50, 50])
    expect(await runFuelAlertPass(NOW)).toHaveLength(2)
    const both = await request(app).get('/api/alert-events').set(auth(fx.tokens.superAdmin))
    expect(both.body.data.filter(e => e.type === 'fuel_theft')).toHaveLength(2)
    expect(both.body.unreadCount).toBe(2)
  })
})

describe('fuel fill', () => {
  it('raises a fill once, moving or not', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id)
    await rule('fuel_fill', { litres: 20 }, { severity: 'Low' })
    await readings(v.id, [20, 20, 45, 75, 95, 95, 94, 94], { parked: i => i < 5 })
    const ev = await runFuelAlertPass(NOW)
    expect(ev).toHaveLength(1)
    expect(ev[0]).toMatchObject({ type: 'fuel_fill', value: 75, severity: 'Low' })
    expect(await runFuelAlertPass(NOW + MIN)).toHaveLength(0)
  })
})

describe('low fuel', () => {
  it('raises once under the % of the tank, closes when filled again', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id, 200)
    await rule('low_fuel', { litres: null, percent: 15 }) // 30 L of 200
    await readings(v.id, [40, 36, 33, 29, 28], { endMinAgo: 30 })
    const ev = await runFuelAlertPass(NOW)
    expect(ev).toHaveLength(1)
    expect(ev[0].message).toMatch(/Low fuel, 28(\.\d)? L \(under 15% of the 200 L tank\)/)
    await readings(v.id, [27, 26], { endMinAgo: 20 })
    expect(await runFuelAlertPass(NOW + MIN)).toHaveLength(0)
    await readings(v.id, [80, 120, 150], { endMinAgo: 0 })
    expect(await runFuelAlertPass(NOW + 2 * MIN)).toHaveLength(0)
    const [e] = await fuelEvents('low_fuel')
    expect(e.endedAt).not.toBeNull()
    expect(e.peakValue).toBe(26)
  })

  it('the limit: litres first, else percent of the tank', () => {
    expect(lowFuelLimit({ litres: 40, percent: 15 }, { tankCapacityL: 200 })).toBe(40)
    expect(lowFuelLimit({ litres: null, percent: 15 }, { tankCapacityL: 200 })).toBe(30)
    expect(lowFuelLimit({ litres: null, percent: 15 }, { tankCapacityL: null })).toBeNull()
    expect(evaluateLowFuel([{ ts: 1, litres: 5 }], {}, { limit: null }).fire).toBeNull()
  })
})

/** Raw readings (not litres) every 2 min ending `endMinAgo` before NOW. */
async function rawReadings(vehicleId, raws, { endMinAgo = 0 } = {}) {
  const n = raws.length
  await prisma.fuelReading.createMany({
    data: raws.map((raw, i) => ({ vehicleId, port: PORT, raw, ts: new Date(NOW - (endMinAgo + (n - 1 - i) * 2) * MIN), ign: true, speed: 30, lat: 24.3, lng: 54.4 })),
  })
}

describe('fuel sensor fault (client, 2026-11-27)', () => {
  // The table of calibrate() ends at 2500 mV; 30135 is far outside it.
  it('ONE event per faulty stretch, moved on and closed when the readings are valid again, never twice', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id)
    await rule('fuel_fault', {})
    await rawReadings(v.id, [mvOf(50), mvOf(50), 30135, 30140], { endMinAgo: 2 })
    const first = await runFuelAlertPass(NOW)
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({ type: 'fuel_fault', vehicleId: v.id, bgId: fx.bgA1a.id, value: 30140, severity: 'High', endedAt: null })
    expect(first[0].message).toMatch(/Faulty fuel reading: raw 30140 is outside the calibration table \(ends at 2500\) - please check the sensor or the calibration · since \d\d:\d\d, still going on/)
    // Still faulty: the same event, nothing new.
    await rawReadings(v.id, [30022], { endMinAgo: 0 })
    expect(await runFuelAlertPass(NOW + MIN)).toHaveLength(0)
    expect(await fuelEvents('fuel_fault')).toHaveLength(1)
    // Back to normal for two readings: the event is closed.
    await rawReadings(v.id, [mvOf(50), mvOf(50)], { endMinAgo: -4 })
    expect(await runFuelAlertPass(NOW + 5 * MIN)).toHaveLength(0)
    const [e] = await fuelEvents('fuel_fault')
    expect(e.endedAt).not.toBeNull()
    expect(e.durationSec).toBe(4 * 60)
    expect(e.value).toBe(30140)
    expect(e.message).toMatch(/\d\d:\d\d - \d\d:\d\d \(3 readings\)/)
    expect(await runFuelAlertPass(NOW + 6 * MIN)).toHaveLength(0)
    expect(await fuelEvents('fuel_fault')).toHaveLength(1)
  })

  it('a single glitch raises nothing; a vehicle without a table raises nothing; a muted vehicle is skipped', async () => {
    const [v1, v2, v3] = [fx.vehicles.v1, fx.vehicles.v2, fx.vehicles.v3 ?? fx.vehicles.v2]
    await calibrate(v1.id)
    await calibrate(v2.id)
    await prisma.vehicle.update({ where: { id: v2.id }, data: { mutedAlerts: ['fuel_fault'] } })
    await rule('fuel_fault', {})
    await rawReadings(v1.id, [mvOf(50), 30135, mvOf(50), mvOf(50)], { endMinAgo: 0 })
    await rawReadings(v2.id, [30135, 30135, 30135, 30135], { endMinAgo: 0 })
    if (v3.id !== v2.id) await rawReadings(v3.id, [30135, 30135, 30135, 30135], { endMinAgo: 0 })
    expect(await runFuelAlertPass(NOW)).toHaveLength(0)
  })

  it('a faulty stretch is in the Fuel report as an episode, without litres, and creates no drain or fill', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id)
    await rawReadings(v.id, [mvOf(80), mvOf(80), 30135, 30135, 30135, mvOf(80), mvOf(80), mvOf(80)], { endMinAgo: 0 })
    const { buildFuelReport } = await import('../src/lib/fuel.js')
    const [r] = await buildFuelReport([{ ...v, bg: null }], { from: new Date(NOW - 3600_000), to: new Date(NOW) })
    expect(r.outOfRange).toBe(3)
    expect(r.events).toEqual([])
    expect(r.series.every(p => p.v === 80)).toBe(true)
    expect(r.faults).toHaveLength(1)
    expect(r.faults[0]).toMatchObject({ readings: 3, worstRaw: 30135, ongoing: false, unit: 'mV', rangeHi: 2500 })
    expect(r.faults[0].text).toMatch(/^Faulty reading since \d\d:\d\d: 30135 \(table ends at 2500\)$/)
  })

  it('the rule form takes the type without settings', async () => {
    const ok = await request(app).post('/api/alerts').set(auth(fx.tokens.bgUserA1a)).send({ bgId: fx.bgA1a.id, name: 'Fault', type: 'fuel_fault', params: {}, allVehicles: true })
    expect(ok.status).toBe(201)
    expect(ok.body.data.type).toBe('fuel_fault')
  })
})

describe('the faulty-reading alert is on by default (client, 2026-12-02)', () => {
  const faultRules = () => prisma.alert.findMany({ where: { type: 'fuel_fault' }, orderBy: { createdAt: 'asc' } })

  it('every BG with a calibrated vehicle gets ONE rule; never twice; not where one exists; not again once deleted', async () => {
    const { v1, v5 } = fx.vehicles
    await calibrate(v1.id)
    await calibrate(v5.id) // another BG
    const made = await ensureFuelFaultRules()
    expect(made).toHaveLength(2)
    const rules = await faultRules()
    expect(rules.map(r => r.bgId).sort()).toEqual([v1.bgId, v5.bgId].sort())
    expect(rules[0]).toMatchObject({ name: DEFAULT_FAULT_RULE_NAME, allVehicles: true, severity: 'High', status: 'Active', notify: { inApp: true, email: false } })
    // Again, and two at once: nothing new.
    await Promise.all([ensureFuelFaultRules(), ensureFuelFaultRules()])
    expect(await faultRules()).toHaveLength(2)
    // Deleted by a user: not made again.
    await prisma.alert.delete({ where: { id: rules.find(r => r.bgId === v5.bgId).id } })
    expect(await ensureFuelFaultRules()).toEqual([])
    expect(await faultRules()).toHaveLength(1)
  })

  it('a BG that already has its own fuel_fault rule gets no second one', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id)
    await rule('fuel_fault', {})
    expect(await ensureFuelFaultRules()).toEqual([])
    expect(await faultRules()).toHaveLength(1)
  })

  it('saving a calibration adds the rule of the vehicle’s BG', async () => {
    const v = fx.vehicles.v1
    const res = await request(app).post('/api/fuel/calibrations').set(auth(fx.tokens.bgUserA1a))
      .send({ vehicleIds: [v.id], method: 'PORT', port: PORT, tankCapacityL: 100, points: [{ litres: 0, mv: 500 }, { litres: 100, mv: 2500 }] })
    expect(res.status).toBe(201)
    const rules = await faultRules()
    expect(rules).toHaveLength(1)
    expect(rules[0].bgId).toBe(v.bgId)
  })

  it('a fault going on since before the deploy is raised on the first pass, from its start; ONE alert, a quick relapse joins it', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id)
    // Faulty for the last 10 hours (a reading every 2 min from 10 h ago).
    await rawReadings(v.id, [mvOf(50), mvOf(50), ...Array(300).fill(30135)], { endMinAgo: 0 })
    await ensureFuelFaultRules()
    const first = await runFuelAlertPass(NOW)
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({ type: 'fuel_fault', vehicleId: v.id, value: 30135, endedAt: null })
    expect(first[0].occurredAt.getTime()).toBe(NOW - 299 * 2 * MIN)
    expect(first[0].message).toMatch(/Faulty fuel reading: raw 30135 is outside the calibration table \(ends at 2500\) - please check the sensor or the calibration/)
    expect(await runFuelAlertPass(NOW + MIN)).toEqual([])
    // Back for 2 readings, faulty again 10 min later: the same alert goes on, no second one.
    await rawReadings(v.id, [mvOf(50), mvOf(50)], { endMinAgo: -4 })
    await rawReadings(v.id, [30135, 30135, 30135], { endMinAgo: -14 })
    expect(await runFuelAlertPass(NOW + 15 * MIN)).toEqual([])
    const all = await fuelEvents('fuel_fault')
    expect(all).toHaveLength(1)
    expect(all[0].endedAt).toBeNull()
    expect(all[0].occurredAt.getTime()).toBe(NOW - 299 * 2 * MIN)
  })

  it('an old fault that ended long before the first pass raises nothing; a muted vehicle is skipped', async () => {
    const { v1, v2 } = fx.vehicles
    await calibrate(v1.id)
    await calibrate(v2.id)
    await prisma.vehicle.update({ where: { id: v2.id }, data: { mutedAlerts: ['fuel_fault'] } })
    await rawReadings(v1.id, [30135, 30135, 30135, mvOf(50), mvOf(50), mvOf(50)], { endMinAgo: 6 * 60 })
    await rawReadings(v1.id, [mvOf(50), mvOf(50)], { endMinAgo: 0 })
    await rawReadings(v2.id, [30135, 30135, 30135], { endMinAgo: 0 })
    await ensureFuelFaultRules()
    expect(await runFuelAlertPass(NOW)).toEqual([])
  })
})

describe('the rules', () => {
  it('the form saves the fuel types with their settings', async () => {
    const ok = await request(app).post('/api/alerts').set(auth(fx.tokens.bgUserA1a)).send({ bgId: fx.bgA1a.id, name: 'Theft', type: 'fuel_theft', params: { litres: 25 }, allVehicles: true })
    expect(ok.status).toBe(201)
    expect(ok.body.data.params).toEqual({ litres: 25, allowanceLph: 0 })
    const allow = await request(app).post('/api/alerts').set(auth(fx.tokens.bgUserA1a)).send({ bgId: fx.bgA1a.id, name: 'Theft 2', type: 'fuel_theft', params: { litres: 25, allowanceLph: 300 }, allVehicles: true })
    expect(allow.status).toBe(400)
    expect(allow.body.error.details).toHaveProperty('allowanceLph')
    const low = await request(app).post('/api/alerts').set(auth(fx.tokens.bgUserA1a)).send({ bgId: fx.bgA1a.id, name: 'Low', type: 'low_fuel', params: { litres: null, percent: 0 }, allVehicles: true })
    expect(low.status).toBe(400)
    expect(low.body.error.details).toHaveProperty('percent')
    const lowL = await request(app).post('/api/alerts').set(auth(fx.tokens.bgUserA1a)).send({ bgId: fx.bgA1a.id, name: 'Low', type: 'low_fuel', params: { litres: 40 }, allVehicles: true })
    expect(lowL.body.data.params).toEqual({ litres: 40, percent: null })
  })

  it('the telemetry pass leaves the fuel rules to the fuel pass', async () => {
    await prisma.alert.deleteMany({})
    await rule('fuel_theft', { litres: 15 })
    expect(await runAlertPass(Math.floor(NOW / 1000), { telemetry: new Map(), deviceByImei: new Map() })).toEqual([])
  })
})

describe('fuelSpan (end place and distance of a fuel episode)', () => {
  const T = Date.UTC(2026, 10, 1, 8, 0, 0)
  const r = (min, lat, speed) => ({ ts: T + min * 60_000, lat, lng: 55.3, speed })
  it('ends at the last reading with a fix inside it; GPS km while moving', () => {
    const out = fuelSpan([r(-5, 25.2, 0), r(0, 25.2, 30), r(1, 25.21, 30), r(2, 25.22, 0), r(9, 25.3, 0)], T, T + 2 * 60_000)
    expect(out.endLat).toBe(25.22)
    expect(out.distanceKm).toBeGreaterThan(2)
    expect(out.distanceKm).toBeLessThan(2.4)
  })
  it('without distance, and empty when the readings do not cover it', () => {
    expect(fuelSpan([r(0, 25.2, 0), r(1, 25.21, 0)], T, T + 60_000, { distance: false })).toEqual({ endLat: 25.21, endLng: 55.3 })
    expect(fuelSpan([r(-9, 25.2, 0)], T, T + 60_000)).toEqual({})
    expect(fuelSpan([], T, T + 60_000)).toEqual({})
  })
})
