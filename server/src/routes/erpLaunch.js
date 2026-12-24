/**
 * The sidebar's ERP entry: sign the FleetmaxX account straight into the ERP,
 * with no second login and without any password leaving FleetmaxX.
 *
 *   1. POST /api/erp-launch (this file, a normal signed-in request). For an
 *      account lib/erpAccess.js lets through, makes a one-time ticket (32 random
 *      bytes) and answers { action, ticket }: the ERP address to post it to.
 *      Only the SHA-256 of the ticket is stored (ErpLaunchTicket), bound to the
 *      account, valid for ERP_LAUNCH_TTL_MS.
 *   2. The browser posts the ticket to the ERP in a form body (never a URL, so
 *      it is in no address bar, history or Referer).
 *   3. The ERP asks POST /api/erp/redeem (mounted in routes/erpVerify.js, behind
 *      the same X-ERP-Token as /verify, server to server). One UPDATE marks the
 *      ticket used only if it is unused and unexpired, so a ticket opens the ERP
 *      once and a replay or a late one is refused. The account is checked again
 *      at that moment and the answer is the same shape as /verify, plus
 *      superAdmin (see lib/erpAccess.js). Both carry `profile`: the GGB company
 *      profile the ERP prints for the account (lib/ggbProfile.js), or null.
 *
 * Not under /api/erp/: the public FleetmaxX site closes that path in nginx
 * (the ERP's deploy/enable_fleetmax_login.sh), and the browser needs this one.
 *
 * ERP_SSO_URL is where the browser posts the ticket (the ERP's
 * /api/auth/fleetmax-sso). Without it, or without ERP_SHARED_TOKEN, a launch
 * answers 503 "ERP is not available right now".
 *
 * Never logged: the ticket or its hash. One JSON line per launch and per
 * redeem (event erp_launch / erp_redeem) with a reason code.
 */

import { createHash, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import { Router } from 'express'
import rateLimit from 'express-rate-limit'
import prisma from '../prisma.js'
import env from '../env.js'
import { asyncHandler } from '../lib/http.js'
import { erpIdentity, erpRefusal } from '../lib/erpAccess.js'
import { erpProfileFor } from '../lib/ggbProfile.js'

export const ERP_LAUNCH_TTL_MS = 60_000
/** Tickets are kept this long after they expire (for the redeem's reason code), then deleted. */
const KEEP_AFTER_EXPIRY_MS = 60 * 60 * 1000
export const ERP_LAUNCH_LIMITS = Object.freeze({ perUser: 10, windowMs: 60_000 })

export const NO_ERP_ACCESS = 'You do not have ERP access'
export const ERP_UNAVAILABLE = 'ERP is not available right now'

/** 32 bytes in base64url, no padding. */
const TICKET_RE = /^[A-Za-z0-9_-]{43}$/

export const ticketHash = ticket => createHash('sha256').update(String(ticket), 'utf8').digest('hex')

/** The ERP's sign-in address for tickets, or null when unset or not a URL. */
export function erpSsoUrl() {
  const raw = String(process.env.ERP_SSO_URL ?? '').trim()
  if (!raw) return null
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    if (u.username || u.password) return null
    return u.toString()
  } catch {
    return null
  }
}

/** Same rule as routes/erpVerify.js: shorter than 32 characters counts as unset. */
const erpConfigured = () => String(process.env.ERP_SHARED_TOKEN ?? '').trim().length >= 32 && !!erpSsoUrl()

function audit(event, fields) {
  if (env.isTest) return
  console.warn(JSON.stringify({ event, ...fields, at: new Date().toISOString() }))
}

/**
 * @param {object} [opts]
 * @param {{perUser:number, windowMs:number}} [opts.limits] Off under NODE_ENV=test
 *   unless a test passes limits explicitly.
 */
