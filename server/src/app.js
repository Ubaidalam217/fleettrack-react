/**
 * The Express app, as a factory with no listen().
 *
 * Separated from index.js so the test suite can mount the real app through
 * supertest — same middleware, same error handling, same auth — instead of
 * testing a reassembled approximation of it. A bug in the mounting order is a bug
 * the tests should be able to catch.
 */

import express from 'express'
import helmet from 'helmet'
import cors from 'cors'
import morgan from 'morgan'
// ipKeyGenerator is a NAMED export; it is not a property of the default export.
import rateLimit, { ipKeyGenerator } from 'express-rate-limit'

import env from './env.js'
import { requireAuth, requirePasswordChanged } from './middleware/auth.js'
import { errorHandler, notFoundHandler } from './middleware/errors.js'

import healthRoutes from './routes/health.js'
import authRoutes from './routes/auth.js'
import passwordResetRoutes from './routes/passwordReset.js'
import meRoutes from './routes/me.js'
import ggbRoutes from './routes/ggbs.js'
import groupRoutes from './routes/groups.js'
import bgRoutes from './routes/bgs.js'
import branchRoutes from './routes/branches.js'
import vehicleRoutes from './routes/vehicles.js'
import vehicleDocumentRoutes from './routes/vehicleDocuments.js'
import userRoutes from './routes/users.js'
import alertRoutes from './routes/alerts.js'
import geofenceRoutes from './routes/geofences.js'
import flespiRoutes from './routes/flespi.js'
import geocodeRoutes from './routes/geocode.js'
import flespiProxyRoutes from './routes/flespiProxy.js'
import reportRoutes from './routes/reports.js'
import driverRoutes from './routes/drivers.js'
import expenseRoutes from './routes/expenses.js'
import { router as reminderRoutes, ruleRouter as reminderRuleRoutes } from './routes/reminders.js'
import { requireScreen, WRITE_SCREENS } from './lib/permissions.js'
import alertEventRoutes from './routes/alertEvents.js'
import vehicleMoveRoutes from './routes/vehicleMoves.js'
import vehicleShareRoutes from './routes/vehicleShares.js'
import assistantRoutes from './routes/assistant.js'
import avatarRoutes from './routes/avatars.js'
import driverPhotoRoutes from './routes/driverPhotos.js'
import nodeLogoRoutes from './routes/nodeLogos.js'
import driverPerformanceRoutes from './routes/driverPerformance.js'
import deviceSettingsRoutes from './routes/deviceSettings.js'
import { router as replayShareRoutes, publicRouter as publicReplayRoutes } from './routes/replayShares.js'
import { router as locationShareRoutes, publicRouter as publicLocationRoutes } from './routes/locationShares.js'
import ingestRoutes from './routes/ingest.js'
import appUpdateRoutes from './routes/appUpdates.js'
import liveRoutes from './routes/live.js'
import dataMonitorRoutes from './routes/dataMonitor.js'
import uffizioRoutes from './routes/uffizio.js'
import fuelRoutes from './routes/fuel.js'
import journeyRoutes from './routes/journeys.js'
import routeTemplateRoutes from './routes/routeTemplates.js'
import journeySettingRoutes from './routes/journeySettings.js'
import journeyAddressRoutes from './routes/journeyAddresses.js'
import journeyFormRoutes from './routes/journeyForms.js'
import journeyTemplateRoutes from './routes/journeyTemplates.js'
import routeOptimizationRoutes from './routes/routeOptimization.js'
import { publicRouter as publicJourneyRoutes } from './routes/journeyPublic.js'
import ticketRoutes from './routes/tickets.js'
import { createErpVerifyRouter } from './routes/erpVerify.js'
import { createErpLaunchRouter } from './routes/erpLaunch.js'
import { tagSource, tagUserSource } from './lib/requestSource.js'

/**
 * CORS, from FRONTEND_ORIGINS.
 *
 * An empty allowlist denies every browser origin rather than falling back to `*`:
 * a missing environment variable on a production deployment must not be the thing
 * that opens the API to any page on the internet. Requests with no Origin header
 * (curl, server-to-server, the Phase 4 inventory push) are unaffected — CORS is a
 * browser mechanism and refusing them here would buy nothing.
 */
