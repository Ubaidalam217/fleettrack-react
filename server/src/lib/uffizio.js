/**
 * Uffizio / Trakzee — fuel vehicles that report only to the client's own
 * tracking platform (client, 2026-11-24: "Fuel vehicles through API will be
 * added to the business group 'Al Jaber Leasing - Fuel'. Fuel data comes only
 * through the API").
 *
 * ── The API (Uffizio's customised web service) ─────────────────────────────
 *
 *   POST {BASE}/webservice?token=generateAccessToken        {username, password}
 *        → {result:1, data:{token}}  |  {result:0, message:"Incorrect username or password"}
 *   POST {BASE}/webservice?token=getTokenBaseLiveData&ProjectId={P}
 *        header auth-code: <token>, body {company_names}
 *        → {root:{VehicleData:[…]}}  |  {result:0, message:"<company> Does Not Belongs To Given User"}
 *
 * Both answer HTTP 200 for their own errors. Uffizio allows ONE live-data call
 * per 120 s per company: the gap here is measured from the END of the last
 * call to the start of the next, so a slow answer can never make two calls
 * arrive closer than that. The time is kept in AppSetting, so a restart does
 * not break the spacing either. 429 / 5xx / network errors back off (2, 4, 8 …
 * up to 30 min). A rejected token is dropped and the next poll signs in again
 * (no immediate retry: that would be a second call inside the 120 s).
 *
 * ── Times ──────────────────────────────────────────────────────────────────
 *
 * Datetime and GPSActualTime come as "DD-MM-YYYY HH:MM:SS" with no zone. They
 * are read as UAE time (UTC+4, no daylight saving) — the account is a UAE one
 * and the live sample matched the UAE clock. A value with its own offset
 * ("…+05:30" or "Z") would be honoured instead.
 *
 * ── What it writes ─────────────────────────────────────────────────────────
 *
 *   - vehicles: a NEW IMEI is created in the Business Group UFFIZIO_BG_ID with
 *     dataSource 'UFFIZIO' (plateNo = Vehicle_Name, fleetNo = Vehicle_No,
 *     deviceType = DeviceModel). After that FleetmaxX owns the vehicle: polls
 *     only refresh the uffizioName / uffizioNo snapshot, and a vehicle removed
 *     in FleetmaxX stays removed (syncVehicles). Never a Flespi device. An IMEI
 *     that belongs to a FLESPI vehicle is left alone and reported as a conflict.
 *   - FuelReading rows, one per fuel port, only when the vehicle's Datetime
 *     moved on; rows older than 90 days are deleted by the same job.
 *
 * ── All companies (UFFIZIO_ALL_COMPANIES=true, default off) ─────────────────
 *
 * The same live-data call with an EMPTY body (no company_names) answers every
 * vehicle of every company the API user may read, in ONE call, each row with
 * its `Company`. With the flag on, a poll does that single call (same 120 s
 * gap, token reuse and backoff) and files the rows like this:
 *   - Company = UFFIZIO_COMPANY (case-insensitive): UFFIZIO_BG_ID, as before;
 *   - every other company: its own Business Group, created automatically,
 *     under ONE separate GGB (UFFIZIO_OTHER_GGB_NAME, default "Other fuel
 *     vehicles") that has no accounts but the Super Admins'. Scope follows the
 *     BG tree (lib/scope.js), so no account of the client's tree ever sees
 *     those vehicles, their readings, alert rules or alert events. Nothing
 *     else is changed for them: a vehicle with no calibration is simply
 *     'no_calibration'.
 *
 * Configuration is the server's environment only (names in .env.example):
 * UFFIZIO_BASE, UFFIZIO_USER, UFFIZIO_PASS, UFFIZIO_COMPANY,
 * UFFIZIO_PROJECT_ID (49), UFFIZIO_BG_ID, UFFIZIO_ALL_COMPANIES,
 * UFFIZIO_OTHER_GGB_NAME. Nothing here ever logs or returns
 * the password or the access token.
 */

import { createHash } from 'node:crypto'
import prisma from '../prisma.js'
import env from '../env.js'
import { deviceRow } from './vehicleMoves.js'
import { activeCalibrations, readingLitres, canonicalPort } from './fuel.js'
import { runFuelAlertPass } from './fuelAlerts.js'

export const SOURCE = 'UFFIZIO'
/** Uffizio's own limit: one live-data call per 120 s per company. */
export const MIN_GAP_MS = 120_000
export const TIMEOUT_MS = 15_000
export const RETENTION_DAYS = 90
const MAX_BACKOFF_MS = 30 * 60_000
/** A token older than this is renewed before use, even if never refused. */
const TOKEN_MAX_AGE_MS = 12 * 3600_000
const UAE_OFFSET_MIN = 240
const STATE_KEY = 'uffizio.state'
const SYNC_ACTOR = { id: null, name: 'System' }
const OTHER_GGB_NAME = 'Other fuel vehicles'
/** Marks the one hidden GGB (and the BGs under it) the all-companies mode creates. */
const OTHER_DOMAIN = 'other-fuel.invalid'

// ── configuration ───────────────────────────────────────────────────────────

const clean = v => String(v ?? '').trim()
const digits = v => String(v ?? '').replace(/\D/g, '')

