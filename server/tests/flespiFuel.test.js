/**
 * Fuel from Flespi trackers (lib/flespiFuel.js): the reading of the calibrated
 * input is stored once per device timestamp; vehicles without a fuel
 * calibration are left alone. Every figure here is invented.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import prisma from '../src/prisma.js'
import { readingOf, fuelInputsOf, runFlespiFuelPass } from '../src/lib/flespiFuel.js'
import { rawToLitres } from '../../src/utils/fuelCalibration.js'
import request from 'supertest'
import { createApp } from '../src/app.js'
import { auth, resetDb, seedFixture } from './factories.js'

const app = createApp()

let fx
// Relative to the real clock (2026-11-30): the API's windows (faults of the last 3 days, ports of
// the last 7) read Date.now(), so a fixed calendar date made this file fail once it was 3 days old.
const NOW = Math.floor(Date.now() / 60_000) * 60_000 - 5 * 60_000
const sec = ms => Math.floor(ms / 1000)

const device = (vehicle, deviceId) => new Map([[vehicle.imei, deviceId]])
const tele = (deviceId, fuel, extra = {}) => new Map([[deviceId, { fuel, ignition: true, lat: 25.1, lng: 55.2, speed: 0, ...extra }]])
const input = (value, ts) => ({ value, ts })

beforeEach(async () => {
  await resetDb()
  fx = await seedFixture()
})

describe('readingOf', () => {
  it('turns the analogue input volts into millivolts', () => {
    expect(readingOf('AIN2', { 'ain.2': input(0.084, 100) })).toEqual({ port: 'ain.2', raw: 84, ts: 100 })
    expect(readingOf('AIN1', { 'ain.2': input(0.084, 100) })).toBeNull()
  })
  it('reads CAN litres directly and CAN percent as it is', () => {
    expect(readingOf('CAN_VOLUME', { 'can.fuel.volume': input(22, 5) })).toEqual({ port: 'can.fuel.volume', raw: 22, ts: 5 })
    expect(readingOf('CAN', { 'can.fuel.level': input(40, 5) })).toEqual({ port: 'can.fuel.level', raw: 40, ts: 5 })
  })
  it('counts a CAN percent of 0 with no volume next to it as no reading', () => {
    expect(readingOf('CAN', { 'can.fuel.level': input(0, 5) })).toBeNull()
    expect(readingOf('CAN', { 'can.fuel.level': input(0, 5), 'can.fuel.volume': input(22, 5) })).toEqual({ port: 'can.fuel.level', raw: 0, ts: 5 })
  })
  it('counts a CAN litres figure of 0 as no reading', () => {
    expect(readingOf('CAN_VOLUME', { 'can.fuel.volume': input(0, 5) })).toBeNull()
  })
  it('keeps only numeric inputs with a time', () => {
    expect(fuelInputsOf({ 'ain.1': { value: 1.2, ts: 9 }, 'ain.2': { value: 'x', ts: 9 }, 'can.fuel.volume': { value: 3 } })).toEqual({ 'ain.1': { value: 1.2, ts: 9 } })
  })
})

describe('litres of CAN_VOLUME', () => {
  it('is the reading itself; a figure far above the tank is out of range', () => {
    expect(rawToLitres(22, { method: 'CAN_VOLUME', tankCapacityL: null })).toEqual({ litres: 22, flag: null })
    expect(rawToLitres(500, { method: 'CAN_VOLUME', tankCapacityL: 100 })).toEqual({ litres: null, flag: 'out_of_range' })
    expect(rawToLitres(-1, { method: 'CAN_VOLUME' }).flag).toBe('out_of_range')
  })
})

describe('runFlespiFuelPass', () => {
  const calibrate = (vehicleId, data) => prisma.fuelCalibration.create({ data: { vehicleId, points: [], ...data } })

  it('stores a reading once per device timestamp, with its litres', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id, { method: 'CAN_VOLUME', port: 'can.fuel.volume', tankCapacityL: 100 })
    const map = device(v, 501)
    const t = sec(NOW) - 30
    expect(await runFlespiFuelPass(tele(501, { 'can.fuel.volume': input(22, t) }), map, NOW)).toBe(1)
    expect(await runFlespiFuelPass(tele(501, { 'can.fuel.volume': input(22, t) }), map, NOW + 5000)).toBe(0) // same stamp
    expect(await runFlespiFuelPass(tele(501, { 'can.fuel.volume': input(21.5, t + 60) }), map, NOW + 90_000)).toBe(1)
    const rows = await prisma.fuelReading.findMany({ where: { vehicleId: v.id }, orderBy: { ts: 'asc' } })
    expect(rows.map(r => [r.port, r.raw, r.litres, r.ign])).toEqual([['can.fuel.volume', 22, 22, true], ['can.fuel.volume', 21.5, 21.5, true]])
  })

  it('stores an analogue input in mV and converts it with the table', async () => {
    const v = fx.vehicles.v2
    await calibrate(v.id, { method: 'AIN2', port: 'ain.2', points: [{ litres: 0, mv: 0 }, { litres: 100, mv: 1000 }] })
    expect(await runFlespiFuelPass(tele(502, { 'ain.2': input(0.5, sec(NOW)) }), device(v, 502), NOW)).toBe(1)
    const r = await prisma.fuelReading.findFirst({ where: { vehicleId: v.id } })
    expect(r).toMatchObject({ port: 'ain.2', raw: 500, litres: 50 })
  })

  it('stores nothing for a CAN level of 0 without a volume, and leaves unconfigured vehicles alone', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id, { method: 'CAN', port: 'can.fuel.level', tankCapacityL: 80 })
    const both = new Map([...device(v, 501), ...device(fx.vehicles.v3, 503)])
    const telemetry = new Map([...tele(501, { 'can.fuel.level': input(0, sec(NOW)) }), ...tele(503, { 'can.fuel.volume': input(22, sec(NOW)) })])
    expect(await runFlespiFuelPass(telemetry, both, NOW)).toBe(0)
    expect(await prisma.fuelReading.count()).toBe(0)
  })

  it('ignores a clock far in the future and an Uffizio vehicle', async () => {
    const v = fx.vehicles.v1
    await calibrate(v.id, { method: 'CAN_VOLUME', port: 'can.fuel.volume' })
    expect(await runFlespiFuelPass(tele(501, { 'can.fuel.volume': input(22, sec(NOW) + 3600) }), device(v, 501), NOW)).toBe(0)
    await prisma.vehicle.update({ where: { id: v.id }, data: { dataSource: 'UFFIZIO' } })
    expect(await runFlespiFuelPass(tele(501, { 'can.fuel.volume': input(22, sec(NOW)) }), device(v, 501), NOW)).toBe(0)
  })
})

describe('GET /api/fuel/series', () => {
  it('gives the litres series, the events, the summary and the latest reading of a Flespi vehicle', async () => {
    const v = fx.vehicles.v1
    await prisma.fuelCalibration.create({ data: { vehicleId: v.id, method: 'CAN_VOLUME', port: 'can.fuel.volume', points: [] } })
    const t0 = Date.now() - 3600_000
    const levels = [60, 60, 60, 60, 30, 30, 30, 30]
    await prisma.fuelReading.createMany({ data: levels.map((l, i) => ({ vehicleId: v.id, port: 'can.fuel.volume', raw: l, ts: new Date(t0 + i * 120_000), ign: false, speed: 0 })) })
    const res = await request(app).get('/api/fuel/series').query({ vehicleId: v.id, from: new Date(t0 - 60_000).toISOString(), to: new Date().toISOString() }).set(auth(fx.tokens.bgUserA1a))
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ calibrated: true, unit: 'L', port: 'can.fuel.volume', latest: { raw: 30, litres: 30 } })
    expect(res.body.data.series).toHaveLength(8)
    expect(res.body.data.events.map(e => [e.kind, e.litres])).toEqual([['drain', 30]])
    expect(res.body.data.summary).toMatchObject({ start: 60, end: 30, drained: 30 })
  })
  it('is empty for a vehicle with no fuel, scoped, and capped to 31 days', async () => {
    const q = { vehicleId: fx.vehicles.v1.id, from: new Date(Date.now() - 3600_000).toISOString(), to: new Date().toISOString() }
    const empty = await request(app).get('/api/fuel/series').query(q).set(auth(fx.tokens.bgUserA1a))
    expect(empty.body.data).toMatchObject({ calibrated: false, series: [], latest: null })
    expect((await request(app).get('/api/fuel/series').query(q).set(auth(fx.tokens.bgUserB1a))).status).toBe(404)
    expect((await request(app).get('/api/fuel/series').query({ ...q, from: new Date(Date.now() - 40 * 86400_000).toISOString() }).set(auth(fx.tokens.bgUserA1a))).status).toBe(400)
  })
})

describe('CAN litres with a 45 L tank, end to end (SMART5-like, invented)', () => {
  it('25 L is 25 L (56 % of the tank); a reading above 49.5 L is a faulty reading, not litres; trips get their consumption', async () => {
    const v = fx.vehicles.v1
    await prisma.fuelCalibration.create({ data: { vehicleId: v.id, method: 'CAN_VOLUME', port: 'can.fuel.volume', tankCapacityL: 45, points: [] } })
    const map = device(v, 501)
    const t0 = sec(NOW) - 3600
    for (let i = 0; i < 8; i += 1) await runFlespiFuelPass(tele(501, { 'can.fuel.volume': input(26 - i * 0.5, t0 + i * 120) }), map, NOW)
    expect((await prisma.fuelReading.findFirst({ where: { vehicleId: v.id }, orderBy: { ts: 'asc' } }))).toMatchObject({ raw: 26, litres: 26 })
    const ok = await request(app).get(`/api/fuel/vehicles/${v.id}`).set(auth(fx.tokens.bgUserA1a))
    expect(ok.body.data.ports[0]).toMatchObject({ port: 'can.fuel.volume', raw: 22.5, litres: 22.5, flag: null })
    expect(ok.body.data.fault).toBeNull()
    expect(ok.body.data.calibration.tankCapacityL).toBe(45)

    // Two readings above 110 % of the tank (49.5 L): faulty, never litres.
    await runFlespiFuelPass(tele(501, { 'can.fuel.volume': input(52, t0 + 8 * 120) }), map, NOW)
    await runFlespiFuelPass(tele(501, { 'can.fuel.volume': input(80, t0 + 9 * 120) }), map, NOW)
    const bad = await request(app).get(`/api/fuel/vehicles/${v.id}`).set(auth(fx.tokens.bgUserA1a))
    expect(bad.body.data.ports[0]).toMatchObject({ raw: 80, litres: null, flag: 'out_of_range' })
    expect(bad.body.data.fault).toMatchObject({ readings: 2, worstRaw: 80, ongoing: true })
    expect(bad.body.data.fault.text).toMatch(/^Faulty reading since \d\d:\d\d: 80 L \(tank 45 L\)$/)
    const overview = await request(app).get('/api/fuel/overview').set(auth(fx.tokens.bgUserA1a))
    expect(overview.body.data.find(o => o.vehicleId === v.id).fault.text).toMatch(/80 L/)

    // The trip window t0 .. t0+6*120: 26 -> 23 = 3 L used, no fills or drains; a window with no readings is null.
    const trips = await request(app).get('/api/fuel/trips').query({ vehicleId: v.id, windows: `${t0}-${t0 + 6 * 120},${t0 + 86_400}-${t0 + 86_500}` }).set(auth(fx.tokens.bgUserA1a))
    expect(trips.status).toBe(200)
    expect(trips.body.data.calibrated).toBe(true)
    expect(trips.body.data.windows[0]).toMatchObject({ startL: 26, endL: 23, fills: 0, drains: 0, consumedL: 3, faulty: false })
    expect(trips.body.data.windows[1]).toBeNull()
    const series = await request(app).get('/api/fuel/series').query({ vehicleId: v.id, from: new Date((t0 - 60) * 1000).toISOString(), to: new Date(NOW).toISOString() }).set(auth(fx.tokens.bgUserA1a))
    expect(series.body.data.faults).toHaveLength(1)
    expect(series.body.data.series.every(p => p.v <= 26)).toBe(true)
    expect(series.body.data.events).toEqual([])

    const badWin = await request(app).get('/api/fuel/trips').query({ vehicleId: v.id, windows: '10-5' }).set(auth(fx.tokens.bgUserA1a))
    expect(badWin.status).toBe(400)
  })

  it('CAN litres going to 0 / ~0 while parked is no reading: no drain, no fill, no graph point; the last real reading is shown (client, 2026-12-02)', async () => {
    const { v1, v2 } = fx.vehicles
    for (const v of [v1, v2]) await prisma.fuelCalibration.create({ data: { vehicleId: v.id, method: 'CAN_VOLUME', port: 'can.fuel.volume', tankCapacityL: 45, points: [] } })
    const rows = (vehicleId, list) => prisma.fuelReading.createMany({
      data: list.map(([litres, on], i) => ({
        vehicleId, port: 'can.fuel.volume', raw: litres, litres, ts: new Date(NOW - 60 * 60_000 + i * 120_000),
        ign: on, speed: on ? 40 : 0, lat: 25.1, lng: 55.2,
      })),
    })
    // Driving at 32 L, parked: 1, 0.5, 10, 10 (the CAN sleeps), driving again at 38 L.
    const D = true, P = false
    await rows(v1.id, [[32, D], [32, D], [31.8, D], [1, P], [0.5, P], [10, P], [10, P], [38, D], [38, D], [37.9, D], [37.8, D], [0.5, P]])
    // A real drain while parked stays one: 40 L, parked at 20 L, driving on at 20 L.
    await rows(v2.id, [[40, D], [40, D], [40, D], [20, P], [20, P], [20, P], [20, D], [20, D], [20, D], [20, D]])
    const q = id => ({ vehicleId: id, from: new Date(NOW - 2 * 3600_000).toISOString(), to: new Date(NOW).toISOString() })
    const s1 = (await request(app).get('/api/fuel/series').query(q(v1.id)).set(auth(fx.tokens.bgUserA1a))).body.data
    expect(s1.events).toEqual([])
    expect(s1.faults).toEqual([])
    expect(s1.series.every(p => p.v > 30)).toBe(true)
    // The newest reading (0.5 L, parked) is no reading: the card shows the last real one with its time.
    expect(s1.latest).toMatchObject({ port: 'can.fuel.volume', litres: 37.8, flag: null, noReadingSince: expect.any(String) })
    expect(new Date(s1.latest.ts).getTime()).toBe(NOW - 60 * 60_000 + 10 * 120_000)
    const ov = (await request(app).get('/api/fuel/overview').set(auth(fx.tokens.bgUserA1a))).body.data
    expect(ov.find(o => o.vehicleId === v1.id).ports[0]).toMatchObject({ litres: 37.8, noReadingSince: expect.any(String) })
    const s2 = (await request(app).get('/api/fuel/series').query(q(v2.id)).set(auth(fx.tokens.bgUserA1a))).body.data
    expect(s2.events).toEqual([expect.objectContaining({ kind: 'drain', litres: 20, context: 'stopped' })])
    // Trip fuel leaves the no-readings out too: 32 -> 37.8 over the whole hour, nothing drained.
    const w = `${sec(NOW - 60 * 60_000)}-${sec(NOW)}`
    const trips = (await request(app).get('/api/fuel/trips').query({ vehicleId: v1.id, windows: w }).set(auth(fx.tokens.bgUserA1a))).body.data
    expect(trips.windows[0]).toMatchObject({ drains: 0, fills: 0, startL: 32, endL: 37.8 })
  })

  it('a vehicle without a calibration gets null windows', async () => {
    const v = fx.vehicles.v1
    const r = await request(app).get('/api/fuel/trips').query({ vehicleId: v.id, windows: `${sec(NOW) - 600}-${sec(NOW)}` }).set(auth(fx.tokens.bgUserA1a))
    expect(r.body.data).toEqual({ vehicleId: v.id, calibrated: false, windows: [null] })
  })
})
