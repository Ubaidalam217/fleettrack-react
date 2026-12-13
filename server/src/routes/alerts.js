/**
 * /api/alerts — rules watching some slice of one BG's fleet.
 *
 * `allVehicles` is a mode, not a snapshot: when it is true the explicit vehicle
 * list is cleared rather than filled in, so a rule written today still covers a
 * vehicle added next month. Expanding "all" into ids at write time is the bug
 * where fleet coverage silently stops growing with the fleet.
 */

import { Router } from 'express'
import { z } from 'zod'
import prisma from '../prisma.js'
import { usableByBgWhere } from '../lib/geofences.js'
import { asyncHandler, badRequest } from '../lib/http.js'
import {
  booleanField,
  idList,
  jsonObject,
  optionalNumber,
  requiredId,
  requiredText,
  statusField,
} from '../lib/fields.js'
import { publicAlert } from '../lib/serialize.js'
import { CUSTOM_OPERATORS, PARAMETER_NAME, SEVERITIES, TYPES, endOpenEpisodes } from '../lib/alertEngine.js'
import { assertCanWrite, assertWritableParent, bgFleetWhere, findScopedOrThrow, scopedWhere } from '../lib/scope.js'
import { SHARED_BG_RULES_APPLY } from '../lib/sharePolicy.js'
import { validate } from '../middleware/validate.js'

const router = Router()

const alertFields = {
  name: requiredText('Name'),
  /**
   * One of the engine's TYPES (lib/alertEngine.js). Still a string column, so a
   * new type is a code change, not a migration.
   */
  type: z.enum(Object.keys(TYPES)).default('temperature'),
  severity: z.enum(SEVERITIES).default('Medium'),
  params: jsonObject(),
  emails: z
    .array(z.string().trim().toLowerCase().email('Not a valid email address'))
    .max(20, 'At most 20 recipients')
    .default([])
    .transform(v => [...new Set(v)]),
  // booleanField, not z.coerce.boolean() — the latter reads the string "false" as
  // true, and this is the flag that decides "one vehicle" versus "the whole fleet".
  allVehicles: booleanField(true),
  vehicleIds: idList(),
  minTemp: optionalNumber(),
  maxTemp: optionalNumber(),
  notify: jsonObject(),
  status: statusField(),
}

const createSchema = z.object({ bgId: requiredId('Business Group'), ...alertFields })
const updateSchema = z.object(alertFields)

const listQuerySchema = z.object({
  bgId: z.string().trim().min(1).optional(),
})

const ALERT_INCLUDE = {
  bg: { select: { id: true, name: true } },
  vehicles: { select: { vehicleId: true } },
}

/**
 * Shape rules that span fields, so they cannot live on the schema.
 *
 * The temperature pair is checked here rather than as a zod refine because the
 * message has to name a field for the form, and because a type other than
 * 'temperature' has no bounds to check at all.
 */
const positive = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

/** What a Geo Zone rule watches for. */
const GEO_DIRECTIONS = ['enter', 'exit', 'both']