/** The settings from the environment, read on every use (tests set them). */
export function config() {
  const e = process.env
  const pollMs = Number(e.UFFIZIO_POLL_MS)
  return {
    base: clean(e.UFFIZIO_BASE).replace(/\/+$/, ''),
    user: clean(e.UFFIZIO_USER),
    pass: String(e.UFFIZIO_PASS ?? ''),
    company: clean(e.UFFIZIO_COMPANY),
    projectId: clean(e.UFFIZIO_PROJECT_ID) || '49',
    bgId: clean(e.UFFIZIO_BG_ID),
    // Never below Uffizio's 120 s (a little over it by default).
    pollMs: Math.max(MIN_GAP_MS, Number.isFinite(pollMs) && pollMs > 0 ? pollMs : MIN_GAP_MS + 5_000),
    targets: parseTargets(e.UFFIZIO_TARGETS),
    allCompanies: /^(1|true|yes|on)$/i.test(clean(e.UFFIZIO_ALL_COMPANIES)),
    otherGgbName: clean(e.UFFIZIO_OTHER_GGB_NAME) || OTHER_GGB_NAME,
  }
}

/**
 * Extra projects/companies to read, `UFFIZIO_TARGETS="50:Company B;51:Company C"` (project:company,
 * separated by `;`). The main UFFIZIO_PROJECT_ID / UFFIZIO_COMPANY pair is always read as well.
 */
export function parseTargets(raw) {
  return String(raw ?? '').split(';').map(part => {
    const i = part.indexOf(':')
    if (i < 0) return null
    const projectId = clean(part.slice(0, i))
    const company = clean(part.slice(i + 1))
    return projectId && company ? { projectId, company } : null
  }).filter(Boolean)
}