function corsOptions() {
  const allowed = new Set(env.FRONTEND_ORIGINS)
  return {
    origin(origin, callback) {
      if (!origin || allowed.has(origin)) return callback(null, true)
      // 403, not the error handler's default 500: a foreign page is refused, nothing broke.
      const err = new Error('This origin is not allowed')
      err.status = 403
      callback(err)
    },
    credentials: true,
  }
}

/**
 * The login limiter's key: client IP plus the submitted email.
 *
 * ipKeyGenerator takes the IP STRING (express-rate-limit 8) and normalises IPv6
 * to a /56 prefix, so one client cannot sidestep the limit by walking through
 * the addresses of its own subnet. Handing it the request object instead made
 * every key "[object Object]|email": one bucket per email for the whole
 * internet, so anyone could lock a user out with ten wrong passwords.
 */
export function loginRateKey(req) {
  const ip = ipKeyGenerator(String(req.ip ?? ''))
  const email = String(req.body?.email ?? '').trim().toLowerCase()
  return `${ip}|${email}`
}


/**
 * @param {object} [opts]
 * @param {object} [opts.erpVerifyLimits] rate limits for /api/erp/verify
 *   (routes/erpVerify.js). Only tests pass it; they are off under test otherwise.
 * @param {object} [opts.erpLaunchLimits] rate limit for /api/erp-launch
 *   (routes/erpLaunch.js), the same way.
 */