/** The type's own settings, filled from its defaults and checked; returns them clean. */
function cleanParams(body) {
  const p = { ...TYPES[body.type].defaults, ...(body.params ?? {}) }
  const num = k => (p[k] === '' || p[k] === null || p[k] === undefined ? NaN : Number(p[k]))
  switch (body.type) {
    case 'overspeed':
      if (!positive(num('speedKmh'), 10, 300)) throw badRequest('Set a speed limit between 10 and 300 km/h', { speedKmh: '10–300 km/h' })
      return { speedKmh: num('speedKmh') }
    case 'idle':
    case 'offline':
      if (!positive(num('minutes'), 1, 1440)) throw badRequest('Set the minutes between 1 and 1440', { minutes: '1–1440 minutes' })
      return { minutes: num('minutes') }
    case 'geofence':
      if (!GEO_DIRECTIONS.includes(p.direction)) {
        throw badRequest('Choose Enter, Exit or Enter and Exit', { direction: 'enter | exit | both' })
      }
      return {
        geofenceIds: Array.isArray(p.geofenceIds) ? [...new Set(p.geofenceIds.map(String))] : [],
        direction: p.direction,
      }
    case 'geofence_enter':
    case 'geofence_exit':
    case 'geofence_speed':
      return { geofenceIds: Array.isArray(p.geofenceIds) ? [...new Set(p.geofenceIds.map(String))] : [] }
    case 'night_driving':
      if (!HHMM.test(p.from) || !HHMM.test(p.to) || p.from === p.to) {
        throw badRequest('Set a night window such as 23:00 to 05:00', { from: 'HH:MM', to: 'HH:MM' })
      }
      if (!positive(num('minSpeedKmh'), 1, 200)) throw badRequest('Set a minimum speed between 1 and 200 km/h', { minSpeedKmh: '1–200 km/h' })
      return { from: p.from, to: p.to, minSpeedKmh: num('minSpeedKmh') }
    case 'custom': {
      const parameter = String(p.parameter ?? '').trim()
      if (!parameter || parameter.length > 80 || !PARAMETER_NAME.test(parameter)) {
        throw badRequest('Enter the tracker parameter, such as external.powersource.voltage', { parameter: 'A parameter name' })
      }
      if (!CUSTOM_OPERATORS.includes(p.operator)) throw badRequest('Choose a condition', { operator: 'Choose a condition' })
      if (p.operator === 'true' || p.operator === 'false') return { parameter, operator: p.operator, value: '' }
      const value = String(p.value ?? '').trim()
      if (!value || value.length > 80) throw badRequest('Enter the value to compare with', { value: 'Required' })
      if (!['=', '!='].includes(p.operator) && !Number.isFinite(Number(value))) {
        throw badRequest('This condition needs a number', { value: 'Must be a number' })
      }
      return { parameter, operator: p.operator, value }
    }
    case 'license_expiry':
      if (!positive(num('days'), 1, 365)) throw badRequest('Warn between 1 and 365 days before expiry', { days: '1–365 days' })
      return { days: num('days') }
    case 'harsh_braking':
    case 'harsh_acceleration':
      if (!positive(num('thresholdMs2'), 1.5, 9)) throw badRequest('Set the threshold between 1.5 and 9 m/s²', { thresholdMs2: '1.5–9 m/s²' })
      return { thresholdMs2: num('thresholdMs2') }
    case 'fuel_theft': {
      // Optional since 2026-11-30: empty = each vehicle's own threshold, else the default 15 L (src/utils/fuelLimits.js).
      const litres = Number.isNaN(num('litres')) ? null : num('litres')
      if (litres !== null && !positive(litres, 1, 1000)) throw badRequest('Set the litres between 1 and 1000, or leave it empty', { litres: '1–1000 L' })
      // Optional: litres per hour the engine may use, taken off a fall (0 = none).
      const allow = Number.isNaN(num('allowanceLph')) ? 0 : num('allowanceLph')
      if (!positive(allow, 0, 200)) throw badRequest('Set the allowance between 0 and 200 L/h', { allowanceLph: '0–200 L/h' })
      return { litres, allowanceLph: allow }
    }
    case 'fuel_fill': {
      const litres = Number.isNaN(num('litres')) ? null : num('litres')
      if (litres !== null && !positive(litres, 1, 1000)) throw badRequest('Set the litres between 1 and 1000, or leave it empty', { litres: '1–1000 L' })
      return { litres }
    }
    case 'low_fuel': {
      // Litres when given, else a share of the vehicle's tank (its calibration).
      const hasLitres = !Number.isNaN(num('litres'))
      if (hasLitres) {
        if (!positive(num('litres'), 1, 100_000)) throw badRequest('Set the litres above 0', { litres: 'Above 0 L' })
        return { litres: num('litres'), percent: null }
      }
      if (!positive(num('percent'), 1, 99)) throw badRequest('Set the level in litres, or as 1–99 % of the tank', { percent: '1–99 %' })
      return { litres: null, percent: num('percent') }
    }
    default:
      return {}
  }
}

/** The geofences an entry/exit rule names, confirmed to be its BG's own or shared with it. */
async function assertGeofences(bgId, params) {
  if (!params.geofenceIds?.length) return
  const n = await prisma.geofence.count({ where: { id: { in: params.geofenceIds }, ...usableByBgWhere([bgId]) } })
  if (n !== params.geofenceIds.length) {
    throw badRequest('Geofences must belong to the alert’s business group or be shared with it', { geofenceIds: 'Not in this business group' })
  }
}

function assertConsistent(body) {
  if (body.type === 'temperature') {
    if (body.minTemp === null && body.maxTemp === null) {
      throw badRequest('A temperature alert needs a minimum, a maximum, or both', {
        maxTemp: 'Set at least one bound',
      })
    }
    if (body.minTemp !== null && body.maxTemp !== null && body.minTemp > body.maxTemp) {
      throw badRequest('Minimum temperature cannot be above the maximum', {
        minTemp: 'Must not exceed the maximum',
      })
    }
  }
  if (body.notify?.email && body.emails.length === 0) {
    throw badRequest('Add at least one email address, or turn email off', { emails: 'Add an email address' })
  }
  if (body.type !== 'license_expiry' && !body.allVehicles && body.vehicleIds.length === 0) {
    // An alert scoped to specific vehicles but naming none watches nothing, and
    // reads on the page as covering something.
    throw badRequest('Select at least one vehicle, or switch the alert to all vehicles', {
      vehicleIds: 'Select at least one vehicle',
    })
  }
}

