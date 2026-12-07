/**
 * Fuel alerts (client, 2026-11-24: "We need … alerts"): the alert rules of
 * the fuel types, run over the stored fuel readings (FuelReading) with each
 * vehicle's calibration in use.
 *
 *   fuel_theft  a drain: the level falls by at least the vehicle's drain threshold
 *               between two readings, whatever the vehicle is doing —
 *               moving, at idle, stopped, between trips, after a gap in the
 *               data (client, 2026-11-25; src/utils/fuelEvents.js). The
 *               message says which. Optional `allowanceLph`: litres per hour
 *               the engine may use, taken off a fall (default 0).
 *   fuel_fill   a fill: the level rises by at least the vehicle's fill threshold
 *
 *   The threshold (2026-11-30, src/utils/fuelLimits.js): the vehicle's own value, else the
 *   rule's `litres` when the rule has one (rules saved before then have 15 L), else the
 *   default 15 L (DEFAULT_FILL_DRAIN_L, 2026-12-02). The series is cleaned with the same threshold as the Fuel
 *   Report, so the report and the alerts agree.
 *   low_fuel    the level is under `litres`, or under `percent` of the tank
 *   fuel_fault  readings outside the vehicle's calibration (client, 2026-11-27):
 *               never clamped or hidden; ONE event per run of 2+ such readings
 *               (src/utils/fuelFaults.js), closed when 2 valid readings follow; a run
 *               within FAULT_COOLDOWN_MS (6 h) of the last one joins it. On by default:
 *               every BG with a calibration gets the rule (lib/fuelFaultDefaults.js,
 *               2026-12-02), and its first look reads back 48 h for a fault going on.
 *
 * Like the engine's other episodes (lib/alertEngine.js) each is ONE
 * AlertEvent from start to end: a drain that goes on after it was raised
 * moves that event's end and litres rather than raising another; low fuel
 * is raised once and closed (endedAt, duration, lowest level) when the level
 * is back above the limit. What a rule last saw lives in AlertState
 * (subject "v:<vehicleId>"), so a restart raises nothing twice.
 *
 * Imported readings (lib/fuelBackfill.js, 2026-11-30) raise nothing: an event that ends at or
 * before the newest reading a backfill added (its "floor") is the imported past, and low fuel
 * is only judged on a reading newer than it.
 *
 * The same rules as everywhere else apply: the vehicles of the rule's BG (or
 * its list), a vehicle that muted the type is skipped (Vehicle.mutedAlerts),
 * events go to the bell / Notifications, the phones (lib/push.js) and, when
 * the rule asks, by email. Vehicles without a calibration raise nothing (no
 * litres to judge). Run after each Uffizio poll that stored readings.
 */

import prisma from '../prisma.js'
import { pushEvents } from './push.js'
import { emailEvents, FUEL_ALERT_TYPES, TYPES } from './alertEngine.js'
import { bgFleetWhere } from './scope.js'
import { SHARED_BG_RULES_APPLY } from './sharePolicy.js'
import { vehicleLabel } from './vehicleLabel.js'
import { activeCalibrations, fuelSettings, readingLitres, calibrationPort, canonicalPort, faultEpisodesOf } from './fuel.js'
import { resolveThresholds } from '../../../src/utils/fuelLimits.js'
import { backfillFloors } from './fuelBackfill.js'
import { maybeRunAbnormalPass } from './fuelAbnormal.js'
import { cleanSeries, detectFuelEvents, isSettled, contextText } from '../../../src/utils/fuelEvents.js'
import { faultMessage } from '../../../src/utils/fuelFaults.js'
import { eventSpan } from '../../../src/utils/eventSpan.js'

/** How far back the first pass of a rule reads, and at most after a pause. */
const FIRST_LOOKBACK_MS = 2 * 3600_000
const MAX_LOOKBACK_MS = 12 * 3600_000
/** A run is read with this much before the last point seen, so it is whole. */
const OVERLAP_MS = 2 * 3600_000
/** Readings before the window kept as the "before" of a drop after a gap. */
const PRIOR_READINGS = 3
const PRIOR_MAX_MS = 7 * 86400_000
/** Low fuel reads the level of the last readings within this window. */
const LEVEL_WINDOW_MS = 6 * 3600_000

