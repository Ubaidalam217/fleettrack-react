/**
 * Fuel backfill (lib/fuelBackfill.js, 2026-11-30): the last 48 hours of a Flespi vehicle's fuel
 * readings, from our telemetry copy first, else ONE Flespi call; idempotent, never overwriting;
 * Uffizio vehicles skipped; a failure reported, never failing the calibration save; and no
 * alert for the imported past. A fake telemetry copy and a fake Flespi; every value invented.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'

const H = vi.hoisted(() => ({ token: 'test-ingest-token-backfill-0123456789', flespiToken: 'mock-master-token' }))

vi.mock('../src/env.js', async importOriginal => {
  const actual = await importOriginal()
  const wrap = frozen => {
    const copy = { ...frozen, INGEST_TOKEN: H.token, TELEMETRY_RETENTION_DAYS: 90 }
    Object.defineProperty(copy, 'FLESPI_TOKEN', { get: () => H.flespiToken, configurable: true, enumerable: true })
    return copy
  }
  return { ...actual, env: wrap(actual.env), default: wrap(actual.default) }
})

const { createApp } = await import('../src/app.js')
const { default: prisma } = await import('../src/prisma.js')
const T = await import('../src/lib/telemetry.js')
const { backfillFuel, readingsFromMessages, __resetBackfill, MAX_DEVICES_PER_CALL } = await import('../src/lib/fuelBackfill.js')
const { runFuelAlertPass } = await import('../src/lib/fuelAlerts.js')
const { __resetTraffic, flespiGate } = await import('../src/lib/trafficMonitor.js')
import { auth, resetDb, seedFixture } from './factories.js'

const app = createApp()
let fx
let calls

const DEVICE = 101
// AIN1: 0 L at 500 mV … 100 L at 2500 mV; the tracker sends volts.
const TABLE = [{ litres: 0, mv: 500 }, { litres: 100, mv: 2500 }]
const voltsOf = litres => (500 + litres * 20) / 1000
const NOW_MS = Math.floor(Date.now() / 60_000) * 60_000
const NOW = Math.floor(NOW_MS / 1000)
const H_ = 3600

/** Parked messages of the device, every 10 min from `fromAgoH` hours ago, with the given levels. */
const messages = (levels, { fromAgoS = 40 * H_, stepS = 600, field = 'ain.1', toValue = voltsOf } = {}) => levels.map((l, i) => ({
  'device.id': DEVICE, ident: '863071011234501', timestamp: NOW - fromAgoS + i * stepS,
  'position.latitude': 24.4, 'position.longitude': 54.4, 'position.speed': 0, 'engine.ignition.status': false,
  ...(l === null ? {} : { [field]: toValue(l) }),
}))

const fakeFlespi = (result, status = 200) => vi.stubGlobal('fetch', async url => {
  calls.push(String(url))
  return new Response(JSON.stringify(status === 200 ? { result } : { errors: [{ reason: 'limit' }] }), { status, headers: { 'content-type': 'application/json' } })
})

async function setupVehicle(method = 'AIN1') {
  const v = fx.vehicles.v1
  await prisma.vehicle.update({ where: { id: v.id }, data: { flespiDeviceId: DEVICE } })
  await prisma.fuelCalibration.create({ data: { vehicleId: v.id, method, port: method === 'AIN1' ? 'ain.1' : 'can.fuel.volume', points: method === 'AIN1' ? TABLE : [], tankCapacityL: 100 } })
  return v
}

beforeEach(async () => {
  await resetDb()
  T.__resetTelemetry()
  __resetBackfill()
  __resetTraffic() // a 429 of one test must not hold the next one back
  await T.maintainPartitions()
  fx = await seedFixture()
  calls = []
  H.flespiToken = 'mock-master-token'
  fakeFlespi([]) // any Flespi call is counted
})

afterEach(() => vi.unstubAllGlobals())

describe('readingsFromMessages (the live store’s rules)', () => {
  it('volts to mV; CAN litres of 0 and a message without the input are no reading', () => {
    const ain = readingsFromMessages('v', { method: 'AIN1', port: 'ain.1', points: TABLE }, [{ timestamp: 100, 'ain.1': 1.5 }, { timestamp: 200 }], NOW_MS)
    expect(ain.map(r => [r.port, r.raw, r.litres, r.ts.getTime()])).toEqual([['ain.1', 1500, 50, 100_000]])
    const can = readingsFromMessages('v', { method: 'CAN_VOLUME', port: 'can.fuel.volume', points: [] }, [{ timestamp: 1, 'can.fuel.volume': 0 }, { timestamp: 2, 'can.fuel.volume': 22 }], NOW_MS)
    expect(can.map(r => r.raw)).toEqual([22])
    const pct = readingsFromMessages('v', { method: 'CAN', port: 'can.fuel.level', points: [], tankCapacityL: 50 }, [{ timestamp: 1, 'can.fuel.level': 0 }, { timestamp: 2, 'can.fuel.level': 40 }], NOW_MS)
    expect(pct.map(r => r.raw)).toEqual([40])
  })
})

