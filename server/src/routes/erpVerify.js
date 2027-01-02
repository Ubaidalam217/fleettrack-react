/**
 * POST /api/erp/verify — the ERP asks whether an email + password may sign in
 * to the ERP, and with which role and modules.
 *
 * Server to server only. The ERP runs on the same machine and calls
 * 127.0.0.1:4000, but nginx also exposes /api to the internet, so the route is
 * locked by a shared secret:
 *
 *   - ERP_SHARED_TOKEN unset (or too short) → 404 for every request. The route
 *     behaves as if it did not exist and never authenticates anybody.
 *   - X-ERP-Token compared in constant time (both sides hashed first, so the
 *     comparison does not leak the token's length either).
 *
 * Every refusal after the token check (unknown email, wrong password, inactive
 * account, no ERP access, still on a handed-over password, bad body) is the
 * same 401 { ok: false }, and the password is checked even when there is no
 * such account, against a dummy hash of the real cost, so neither the body nor
 * the timing tells which accounts exist.
 *
 * Rate limits (failed attempts only, so a person who signs in correctly is never
 * counted): per email, and per end-user IP. The end-user IP comes from the ERP
 * in X-ERP-Client-IP and is trusted only after the token has been checked;
 * without it every ERP sign-in would share 127.0.0.1 and one bucket. A third
 * limiter counts token failures per caller IP.
 *
 * Changes made in FleetmaxX (access off, role or modules changed, account set
 * Inactive or deleted, password changed) apply at the account's next ERP
 * sign-in; this endpoint is only asked at sign-in.
 *
 * POST /api/erp/redeem (the sidebar's ERP entry, routes/erpLaunch.js) is mounted
 * here too, behind the same token check and token-failure limiter.
 *
 * Never logged: the password, the token, or an email that matches no account
 * (it is often a password typed into the wrong box). Failures are written as
 * one JSON line (event erp_verify_failed) for the audit trail.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import rateLimit, { ipKeyGenerator } from 'express-rate-limit'
import prisma from '../prisma.js'
import env from '../env.js'
import { hashPassword, verifyPassword } from '../lib/password.js'
import { normalizeEmail } from '../lib/text.js'
import { ERP_ROLES, erpModulesFor } from '../lib/erpModules.js'
import { erpClientIp, redeemHandler } from './erpLaunch.js'
import { erpFlagAllowed } from '../lib/erpAccess.js'
import { erpProfileFor } from '../lib/ggbProfile.js'

/** Shorter than this is treated as unset: a guessable token is no lock. */
export const ERP_TOKEN_MIN_LENGTH = 32

/** Read at request time, so the token can be rotated by a restart only. */
function sharedToken() {
  const t = String(process.env.ERP_SHARED_TOKEN ?? '').trim()
  return t.length >= ERP_TOKEN_MIN_LENGTH ? t : null
}

/**
 * The reason the ERP may show for a refusal that came AFTER a correct password, or null for the plain refusal.
 * A Super Admin does not sign in to the ERP with a password (the sidebar's ERP entry signs it in), so that case
 * gets its own hint instead of "no access".
 */
export function erpRefusalHint(reason, user) {
  if (reason === 'must_change_password' || reason === 'inactive') return reason
  if (reason === 'no_erp_access' && user?.role === 'SUPER_ADMIN') return 'super_admin_use_button'
  if (reason === 'no_erp_access' || reason === 'not_ggb' || reason === 'no_erp_role') return 'no_erp_access'
  return null
}

const digest = v => createHash('sha256').update(String(v), 'utf8').digest()

export function tokenMatches(given, expected) {
  if (typeof given !== 'string' || !given || !expected) return false
  return timingSafeEqual(digest(given), digest(expected))
}

const FAIL = { ok: false }

/** One audit line per refusal. Never the password or the token. */
function audit(req, reason, email, known) {
  if (env.isTest) return
  const line = {
    event: 'erp_verify_failed',
    reason,
    // An email that matches no account is not written out: people type their
    // password into the email box. A short hash still lets repeats be grouped.
    email: known ? email : undefined,
    emailHash: !known && email ? digest(email).toString('hex').slice(0, 12) : undefined,
    clientIp: clientIpOf(req),
    at: new Date().toISOString(),
  }
  console.warn(JSON.stringify(line))
}

/** The end user's IP as the ERP saw it, else the caller's. */
const clientIpOf = erpClientIp

/** A bcrypt hash at the real cost, made once, for accounts that do not exist. */
let dummyHash = null
function getDummyHash() {
  dummyHash ??= hashPassword(randomBytes(24).toString('hex'))
  return dummyHash
}

const WINDOW_MS = 15 * 60 * 1000
export const ERP_VERIFY_LIMITS = Object.freeze({ perEmail: 10, perIp: 30, badToken: 20, redeemPerIp: 30, windowMs: WINDOW_MS })

/**
 * @param {object} [opts]
 * @param {{perEmail:number, perIp:number, badToken:number, redeemPerIp?:number, windowMs:number}|null} [opts.limits]
 *   The limits; omitted means ERP_VERIFY_LIMITS. Under NODE_ENV=test the
 *   limiters are off unless a test passes limits explicitly.
 */
