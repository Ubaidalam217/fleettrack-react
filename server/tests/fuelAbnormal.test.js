/**
 * Abnormal fuel consumption (lib/fuelAbnormal.js, 2026-11-30): one event per finished trip of
 * 5 km or more whose L/100 km is above the vehicle's expected x (1 + tolerance); short trips,
 * trips with a faulty stretch or no fuel data, vehicles without an expected value or without a
 * rule are skipped. Times are relative to the real clock; every trip and level is invented.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import prisma from '../src/prisma.js'
import { runAbnormalPass, maybeRunAbnormalPass, __resetAbnormal, abnormalMessage } from '../src/lib/fuelAbnormal.js'
import { runFuelAlertPass } from '../src/lib/fuelAlerts.js'
import { ingest, flush, maintainPartitions, __resetTelemetry } from '../src/lib/telemetry.js'
import { auth, resetDb, seedFixture } from './factories.js'

const app = createApp()
let fx

const MIN = 60_000
const NOW = Math.floor(Date.now() / MIN) * MIN
const PORT = 'BLE Fuel Level 1'
// 0 L at 500 mV … 1000 L at 10500 mV (10 mV a litre).
const TABLE = [{ litres: 0, mv: 500 }, { litres: 1000, mv: 10500 }]

/**
 * One trip of an Uffizio vehicle: `steps` samples 2 min apart, moving `kmPerStep` each (odometer
 * and position agree), using `litres` evenly, then an ignition-off sample. Ends `endMinAgo` ago.
 */
async function uffizioTrip(v, { endMinAgo = 30, steps = 19, kmPerStep = 2.5, litres, startL = 400, faulty = [], fuel = true }) {
  const t0 = NOW - (endMinAgo + steps * 2) * MIN
  const pos = []
  const rd = []
  for (let i = 0; i <= steps; i++) {
    const off = i === steps
    const ts = new Date(t0 + i * 2 * MIN)
    const k = off ? steps - 1 : i
    pos.push({ vehicleId: v.id, ts, lat: 24 + (k * kmPerStep) / 111, lng: 54.4, speed: off ? 0 : 60, ign: !off, odometerKm: 1000 + k * kmPerStep })
    const level = startL - (litres * k) / (steps - 1)
    rd.push({ vehicleId: v.id, port: PORT, ts, raw: faulty.includes(i) ? 30000 : 500 + level * 10, ign: !off, speed: off ? 0 : 60 })
  }
  await prisma.uffizioPosition.createMany({ data: pos })
  if (fuel) await prisma.fuelReading.createMany({ data: rd })
}

async function fuelVehicle(key, { expected = 30, tolerancePct = null } = {}) {
  const v = fx.vehicles[key]
  await prisma.vehicle.update({ where: { id: v.id }, data: { dataSource: 'UFFIZIO', flespiDeviceId: null } })
  await prisma.fuelCalibration.create({ data: { vehicleId: v.id, method: 'PORT', port: PORT, tankCapacityL: 1000, points: TABLE } })
  if (expected !== null) await prisma.vehicleFuelSetting.create({ data: { vehicleId: v.id, expectedLPer100Km: expected, tolerancePct } })
  return v
}
const rule = (extra = {}) => prisma.alert.create({ data: { name: 'Abnormal fuel', type: 'fuel_abnormal', bgId: fx.bgA1a.id, allVehicles: true, params: {}, severity: 'Medium', ...extra } })

beforeEach(async () => {
  await resetDb()
  __resetAbnormal()
  fx = await seedFixture()
})