const round1 = v => Math.round(v * 10) / 10

/**
 * A fuel episode's end place and distance (src/utils/eventSpan.js) from the
 * readings already loaded (ms timestamps, GPS only: the readings carry no
 * odometer). Empty when they do not cover it, so nothing is overwritten.
 */
export function fuelSpan(readings, startMs, endMs, { distance = true } = {}) {
  if (!Array.isArray(readings) || !readings.length || !(endMs >= startMs)) return {}
  const msgs = readings.map(r => ({
    timestamp: (r.ts instanceof Date ? r.ts.getTime() : r.ts) / 1000,
    'position.latitude': r.lat ?? undefined, 'position.longitude': r.lng ?? undefined, 'position.speed': r.speed ?? undefined,
  }))
  const span = eventSpan(msgs, startMs / 1000, endMs / 1000)
  if (!span || span.endLat === null) return {}
  return { endLat: span.endLat, endLng: span.endLng, ...(distance ? { distanceKm: span.distanceKm } : {}) }
}
const paramsOf = alert => ({ ...(TYPES[alert.type]?.defaults ?? {}), ...(alert.params ?? {}) })
const isMuted = (v, alert) => Array.isArray(v.mutedAlerts) && v.mutedAlerts.includes(alert.type)

/** The litres limit of a low-fuel rule for a vehicle, or null when it cannot be set. */
export function lowFuelLimit(params, cal) {
  const l = Number(params.litres)
  if (params.litres !== null && params.litres !== undefined && params.litres !== '' && Number.isFinite(l) && l > 0) return l
  const pct = Number(params.percent)
  const tank = Number(cal?.tankCapacityL)
  if (Number.isFinite(pct) && pct > 0 && Number.isFinite(tank) && tank > 0) return (pct / 100) * tank
  return null
}

/**
 * One fill / drain rule against one vehicle's cleaned series (pure).
 * @returns {{ state, create: object[], update: object[] }}  create/update: the episodes to write
 */
export function evaluateFuelRun(kind, series, state, { threshold, allowanceLph = 0, now, floorTs = null }) {
  const s = { ...(state ?? {}) }
  const create = []
  const update = []
  if (!series.length) return { state: s, create, update }
  const lastTs = series[series.length - 1].ts
  // Only settled episodes: enough readings after their end that a dropout
  // (fuelEvents.js, up to 3 readings) can no longer turn out to be one.
  const events = detectFuelEvents(series, { threshold, allowanceLph })
    .filter(e => e.kind === kind && isSettled(e, series) && !(floorTs !== null && e.endTs <= floorTs))
  for (const e of events) {
    const ep = s.ep
    if (ep && e.startTs <= ep.endTs) {
      // The same run as the one raised, seen further: its end and litres move.
      if (e.endTs > ep.endTs) {
        update.push({ at: ep.at, startTs: ep.startTs, ...e })
        s.ep = { ...ep, endTs: e.endTs, litres: e.litres }
      }
      continue
    }
    if (ep && e.endTs <= ep.endTs) continue // already reported
    create.push(e)
    s.ep = { at: e.startTs, startTs: e.startTs, endTs: e.endTs, litres: e.litres }
  }
  s.lastTs = Math.max(s.lastTs ?? 0, lastTs)
  s.checkedAt = now
  return { state: s, create, update }
}

/**
 * One low-fuel rule against one vehicle's level (pure).
 * @returns {{ state, fire: null|{level, limit, ts}, end: null|{at, endTs, lowest} }}
 */