/** Every project/company pair to poll, the main one first, without duplicates. */
export function pollTargets(c = config()) {
  // All companies: ONE call with no company filter answers everything.
  if (c.allCompanies) return [{ projectId: c.projectId, company: null }]
  const all = [{ projectId: c.projectId, company: c.company }, ...(c.targets ?? [])]
  const seen = new Set()
  return all.filter(t => {
    const key = `${t.projectId}|${String(t.company ?? '').toLowerCase()}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** The variable NAMES that are missing (never their values). */
export function missingSettings(c = config()) {
  return [
    ['UFFIZIO_BASE', c.base], ['UFFIZIO_USER', c.user], ['UFFIZIO_PASS', c.pass],
    ['UFFIZIO_COMPANY', c.company], ['UFFIZIO_BG_ID', c.bgId],
  ].filter(([, v]) => !v).map(([k]) => k)
}

export const isConfigured = (c = config()) => missingSettings(c).length === 0

// ── state ───────────────────────────────────────────────────────────────────

let token = null
let tokenAt = 0
const fresh = () => ({
  lastCallAt: 0, // end of the last live-data call (ms)
  lastAttemptAt: 0, // start of the last poll, sign-in failures included (ms)
  backoffUntil: 0,
  backoffStep: 0,
  lastPollAt: null, // ISO
  lastOkAt: null,
  lastError: null,
  lastErrorAt: null,
  lastResult: null,
})
let state = fresh()
let stateLoaded = false

async function loadState() {
  if (stateLoaded) return
  stateLoaded = true
  try {
    const row = await prisma.appSetting.findUnique({ where: { key: STATE_KEY } })
    // The call times carry over a restart (Uffizio's 120 s gap); a backoff
    // does not — a restart is how a fixed setting is picked up.
    if (row?.value && typeof row.value === 'object') state = { ...fresh(), ...row.value, backoffUntil: 0, backoffStep: 0 }
  } catch { /* first run */ }
}

async function saveState() {
  const value = JSON.parse(JSON.stringify(state))
  await prisma.appSetting.upsert({ where: { key: STATE_KEY }, create: { key: STATE_KEY, value }, update: { value } }).catch(() => {})
}

/**
 * Text that may be shown or logged: the password, the user name and the token
 * blanked out wherever they appear, and cut short.
 */
export function scrub(text, c = config()) {
  let s = String(text ?? '')
  for (const secret of [c.pass, c.user, token]) {
    if (secret && secret.length >= 3) s = s.split(secret).join('***')
  }
  return s.replace(/\s+/g, ' ').trim().slice(0, 300)
}

export class UffizioError extends Error {
  /** kind: 'login' | 'token' | 'company' | 'rate' | 'http' | 'network' | 'config' | 'shape' */
  constructor(kind, message, { retryAt = null, status = null } = {}) {
    super(message)
    this.kind = kind
    this.retryAt = retryAt
    this.status = status
  }
}

// ── HTTP ────────────────────────────────────────────────────────────────────

async function postJson(url, { headers = {}, body }) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers },
      body: JSON.stringify(body ?? {}),
      signal: ctrl.signal,
    })
    let json = null
    try { json = await res.json() } catch { json = null }
    return { status: res.status, json }
  } catch (err) {
    const why = err?.name === 'AbortError' ? `no answer within ${TIMEOUT_MS / 1000} s` : (err?.message || 'network error')
    throw new UffizioError('network', `Could not reach the fuel data: ${why}`)
  } finally {
    clearTimeout(timer)
  }
}

const TOKEN_REFUSED = /token|auth|expired|session|unauthori[sz]ed|login again/i

/** Sign in and keep the token. Throws UffizioError('login') on a wrong login. */
export async function login(c = config()) {
  if (!c.base || !c.user || !c.pass) throw new UffizioError('config', 'Fuel data connection is not configured on the server')
  const { status, json } = await postJson(`${c.base}/webservice?token=generateAccessToken`, {
    body: { username: c.user, password: c.pass },
  })
  if (status === 429 || status >= 500) throw new UffizioError('http', `The fuel data sign-in answered HTTP ${status}`, { status })
  const t = json?.data?.token
  if (status === 200 && Number(json?.result) === 1 && t) {
    token = String(t)
    tokenAt = Date.now()
    return true
  }
  token = null
  const why = json?.message ? scrub(json.message, c) : `HTTP ${status}`
  throw new UffizioError('login', `The fuel data sign-in failed: ${why}`, { status })
}

/** When the next live-data call may start (ms). */
export function nextAllowedAt() {
  return Math.max(state.lastCallAt ? state.lastCallAt + MIN_GAP_MS : 0, state.backoffUntil || 0)
}

function backoff(nowMs) {
  state.backoffStep = Math.min(state.backoffStep + 1, 10)
  state.backoffUntil = nowMs + Math.min(MAX_BACKOFF_MS, MIN_GAP_MS * 2 ** state.backoffStep)
}

/**
 * The live data of one company: Uffizio's VehicleData rows as they come.
 * Refuses (UffizioError 'rate', with retryAt) inside the 120 s gap or a backoff.
 */
export async function getLiveData(company, { c = config(), now = Date.now, projectId = c.projectId } = {}) {
  await loadState()
  const allowed = nextAllowedAt()
  if (now() < allowed) throw new UffizioError('rate', 'One call every 2 minutes is allowed', { retryAt: allowed })
  if (!token || now() - tokenAt > TOKEN_MAX_AGE_MS) await login(c)

  const url = `${c.base}/webservice?token=getTokenBaseLiveData&ProjectId=${encodeURIComponent(projectId)}`
  let res
  try {
    res = await postJson(url, { headers: { 'auth-code': token }, body: company ? { company_names: company } : {} })
  } catch (err) {
    state.lastCallAt = now()
    backoff(now())
    await saveState()
    throw err
  }
  state.lastCallAt = now()
  const { status, json } = res

  if (status === 429 || status >= 500) {
    backoff(now())
    await saveState()
    throw new UffizioError('http', `Fuel data answered HTTP ${status}${status === 429 ? ' (too many requests)' : ''}`, { status, retryAt: state.backoffUntil })
  }
  if (status === 401 || status === 403) {
    token = null
    await saveState()
    throw new UffizioError('token', 'Fuel data refused the access token; it signs in again on the next poll', { status })
  }
  const rows = json?.root?.VehicleData
  if (Array.isArray(rows)) {
    state.backoffStep = 0
    state.backoffUntil = 0
    await saveState()
    return rows
  }
  await saveState()
  const message = scrub(json?.message ?? '', c)
  if (json && Number(json.result) === 0) {
    if (/does not belongs? to/i.test(message)) throw new UffizioError('company', `Fuel data: ${message}`)
    if (TOKEN_REFUSED.test(message)) {
      token = null
      throw new UffizioError('token', `Fuel data refused the access token (${message}); it signs in again on the next poll`)
    }
    throw new UffizioError('http', `Fuel data: ${message || 'the request was refused'}`)
  }
  throw new UffizioError('shape', `Fuel data answered HTTP ${status} without vehicle data`, { status })
}

// ── parsing ─────────────────────────────────────────────────────────────────

/**
 * "24-11-2026 13:05:09" (UAE time) → epoch ms. Also takes "2026-11-24 13:05:09"
 * and an ISO time with its own offset. Null when it is not a time.
 */
export function parseUffizioTime(text) {
  const s = clean(text)
  if (!s) return null
  let m = /^(\d{1,2})-(\d{1,2})-(\d{4})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s)
  let y, mo, d, h, mi, se
  if (m) [, d, mo, y, h, mi, se] = m
  else {
    m = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?$/.exec(s)
    if (!m) return null
    ;[, y, mo, d, h, mi, se] = m
    if (m[7]) {
      const t = Date.parse(`${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}T${h.padStart(2, '0')}:${mi}:${se ?? '00'}${m[7]}`)
      return Number.isFinite(t) ? t : null
    }
  }
  const [Y, Mo, D, H, Mi, S] = [y, mo, d, h, mi, se ?? '0'].map(Number)
  if (Mo < 1 || Mo > 12 || D < 1 || D > 31 || H > 23 || Mi > 59 || S > 59) return null
  const utc = Date.UTC(Y, Mo - 1, D, H, Mi, S) - UAE_OFFSET_MIN * 60_000
  // Date.UTC rolls 31-02 over into March: refuse a day the month does not have.
  const back = new Date(utc + UAE_OFFSET_MIN * 60_000)
  return back.getUTCDate() === D ? utc : null
}

const numOrNull = v => {
  if (v === null || v === undefined || (typeof v === 'string' && !v.trim())) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

function ignitionOf(v) {
  const s = clean(v).toUpperCase()
  if (s === 'ON' || s === '1' || s === 'TRUE') return true
  if (s === 'OFF' || s === '0' || s === 'FALSE') return false
  return null
}

/** ON/1/YES/TRUE → true, OFF/0/NO/FALSE → false, anything else ('--', '') → null. */
function flagOf(v) {
  const s = clean(v).toUpperCase()
  if (['ON', '1', 'YES', 'TRUE', 'ACTIVE'].includes(s)) return true
  if (['OFF', '0', 'NO', 'FALSE', 'INACTIVE'].includes(s)) return false
  return null
}

/** Temperature1 (the number), else the number inside Temperature ("analog 2 : 85.16"). */
function temperatureOf(r) {
  const t1 = numOrNull(r.Temperature1)
  if (t1 !== null) return t1
  const m = /(-?\d+(?:\.\d+)?)\s*$/.exec(clean(r.Temperature))
  return m && /:/.test(clean(r.Temperature)) ? Number(m[1]) : numOrNull(r.Temperature)
}

/**
 * Uffizio's Odometer in km. The unit "depends on configuration" (their manual);
 * their sample (151983000) only makes sense in metres, so metres is the
 * default. UFFIZIO_ODOMETER_UNIT=km if the client's account sends km.
 */
export function odometerKmOf(v) {
  const n = numOrNull(v)
  if (n === null || n < 0) return null
  return clean(process.env.UFFIZIO_ODOMETER_UNIT).toLowerCase() === 'km' ? n : n / 1000
}

/** Fields of a row that are never kept (an account name of the API user). */
const RAW_DROP = new Set(['username'])

/** The row as it came, minus RAW_DROP, values cut short — kept as the vehicle's latest "Live Data". */
export function rawOf(r) {
  const out = {}
  for (const [k, v] of Object.entries(r ?? {})) {
    if (RAW_DROP.has(k)) continue
    out[k.slice(0, 60)] = typeof v === 'string' ? v.slice(0, 300) : v
  }
  return out
}

/** The driver tag: iButton / RFID when it is not empty or all zeros. */
function driverTagOf(r) {
  const t = clean(r['Ibutton/RFID'] ?? r.Ibutton ?? r.RFID)
  return t && !/^[0\s:-]*$/.test(t) && t !== '--' ? t : null
}

/**
 * One VehicleData row → what FleetmaxX keeps. Fuel: every {port_name, value}
 * with a number, raw. Null for a row with no IMEI.
 */
export function normaliseRow(r) {
  if (!r || typeof r !== 'object') return null
  const imei = digits(r.Imeino ?? r.IMEI ?? r.imei)
  if (!imei) return null
  const lat = numOrNull(r.Latitude)
  const lng = numOrNull(r.Longitude)
  const hasFix = lat !== null && lng !== null && !(lat === 0 && lng === 0)
  const fuel = []
  for (const f of Array.isArray(r.Fuel) ? r.Fuel : []) {
    const raw = numOrNull(f?.value)
    const port = clean(f?.port_name) || 'Fuel'
    if (raw !== null) fuel.push({ port: port.slice(0, 80), raw })
  }
  const driverName = [r.Driver_First_Name, r.Driver_Middle_Name, r.Driver_Last_Name].map(clean).filter(x => x && x !== '--' && x.toLowerCase() !== 'null').join(' ')
  const heading = numOrNull(r.Angle ?? r.course)
  return {
    imei,
    plate: clean(r.Vehicle_Name).slice(0, 60) || null,
    fleetNo: clean(r.Vehicle_No).slice(0, 60) || null,
    model: clean(r.DeviceModel).slice(0, 120) || null,
    company: clean(r.Company) || null,
    branch: clean(r.Branch) || null,
    lat: hasFix ? lat : null,
    lng: hasFix ? lng : null,
    speed: numOrNull(r.Speed),
    ign: ignitionOf(r.IGN),
    odometer: numOrNull(r.Odometer),
    externalVolt: numOrNull(r.ExternalVolt),
    location: clean(r.Location) || null,
    ts: parseUffizioTime(r.Datetime) ?? parseUffizioTime(r.GPSActualTime),
    gpsTs: parseUffizioTime(r.GPSActualTime),
    driverTag: driverTagOf(r),
    driverName: driverName || null,
    fuel,
    // The rest of the live row (Live Map, vehicle panel).
    heading: heading !== null && heading >= 0 && heading <= 360 ? heading : null,
    status: clean(r.Status).toUpperCase().slice(0, 40) || null,
    odometerKm: odometerKmOf(r.Odometer),
    batteryPct: numOrNull(r.battery_percentage),
    temperature: temperatureOf(r),
    sos: flagOf(r.SOS),
    power: flagOf(r.Power),
    satellites: (() => { const n = numOrNull(r.satellite_count); return n === null ? null : Math.round(n) })(),
    vehicleType: clean(r.Vehicletype).slice(0, 40) || null,
    raw: rawOf(r),
  }
}

// ── storing ─────────────────────────────────────────────────────────────────

const sameCompany = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase()

/**
 * The Business Group of every OTHER company in `rows`, created when missing
 * (all-companies mode). Found by a deterministic e-mail marker, so nothing
 * has to be remembered between polls. Returns Map(lower-cased company -> bgId).
 */
export async function ensureOtherBgs(rows, c = config()) {
  const names = new Map()
  for (const r of rows) {
    if (sameCompany(r.company, c.company)) continue
    const key = clean(r.company).toLowerCase()
    if (!names.has(key)) names.set(key, clean(r.company) || 'No company')
  }
  const out = new Map()
  if (!names.size) return out
  const emailOf = key => `fuel-${createHash('sha1').update(key).digest('hex').slice(0, 16)}@${OTHER_DOMAIN}`
  const have = await prisma.businessGroup.findMany({
    where: { email: { in: [...names.keys()].map(emailOf) } }, select: { id: true, email: true },
  })
  const byEmail = new Map(have.map(b => [b.email, b.id]))
  const missing = [...names].filter(([k]) => !byEmail.has(emailOf(k)))
  if (missing.length) {
    const ggbEmail = `other-fuel@${OTHER_DOMAIN}`
    const ggb = (await prisma.ggb.findFirst({ where: { email: ggbEmail }, select: { id: true } }))
      ?? await prisma.ggb.create({ data: { name: c.otherGgbName, email: ggbEmail }, select: { id: true } })
    await prisma.businessGroup.createMany({
      data: missing.map(([k, name]) => ({ name: name.slice(0, 120), email: emailOf(k), ggbId: ggb.id })),
      skipDuplicates: true,
    })
    const made = await prisma.businessGroup.findMany({ where: { email: { in: missing.map(([k]) => emailOf(k)) } }, select: { id: true, email: true } })
    for (const b of made) byEmail.set(b.email, b.id)
  }
  for (const k of names.keys()) out.set(k, byEmail.get(emailOf(k)))
  return out
}

const SYNC_SELECT = {
  id: true, bgId: true, imei: true, plateNo: true, fleetNo: true, deviceType: true, dataSource: true,
  deletedAt: true, uffizioName: true, uffizioNo: true,
}

/**
 * Upsert the vehicles by IMEI (client, 2026-11-25: "import all data as it is
 * and edit later").
 *
 *   - NEW IMEI: created in `bgId` as an UFFIZIO vehicle, with Uffizio's name
 *     as the plate, its number as the fleet no. and its device model — the
 *     only time Uffizio fills those fields.
 *   - KNOWN UFFIZIO vehicle: FleetmaxX owns it now. A poll never changes its
 *     plate, fleet no., model, branch or anything else an admin edits; it only
 *     keeps `uffizioName` / `uffizioNo` — what Uffizio calls it today, shown as
 *     information (a rename in Uffizio is seen, not copied).
 *   - REMOVED in FleetmaxX (soft-deleted, deletedAt): stays removed. It is not
 *     re-created and gets no readings; the status lists it so an admin can
 *     restore it.
 *   - A FLESPI vehicle with the same IMEI is never touched: a conflict.
 *
 * @returns {{ byImei: Map<string, object>, created: number, updated: number, conflicts: object[], removed: object[] }}
 *   updated = vehicles whose Uffizio name/number snapshot changed
 */
export async function syncVehicles(rows, bgId) {
  const list = rows.filter(Boolean)
  const imeis = [...new Set(list.map(r => r.imei))]
  const existing = imeis.length
    ? await prisma.vehicle.findMany({ where: { imei: { in: imeis } }, select: SYNC_SELECT })
    : []
  const known = new Map(existing.map(v => [v.imei, v]))
  const byImei = new Map()
  const conflicts = []
  const removed = []
  const seen = new Set()
  let created = 0, updated = 0

  // New vehicles are created in ONE batch (298 on the first all-companies poll).
  const fresh = []
  for (const r of list) {
    if (seen.has(r.imei)) continue
    seen.add(r.imei)
    if (!known.get(r.imei)) fresh.push(r)
  }
  if (fresh.length) {
    const made = await prisma.$transaction(async tx => {
      await tx.vehicle.createMany({
        data: fresh.map(r => ({
          bgId: r.targetBg ?? bgId, imei: r.imei, plateNo: r.plate, fleetNo: r.fleetNo, deviceType: r.model, dataSource: SOURCE,
          uffizioName: r.plate, uffizioNo: r.fleetNo,
        })),
        skipDuplicates: true,
      })
      const rows = await tx.vehicle.findMany({ where: { imei: { in: fresh.map(r => r.imei) } }, select: SYNC_SELECT })
      await tx.vehicleMove.createMany({ data: rows.map(row => deviceRow(row, row.imei, true, SYNC_ACTOR, 'Added automatically')) })
      return rows
    })
    for (const row of made) { created++; byImei.set(row.imei, row) }
  }
  seen.clear()

  for (const r of list) {
    if (seen.has(r.imei)) continue
    seen.add(r.imei)
    const v = known.get(r.imei)
    if (!v) continue
    if (v.dataSource !== SOURCE) {
      conflicts.push({
        imei: r.imei,
        plate: r.plate,
        reason: v.deletedAt ? 'archived' : 'flespi',
        message: v.deletedAt
          ? `IMEI ${r.imei} (${r.plate ?? 'no number'}) belongs to an archived vehicle — not changed`
          : `IMEI ${r.imei} (${r.plate ?? 'no number'}) is already a registered vehicle — not changed`,
      })
      continue
    }
    if (v.deletedAt) {
      removed.push({ id: v.id, imei: r.imei, uffizioName: r.plate })
      continue
    }
    const snap = {}
    if ((r.plate ?? null) !== (v.uffizioName ?? null)) snap.uffizioName = r.plate ?? null
    if ((r.fleetNo ?? null) !== (v.uffizioNo ?? null)) snap.uffizioNo = r.fleetNo ?? null
    if (Object.keys(snap).length) {
      await prisma.vehicle.update({ where: { id: v.id }, data: snap })
      updated++
    }
    byImei.set(r.imei, { ...v, ...snap })
  }
  return { byImei, created, updated, conflicts, removed }
}

/** The newest stored reading time per vehicle (ms). */
async function lastStored(vehicleIds) {
  if (!vehicleIds.length) return new Map()
  const rows = await prisma.fuelReading.groupBy({ by: ['vehicleId'], where: { vehicleId: { in: vehicleIds } }, _max: { ts: true } })
  return new Map(rows.map(r => [r.vehicleId, r._max.ts?.getTime() ?? 0]))
}

/**
 * Store the fuel readings of the rows whose record time moved on, each with
 * the litres the calibration in use gives (a record: the report and the
 * alerts convert the raw value again with the current one, lib/fuel.js).
 * @returns {Promise<number>} readings inserted
 */
export async function storeReadings(rows, byImei) {
  const withFuel = rows.filter(r => r && r.ts !== null && r.fuel.length && byImei.get(r.imei))
  if (!withFuel.length) return 0
  const ids = [...new Set(withFuel.map(r => byImei.get(r.imei).id))]
  const [last, calibrations] = await Promise.all([lastStored(ids), activeCalibrations(ids)])
  const data = []
  for (const r of withFuel) {
    const v = byImei.get(r.imei)
    if (r.ts <= (last.get(v.id) ?? 0)) continue // the same record as last time
    if (r.ts > Date.now() + 10 * 60_000) continue // a clock far in the future
    for (const f of r.fuel) {
      data.push({
        vehicleId: v.id, ts: new Date(r.ts), port: canonicalPort(f.port), raw: f.raw,
        litres: readingLitres(f, calibrations.get(v.id) ?? null).litres,
        ign: r.ign, lat: r.lat, lng: r.lng, speed: r.speed,
      })
    }
  }
  if (!data.length) return 0
  const res = await prisma.fuelReading.createMany({ data, skipDuplicates: true })
  return res.count
}

/** What UffizioState / UffizioPosition keep of a normalised row. */
const stateData = r => ({
  ts: new Date(r.ts), gpsTs: r.gpsTs ? new Date(r.gpsTs) : null,
  lat: r.lat, lng: r.lng, speed: r.speed, heading: r.heading ?? null, ign: r.ign,
  status: r.status ?? null, odometerKm: r.odometerKm ?? null,
  driverName: r.driverName, driverTag: r.driverTag, externalVolt: r.externalVolt,
  batteryPct: r.batteryPct ?? null, temperature: r.temperature ?? null, sos: r.sos ?? null,
  power: r.power ?? null, satellites: r.satellites ?? null, location: r.location ? r.location.slice(0, 300) : null,
  vehicleType: r.vehicleType ?? null, raw: r.raw ?? {},
})

/**
 * The Live Map's data for Uffizio vehicles (client, 2026-11-25: "show ALL
 * data here"): the latest row per vehicle (UffizioState, replaced when the
 * record time moved on) and a position sample per new record with a fix
 * (UffizioPosition, 90 days) — a ~2-minute trail for the replay and the
 * vehicle panel's "today".
 * @returns {Promise<{ states: number, positions: number }>}
 */
export async function storeLive(rows, byImei) {
  const mine = rows.filter(r => r && r.ts !== null && byImei.get(r.imei) && r.ts <= Date.now() + 10 * 60_000)
  if (!mine.length) return { states: 0, positions: 0 }
  const ids = [...new Set(mine.map(r => byImei.get(r.imei).id))]
  const known = new Map((await prisma.uffizioState.findMany({ where: { vehicleId: { in: ids } }, select: { vehicleId: true, ts: true } }))
    .map(s => [s.vehicleId, s.ts.getTime()]))
  const ops = []
  const positions = []
  for (const r of mine) {
    const vehicleId = byImei.get(r.imei).id
    const last = known.get(vehicleId)
    if (last !== undefined && r.ts <= last) continue // the same record as last time
    known.set(vehicleId, r.ts)
    const data = stateData(r)
    ops.push(prisma.uffizioState.upsert({ where: { vehicleId }, create: { vehicleId, ...data }, update: data }))
    if (r.lat !== null && r.lng !== null) {
      positions.push({
        vehicleId, ts: new Date(r.ts), lat: r.lat, lng: r.lng, speed: r.speed, heading: r.heading ?? null, ign: r.ign,
        odometerKm: r.odometerKm ?? null, driverTag: r.driverTag, externalVolt: r.externalVolt,
      })
    }
  }
  if (positions.length) ops.push(prisma.uffizioPosition.createMany({ data: positions, skipDuplicates: true }))
  if (ops.length) await prisma.$transaction(ops)
  return { states: ops.length - (positions.length ? 1 : 0), positions: positions.length }
}

/** Delete readings and position samples older than the retention. */
export async function cleanup(nowMs = Date.now()) {
  const before = new Date(nowMs - RETENTION_DAYS * 86400_000)
  const res = await prisma.fuelReading.deleteMany({ where: { ts: { lt: before } } })
  await prisma.uffizioPosition.deleteMany({ where: { ts: { lt: before } } })
  return res.count
}

// ── one poll ────────────────────────────────────────────────────────────────

let polling = null

/**
 * One poll: live data → vehicles → readings. Never throws; the outcome is in
 * the status (lastError…). `force` is a manual "Poll now" — it still waits
 * for the 120 s gap (answered as a 'rate' error with retryAt).
 */
export async function pollOnce({ now = Date.now } = {}) {
  if (polling) return polling
  polling = (async () => {
    await loadState()
    const c = config()
    const missing = missingSettings(c)
    if (missing.length) return { ok: false, idle: true, error: 'Fuel data connection is not configured on the server' }
    const bg = await prisma.businessGroup.findUnique({ where: { id: c.bgId }, select: { id: true } })
    if (!bg) return { ok: false, idle: true, error: 'Fuel data connection is not configured on the server' }

    const startedAt = now()
    if (startedAt >= nextAllowedAt()) state.lastAttemptAt = startedAt
    try {
      // One project/company per call (the 120 s gap), taken in turn.
      const targets = pollTargets(c)
      const target = targets[(Number(state.cursor) || 0) % targets.length]
      // The cursor moves first, so a wrong project does not hold the others back.
      state.cursor = ((Number(state.cursor) || 0) + 1) % targets.length
      const raw = await getLiveData(target.company, { c, now, projectId: target.projectId })
      const rows = raw.map(normaliseRow).filter(Boolean)
      if (c.allCompanies) {
        // Other companies' rows go to their own hidden Business Groups.
        const others = await ensureOtherBgs(rows, c)
        for (const r of rows) if (!sameCompany(r.company, c.company)) r.targetBg = others.get(clean(r.company).toLowerCase())
      }
      const sync = await syncVehicles(rows, c.bgId)
      const inserted = await storeReadings(rows, sync.byImei)
      const live = await storeLive(rows, sync.byImei)
      state.lastPollAt = new Date(startedAt).toISOString()
      state.lastOkAt = state.lastPollAt
      state.lastError = null
      state.lastErrorAt = null
      state.lastResult = {
        rows: raw.length, vehicles: sync.byImei.size, created: sync.created, updated: sync.updated, inserted,
        removed: sync.removed.length, positions: live.positions,
        withFuel: rows.filter(r => r.fuel.length).length, conflicts: sync.conflicts.slice(0, 20),
      }
      await saveState()
      return { ok: true, ...state.lastResult }
    } catch (err) {
      const e = err instanceof UffizioError ? err : new UffizioError('error', String(err?.message ?? err))
      if (e.kind === 'rate') return { ok: false, rate: true, retryAt: e.retryAt, error: e.message }
      // A wrong login is not retried every few seconds either.
      if (e.kind === 'login') backoff(now())
      state.lastPollAt = new Date(startedAt).toISOString()
      state.lastError = scrub(e.message, c)
      state.lastErrorAt = state.lastPollAt
      await saveState()
      return { ok: false, kind: e.kind, error: state.lastError, retryAt: e.retryAt ?? null }
    }
  })()
  try {
    return await polling
  } finally {
    polling = null
  }
}

/** Test connection: sign in only (no live-data call, so the 120 s gap is untouched). */
export async function testConnection() {
  const c = config()
  const missing = missingSettings(c).filter(k => k !== 'UFFIZIO_BG_ID')
  if (missing.length) return { ok: false, error: `Not set up: ${missing.join(', ')} missing on the server` }
  try {
    await login(c)
    return { ok: true, message: 'Fuel data connection works' }
  } catch (err) {
    return { ok: false, error: scrub(err?.message ?? err, c) }
  }
}

/** What Settings shows: no secrets, no token. */
export async function statusView() {
  await loadState()
  const c = config()
  const missing = missingSettings(c)
  const bg = c.bgId ? await prisma.businessGroup.findUnique({ where: { id: c.bgId }, select: { id: true, name: true } }) : null
  const since = new Date(Date.now() - 86400_000)
  const [vehicles, withReadings, readings24h, removedRows, liveRows] = await Promise.all([
    prisma.vehicle.count({ where: { dataSource: SOURCE, deletedAt: null } }),
    prisma.fuelReading.groupBy({ by: ['vehicleId'], where: { ts: { gte: since } } }).then(r => r.length),
    prisma.fuelReading.count({ where: { ts: { gte: since } } }),
    prisma.vehicle.findMany({
      where: { dataSource: SOURCE, deletedAt: { not: null }, mergedIntoId: null },
      select: { id: true, imei: true, plateNo: true, fleetNo: true, uffizioName: true, uffizioNo: true, deletedAt: true, deletedBy: true },
      orderBy: { deletedAt: 'desc' },
      take: 100,
    }),
    prisma.vehicle.findMany({
      where: { dataSource: SOURCE, deletedAt: null, uffizioName: { not: null } },
      select: { id: true, imei: true, plateNo: true, fleetNo: true, uffizioName: true, uffizioNo: true },
    }),
  ])
  // Edited in FleetmaxX (or renamed in Uffizio): shown as information only.
  const renamed = liveRows
    .filter(v => (v.uffizioName && v.uffizioName !== v.plateNo) || (v.uffizioNo && v.uffizioNo !== v.fleetNo))
    .slice(0, 100)
  let host = null
  try { host = c.base ? new URL(c.base).host : null } catch { host = null }
  const next = nextAllowedAt()
  return {
    configured: missing.length === 0 && !!bg,
    missing,
    bgMissing: !!c.bgId && !bg,
    host,
    company: c.company || null,
    projectId: c.projectId,
    bg,
    intervalSec: Math.round(c.pollMs / 1000),
    running: jobRunning,
    lastPollAt: state.lastPollAt,
    lastOkAt: state.lastOkAt,
    lastError: state.lastError,
    lastErrorAt: state.lastErrorAt,
    lastResult: state.lastResult,
    nextAllowedAt: next ? new Date(next).toISOString() : null,
    vehicles,
    allCompanies: c.allCompanies,
    // Owner only (the whole route is): vehicles filed under the other companies.
    otherCompanyVehicles: c.allCompanies && c.bgId ? await prisma.vehicle.count({ where: { dataSource: SOURCE, deletedAt: null, bgId: { not: c.bgId } } }) : 0,
    vehiclesReporting24h: withReadings,
    readings24h,
    removed: removedRows,
    renamed,
  }
}

/**
 * Remove an Uffizio vehicle in FleetmaxX: archived (deletedAt), never
 * deleted, so the next poll knows it and does not add it again. Its IMEI
 * stays on it (the join key with Uffizio, and so the bulk import cannot reuse
 * it by mistake). Like a delete it leaves every list, its sub-user and alert
 * memberships go and its driver is unassigned; the fuel readings and the
 * history stay. `existing` is already scope- and write-checked.
 */
export async function archiveUffizioVehicle(existing, by) {
  const now = new Date()
  await prisma.$transaction(async tx => {
    await tx.subuserVehicle.deleteMany({ where: { vehicleId: existing.id } })
    await tx.alertVehicle.deleteMany({ where: { vehicleId: existing.id } })
    await tx.driver.updateMany({ where: { vehicleId: existing.id }, data: { vehicleId: null } })
    await tx.vehicle.update({ where: { id: existing.id }, data: { deletedAt: now, deletedBy: by?.name ?? null } })
    await tx.vehicleMove.create({
      data: deviceRow(existing, existing.imei, false, by, 'Removed in FleetmaxX (kept archived so it is not added again)'),
    })
  })
  return { id: existing.id, archived: true }
}

/** Bring a removed Uffizio vehicle back (Settings › Master › Fuel, Uffizio card). */
export async function restoreUffizioVehicle(id, by) {
  const v = await prisma.vehicle.findFirst({ where: { id, dataSource: SOURCE, deletedAt: { not: null }, mergedIntoId: null } })
  if (!v) return null
  const [row] = await prisma.$transaction([
    prisma.vehicle.update({ where: { id }, data: { deletedAt: null, deletedBy: null } }),
    prisma.vehicleMove.create({ data: deviceRow(v, v.imei, true, by, 'Restored in FleetmaxX') }),
  ])
  return row
}

// ── the job ─────────────────────────────────────────────────────────────────

let jobRunning = false
let lastCleanupAt = 0

async function tick() {
  const c = config()
  if (!isConfigured(c)) return
  await loadState()
  const now = Date.now()
  const due = Math.max(nextAllowedAt(), (state.lastAttemptAt || 0) + c.pollMs, state.lastCallAt ? state.lastCallAt + c.pollMs : 0)
  if (now < due) return
  const r = await pollOnce()
  if (!r.ok && !r.rate && !r.idle) console.error(`[uffizio] ${r.error}`)
  if (now - lastCleanupAt > 3600_000) {
    lastCleanupAt = now
    await cleanup(now).catch(err => console.error(`[uffizio] cleanup: ${scrub(err?.message)}`))
  }
  // The fuel alerts read the new readings straight away (lib/fuelAlerts.js).
  if (r.ok && r.inserted) {
    try {
      const events = await runFuelAlertPass()
      if (events.length) console.log(`[uffizio] fuel alerts: ${events.length} raised`)
    } catch (err) {
      console.error(`[uffizio] fuel alerts: ${scrub(err?.message)}`)
    }
  }
}

/** Start the poller (checks every 15 s whether a poll is due). Returns a stop function. */
export function startUffizioJob() {
  if (env.isTest) return () => {}
  jobRunning = true
  if (!isConfigured()) console.log(`[uffizio] idle: ${missingSettings().join(', ')} not set`)
  let busy = false
  const run = async () => {
    if (busy) return
    busy = true
    try { await tick() } catch (err) { console.error(`[uffizio] ${scrub(err?.message)}`) } finally { busy = false }
  }
  const first = setTimeout(run, 15_000)
  const timer = setInterval(run, 15_000)
  timer.unref?.()
  first.unref?.()
  return () => {
    jobRunning = false
    clearTimeout(first)
    clearInterval(timer)
  }
}

/** Test hooks. */
export function __resetUffizio() {
  token = null
  tokenAt = 0
  state = fresh()
  stateLoaded = false
  polling = null
}
export const __hasToken = () => !!token