describe('from our own telemetry copy', () => {
  it('imports the last 48 h without asking Flespi, never overwrites, and a second import adds nothing', async () => {
    const v = await setupVehicle()
    // Coverage from 50 h back (an old message without fuel), then 6 readings inside the window.
    T.ingest([...messages([null], { fromAgoS: 50 * H_ }), ...messages([60, 60, 59, 59, 58, 58])])
    await T.flush()
    // One reading is there already with another value: it stays as it is.
    const keepTs = new Date((NOW - 40 * H_) * 1000)
    await prisma.fuelReading.create({ data: { vehicleId: v.id, port: 'ain.1', raw: 1111, ts: keepTs } })

    const [r] = await backfillFuel([v.id], { nowMs: NOW_MS })
    expect(r).toMatchObject({ vehicleId: v.id, source: 'local', added: 5 })
    expect(calls).toEqual([])
    expect((await prisma.fuelReading.findFirst({ where: { vehicleId: v.id, ts: keepTs } })).raw).toBe(1111)
    expect(await prisma.fuelReading.count({ where: { vehicleId: v.id } })).toBe(6)

    const [again] = await backfillFuel([v.id], { nowMs: NOW_MS + 1000 })
    expect(again).toMatchObject({ added: 0, source: 'local' })
    expect(await prisma.fuelReading.count({ where: { vehicleId: v.id } })).toBe(6)
    expect(await prisma.fuelBackfill.count({ where: { vehicleId: v.id } })).toBe(2)
  })
})

describe('from Flespi when our copy does not hold the stretch', () => {
  it('ONE call for the device, then a cooldown; CAN litres of 0 skipped', async () => {
    const v = await setupVehicle('CAN_VOLUME')
    fakeFlespi(messages([30, 0, 29.5, 29], { field: 'can.fuel.volume', toValue: l => l }))
    const [r] = await backfillFuel([v.id], { nowMs: NOW_MS })
    expect(r).toMatchObject({ source: 'flespi', added: 3 })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatch(new RegExp(`^https://flespi\\.io/gw/devices/${DEVICE}/messages\\?data=`))
    const data = JSON.parse(decodeURIComponent(calls[0].split('data=')[1]))
    expect(data).toMatchObject({ from: NOW - 48 * H_, to: NOW, count: 20_000 })
    expect(data.fields).toContain('can.fuel.volume')

    // Pressed again at once: no second Flespi call.
    const [soon] = await backfillFuel([v.id], { nowMs: NOW_MS + 5000 })
    expect(soon.error).toMatch(/less than a minute/)
    expect(calls).toHaveLength(1)
  })

  it('a Flespi error is reported, nothing thrown, nothing stored', async () => {
    const v = await setupVehicle()
    fakeFlespi([], 429)
    const [r] = await backfillFuel([v.id], { nowMs: NOW_MS })
    expect(r.added).toBe(0)
    expect(r.error).toMatch(/429|limit/i)
    expect(await prisma.fuelReading.count()).toBe(0)
    // ...and the shared gate now holds the next Flespi read back, so a retry costs nothing.
    expect(flespiGate('/messages')).not.toBeNull()
    const [again] = await backfillFuel([v.id], { nowMs: NOW_MS + 61_000 })
    expect(again.error).toMatch(/holding|limit/i)
    expect(calls).toHaveLength(1)
  })

  it('no Flespi token and no copy: says so', async () => {
    const v = await setupVehicle()
    H.flespiToken = ''
    const [r] = await backfillFuel([v.id], { nowMs: NOW_MS })
    expect(r.error).toMatch(/not configured/)
    expect(calls).toEqual([])
  })

  it('several vehicles in one call, at most MAX_DEVICES_PER_CALL', async () => {
    const { v1, v2 } = fx.vehicles
    await prisma.vehicle.update({ where: { id: v1.id }, data: { flespiDeviceId: 101 } })
    await prisma.vehicle.update({ where: { id: v2.id }, data: { flespiDeviceId: 102 } })
    for (const id of [v1.id, v2.id]) await prisma.fuelCalibration.create({ data: { vehicleId: id, method: 'AIN1', port: 'ain.1', points: TABLE } })
    fakeFlespi([...messages([50, 50]), ...messages([70]).map(m => ({ ...m, 'device.id': 102 }))])
    const res = await backfillFuel([v1.id, v2.id], { nowMs: NOW_MS })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatch(/gw\/devices\/101,102\/messages/)
    expect(new Map(res.map(r => [r.vehicleId, r.added]))).toEqual(new Map([[v1.id, 2], [v2.id, 1]]))
    expect(MAX_DEVICES_PER_CALL).toBe(10)
  })
})

