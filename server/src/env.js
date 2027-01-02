/**
 * Environment, loaded and validated once.
 *
 * Everything the server reads from the outside world arrives through this
 * module. Validation happens at import time and a bad value is a hard crash on
 * boot rather than an undefined read somewhere in a request handler at 3am —
 * which matters most for JWT_SECRET, where `undefined` would not fail loudly,
 * it would quietly sign tokens that anyone can forge.
 *
 * Deployment target is DigitalOcean (Phase 5), so there is no hardcoded host,
 * port, origin or credential anywhere below — only defaults that are safe for a
 * developer machine.
 */

import { config as loadDotenv } from 'dotenv'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { z } from 'zod'

const here = path.dirname(fileURLToPath(import.meta.url))
const serverRoot = path.resolve(here, '..')

// server/.env, regardless of the cwd the process was started from — `npm test`
// from the repo root and `npm start` from server/ must read the same file.
loadDotenv({ path: path.join(serverRoot, '.env'), quiet: true })

/** Comma- or whitespace-separated list → trimmed, de-duped array. */
const csv = z
  .string()
  .default('')
  .transform(v =>
    [...new Set(v.split(/[,\s]+/).map(s => s.trim()).filter(Boolean))]
  )

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  /**
   * Only read when NODE_ENV=test, and required there. A separate variable
   * rather than "point DATABASE_URL at the test database when testing" because
   * the test suite truncates every table it touches — one mistyped export
   * should not be able to empty the development database.
   */
  TEST_DATABASE_URL: z.string().optional(),

  /**
   * 32 chars minimum. Short secrets are the one JWT misconfiguration that still
   * verifies correctly in every test and fails only against someone trying.
   */
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('12h'),
  /** The login screen's "Remember me for 30 days": the token issued when it is ticked. */
  JWT_REMEMBER_EXPIRES_IN: z.string().default('30d'),

  /**
   * CORS allowlist. Empty means "no browser origin is allowed", which is the
   * correct default for a fresh deployment — a missing variable must not mean
   * `*` once the thing is on the public internet.
   */
  FRONTEND_ORIGINS: csv,

  /** The one account the seed creates. Placeholders live in .env.example. */
  SEED_SUPERADMIN_EMAIL: z.string().email().optional(),
  SEED_SUPERADMIN_PASSWORD: z.string().min(8).optional(),

  /**
   * Handed to every newly created BG user and sub-user, together with
   * mustChangePassword = true. Env-driven so a deployment can rotate it without
   * a code change; the frontend shows the same constant on its forms.
   */
  DEFAULT_USER_PASSWORD: z.string().min(8).default('Aa@123456'),

  /**
   * 12 is the production figure. The test suite overrides it to 4 — the suite
   * hashes ~20 passwords per run and bcrypt cost is deliberately, measurably
   * slow, so leaving it at 12 adds minutes that prove nothing about scoping.
   */
  BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(12),

  LOGIN_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),

  /**
   * A Flespi MASTER token. The browser must never receive it.
   *
   * Used to mint per-user ACL tokens scoped to the devices that user may see, and
   * to map a vehicle's IMEI to its Flespi device id.
   *
   * Optional, not required: the whole API has to keep working without it. If it is
   * unset, /api/flespi/token answers 503 and login simply returns no grant — every
   * other endpoint is unaffected. Making it required would mean a missing Flespi
   * credential took down authentication.
   */
  FLESPI_TOKEN: z.string().optional(),

  /**
   * Hard timeout on any Flespi call. Short on purpose: these run inside our own
   * request handlers, and the login path treats a Flespi failure as non-fatal, so
   * waiting is worse than giving up.
   */
  FLESPI_TIMEOUT_MS: z.coerce.number().int().positive().default(6000),

  /**
   * How long the IMEI → device-id map is cached. Devices are added to the Flespi
   * account by hand, so this only bounds how long a brand-new device stays
   * unmatchable.
   */
  FLESPI_DEVICE_CACHE_MS: z.coerce.number().int().positive().default(5 * 60 * 1000),

  /**
   * Reverse geocoder for report addresses (lib/geocoder.js). The default is the
   * public OpenStreetMap Nominatim, whose usage policy allows 1 request/second —
   * hence the 1100 ms spacing and a single lane. A self-hosted Nominatim or
   * Photon on the production VPS has no such limit: point GEOCODER_URL at it and
   * set GEOCODER_MIN_INTERVAL_MS=0 and GEOCODER_CONCURRENCY=8, and a fleet-day's
   * addresses resolve in seconds instead of half an hour.
   */
  /** One URL, or (Photon) a comma-separated list asked in order — one instance per region. */
  GEOCODER_URL: z
    .string()
    .default('https://nominatim.openstreetmap.org')
    .refine(v => v.split(',').every(u => z.string().url().safeParse(u.trim()).success), 'Each GEOCODER_URL entry must be a URL'),
  /**
   * Photon only: asked when no Photon instance has an address for a point (a
   * region its extracts do not cover). Rate-limited to 1/s in lib/geocoder.js.
   * Set to "" to turn the fallback off.
   */
  GEOCODER_FALLBACK_URL: z.string().default('https://nominatim.openstreetmap.org'),
  /** Which API GEOCODER_URL speaks: the public Nominatim, or a self-hosted Photon. */
  GEOCODER_KIND: z.enum(['nominatim', 'photon']).default('nominatim'),
  GEOCODER_MIN_INTERVAL_MS: z.coerce.number().int().min(0).default(1100),
  GEOCODER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(1),
  GEOCODER_TIMEOUT_MS: z.coerce.number().int().positive().default(8000),

  /**
   * The Daywise reports' background job (lib/dailyUsage.js). It keeps this many
   * UAE days, up to today, computed in the DailyUsage table — the default covers
   * this month and the last two. Older months are computed the first time someone
   * asks for them. "false" turns the job off (the reports then fetch in the
   * browser, as before); it never runs under test.
   */
  DAILY_USAGE_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform(v => v === 'true'),
  DAILY_USAGE_BACKFILL_DAYS: z.coerce.number().int().min(1).max(400).default(92),
  /** How often today and the last two days, which can still change, are recomputed. */
  DAILY_USAGE_REFRESH_MS: z.coerce.number().int().min(30_000).default(5 * 60 * 1000),

  /** The alert engine (lib/alertEngine.js): on unless "false"; never under test. */
  ALERT_ENGINE_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform(v => v === 'true'),
  ALERT_ENGINE_INTERVAL_MS: z.coerce.number().int().min(10_000).default(30_000),

  /**
   * Our own telemetry (lib/telemetry.js). INGEST_TOKEN switches the Flespi
   * webhook on (POST /api/ingest/flespi) — a long random secret the HTTP Stream
   * sends. History is kept TELEMETRY_RETENTION_DAYS (daily partitions).
   */
  INGEST_TOKEN: z.string().min(24, 'INGEST_TOKEN must be at least 24 characters').optional(),
  TELEMETRY_RETENTION_DAYS: z.coerce.number().int().min(1).max(730).default(90),
  TELEMETRY_FLUSH_MS: z.coerce.number().int().min(200).max(60_000).default(1000),

  /**
   * Alert emails (lib/mailer.js). Off until SMTP_HOST and MAIL_FROM are set;
   * any SMTP provider works (Brevo's free tier sends 300 a day).
   */
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  MAIL_FROM: z.string().optional(),
  /**
   * Mail through Microsoft Graph instead of SMTP (lib/graphMail.js): set MAIL_TRANSPORT=graph plus the
   * tenant and app ids of the Entra app. The refresh token is a file shared with the ERP (never in .env).
   * GRAPH_ALLOWED_FROM: the only From addresses Graph may use (the mailbox and its aliases); any other
   * From in a message is replaced by MAIL_FROM.
   */
  MAIL_TRANSPORT: z.enum(['smtp', 'graph', 'file']).default('smtp'),
  /** MAIL_TRANSPORT=file (development and tests): where the mails are written instead of being sent. */
  MAIL_OUTBOX_DIR: z.string().optional(),
  GRAPH_TENANT_ID: z.string().optional(),
  GRAPH_CLIENT_ID: z.string().optional(),
  GRAPH_TOKEN_FILE: z.string().optional(),
  GRAPH_ALLOWED_FROM: z.string().default('support@ltfms.com,info@ltfms.com'),

  /**
   * Support tickets (lib/tickets.js). SUPPORT_NOTIFY_EMAIL: an extra address (or
   * several, comma-separated) told about every NEW ticket, besides the support
   * staff's own accounts. Empty = nobody extra. Only used when SMTP is set up.
   */
  SUPPORT_NOTIFY_EMAIL: csv.refine(
    list => list.every(e => z.string().email().safeParse(e).success),
    'Each SUPPORT_NOTIFY_EMAIL entry must be an e-mail address'
  ),
  /**
   * Where the app is, for the link in a ticket e-mail. Empty = the first
   * FRONTEND_ORIGINS entry; if that is empty too, the e-mail carries no link.
   */
  APP_URL: z
    .string()
    .default('')
    .refine(v => v === '' || z.string().url().safeParse(v).success, 'APP_URL must be a URL, e.g. https://app.example.com'),

  /**
   * Mobile app over-the-air updates (routes/appUpdates.js): where the uploaded
   * updates live. Defaults to server/app-updates (gitignored).
   */
  APP_UPDATES_DIR: z.string().optional(),

  /**
   * Mobile push notifications (lib/push.js): the path of the Firebase
   * project's service-account JSON (Project settings › Service accounts ›
   * Generate new private key). Off until set. A secret: never in the repo.
   */
  FCM_SERVICE_ACCOUNT_FILE: z.string().optional(),
})