export function evaluateLowFuel(series, state, { limit }) {
  const s = { ...(state ?? {}) }
  if (!series.length || limit === null) return { state: s, fire: null, end: null }
  const last = series[series.length - 1]
  const level = last.litres
  const back = limit + Math.max(2, limit * 0.05)
  if (!s.low) {
    if (level < limit) {
      s.low = { at: last.ts, lowest: level }
      return { state: s, fire: { level, limit, ts: last.ts }, end: null }
    }
    return { state: s, fire: null, end: null }
  }
  if (level >= back) {
    const end = { at: s.low.at, endTs: last.ts, lowest: s.low.lowest }
    delete s.low
    return { state: s, fire: null, end }
  }
  if (level < s.low.lowest) s.low = { ...s.low, lowest: level }
  return { state: s, fire: null, end: null }
}

/**
 * A faulty episode that starts within this time of the end of the one last raised is the same
 * alert (its end moves on), not a new one: a sensor that goes faulty, back, faulty again raises
 * one alert, not one every few minutes (client, 2026-12-02: no spam).
 */
export const FAULT_COOLDOWN_MS = 6 * 3600_000

/**
 * One fuel-fault rule against one vehicle's faulty-reading episodes (pure): ONE event per
 * episode, raised once the episode is an episode (2 faulty readings in a row), and moved on
 * (end, duration, worst value) as it goes on or comes back to normal. An episode that starts
 * within FAULT_COOLDOWN_MS of the raised one's end joins it.
 * @param {{startTs, endTs, ongoing}[]} episodes  src/utils/fuelFaults.js detectFaultEpisodes, oldest first
 * @returns {{ state, create: object[], update: object[] }}
 */
export function evaluateFaultRun(episodes, state, { now, lastTs = null, cooldownMs = FAULT_COOLDOWN_MS }) {
  const s = { ...(state ?? {}) }
  const create = []
  const update = []
  for (const e of episodes) {
    const ep = s.ep
    if (ep && e.startTs <= ep.endTs) {
      // The episode already raised, seen further: it grew, or it is over now.
      if (e.endTs > ep.endTs || (!e.ongoing && !ep.closed)) {
        update.push({ at: ep.at, ...e, startTs: ep.at })
        s.ep = { ...ep, endTs: Math.max(ep.endTs, e.endTs), closed: !e.ongoing }
      }
      continue
    }
    if (ep && e.endTs <= ep.endTs) continue
    if (ep && e.startTs - ep.endTs < cooldownMs) {
      // Faulty again soon after: the same alert goes on (its end, and whether it is over, move).
      update.push({ at: ep.at, ...e, startTs: ep.at })
      s.ep = { ...ep, endTs: e.endTs, closed: !e.ongoing }
      continue
    }
    create.push(e)
    s.ep = { at: e.startTs, endTs: e.endTs, closed: !e.ongoing }
  }
  if (lastTs !== null) s.lastTs = Math.max(s.lastTs ?? 0, lastTs)
  s.checkedAt = now
  return { state: s, create, update }
}

/** How far back an episode that is still going on is read from. */
const FAULT_MAX_LOOKBACK_MS = 48 * 3600_000

/**
 * The readings of a vehicle's calibrated port since `fromMs`, converted,
 * cleaned. With a `threshold` (the drain / fill rules) the last few readings
 * before `fromMs` come first; low fuel (no threshold) reads only the window.
 */
async function seriesOf(vehicleId, cal, fromMs, toMs, threshold, clean = threshold) {
  const select = { ts: true, port: true, raw: true, ign: true, speed: true, lat: true, lng: true }
  const port = canonicalPort(calibrationPort(cal))
  const [rows, before] = await Promise.all([
    prisma.fuelReading.findMany({
      where: { vehicleId, port, ts: { gte: new Date(fromMs), lte: new Date(toMs) } },
      orderBy: { ts: 'asc' },
      select,
    }),
    // The last readings before the window, however old: a drop between the
    // old trip's last reading and the new trip's first (client, 2026-11-25)
    // still has its "before" after a long gap. A few, for the noise filters.
    threshold == null ? [] : prisma.fuelReading.findMany({
      where: { vehicleId, port, ts: { lt: new Date(fromMs), gte: new Date(fromMs - PRIOR_MAX_MS) } },
      orderBy: { ts: 'desc' },
      take: PRIOR_READINGS,
      select,
    }),
  ])
  rows.unshift(...before.reverse())
  return cleanSeries(rows.map(r => ({ ts: r.ts.getTime(), litres: readingLitres(r, cal).litres, ign: r.ign, speed: r.speed, lat: r.lat, lng: r.lng })), { threshold: clean ?? undefined, method: cal.method })
}