/**
 * The named vehicles, confirmed to be in this alert's own BG — its own, or
 * shared into it when that BG's rules cover shared vehicles (lib/sharePolicy.js).
 */
async function resolveVehicles(bgId, ids) {
  if (!ids.length) return []
  const rows = await prisma.vehicle.findMany({
    where: { AND: [{ id: { in: ids } }, SHARED_BG_RULES_APPLY ? bgFleetWhere(bgId) : { bgId }] },
    select: { id: true },
  })
  if (rows.length !== ids.length) {
    const found = new Set(rows.map(r => r.id))
    throw badRequest('Vehicles must belong to the alert’s own business group', {
      vehicleIds: `Not in this business group: ${ids.filter(id => !found.has(id)).join(', ')}`,
    })
  }
  return rows.map(r => r.id)
}

router.get(
  '/',
  validate(listQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const { bgId } = req.validatedQuery
    const rows = await prisma.alert.findMany({
      where: scopedWhere('alert', req.scope, bgId ? { bgId } : null),
      orderBy: { name: 'asc' },
      include: ALERT_INCLUDE,
    })
    res.json({ data: rows.map(publicAlert) })
  })
)

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const row = await findScopedOrThrow('alert', req.params.id, req.scope, {
      include: ALERT_INCLUDE,
    })
    res.json({ data: publicAlert(row) })
  })
)

router.post(
  '/',
  validate(createSchema),
  asyncHandler(async (req, res) => {
    assertCanWrite(req.scope, 'alert')
    const bg = await assertWritableParent(req.scope, 'bg', req.body.bgId)
    assertConsistent(req.body)
    const params = cleanParams(req.body)
    await assertGeofences(bg.id, params)

    // Cleared, not stored, when the mode is "all" — see the note at the top.
    const vehicleIds = req.body.allVehicles ? [] : await resolveVehicles(bg.id, req.body.vehicleIds)

    const row = await prisma.alert.create({
      data: {
        name: req.body.name,
        type: req.body.type,
        severity: req.body.severity,
        params,
        emails: req.body.emails,
        bgId: bg.id,
        allVehicles: req.body.allVehicles,
        minTemp: req.body.minTemp,
        maxTemp: req.body.maxTemp,
        notify: req.body.notify ?? undefined,
        status: req.body.status,
        vehicles: { create: vehicleIds.map(vehicleId => ({ vehicleId })) },
      },
      include: ALERT_INCLUDE,
    })
    res.status(201).json({ data: publicAlert(row) })
  })
)

router.put(
  '/:id',
  validate(updateSchema),
  asyncHandler(async (req, res) => {
    assertCanWrite(req.scope, 'alert')
    const existing = await findScopedOrThrow('alert', req.params.id, req.scope)
    assertConsistent(req.body)
    const params = cleanParams(req.body)
    await assertGeofences(existing.bgId, params)

    const vehicleIds = req.body.allVehicles
      ? []
      : await resolveVehicles(existing.bgId, req.body.vehicleIds)

    const row = await prisma.$transaction(async tx => {
      await tx.alertVehicle.deleteMany({ where: { alertId: existing.id } })
      // A changed rule starts over: what the engine remembered under the old
      // settings (inside which fence, over which limit) no longer applies.
      // What it had open ends here, rather than staying "going on" for ever.
      await endOpenEpisodes(existing.id, undefined, tx)
      await tx.alertState.deleteMany({ where: { alertId: existing.id } })
      if (vehicleIds.length) {
        await tx.alertVehicle.createMany({
          data: vehicleIds.map(vehicleId => ({ alertId: existing.id, vehicleId })),
        })
      }
      return tx.alert.update({
        where: { id: existing.id },
        data: {
          name: req.body.name,
          type: req.body.type,
          severity: req.body.severity,
          params,
          emails: req.body.emails,
          allVehicles: req.body.allVehicles,
          minTemp: req.body.minTemp,
          maxTemp: req.body.maxTemp,
          notify: req.body.notify ?? undefined,
          status: req.body.status,
        },
        include: ALERT_INCLUDE,
      })
    })

    res.json({ data: publicAlert(row) })
  })
)

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    assertCanWrite(req.scope, 'alert')
    const existing = await findScopedOrThrow('alert', req.params.id, req.scope)
    // Its history stays (alertId set null); what it had open is ended first.
    await endOpenEpisodes(existing.id)
    await prisma.alert.delete({ where: { id: existing.id } })
    res.json({ data: { id: existing.id } })
  })
)

export default router
