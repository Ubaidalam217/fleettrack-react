/**
 * /api/reports — report figures the server has already computed.
 *
 * GET /api/reports/daywise?year=2026&month=10
 *   → { data: { year, month, devices: [{ deviceId, distanceKm[], ignitionSec[],
 *       totalKm, totalSec }], missingDays: ["2026-10-29", ...], capped } }
 *
 * The figures come from lib/dailyUsage.js's DailyUsage table, so the answer is
 * one query however long the month. Scoped to the caller's Flespi devices with
 * the same buildAcl() the Flespi proxy uses, so a report shows exactly the
 * vehicles the Live Map does.
 *
 * `missingDays` lists days not computed yet (a month older than the backfill
 * window, or a server that has just started). They are queued for the job, and
 * the browser fills them in itself meanwhile — so the report is never wrong,
 * only occasionally not instant.
 */

import { Router } from 'express'
import { z } from 'zod'
import { asyncHandler } from '../lib/http.js'
import { buildAcl } from '../lib/flespiGrant.js'
import { readMonth, requestDays } from '../lib/dailyUsage.js'
import { uffizioDaywise } from '../lib/uffizioReports.js'
import { validate } from '../middleware/validate.js'
import { cachedResponse } from '../lib/responseCache.js'

const router = Router()

/** The whole-fleet Uffizio month: fresh 5 minutes, then served at once for up to 10 more while it is rebuilt. */
const DAYWISE_TTL_MS = 5 * 60_000
const DAYWISE_STALE_MS = 10 * 60_000

const monthQuery = z.object({
  year: z.coerce.number().int().min(2020).max(2100),
  month: z.coerce.number().int().min(1).max(12),
})

router.get(
  '/daywise',
  validate(monthQuery, 'query'),
  asyncHandler(async (req, res) => {
    const { year, month } = req.validatedQuery
    const { deviceIds } = await buildAcl(req.scope)
    const result = await readMonth(year, month, deviceIds)
    if (result.missingDays.length) requestDays(result.missingDays)
    res.set('Cache-Control', 'no-store')
    res.json({ data: { year, month, ...result } })
  })
)

/**
 * GET /api/reports/uffizio-daywise?year=2026&month=11
 *   → { data: { year, month, devices: [{ deviceId: "uffizio:<vehicleId>",
 *       distanceKm[], ignitionSec[], estimatedKm[], samplesPerDay[], totalKm,
 *       totalSec, totalEstimatedKm, noData }], capped } }
 *
 * The Uffizio vehicles' months (client, 2026-11-26), from their own samples
 * (lib/uffizioReports.js), scoped like every vehicle read.
 */
// Optional: only these vehicles (ids, comma separated), the report's selection.
const uffizioMonthQuery = monthQuery.extend({
  vehicleIds: z.string().trim().regex(/^[A-Za-z0-9_-]+(,[A-Za-z0-9_-]+)*$/).max(4000).optional(),
})

router.get(
  '/uffizio-daywise',
  validate(uffizioMonthQuery, 'query'),
  asyncHandler(async (req, res) => {
    const { year, month, vehicleIds } = req.validatedQuery
    res.set('Cache-Control', 'no-store')
    // A report's own selection (vehicleIds) is always worked out as before. The
    // whole-fleet answer, which is what the Dashboard asks for in one call, is
    // kept in server memory per account and month (lib/responseCache.js): it
    // takes a while to build, and a month's distance moves slowly. A cached
    // answer says so in `cachedAt`.
    if (vehicleIds) {
      res.json({ data: await uffizioDaywise(req.scope, year, month, undefined, vehicleIds.split(',')) })
      return
    }
    const { value, cachedAt } = await cachedResponse(
      'uffizio-daywise', req.scope, `${year}-${month}`,
      { ttlMs: DAYWISE_TTL_MS, staleMs: DAYWISE_STALE_MS },
      () => uffizioDaywise(req.scope, year, month),
    )
    res.json({ data: { ...value, cachedAt: new Date(cachedAt).toISOString() } })
  })
)

export default router