/**
 * The last fuel pass of this process ({ at: ms, rules }), null before the first: the Settings ›
 * Fuel monitoring card says when the fuel alerts were last checked (lib/fuelMonitoring.js).
 */
let lastPass = null
export const lastFuelAlertPass = () => lastPass
/** Test hook. */
export function __setLastFuelAlertPass(v) { lastPass = v }

/**
 * The events not raised yet. An event is the rule's, the vehicle's and its start time: a rule
 * whose memory was cleared (an edit in Settings › Alerts or Settings › Fuel starts it over, and
 * its first look reads back a while) must not raise the same drain / fill / fault twice.
 */
async function withoutRaised(events) {
  if (!events.length) return events
  const key = e => `${e.alertId}|${e.vehicleId}|${e.occurredAt.getTime()}`
  const rows = await prisma.alertEvent.findMany({
    where: { OR: events.map(e => ({ alertId: e.alertId, vehicleId: e.vehicleId, occurredAt: e.occurredAt })) },
    select: { alertId: true, vehicleId: true, occurredAt: true },
  })
  const seen = new Set(rows.map(key))
  return events.filter(e => {
    const k = key(e)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

const VEHICLE_SELECT = { id: true, bgId: true, mutedAlerts: true, imei: true, plateNo: true, fleetNo: true, driver: { select: { id: true, name: true } } }

/**
 * One pass over every active fuel rule. Returns the events it created.
 * @param {number} nowMs
 */
export async function runFuelAlertPass(nowMs = Date.now()) {
  const alerts = await prisma.alert.findMany({
    where: { status: 'Active', type: { in: [...FUEL_ALERT_TYPES] } },
    include: { vehicles: { select: { vehicleId: true } } },
  })
  lastPass = { at: nowMs, rules: alerts.length }
  if (!alerts.length) return []
  // Abnormal consumption (lib/fuelAbnormal.js) judges finished trips, not readings: run on its own.
  const abnormalRules = alerts.some(a => a.type === 'fuel_abnormal')
  const readingAlerts = alerts.filter(a => a.type !== 'fuel_abnormal')

  const fleets = new Map()
  for (const bgId of new Set(alerts.map(a => a.bgId))) {
    fleets.set(bgId, await prisma.vehicle.findMany({ where: SHARED_BG_RULES_APPLY ? bgFleetWhere(bgId) : { bgId }, select: VEHICLE_SELECT }))
  }
  const allIds = [...new Set([...fleets.values()].flat().map(v => v.id))]
  const cals = await activeCalibrations(allIds)
  const settings = await fuelSettings([...cals.keys()])
  const floors = await backfillFloors([...cals.keys()])
  const states = await prisma.alertState.findMany({ where: { alertId: { in: alerts.map(a => a.id) } } })
  const stateOf = new Map(states.map(r => [`${r.alertId}|${r.subject}`, r.state]))
  const seriesCache = new Map()
  // `threshold` null: low fuel (the window only, no readings before it); `clean` the cleaning threshold.
  const series = async (v, cal, fromMs, threshold, clean = threshold) => {
    const key = `${v.id}|${fromMs}|${threshold ?? ''}|${clean ?? ''}`
    if (!seriesCache.has(key)) seriesCache.set(key, await seriesOf(v.id, cal, fromMs, nowMs, threshold, clean))
    return seriesCache.get(key)
  }

  const changed = []
  const events = []
  const updates = []
  for (const alert of readingAlerts) {
    const listed = new Set(alert.vehicles.map(x => x.vehicleId))
    const p = paramsOf(alert)
    for (const v of fleets.get(alert.bgId) ?? []) {
      if (!(alert.allVehicles || listed.has(v.id)) || isMuted(v, alert)) continue
      const cal = cals.get(v.id)
      if (!cal) continue
      const subject = `v:${v.id}`
      const prev = stateOf.get(`${alert.id}|${subject}`)
      const label = vehicleLabel(v)
      const driver = v.driver ? ` · Driver: ${v.driver.name}` : ''
      const base = { alertId: alert.id, bgId: alert.bgId, type: alert.type, severity: alert.severity, title: alert.name, vehicleId: v.id, driverId: v.driver?.id ?? null }
      let next

      // The vehicle's own thresholds (else the rule's litres, else the default 15 L); the series is cleaned with
      // the smaller of fill / drain, as in the Fuel Report.
      const floorTs = floors.get(v.id) ?? null
      const th = resolveThresholds(settings.get(v.id) ?? null, cal, { ruleL: alert.type === 'low_fuel' ? null : Number(p.litres) || null })
      if (alert.type === 'low_fuel') {
        const s = await series(v, cal, nowMs - LEVEL_WINDOW_MS, null, th.cleanL)
        const limit = lowFuelLimit(p, cal)
        // The newest reading must be newer than an import's last one (no alert for the imported past).
        const fresh = floorTs === null || (s.length && s[s.length - 1].ts > floorTs)
        const r = fresh ? evaluateLowFuel(s, prev, { limit }) : { state: { ...(prev ?? {}) }, fire: null, end: null }
        next = r.state
        if (r.fire) {
          const why = p.litres ? `under ${round1(r.fire.limit)} L` : `under ${p.percent}% of the ${cal.tankCapacityL} L tank`
          const at = s[s.length - 1]
          events.push({ ...base, message: `${label}: Low fuel, ${round1(r.fire.level)} L (${why})${driver}`, value: round1(r.fire.level), peakValue: round1(r.fire.level), occurredAt: new Date(r.fire.ts), lat: at.lat ?? null, lng: at.lng ?? null })
        }
        if (r.end) updates.push({ alertId: alert.id, vehicleId: v.id, at: r.end.at, data: { endedAt: new Date(r.end.endTs), durationSec: Math.round((r.end.endTs - r.end.at) / 1000), peakValue: round1(r.end.lowest), ...fuelSpan(s, r.end.at, r.end.endTs) } })
      } else if (alert.type === 'fuel_fault') {
        // Readings outside the calibration (client, 2026-11-27). Raw values: they have no litres.
        const open = prev?.ep && !prev.ep.closed ? prev.ep.at - 60_000 : null
        // The rule's first look at a vehicle (a new default rule after a deploy, 2026-12-02) reads
        // back 48 h, so a fault going on since yesterday is raised now, from where it began.
        const first = !prev?.lastTs
        let from = first ? nowMs - FAULT_MAX_LOOKBACK_MS : Math.max(nowMs - MAX_LOOKBACK_MS, prev.lastTs - OVERLAP_MS)
        if (open !== null) from = Math.max(nowMs - FAULT_MAX_LOOKBACK_MS, Math.min(from, open))
        const rows = await prisma.fuelReading.findMany({
          where: { vehicleId: v.id, port: canonicalPort(calibrationPort(cal)), ts: { gte: new Date(from), lte: new Date(nowMs) } },
          orderBy: { ts: 'asc' },
          select: { ts: true, raw: true, lat: true, lng: true },
        })
        // On the first look only what is going on, or ended in the last 2 h, is raised (not every old episode).
        const episodes = faultEpisodesOf(rows, cal)
          .filter(e => floorTs === null || e.endTs > floorTs)
          .filter(e => !first || e.ongoing || e.endTs >= nowMs - FIRST_LOOKBACK_MS)
        const r = evaluateFaultRun(episodes, prev, { now: nowMs, lastTs: rows.length ? rows[rows.length - 1].ts.getTime() : null })
        next = r.state
        for (const e of r.create) {
          events.push({
            ...base, message: faultMessage(label, e, cal, { driver }), value: e.worstRaw, peakValue: e.worstRaw, lat: e.lat, lng: e.lng,
            occurredAt: new Date(e.startTs),
            ...(e.ongoing ? {} : { endedAt: new Date(e.endTs), durationSec: Math.round((e.endTs - e.startTs) / 1000), ...fuelSpan(rows, e.startTs, e.endTs, { distance: false }) }),
          })
        }
        for (const u of r.update) {
          updates.push({
            alertId: alert.id, vehicleId: v.id, at: u.at,
            data: {
              message: faultMessage(label, u, cal, { driver }), value: u.worstRaw, peakValue: u.worstRaw,
              // Ongoing again (faulty again within the cooldown): no end yet.
              ...(u.ongoing ? { endedAt: null, durationSec: null } : { endedAt: new Date(u.endTs), durationSec: Math.round((u.endTs - u.startTs) / 1000), ...fuelSpan(rows, u.startTs, u.endTs, { distance: false }) }),
            },
          })
        }
      } else {
        const kind = alert.type === 'fuel_theft' ? 'drain' : 'fill'
        const from = Math.max(nowMs - MAX_LOOKBACK_MS, prev?.lastTs ? prev.lastTs - OVERLAP_MS : nowMs - FIRST_LOOKBACK_MS)
        const threshold = kind === 'drain' ? th.drainL : th.fillL
        const s = await series(v, cal, from, th.cleanL)
        const r = evaluateFuelRun(kind, s, prev, { threshold, allowanceLph: Number(p.allowanceLph) || 0, now: nowMs, floorTs })
        next = r.state
        const text = e => `${label}: Fuel ${kind === 'drain' ? 'drained' : 'filled'}, ${round1(e.litres)} L (${e.before} → ${e.after} L) · ${contextText(e)}${driver}`
        for (const e of r.create) {
          events.push({
            ...base, message: text(e), value: e.litres, peakValue: e.litres, lat: e.lat, lng: e.lng,
            occurredAt: new Date(e.startTs), endedAt: new Date(e.endTs), durationSec: Math.round((e.endTs - e.startTs) / 1000),
            ...fuelSpan(s, e.startTs, e.endTs),
          })
        }
        for (const u of r.update) {
          updates.push({
            alertId: alert.id, vehicleId: v.id, at: u.at,
            data: { endedAt: new Date(u.endTs), durationSec: Math.round((u.endTs - u.startTs) / 1000), value: u.litres, peakValue: u.litres, message: text(u), ...fuelSpan(s, u.startTs, u.endTs) },
          })
        }
      }
      if (JSON.stringify(next) !== JSON.stringify(prev ?? {})) changed.push({ alertId: alert.id, subject, state: next })
    }
  }

  if (changed.length) {
    await prisma.$transaction(changed.map(c => prisma.alertState.upsert({
      where: { alertId_subject: { alertId: c.alertId, subject: c.subject } },
      create: c,
      update: { state: c.state },
    })))
  }
  const created = []
  for (const e of await withoutRaised(events)) created.push(await prisma.alertEvent.create({ data: e }))
  for (const u of updates) {
    await prisma.alertEvent.updateMany({ where: { alertId: u.alertId, vehicleId: u.vehicleId, occurredAt: new Date(u.at) }, data: u.data })
  }
  if (created.length) {
    emailEvents(created, alerts).catch(err => console.error(`[fleetmax] fuel alert email failed: ${err.message}`))
    pushEvents(created)
  }
  if (abnormalRules) {
    try { created.push(...await maybeRunAbnormalPass(nowMs)) } catch (err) { console.error(`[fleetmax] abnormal fuel pass failed: ${err.message}`) }
  }
  return created
}