describe('fuel_abnormal', () => {
  it('a normal trip raises nothing; an abnormal one raises ONE event with actual vs expected, never twice', async () => {
    const ok = await fuelVehicle('v1')
    const bad = await fuelVehicle('v2')
    await rule()
    await uffizioTrip(ok, { litres: 14 }) // 45 km, 31.1 L/100 km: normal
    await uffizioTrip(bad, { litres: 25 }) // 45 km, 55.6 L/100 km: above 36
    const ev = await runAbnormalPass(NOW)
    expect(ev).toHaveLength(1)
    expect(ev[0]).toMatchObject({ type: 'fuel_abnormal', vehicleId: bad.id, value: 55.6, peakValue: 85.3, severity: 'Medium' })
    expect(ev[0].message).toMatch(/Abnormal fuel consumption, 55\.6 L\/100 km vs expected 30 L\/100 km \(\+85\.3 %, tolerance 20 %\) · 45 km, 25 L/)
    expect(ev[0].endedAt.getTime() - ev[0].occurredAt.getTime()).toBe(38 * MIN)
    // The same trip is not judged again.
    expect(await runAbnormalPass(NOW + MIN)).toEqual([])
    expect(await prisma.alertEvent.count({ where: { type: 'fuel_abnormal' } })).toBe(1)
  })

  it('a trip under 5 km is not judged', async () => {
    const v = await fuelVehicle('v1')
    await rule()
    await uffizioTrip(v, { steps: 5, kmPerStep: 0.75, litres: 3 }) // 3 km, 100 L/100 km
    expect(await runAbnormalPass(NOW)).toEqual([])
  })

  it('no expected value, or no rule: nothing', async () => {
    const v = await fuelVehicle('v1', { expected: null })
    await uffizioTrip(v, { litres: 40 })
    expect(await runAbnormalPass(NOW)).toEqual([]) // no rule yet
    await rule()
    expect(await runAbnormalPass(NOW)).toEqual([]) // no expected value
  })

  it('a trip with a faulty stretch, or with no fuel data, is skipped', async () => {
    const faulty = await fuelVehicle('v1')
    const noFuel = await fuelVehicle('v2')
    await rule()
    await uffizioTrip(faulty, { litres: 30, faulty: [6, 7, 8] })
    await uffizioTrip(noFuel, { litres: 30, fuel: false })
    expect(await runAbnormalPass(NOW)).toEqual([])
  })

  it('a vehicle flagged "No fuel sensor" is never judged: an estimate would equal the expected value (client, 2026-12-24)', async () => {
    const v = fx.vehicles.v1
    await prisma.vehicle.update({ where: { id: v.id }, data: { dataSource: 'UFFIZIO', flespiDeviceId: null } })
    // 17 L/100 km expected, tolerance 1 %: a 45 km trip with no fuel data and no calibration.
    await prisma.vehicleFuelSetting.create({ data: { vehicleId: v.id, expectedLPer100Km: 17, tolerancePct: 1, noFuelSensor: true } })
    await rule()
    await uffizioTrip(v, { litres: 30, fuel: false })
    expect(await runAbnormalPass(NOW)).toEqual([])
    expect(await prisma.alertEvent.count()).toBe(0)
    expect(await prisma.fuelReading.count({ where: { vehicleId: v.id } })).toBe(0) // and no fuel level / fill / drain was made up
  })

  it('the tolerance is the vehicle’s own; a muted vehicle is skipped', async () => {
    const v = await fuelVehicle('v1', { tolerancePct: 100 }) // abnormal above 60
    await rule()
    await uffizioTrip(v, { litres: 25 }) // 55.6: within +100 % (60)
    expect(await runAbnormalPass(NOW)).toEqual([])
    const m = await fuelVehicle('v2')
    await prisma.vehicle.update({ where: { id: m.id }, data: { mutedAlerts: ['fuel_abnormal'] } })
    await uffizioTrip(m, { litres: 40 })
    expect(await runAbnormalPass(NOW + MIN)).toEqual([])
  })

  it('a Flespi tracker: the trips from our telemetry copy (no Flespi call)', async () => {
    __resetTelemetry()
    await maintainPartitions()
    const v = fx.vehicles.v1
    await prisma.vehicle.update({ where: { id: v.id }, data: { flespiDeviceId: 777 } })
    await prisma.fuelCalibration.create({ data: { vehicleId: v.id, method: 'CAN_VOLUME', port: 'can.fuel.volume', tankCapacityL: 1000, points: [] } })
    await prisma.vehicleFuelSetting.create({ data: { vehicleId: v.id, expectedLPer100Km: 20 } })
    await rule()
    const t0 = Math.floor(NOW / 1000) - 60 * 60
    const msgs = []
    const rows = []
    for (let i = 0; i <= 30; i++) {
      const off = i === 30
      const ts = t0 + i * 60
      const k = off ? 29 : i
      // ~1.33 km a minute for 29 minutes = ~38.7 km; 400 L -> 385 L = 15 L: ~38.8 L/100 km, above 24.
      msgs.push({ 'device.id': 777, timestamp: ts, 'position.latitude': 24 + (k * 1.3333) / 111, 'position.longitude': 54.4, 'position.speed': off ? 0 : 80, 'engine.ignition.status': !off, 'vehicle.mileage': 5000 + k * 1.3333 })
      rows.push({ vehicleId: v.id, port: 'can.fuel.volume', ts: new Date(ts * 1000), raw: 400 - (15 * k) / 29, ign: !off, speed: off ? 0 : 80 })
    }
    ingest(msgs)
    await flush()
    await prisma.fuelReading.createMany({ data: rows })
    const ev = await runAbnormalPass(NOW)
    expect(ev).toHaveLength(1)
    expect(ev[0].vehicleId).toBe(v.id)
    expect(ev[0].value).toBeGreaterThan(24)
  })

  it('runs after the fuel alert pass, at most every 5 minutes', async () => {
    const v = await fuelVehicle('v1')
    await rule()
    await uffizioTrip(v, { litres: 25 })
    const first = await runFuelAlertPass(NOW)
    expect(first.map(e => e.type)).toEqual(['fuel_abnormal'])
    expect(await maybeRunAbnormalPass(NOW + MIN)).toEqual([]) // within 5 minutes: not run
  })

  it('the rule form takes the type without settings; the message reads plainly', async () => {
    const ok = await request(app).post('/api/alerts').set(auth(fx.tokens.bgUserA1a)).send({ bgId: fx.bgA1a.id, name: 'Abnormal', type: 'fuel_abnormal', params: {}, allVehicles: true })
    expect(ok.status).toBe(201)
    expect(abnormalMessage('AB 1', { lPer100: 45, km: 50, litres: 22.5 }, { lPer100: 30, tolerancePct: 20 })).toBe('AB 1: Abnormal fuel consumption, 45 L/100 km vs expected 30 L/100 km (+50 %, tolerance 20 %) · 50 km, 22.5 L')
  })
})