const parsed = schema.safeParse(process.env)

if (!parsed.success) {
  const issues = parsed.error.issues
    .map(i => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('\n')
  // Thrown, not process.exit: a test importing this module should see the
  // reason, and a supervisor restarting the process should see it in the log.
  throw new Error(`Invalid server environment:\n${issues}`)
}

const raw = parsed.data

const isTest = raw.NODE_ENV === 'test'

if (isTest && !raw.TEST_DATABASE_URL) {
  throw new Error(
    'NODE_ENV=test requires TEST_DATABASE_URL. Refusing to run the suite ' +
      'against DATABASE_URL — the suite truncates every table.'
  )
}

export const env = Object.freeze({
  ...raw,
  isTest,
  isProduction: raw.NODE_ENV === 'production',
  /** The URL any Prisma client in this process should actually connect to. */
  databaseUrl: isTest ? raw.TEST_DATABASE_URL : raw.DATABASE_URL,
  appUpdatesDir: path.resolve(serverRoot, raw.APP_UPDATES_DIR ?? 'app-updates'),
  bcryptRounds: isTest ? 4 : raw.BCRYPT_ROUNDS,
  // The suite never talks to the real Flespi account, even with a token in .env:
  // a vehicle test would otherwise create, rename or re-ident live devices.
  // Tests that need Flespi mock env with a fake token and stub fetch.
  FLESPI_TOKEN: isTest ? undefined : raw.FLESPI_TOKEN,
})

export default env
