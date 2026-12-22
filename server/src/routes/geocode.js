/**
 * POST /api/geocode/reverse — addresses for report points, from the shared
 * cache plus a bounded number of live lookups (lib/geocoder.js).
 *
 * Body: { points: [{ lat, lng }], resolve?: number }
 *   resolve = how many cache misses to look up live in THIS call (0-50). The
 *   browser asks with 0 first — every cached address comes back at once — then
 *   pages through the misses in small batches so it can show progress, and the
 *   report stays downloadable throughout.
 *
 * Any signed-in user may call it: a coordinate-to-street lookup reveals nothing
 * about any tenant, and the points sent are ones the caller already holds.
 *
 * GET /api/geocode/search?q= — the forward search (below); signed in too, and
 * for the same reason open to any screen that plans on a map.
 */

import { Router } from 'express'
import { z } from 'zod'
import rateLimit from 'express-rate-limit'
import env from '../env.js'
import { asyncHandler, HttpError } from '../lib/http.js'
import { reverseGeocodePoints, searchPlaces } from '../lib/geocoder.js'
import { validate } from '../middleware/validate.js'

const router = Router()

/**
 * GET /api/geocode/search?q= — places for an address or place name typed in
 * New Journey's map search (owner 2026-12-22), UAE first. One search per Enter
 * or button press (no autocomplete: the public Nominatim's policy), so a person
 * needs a handful a minute; the limit is per account.
 * Answers { data: [{ name, address, lat, lng }] }.
 */
const searchSchema = z.object({
  q: z.string({ error: 'Type an address or a place' }).trim().min(2, 'Type at least 2 letters').max(120, 'Too long'),
})

const searchLimiter = rateLimit({
  windowMs: 60_000,
  max: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => env.isTest,
  keyGenerator: req => `geosearch:${req.user?.id ?? 'anon'}`,
  validate: { keyGeneratorIpFallback: false },
  message: { error: { message: 'Too many searches. Try again in a minute.' } },
})

router.get(
  '/search',
  searchLimiter,
  validate(searchSchema, 'query'),
  asyncHandler(async (req, res) => {
    let places
    try {
      places = await searchPlaces(req.validatedQuery.q)
    } catch {
      throw new HttpError(503, 'The address search did not answer. Try again, or click the map.')
    }
    res.set('Cache-Control', 'no-store')
    res.json({ data: places })
  })
)

const point = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
})

const reverseSchema = z.object({
  points: z.array(point).min(1).max(2000),
  resolve: z.number().int().min(0).max(50).default(0),
})

router.post(
  '/reverse',
  validate(reverseSchema),
  asyncHandler(async (req, res) => {
    const { points, resolve } = req.body
    const result = await reverseGeocodePoints(points, { resolve })
    res.json({ data: result })
  })
)

export default router
