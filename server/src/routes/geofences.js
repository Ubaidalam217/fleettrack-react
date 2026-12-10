/**
 * /api/geofences — named map shapes over a BG's territory (the reference
 * system's "Address" and "Geofence" screens, one table — see the Geofence
 * model's own comment in schema.prisma for why).
 *
 * The geometry fields are deliberately NOT validated per-field by zod: which
 * ones even apply depends on `shape`, and "points required when shape is
 * POLYGON" is not expressible as one field's schema. assertValidGeometry() in
 * lib/geofences.js does that pass once the shape-agnostic shape has already
 * been checked here.
 */

import { Router } from 'express'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import prisma from '../prisma.js'
import { asyncHandler, badRequest } from '../lib/http.js'
import { optionalNumber, optionalText, requiredId, requiredText } from '../lib/fields.js'
import { assertNameFree, assertValidGeometry } from '../lib/geofences.js'
import {
  assertCanWrite,
  assertWritableParent,
  bgWhere,
  findScopedOrThrow,
  ownsGeofenceBg,
  scopedWhere,
} from '../lib/scope.js'
import { validate } from '../middleware/validate.js'

const router = Router()

const point = z.object({ lat: z.number(), lng: z.number() })

const geofenceFields = {
  name: requiredText('Name'),
  kind: z.enum(['GEOFENCE', 'ADDRESS'], { error: 'Kind must be GEOFENCE or ADDRESS' }),
  shape: z.enum(['POLYGON', 'CIRCLE'], { error: 'Shape must be POLYGON or CIRCLE' }),
  // "" / undefined → null for every optional geometry field below, mirroring
  // optionalId()/optionalText() — a POLYGON row simply omits the circle fields
  // and vice versa, and a stray "" must not become a bogus 0.
  points: z.union([z.array(point), z.null()]).default(null),
  centerLat: z.union([z.number(), z.null()]).default(null),
  centerLng: z.union([z.number(), z.null()]).default(null),
  radius: z.union([z.number(), z.null()]).default(null),
  category: optionalText(60),
  color: optionalText(20),
  description: optionalText(2000),
  active: z.boolean().default(true),
  // Speed limit inside the zone and the grace before it is a violation.
  speedLimitKmh: optionalNumber()
    .refine(v => v === null || (Number.isInteger(v) && v >= 1 && v <= 300), 'A whole number from 1 to 300 km/h'),
  speedGraceSec: optionalNumber()
    .refine(v => v === null || (Number.isInteger(v) && v >= 0 && v <= 3600), 'Whole seconds, 0 to 3600')
    .transform(v => v ?? 0),
}

// Other BGs to share the zone with (client, 2026-12-10). Optional on both:
// a PUT without it leaves the shares as they are (older clients, the app).
const sharedBgIds = z.array(z.string().trim().min(1)).max(500).optional()

const createSchema = z.object({ bgId: requiredId('Business Group'), ...geofenceFields, sharedBgIds })
const updateSchema = z.object({ ...geofenceFields, sharedBgIds })

const listQuerySchema = z.object({
  bgId: z.string().trim().min(1).optional(),
  kind: z.enum(['GEOFENCE', 'ADDRESS']).optional(),
})

const INCLUDE = {
  bg: { select: { id: true, name: true, ggbId: true, groupId: true } },
  shares: { select: { bg: { select: { id: true, name: true } } } },
}

/**
 * The response row: the stored fields plus `bg` {id,name}, `createdByName`,
 * `sharedWith` (only the BGs the caller may see — never another tenant's
 * names) and `shared` (true = owned by a BG outside the caller's own side, so
 * read-only here).
 */
function present(row, scope, visibleBgIds) {
  const { shares, bg, ...rest } = row
  return {
    ...rest,
    bg: bg ? { id: bg.id, name: bg.name } : null,
    createdByName: row.createdByName ?? null,
    sharedWith: (shares ?? []).map(s => s.bg).filter(b => visibleBgIds.has(b.id)).sort((a, b) => a.name.localeCompare(b.name)),
    shared: !ownsGeofenceBg(scope, bg),
  }
}

async function visibleBgIdsOf(scope) {
  const rows = await prisma.businessGroup.findMany({ where: bgWhere(scope), select: { id: true } })
  return new Set(rows.map(r => r.id))
}

/** The BG ids a share may name: every one must be in the caller's own scope. */
async function checkShareTargets(scope, ids, ownerBgId, visible) {
  if (ids === undefined) return undefined
  const want = [...new Set(ids)].filter(id => id !== ownerBgId)
  const bad = want.filter(id => !visible.has(id))
  if (bad.length) throw badRequest('You can only share with business groups you can see', { sharedBgIds: 'Not in your business groups' })
  return want
}