export function createErpLaunchRouter({ limits } = {}) {
  const router = Router()
  const active = limits ?? ERP_LAUNCH_LIMITS
  const skipLimits = env.isTest && !limits

  router.post(
    '/',
    rateLimit({
      windowMs: active.windowMs,
      limit: active.perUser,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      skip: () => skipLimits,
      // Mounted after requireAuth, so there is always an account to key on.
      keyGenerator: req => `erp-launch|${req.user.id}`,
      handler: (_req, res) => res.status(429).json({ error: { message: 'Too many attempts. Try again in a minute.' } }),
    }),
    asyncHandler(async (req, res) => {
      res.set('Cache-Control', 'no-store')
      const user = req.user
      const refusal = erpRefusal(user)
      if (refusal) {
        audit('erp_launch', { result: 'refused', reason: refusal, userId: user?.id })
        return res.status(403).json({ error: { message: NO_ERP_ACCESS, code: 'NO_ERP_ACCESS' } })
      }
      // Answered here rather than thrown: the error handler would log a 503 as a
      // crash and, in production, replace the message with "Internal server error".
      if (!erpConfigured()) {
        audit('erp_launch', { result: 'refused', reason: 'not_configured', userId: user.id })
        return res.status(503).json({ error: { message: ERP_UNAVAILABLE, code: 'ERP_UNAVAILABLE' } })
      }

      const ticket = randomBytes(32).toString('base64url')
      const now = Date.now()
      const [, row] = await prisma.$transaction([
        prisma.erpLaunchTicket.deleteMany({ where: { expiresAt: { lt: new Date(now - KEEP_AFTER_EXPIRY_MS) } } }),
        prisma.erpLaunchTicket.create({
          data: { tokenHash: ticketHash(ticket), userId: user.id, expiresAt: new Date(now + ERP_LAUNCH_TTL_MS) },
          select: { id: true },
        }),
      ])
      audit('erp_launch', { result: 'issued', userId: user.id, ticketId: row.id })
      res.json({ data: { action: erpSsoUrl(), ticket, expiresInSeconds: ERP_LAUNCH_TTL_MS / 1000 } })
    })
  )

  return router
}

/** The end user's IP as the ERP saw it (X-ERP-Client-IP, trusted after the token check), else the caller's. */
export function erpClientIp(req) {
  const h = String(req.get('x-erp-client-ip') ?? '').trim()
  return h && h.length <= 64 && isIP(h) ? h : req.ip
}

const REFUSED = { ok: false }

/**
 * POST /api/erp/redeem { ticket } → the /verify answer for the ticket's account.
 * Mounted by routes/erpVerify.js after its token check. Every refusal is the
 * same 401 { ok: false }.
 */
export async function redeemHandler(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store')
    const ticket = req.body?.ticket
    const refuse = (reason, userId) => {
      audit('erp_redeem', { result: 'refused', reason, userId, clientIp: erpClientIp(req) })
      return res.status(401).json(REFUSED)
    }
    if (typeof ticket !== 'string' || !TICKET_RE.test(ticket)) return refuse('bad_request')

    const tokenHash = ticketHash(ticket)
    const now = new Date()
    // The check and the claim in one statement: two redeems of one ticket
    // cannot both see it unused.
    const claimed = await prisma.erpLaunchTicket.updateMany({
      where: { tokenHash, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    })
    const row = await prisma.erpLaunchTicket.findUnique({
      where: { tokenHash },
      select: {
        id: true, usedAt: true, expiresAt: true,
        user: {
          select: {
            id: true, email: true, role: true, status: true, mustChangePassword: true,
            shortName: true, erpAccess: true, erpRole: true, erpModules: true, ggbId: true,
          },
        },
      },
    })
    if (claimed.count !== 1) {
      if (!row) return refuse('unknown_ticket')
      return refuse(row.usedAt ? 'replayed' : 'expired', row.user?.id)
    }
    // Checked again now: access switched off, the account set Inactive or its
    // password reset in the seconds since the launch all count.
    const refusal = erpRefusal(row?.user)
    if (refusal) return refuse(refusal, row?.user?.id)

    // The GGB company profile the ERP prints for this account (null: its default).
    const profile = await erpProfileFor(row.user)
    audit('erp_redeem', { result: 'ok', userId: row.user.id, ticketId: row.id, clientIp: erpClientIp(req) })
    res.json(erpIdentity(row.user, profile))
  } catch (err) {
    next(err)
  }
}

export default createErpLaunchRouter