export function createApp({ erpVerifyLimits, erpLaunchLimits } = {}) {
  const app = express()

  // The API is behind a proxy on DigitalOcean. Without this, express-rate-limit
  // sees the proxy's address for every request and rate-limits the whole world as
  // one client — which would turn ten bad logins into an outage.
  app.set('trust proxy', 1)
  app.disable('x-powered-by')

  app.use(helmet())
  app.use(cors(corsOptions()))
  // 100kb: the largest legitimate body here is a sub-user's screen-access map,
  // which is a few kilobytes. The default 100kb is already generous; stating it
  // keeps a future large-payload endpoint from being added by accident.
  // The one exception, stated here: a profile photo upload (base64, capped at
  // 512 KB of image in routes/me.js). Parsed first, so the 100kb parser below
  // sees an already-read body and leaves it alone.
  app.use('/api/me/avatar', express.json({ limit: '800kb' }))
  // Driver photos and scanned documents (5 MB each, base64).
  app.use('/api/drivers', express.json({ limit: '8mb' }))
  app.use('/api/expenses', express.json({ limit: '8mb' }))
  // The vehicle import sends up to 500 sheet rows of 26 cells (Settings > Bulk Action).
  app.use('/api/vehicles/import', express.json({ limit: '2mb' }))
  app.use('/api/vehicles/:vehicleId/documents', express.json({ limit: '8mb' }))
  // GGB / Group / BG / Branch logos (5 MB, base64).
  // Journeys and saved routes carry a planned path (thousands of points) and
  // a stop's delivery signature (512 KB image, base64).
  // A stop photo is up to 3 MB of image.
  app.use(['/api/journeys', '/api/route-templates', '/api/journey-templates', '/api/journey-addresses', '/api/route-optimization', '/api/public/journey'], express.json({ limit: '6mb' }))
  app.use(['/api/ggbs/:id/logo', '/api/groups/:id/logo', '/api/bgs/:id/logo', '/api/branches/:id/logo'], express.json({ limit: '8mb' }))
  // A GGB's company profile for the ERP: text fields plus a logo, a stamp and a
  // signature of at most 512 KB each (base64, lib/ggbProfile.js).
  app.use('/api/ggbs/:id/profile', express.json({ limit: '2300kb' }))
  // The Flespi webhook: batches of device messages, so its own larger limit.
  // Mounted before the request log and before auth — it has its own token.
  app.use('/api/ingest', express.json({ limit: '20mb' }), ingestRoutes)
  app.use(express.json({ limit: '100kb' }))

  if (!env.isTest) app.use(morgan(env.isProduction ? 'combined' : 'dev'))

  app.use('/api/health', healthRoutes)
  // Public: profile photos by unguessable key, so <img src> works without a token.
  app.use('/api/avatars', avatarRoutes)
  app.use('/api/driver-photos', driverPhotoRoutes)
  app.use('/api/node-logos', nodeLogoRoutes)
  // Public: the mobile app's over-the-air updates (routes/appUpdates.js).
  app.use('/api/app-updates', appUpdateRoutes)
  // The Device Data Monitor counts Flespi calls by who they were made for
  // (lib/requestSource.js): the public share pages under one name.
  app.use('/api/public', tagSource('public', 'Public share links'))
  // Public: a shared replay, opened without signing in (routes/replayShares.js).
  // Its own limiter, since anyone on the internet can reach it.
  app.use('/api/public/replay', rateLimit({
    windowMs: 60_000,
    max: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => env.isTest,
    message: { error: { message: 'Too many requests. Try again in a minute.' } },
  }), publicReplayRoutes)
  // Public: a shared live location (routes/locationShares.js). The page asks
  // every 15 s; the limit leaves room for several people on one network.
  app.use('/api/public/location', rateLimit({
    windowMs: 60_000,
    max: 60,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => env.isTest,
    message: { error: { message: 'Too many requests. Try again in a minute.' } },
  }), publicLocationRoutes)
  // Public: a journey's tracking link and driver link (routes/journeyPublic.js).
  // The pages ask every 30 s; the driver link also posts check-ins and photos.
  app.use('/api/public/journey', rateLimit({
    windowMs: 60_000,
    max: 120,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => env.isTest,
    message: { error: { message: 'Too many requests. Try again in a minute.' } },
  }), publicJourneyRoutes)

  /**
   * Rate limit on login only.
   *
   * Keyed on IP plus the submitted email (loginRateKey), so one person
   * fat-fingering their own password cannot lock out everyone else behind the
   * same office NAT, and nobody elsewhere can lock an account out by guessing
   * at it. (A spray across many emails from one address is not limited here.)
   * Disabled under test — the suite makes dozens of deliberate login attempts and
   * a 429 there would be a failure that says nothing about the code.
   */
  const loginLimiter = rateLimit({
    windowMs: env.LOGIN_RATE_LIMIT_WINDOW_MS,
    max: env.LOGIN_RATE_LIMIT_MAX,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => env.isTest,
    keyGenerator: loginRateKey,
    message: { error: { message: 'Too many login attempts. Try again later.' } },
  })
  app.use('/api/auth/login', loginLimiter)
  // Change-password checks the current password, so it is a guessing target for
  // anyone holding a lifted token: the same budget as login, failures only.
  app.use('/api/auth/change-password', rateLimit({
    windowMs: env.LOGIN_RATE_LIMIT_WINDOW_MS,
    max: env.LOGIN_RATE_LIMIT_MAX,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => env.isTest,
    skipSuccessfulRequests: true,
    keyGenerator: req => ipKeyGenerator(String(req.ip ?? '')),
    message: { error: { message: 'Too many attempts. Try again later.' } },
  }))

  // "Forgot password" by e-mail (routes/passwordReset.js): public, like login. Asking for a link is limited per
  // IP + e-mail address (it sends mail); using one is limited on failures only, per IP.
  app.use('/api/auth/forgot-password', rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 5,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => env.isTest,
    keyGenerator: loginRateKey,
    message: { error: { message: 'Too many requests. Try again in an hour.' } },
  }))
  app.use('/api/auth/reset-password', rateLimit({
    windowMs: env.LOGIN_RATE_LIMIT_WINDOW_MS,
    max: env.LOGIN_RATE_LIMIT_MAX,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => env.isTest,
    skipSuccessfulRequests: true,
    keyGenerator: req => ipKeyGenerator(String(req.ip ?? '')),
    message: { error: { message: 'Too many attempts. Try again later.' } },
  }))
  app.use('/api/auth', passwordResetRoutes)

  app.use('/api/auth', authRoutes)

  // The ERP's sign-in check (routes/erpVerify.js). Before the bearer-token gate:
  // it is called server to server with its own shared token, never a user's JWT.
  app.use('/api/erp', createErpVerifyRouter({ limits: erpVerifyLimits }))

  /**
   * Everything below here needs a token AND a password that is no longer the
   * handed-over one.
   *
   * Applied as a pair, once, rather than per-router: the first-login gate is only
   * a gate if nothing can be reached around it, and a router added later inherits
   * both without anyone having to remember.
   */
  app.use('/api', requireAuth, requirePasswordChanged)
  // From here on a Flespi call is counted as this user's (Device Data Monitor).
  app.use('/api', tagUserSource)

  app.use('/api/me', meRoutes)
  // The sidebar's ERP entry (routes/erpLaunch.js): a one-time ticket for the
  // signed-in account. Not under /api/erp/, which nginx keeps off the internet.
  app.use('/api/erp-launch', createErpLaunchRouter({ limits: erpLaunchLimits }))
  app.use('/api/ggbs', requireScreen(WRITE_SCREENS['/api/ggbs']), ggbRoutes)
  app.use('/api/groups', requireScreen(WRITE_SCREENS['/api/groups']), groupRoutes)
  app.use('/api/bgs', requireScreen(WRITE_SCREENS['/api/bgs']), bgRoutes)
  app.use('/api/branches', requireScreen(WRITE_SCREENS['/api/branches']), branchRoutes)
  // Before /api/vehicles: a vehicle's documents (adding one needs Full, like a record).
  app.use('/api/vehicles/:vehicleId/documents', requireScreen(WRITE_SCREENS['/api/vehicles']), vehicleDocumentRoutes)
  app.use('/api/vehicles', requireScreen(WRITE_SCREENS['/api/vehicles']), vehicleRoutes)
  // One vehicle in several places: an assignment on the Vehicle screen.
  app.use('/api/vehicle-shares', requireScreen(WRITE_SCREENS['/api/vehicles']), vehicleShareRoutes)
  app.use('/api/users', requireScreen(WRITE_SCREENS['/api/users']), userRoutes)
  app.use('/api/alerts', requireScreen(WRITE_SCREENS['/api/alerts']), alertRoutes)
  app.use('/api/geofences', requireScreen(WRITE_SCREENS['/api/geofences']), geofenceRoutes)
  // Behind requireAuth + requirePasswordChanged like everything else: an account
  // still on its handed-over password must not be able to mint a live-data token.
  // Every Flespi call from the browser goes through here with the one server-side
  // token; registered before /api/flespi so /proxy never reaches the token routes.
  app.use('/api/flespi/proxy', flespiProxyRoutes)
  app.use('/api/flespi', flespiRoutes)
  app.use('/api/geocode', geocodeRoutes)
  app.use('/api/reports', reportRoutes)
  app.use('/api/drivers', requireScreen(WRITE_SCREENS['/api/drivers']), driverRoutes)
  app.use('/api/expenses', requireScreen(WRITE_SCREENS['/api/expenses']), expenseRoutes)
  app.use('/api/reminder-rules', requireScreen(WRITE_SCREENS['/api/reminder-rules']), reminderRuleRoutes)
  app.use('/api/reminders', requireScreen(WRITE_SCREENS['/api/reminders']), reminderRoutes)
  app.use('/api/driver-performance', driverPerformanceRoutes)
  app.use('/api/device-settings', deviceSettingsRoutes)
  app.use('/api/replay-shares', replayShareRoutes)
  app.use('/api/location-shares', locationShareRoutes)
  app.use('/api/alert-events', alertEventRoutes)
  app.use('/api/vehicle-moves', vehicleMoveRoutes)
  // Live push of vehicle updates from the Flespi webhook (routes/live.js).
  app.use('/api/live', liveRoutes)
  app.use('/api/assistant', assistantRoutes)
  // Settings › Device Data Monitor — Super Admin only (routes/dataMonitor.js).
  app.use('/api/data-monitor', dataMonitorRoutes)
  // The Uffizio fuel-vehicle feed (routes/uffizio.js): status, poll now, test.
  app.use('/api/uffizio', uffizioRoutes)
  // Fuel calibrations and readings (routes/fuel.js).
  app.use('/api/fuel', requireScreen(WRITE_SCREENS['/api/fuel']), fuelRoutes)
  // Journey Management (routes/journeys.js checks the Journeys screen itself).
  app.use('/api/journeys', journeyRoutes)
  app.use('/api/route-templates', routeTemplateRoutes)
  app.use('/api/journey-addresses', journeyAddressRoutes)
  app.use('/api/journey-forms', journeyFormRoutes)
  app.use('/api/journey-templates', journeyTemplateRoutes)
  app.use('/api/route-optimization', routeOptimizationRoutes)
  app.use('/api/journey-settings', requireScreen(WRITE_SCREENS['/api/journey-settings']), journeySettingRoutes)
  // Support tickets (routes/tickets.js): any signed-in account raises and sees its
  // own; the support staff see all. The routes check who may do what.
  app.use('/api/tickets', ticketRoutes)

  app.use(notFoundHandler)
  app.use(errorHandler)

  return app
}

export default createApp