/** Replace the share set — but only the part the caller can see; shares made by someone above stay. */
async function replaceShares(tx, geofenceId, want, visible) {
  await tx.geofenceShare.deleteMany({ where: { geofenceId, bgId: { in: [...visible], notIn: want } } })
  if (want.length) await tx.geofenceShare.createMany({ data: want.map(bgId => ({ geofenceId, bgId })), skipDuplicates: true })
}

router.get(
  '/',
  validate(listQuerySchema, 'query'),
  asyncHandler(async (req, res) => {
    const { bgId, kind } = req.validatedQuery
    // ?bgId= means "the zones this BG may use": its own and those shared to it.
    const [rows, visible] = await Promise.all([
      prisma.geofence.findMany({
        where: scopedWhere('geofence', req.scope, bgId ? { OR: [{ bgId }, { shares: { some: { bgId } } }] } : null, kind ? { kind } : null),
        orderBy: { name: 'asc' },
        include: INCLUDE,
      }),
      visibleBgIdsOf(req.scope),
    ])
    res.json({ data: rows.map(r => present(r, req.scope, visible)) })
  })
)

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const [row, visible] = await Promise.all([
      findScopedOrThrow('geofence', req.params.id, req.scope, { include: INCLUDE }),
      visibleBgIdsOf(req.scope),
    ])
    res.json({ data: present(row, req.scope, visible) })
  })
)

router.post(
  '/',
  validate(createSchema),
  asyncHandler(async (req, res) => {
    assertCanWrite(req.scope, 'geofence')
    const bg = await assertWritableParent(req.scope, 'bg', req.body.bgId)
    assertValidGeometry(req.body)
    await assertNameFree(bg.id, req.body.name)
    const visible = await visibleBgIdsOf(req.scope)
    const share = await checkShareTargets(req.scope, req.body.sharedBgIds, bg.id, visible)

    const row = await prisma.$transaction(async tx => {
      const created = await tx.geofence.create({
        data: { ...fields(req.body), bgId: bg.id, createdById: req.user?.id ?? null, createdByName: creatorName(req.user) },
      })
      if (share?.length) await replaceShares(tx, created.id, share, visible)
      return tx.geofence.findUnique({ where: { id: created.id }, include: INCLUDE })
    })
    res.status(201).json({ data: present(row, req.scope, visible) })
  })
)

router.put(
  '/:id',
  validate(updateSchema),
  asyncHandler(async (req, res) => {
    assertCanWrite(req.scope, 'geofence')
    // ownedGeofence: a zone shared INTO the caller's BG is read-only — 404.
    const existing = await findScopedOrThrow('ownedGeofence', req.params.id, req.scope)
    assertValidGeometry(req.body)
    await assertNameFree(existing.bgId, req.body.name, existing.id)
    const visible = await visibleBgIdsOf(req.scope)
    const share = await checkShareTargets(req.scope, req.body.sharedBgIds, existing.bgId, visible)

    const row = await prisma.$transaction(async tx => {
      await tx.geofence.update({ where: { id: existing.id }, data: fields(req.body) })
      if (share !== undefined) await replaceShares(tx, existing.id, share, visible)
      return tx.geofence.findUnique({ where: { id: existing.id }, include: INCLUDE })
    })
    res.json({ data: present(row, req.scope, visible) })
  })
)

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    assertCanWrite(req.scope, 'geofence')
    const existing = await findScopedOrThrow('ownedGeofence', req.params.id, req.scope)
    await prisma.geofence.delete({ where: { id: existing.id } })
    res.json({ data: { id: existing.id } })
  })
)

/** The creator's name as shown later — same rule as the other "by" columns. */
const creatorName = user => user?.shortName || user?.email || null

/**
 * Everything except bgId, which only a create may set.
 *
 * `points` is a Json? column: Prisma treats a plain JS `null` there as
 * ambiguous (it historically meant "leave this field alone" in some write
 * shapes) and Prisma.DbNull is the sentinel that unambiguously means "set the
 * column to SQL NULL" — which is what clearing it on a CIRCLE row requires.
 */
function fields(body) {
  return {
    name: body.name,
    kind: body.kind,
    shape: body.shape,
    points: body.shape === 'POLYGON' ? body.points : Prisma.DbNull,
    centerLat: body.shape === 'CIRCLE' ? body.centerLat : null,
    centerLng: body.shape === 'CIRCLE' ? body.centerLng : null,
    radius: body.shape === 'CIRCLE' ? body.radius : null,
    category: body.category,
    color: body.color,
    description: body.description,
    active: body.active,
    speedLimitKmh: body.speedLimitKmh,
    speedGraceSec: body.speedLimitKmh ? body.speedGraceSec : 0,
  }
}

export default router