export function createErpVerifyRouter({ limits } = {}) {
  const router = Router()
  const active = limits ?? ERP_VERIFY_LIMITS
  const skipLimits = env.isTest && !limits
  const limited = (_req, res) => res.status(429).json(FAIL)

  // Token failures, per caller IP. Only requests that fail the token check count.
  const badTokenLimiter = rateLimit({
    windowMs: active.windowMs,
    limit: active.badToken,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => skipLimits,
    skipSuccessfulRequests: true,
    requestWasSuccessful: (_req, res) => res.locals.erpTokenOk === true,
    keyGenerator: req => `erp-token|${ipKeyGenerator(req.ip ?? '')}`,
    handler: limited,
  })

  const failedOnly = {
    windowMs: active.windowMs,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => skipLimits,
    // A 200 is a correct sign-in and is not counted; every refusal is.
    skipSuccessfulRequests: true,
    handler: limited,
  }
  const perEmailLimiter = rateLimit({
    ...failedOnly,
    limit: active.perEmail,
    keyGenerator: req => `erp-email|${normalizeEmail(typeof req.body?.email === 'string' ? req.body.email : '')}`,
  })
  const perIpLimiter = rateLimit({
    ...failedOnly,
    limit: active.perIp,
    keyGenerator: req => `erp-ip|${ipKeyGenerator(clientIpOf(req) ?? '')}`,
  })

  // Not configured: the route does not exist.
  router.use((req, res, next) => {
    if (!sharedToken()) {
      return res.status(404).json({ error: { message: `No route for ${req.method} ${req.originalUrl}` } })
    }
    next()
  })

  const tokenCheck = (req, res, next) => {
    if (!tokenMatches(req.get('x-erp-token'), sharedToken())) {
      audit(req, 'bad_token', null, false)
      return res.status(401).json(FAIL)
    }
    res.locals.erpTokenOk = true
    next()
  }

  // The sidebar's ERP entry (routes/erpLaunch.js): the ERP redeems a one-time
  // ticket. Same token, same token-failure limiter; failed redeems are also
  // counted per end-user IP (a ticket is 32 random bytes, so this only stops noise).
  const redeemIpLimiter = rateLimit({
    ...failedOnly,
    limit: active.redeemPerIp ?? ERP_VERIFY_LIMITS.redeemPerIp,
    keyGenerator: req => `erp-redeem-ip|${ipKeyGenerator(erpClientIp(req) ?? '')}`,
  })
  router.post('/redeem', badTokenLimiter, tokenCheck, redeemIpLimiter, redeemHandler)

  router.post(
    '/verify',
    badTokenLimiter,
    tokenCheck,
    perIpLimiter,
    perEmailLimiter,
    async (req, res, next) => {
      try {
        const rawEmail = req.body?.email
        const password = req.body?.password
        const email = typeof rawEmail === 'string' ? normalizeEmail(rawEmail) : ''
        // A malformed body is refused like a wrong password: no 400 that would
        // read differently. 1024 caps the bcrypt input (it uses 72 bytes anyway).
        const shapeOk =
          email.length > 0 && email.length <= 320 &&
          typeof password === 'string' && password.length > 0 && password.length <= 1024

        const user = shapeOk
          ? await prisma.user.findUnique({
              where: { email },
              select: {
                email: true, passwordHash: true, status: true, mustChangePassword: true,
                shortName: true, erpAccess: true, erpRole: true, erpModules: true,
                role: true, ggbId: true,
              },
            })
          : null

        // Always one bcrypt comparison at the real cost, account or not.
        const passwordOk = await verifyPassword(
          shapeOk ? password : 'x',
          user?.passwordHash ?? (await getDummyHash())
        )

        let reason = null
        if (!shapeOk) reason = 'bad_request'
        else if (!user) reason = 'no_account'
        else if (!passwordOk) reason = 'bad_password'
        else if (user.status !== 'Active') reason = 'inactive'
        // ERP access is for GGB accounts only (lib/erpAccess.js); a flag left on
        // any other role is read as off. A Super Admin keeps today's rule here:
        // its stored flag decides, as no form can set one.
        else if (user.role !== 'SUPER_ADMIN' && !erpFlagAllowed(user.role)) reason = 'not_ggb'
        else if (user.erpAccess !== true) reason = 'no_erp_access'
        // A handed-over password (new account, or reset by an admin) is known to
        // whoever handed it over; it opens nothing in the ERP until changed.
        else if (user.mustChangePassword) reason = 'must_change_password'
        else if (!ERP_ROLES.includes(user.erpRole)) reason = 'no_erp_role'

        if (reason) {
          audit(req, reason, email, !!user)
          // A password typed CORRECTLY but refused anyway: say why, so the person can fix it instead of retyping.
          // Said only after a right password (an unknown email or a wrong password stays the plain refusal), and
          // the same person can already sign in to FleetmaxX with it, so this teaches nobody anything new.
          const shown = erpRefusalHint(reason, user)
          if (shown) return res.status(401).json({ ...FAIL, reason: shown })
          return res.status(401).json(FAIL)
        }

        res.set('Cache-Control', 'no-store')
        res.json({
          ok: true,
          email: user.email,
          name: user.shortName || user.email,
          role: user.erpRole,
          modules: erpModulesFor(user.erpRole, user.erpModules),
          // The GGB company profile the ERP prints for this account, or null
          // for its own default company (lib/ggbProfile.js).
          profile: await erpProfileFor(user),
        })
      } catch (err) {
        next(err)
      }
    }
  )

  // Any other method or path under /api/erp: the same generic refusal.
  router.use((_req, res) => res.status(404).json(FAIL))

  return router
}

export default createErpVerifyRouter
