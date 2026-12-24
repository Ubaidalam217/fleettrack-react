/**
 * /api/ggbs/:id/profile — the company profile a GGB prints on its ERP documents
 * (lib/ggbProfile.js). Mounted inside routes/ggbs.js.
 *
 *   GET     the profile, or { configured: false } and blanks when none is saved
 *   PUT     replace every text field; `logo`, `stamp`, `signature`, each: omitted keeps
 *           it, null removes it, a data: URL (PNG or JPEG) replaces it
 *   DELETE  remove the saved profile (the GGB then prints its name only)
 *
 * SUPER ADMIN ONLY, on the server: every other role, the GGB's own admin
 * included, gets 403 before anything is read. The owner's rule (2026-12-24):
 * only a Super Admin may view or change what a GGB prints as its legal identity.
 *
 * A change reaches the ERP at the GGB account's next ERP sign-in, because the
 * profile travels inside the /api/erp/verify and /api/erp/redeem answers.
 */

import { Router } from 'express'
import prisma from '../prisma.js'
import { asyncHandler, HttpError } from '../lib/http.js'
import { findScopedOrThrow, ROLES } from '../lib/scope.js'
import { requireRole } from '../middleware/auth.js'
import { validate } from '../middleware/validate.js'
import {
  LogoError,
  PROFILE_FIELDS,
  PROFILE_IMAGES,
  clearedImageColumns,
  imageColumns,
  parseImageDataUrl,
  profileBodySchema,
  profileToApi,
} from '../lib/ggbProfile.js'

const router = Router()
const superAdminOnly = requireRole(ROLES.SUPER_ADMIN)

const GGB_SELECT = { id: true, name: true }

async function readProfile(ggbId) {
  return prisma.ggbProfile.findUnique({ where: { ggbId } })
}

router.get(
  '/:id/profile',
  superAdminOnly,
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const ggb = await findScopedOrThrow('ggb', req.params.id, req.scope, { select: GGB_SELECT })
    res.json({ data: profileToApi(ggb, await readProfile(ggb.id)) })
  })
)

router.put(
  '/:id/profile',
  superAdminOnly,
  validate(profileBodySchema),
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const ggb = await findScopedOrThrow('ggb', req.params.id, req.scope, { select: GGB_SELECT })

    // The logo, stamp and signature: omitted keeps, null removes, a data: URL replaces.
    const images = {}
    for (const { key, prefix, label } of PROFILE_IMAGES) {
      const v = req.body[key]
      if (v === null) Object.assign(images, clearedImageColumns(prefix))
      else if (typeof v === 'string') {
        try {
          Object.assign(images, imageColumns(prefix, parseImageDataUrl(v, label)))
        } catch (err) {
          if (err instanceof LogoError) throw new HttpError(err.status, err.message, { [key]: err.message })
          throw err
        }
      }
    }

    const fields = Object.fromEntries(PROFILE_FIELDS.map(k => [k, req.body[k]]))
    const data = { ...fields, ...images, updatedBy: req.user.email }
    const row = await prisma.ggbProfile.upsert({
      where: { ggbId: ggb.id },
      create: { ggbId: ggb.id, ...data },
      update: data,
    })
    res.json({ data: profileToApi(ggb, row) })
  })
)

router.delete(
  '/:id/profile',
  superAdminOnly,
  asyncHandler(async (req, res) => {
    const ggb = await findScopedOrThrow('ggb', req.params.id, req.scope, { select: GGB_SELECT })
    await prisma.ggbProfile.deleteMany({ where: { ggbId: ggb.id } })
    res.json({ data: profileToApi(ggb, null) })
  })
)

export default router