describe('what is not imported', () => {
  it('an Uffizio vehicle (no history in its API) and a vehicle without a Flespi fuel input', async () => {
    const { v1, v2 } = fx.vehicles
    await prisma.vehicle.update({ where: { id: v1.id }, data: { dataSource: 'UFFIZIO', flespiDeviceId: null } })
    await prisma.fuelCalibration.create({ data: { vehicleId: v1.id, method: 'PORT', port: 'BLE Fuel Level #1', points: TABLE } })
    const res = await backfillFuel([v1.id, v2.id], { nowMs: NOW_MS })
    expect(new Map(res.map(r => [r.vehicleId, r.skipped]))).toEqual(new Map([[v1.id, 'uffizio'], [v2.id, 'no_config']]))
    expect(res.find(r => r.vehicleId === v1.id).error).toMatch(/Past readings cannot be imported/)
    expect(calls).toEqual([])
  })
})

describe('the calibration save and the button', () => {
  it('the first fuel configuration imports on its own; a later one does not; the save never fails', async () => {
    const v = fx.vehicles.v1
    await prisma.vehicle.update({ where: { id: v.id }, data: { flespiDeviceId: DEVICE } })
    fakeFlespi([], 500)
    const body = { vehicleIds: [v.id], method: 'AIN1', tankCapacityL: 100, points: TABLE }
    const first = await request(app).post('/api/fuel/calibrations').set(auth(fx.tokens.bgUserA1a)).send(body)
    expect(first.status).toBe(201)
    expect(first.body.data.backfill).toEqual([expect.objectContaining({ vehicleId: v.id, added: 0, error: expect.stringMatching(/500/) })])
    __resetBackfill()
    const second = await request(app).post('/api/fuel/calibrations').set(auth(fx.tokens.bgUserA1a)).send(body)
    expect(second.status).toBe(201)
    expect(second.body.data.backfill).toEqual([])
    expect(calls).toHaveLength(1)

    // The button: answers how many rows were added, and the vehicle shows its imports.
    T.ingest([...messages([null], { fromAgoS: 50 * H_ }), ...messages([40, 40])])
    await T.flush()
    const btn = await request(app).post(`/api/fuel/vehicles/${v.id}/backfill`).set(auth(fx.tokens.bgUserA1a)).send({})
    expect(btn.status).toBe(200)
    expect(btn.body.data).toMatchObject({ added: 2, source: 'local' })
    const one = await request(app).get(`/api/fuel/vehicles/${v.id}`).set(auth(fx.tokens.bgUserA1a))
    expect(one.body.data.backfills[0]).toMatchObject({ trigger: 'manual', added: 2, source: 'local' })
    // Out of reach / a sub-user: not allowed.
    expect((await request(app).post(`/api/fuel/vehicles/${fx.vehicles.v5.id}/backfill`).set(auth(fx.tokens.bgUserA1a)).send({})).status).toBe(404)
    expect((await request(app).post(`/api/fuel/vehicles/${v.id}/backfill`).set(auth(fx.tokens.subUserA1a)).send({})).status).toBe(403)
  })
})

describe('no alert for the imported past', () => {
  it('a drain inside the imported readings raises nothing; a new one after them does', async () => {
    const v = await setupVehicle()
    await prisma.alert.create({ data: { name: 'Theft', type: 'fuel_theft', bgId: fx.bgA1a.id, allVehicles: true, params: { litres: null, allowanceLph: 0 }, severity: 'High' } })
    // 30 L gone 1 h ago, settled, all in the import.
    T.ingest([...messages([null], { fromAgoS: 50 * H_ }), ...messages([80, 80, 80, 50, 50, 50, 50], { fromAgoS: 70 * 60, stepS: 600 })])
    await T.flush()
    const [r] = await backfillFuel([v.id], { nowMs: NOW_MS })
    expect(r.added).toBe(7)
    expect(await prisma.alertEvent.count({ where: { type: 'fuel_theft' } })).toBe(0)
    expect(await runFuelAlertPass(NOW_MS + 60_000)).toEqual([])

    // Live readings after the import: another 20 L gone.
    const last = (NOW - 70 * 60 + 6 * 600)
    await prisma.fuelReading.createMany({
      data: [30, 30, 30, 30].map((l, i) => ({ vehicleId: v.id, port: 'ain.1', raw: 500 + l * 20, ts: new Date((last + (i + 1) * 120) * 1000), ign: false, speed: 0 })),
    })
    const ev = await runFuelAlertPass(NOW_MS + 120_000)
    expect(ev.map(e => [e.type, e.value])).toEqual([['fuel_theft', 20]])
  })
})
