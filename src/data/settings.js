/**
 * The Settings data façade. Every Settings page imports from here, in both modes.
 *
 * ── The shape of the seam ───────────────────────────────────────────────────
 *
 * mockData.js holds two different kinds of thing:
 *
 *   1. observable stores + ~30 PURE selectors over them (branchTreeForCompany,
 *      groupsForReseller, isImeiTaken, settingsProfileForImei, vehicleLabel…)
 *   2. a data source (seed rows + localStorage) and 27 mutators
 *
 * Only (2) is mode-specific. So this file re-exports all of (1) verbatim and
 * replaces (2): in real mode the stores are filled from the API — translated into
 * mockData's own field names by adapters.js — and the mutators become HTTP calls.
 *
 * The payoff is that `useCompanies()`, `branchTreeForCompany(id)` and
 * `settingsProfileForImei(imei)` behave identically against live data, so the
 * nine Settings pages, the Live Map's vehicle Console and the alert scope picker
 * keep every field reference they already had.
 *
 * ── What changes for a page ─────────────────────────────────────────────────
 *
 * One import path, and `await` on the mutators. In mock mode they return
 * immediately; the promise wrapper makes the two modes one code path so a page
 * does not branch on the mode either.
 */

import { useEffect, useSyncExternalStore } from 'react'
import { IS_REAL, API_URL } from './mode.js'
import { del, get, post, put, request } from './http.js'
import * as A from './adapters.js'
import * as mock from '../pages/settings/mockData'
import { PHASE, useSession, getToken as getSessionToken } from './session.js'
import { resetReportLogos } from '../utils/reportLogo.js'
import { setDriverHistory } from './driverHistory.js'

// ── Pass-through: everything that is pure, or already mode-agnostic ─────────
// Re-exported by name rather than with `export *` so this list is also the
// inventory of what the Settings module's public surface actually is.

export {
  // Blank-record factories — the field contract each form binds to.
  emptyReseller, emptyGroup, emptyCompany, emptyBranch,
  emptyUser, emptySubuser, emptyVehicle, emptyAlert, emptyGeofence,
  normalizeSubuser,

  // Read hooks. Backed by the same stores in both modes.
  useResellers, useGroups, useCompanies, useBranches,
  useUsers, useSubusers, useVehicles, useAlerts, useGeofences,

  // Name lookups, tolerant of an id that no longer resolves.
  resellerNameFor, groupNameFor, companyNameFor, branchNameFor,

  // Derived collections and labels.
  groupsForReseller, groupsForCompany, groupIdForCompany, groupLabelForCompany,
  branchesForCompany, branchTreeForCompany, branchDescendantIds, branchSubtreeIds,
  branchOptionLabel, vehiclesForCompany, vehicleLabel, vehicleSubLabel,
  geofencesForCompany,

  // The Flespi ↔ Settings join, keyed on IMEI.
  imeiKey, vehicleByImei, settingsProfileForImei, useSettingsProfile,

  // Drivers: the store, and who drives which vehicle.
  emptyDriver, useDrivers, driversForCompany,
  driverForVehicleId, driverForVehicleImei, driverNameForDevice, driverDisplayForDevice, useDriverForImei,
  ibuttonKey, driverForIbutton, isIbuttonTaken, driverForDevice, useDriverForDevice,
  DRIVER_DEPARTMENTS, LICENCE_CATEGORIES, DRIVER_DOC_TYPES, driverCode, INCIDENT_TYPES, TAG_TYPES, LEAVE_TYPES,

  // Constants and registries.
  DEFAULT_PASSWORD, ALERT_TYPES, alertTypeLabel, GEOFENCE_CATEGORIES,
} from '../pages/settings/mockData'

/**
 * Local duplicate checks.
 *
 * Kept in real mode as well, as fast feedback while typing — but they are only
 * half the check. A real-mode store holds the rows the signed-in account may
 * SEE, so a BG email already taken by another tenant's BG is invisible here and
 * passes. The server's unique index catches it and the mutators below surface the
 * 409 against the same field, so the user gets the same message either way.
 */
export { isCompanyEmailTaken, isUserEmailTaken, isSubuserEmailTaken, isImeiTaken, isLoginEmailTaken } from '../pages/settings/mockData'

// Admin accounts (GGB Admin / Group Admin), for the Users panel.
export { ADMIN_ROLES, emptyAdmin, useAdmins } from '../pages/settings/mockData'

// The alert rule registry beyond the type list above: the per-type lookup, the
// severity scale and the reader that widens a stored rule to the form's shape.
export { alertTypeOf, ALERT_SEVERITIES, GEO_DIRECTIONS, normalizeAlert } from '../pages/settings/mockData'

// ── Real-mode hydration ─────────────────────────────────────────────────────

/**
 * One collection: where to fetch it, how to translate it, which store it fills.
 *
 * `role` filters the user list into the two frontend collections the UI treats as
 * separate pages — the backend has one User table, which is correct, but Settings
 * has a User screen and a Company Subuser screen.
 */
const COLLECTIONS = [
  { key: 'resellers', path: '/api/ggbs', toFe: A.ggb.toFe },
  { key: 'groups', path: '/api/groups', toFe: A.group.toFe },
  { key: 'companies', path: '/api/bgs', toFe: A.company.toFe },
  { key: 'branches', path: '/api/branches', toFe: A.branch.toFe },
  { key: 'vehicles', path: '/api/vehicles', toFe: A.vehicle.toFe },
  { key: 'users', path: '/api/users', toFe: A.user.toFe, query: { role: 'BG_USER' } },
  { key: 'subusers', path: '/api/users', toFe: A.subuser.toFe, query: { role: 'SUB_USER' } },
  { key: 'alerts', path: '/api/alerts', toFe: A.alert.toFe },
  { key: 'geofences', path: '/api/geofences', toFe: A.geofence.toFe },
  // `optional`: the drivers API is newer than a server that may still be running
  // somewhere. A 404 there means "no drivers yet", not "Settings is unavailable" —
  // without this one missing route would blank every Settings page.
  { key: 'drivers', path: '/api/drivers', toFe: A.driver.toFe, optional: true },
  // GGB and Group admin accounts, for the Users panel on those two pages. Two
  // role-filtered reads; a role that sees none simply gets an empty list.
  {
    key: 'admins',
    fetch: () => Promise.all([
      get('/api/users', { role: 'GGB_ADMIN' }),
      get('/api/users', { role: 'GROUP_ADMIN' }),
    ]).then(lists => lists.flatMap(l => l ?? []).map(A.admin.toFe)),
  },
]

/**
 * Who drove which vehicle when (data/driverHistory.js), for the reports. Not a
 * store of rows like the collections above, so loaded beside them; a server
 * without the endpoint (404) means no history, and the reports fall back to
 * today's assignment.
 */
function fetchDriverHistory() {
  return get('/api/drivers/history').catch(err => (err?.status === 404 ? null : Promise.reject(err)))
}

/** One collection's rows; an optional collection's 404 reads as empty. */
function fetchCollection(c) {
  if (c.fetch) return c.fetch()
  const rows = get(c.path, c.query).then(list => (list ?? []).map(c.toFe))
  return c.optional ? rows.catch(err => (err?.status === 404 ? [] : Promise.reject(err))) : rows
}

/** Load status, so a page can show a spinner and a retry instead of an empty table. */
let status = { loading: false, error: null, loaded: false }
const statusListeners = new Set()

function setStatus(patch) {
  status = { ...status, ...patch }
  statusListeners.forEach(fn => fn())
}

const subscribeStatus = fn => {
  statusListeners.add(fn)
  return () => statusListeners.delete(fn)
}

const getStatus = () => status

export function useSettingsStatus() {
  return useSyncExternalStore(subscribeStatus, getStatus, getStatus)
}

/**
 * Refetch every collection and replace the stores.
 *
 * ── Why all eight, after every mutation ─────────────────────────────────────
 *
 * Because the server's writes cascade, and the cascades cross collections:
 * deleting a branch deletes its whole subtree, detaches that subtree's vehicles
 * and strips sub-user branch assignments; deleting a vehicle removes it from
 * sub-users and alerts; deleting a BG takes branches, vehicles, accounts and
 * alerts with it. Tracking which collections each mutation could possibly touch
 * is a per-mutation invalidation map that has to be kept in step with the server's
 * referential actions — and the failure mode when it drifts is a stale row on
 * screen that the user then tries to edit.
 *
 * Eight parallel GETs of a few hundred rows is a few tens of milliseconds, and
 * these are low-traffic admin screens. Correctness is worth more than the round
 * trips here. If a tenant ever gets big enough for this to show, the fix is
 * pagination and per-mutation invalidation together, not invalidation alone.
 */
export async function refreshAll() {
  if (!IS_REAL) return
  setStatus({ loading: true, error: null })
  try {
    const [results, history] = await Promise.all([Promise.all(COLLECTIONS.map(fetchCollection)), fetchDriverHistory()])
    COLLECTIONS.forEach((c, i) => mock.__replaceStore(c.key, results[i]))
    setDriverHistory(history)
    setStatus({ loading: false, error: null, loaded: true })
  } catch (err) {
    // The stores keep whatever they already held: a failed refresh should not
    // blank a table the user is reading. The banner says it is stale.
    setStatus({ loading: false, error: err })
    throw err
  }
}

/**
 * Mounted once, by App. Loads the Settings data when a real session is ready and
 * clears it on sign-out.
 *
 * Clearing matters: the stores are module-level, so without it the next account to
 * sign in during the same page life would see the previous one's rows until the
 * first fetch resolved — which is a cross-tenant data leak on screen, even if only
 * for a frame.
 */
export function useSettingsData() {
  const session = useSession()
  const ready = session.phase === PHASE.READY
  const userId = session.user?.id ?? null

  useEffect(() => {
    if (!IS_REAL) return
    if (!ready) {
      COLLECTIONS.forEach(c => mock.__replaceStore(c.key, []))
      setDriverHistory(null)
      setStatus({ loading: false, error: null, loaded: false })
      return
    }
    // Keyed on the user id as well as the phase, so switching accounts refetches
    // rather than reusing the previous scope's rows.
    refreshAll().catch(() => {})
  }, [ready, userId])

  return useSettingsStatus()
}

// ── Mutators ────────────────────────────────────────────────────────────────
//
// Every one returns a promise in both modes. Mock mode resolves immediately with
// the same value the synchronous mutator used to return, so a page awaits in both
// and never branches on the mode.
//
// Real mode always refreshes after the write rather than patching the store from
// the response: the response is one row, and the write may have changed several
// collections (see refreshAll). It also means what the page shows next is what the
// server actually holds, including any normalisation it applied — a hand-typed
// IMEI comes back digits-only, which is visible immediately.

const done = v => Promise.resolve(v)

async function write(fn) {
  const result = await fn()
  await refreshAll()
  return result
}

// GGB ───────────────────────────────────────────────────────────────────────

export function addReseller(row) {
  if (!IS_REAL) return done(mock.addReseller(row))
  return write(async () => A.ggb.toFe(await post('/api/ggbs', A.ggb.toApi(row))))
}

export function updateReseller(id, patch) {
  if (!IS_REAL) return done(mock.updateReseller(id, patch))
  return write(async () => A.ggb.toFe(await put(`/api/ggbs/${id}`, A.ggb.toApi(patch))))
}

export function removeReseller(id) {
  if (!IS_REAL) return done(mock.removeReseller(id))
  return write(() => del(`/api/ggbs/${id}`))
}

// Group ────────────────────────────────────────────────────────────────────

export function addGroup(row) {
  if (!IS_REAL) return done(mock.addGroup(row))
  return write(async () => A.group.toFe(await post('/api/groups', A.group.toApiCreate(row))))
}

export function updateGroup(id, patch) {
  if (!IS_REAL) return done(mock.updateGroup(id, patch))
  return write(async () => A.group.toFe(await put(`/api/groups/${id}`, A.group.toApiUpdate(patch))))
}

export function removeGroup(id) {
  if (!IS_REAL) return done(mock.removeGroup(id))
  return write(() => del(`/api/groups/${id}`))
}

// BG ───────────────────────────────────────────────────────────────────────

export function addCompany(row) {
  if (!IS_REAL) return done(mock.addCompany(row))
  return write(async () => A.company.toFe(await post('/api/bgs', A.company.toApiCreate(row))))
}

export function updateCompany(id, patch) {
  if (!IS_REAL) return done(mock.updateCompany(id, patch))
  return write(async () =>
    A.company.toFe(await put(`/api/bgs/${id}`, A.company.toApiUpdate(patch)))
  )
}

export function removeCompany(id) {
  if (!IS_REAL) return done(mock.removeCompany(id))
  return write(() => del(`/api/bgs/${id}`))
}

// Logos ────────────────────────────────────────────────────────────────────
// A GGB, Group, BG or Branch logo for report headers (client, 2026-11-13).
// Mock mode keeps it as a data URL on the row, like the driver photo.

const LOGO_NODES = {
  ggb: { path: 'ggbs', mock: mock.updateReseller },
  group: { path: 'groups', mock: mock.updateGroup },
  bg: { path: 'bgs', mock: mock.updateCompany },
  branch: { path: 'branches', mock: mock.updateBranch },
}

export async function setNodeLogo(kind, id, base64) {
  const n = LOGO_NODES[kind]
  if (!IS_REAL) return n.mock(id, { logoUrl: `data:image/png;base64,${base64}` })
  await write(() => put(`/api/${n.path}/${id}/logo`, { image: base64 }))
  resetReportLogos()
}

export async function removeNodeLogo(kind, id) {
  const n = LOGO_NODES[kind]
  if (!IS_REAL) return n.mock(id, { logoUrl: '' })
  await write(() => del(`/api/${n.path}/${id}/logo`))
  resetReportLogos()
}

// Branch ───────────────────────────────────────────────────────────────────

export function addBranch(row) {
  if (!IS_REAL) return done(mock.addBranch(row))
  return write(async () => A.branch.toFe(await post('/api/branches', A.branch.toApiCreate(row))))
}

export function updateBranch(id, patch) {
  if (!IS_REAL) return done(mock.updateBranch(id, patch))
  return write(async () =>
    A.branch.toFe(await put(`/api/branches/${id}`, A.branch.toApiUpdate(patch)))
  )
}

/**
 * Delete a branch and its whole subtree.
 *
 * Mock mode returns a summary the page shows in a toast — how many branches went
 * and how many vehicles were detached. The server returns the same figures under
 * its own names, so they are mapped here and the page's toast is unchanged.
 */
export function removeBranch(id) {
  if (!IS_REAL) return done(mock.removeBranch(id))
  return write(async () => {
    const r = await del(`/api/branches/${id}`)
    return {
      removed: r?.removed ?? 0,
      subBranches: r?.subBranches ?? 0,
      vehiclesDetached: r?.vehiclesDetached ?? 0,
    }
  })
}

// Vehicle ──────────────────────────────────────────────────────────────────

export function addVehicle(row) {
  if (!IS_REAL) return done(mock.addVehicle(row))
  return write(async () => A.vehicle.toFe(await post('/api/vehicles', A.vehicle.toApiCreate(row))))
}

/**
 * Driver IDs (iButton tags) the trackers read lately that no driver holds:
 * [{ code, lastSeen, reads, deviceId, vehicle }] (server: routes/drivers.js).
 * From the server's telemetry history, so empty in demo mode.
 */
export function listUnregisteredDriverIds(days) {
  if (!IS_REAL) return Promise.resolve([])
  return get('/api/drivers/unregistered-ids', days ? { days } : undefined)
}

/**
 * A vehicle's custom fields ([{ name, value }]) — on their own endpoint, which
 * leaves the Flespi device alone (server: routes/vehicles.js). `refresh: false`
 * lets a bulk save refresh once.
 */
export function updateVehicleCustomFields(id, fields, { refresh = true } = {}) {
  if (!IS_REAL) {
    return done(mock.updateVehicle(id, {
      customFields: fields.filter(f => f.name.trim() || f.value.trim()).map(f => ({ name: f.name.trim(), value: f.value.trim() })),
      customFieldsUpdatedAt: new Date().toISOString(),
      customFieldsUpdatedBy: 'Demo user',
    }))
  }
  const send = async () => A.vehicle.toFe(await put(`/api/vehicles/${id}/custom-fields`, { fields }))
  return refresh ? write(send) : send()
}

/**
 * Put a vehicle in another branch of its own BG, or in none ('') — the
 * Vehicles panel's Assign / Take out (PUT /api/vehicles/:id/branch). Only the
 * branch changes; the Flespi device is not touched.
 */
export function assignVehicleBranch(id, branchId) {
  if (!IS_REAL) return done(mock.updateVehicle(id, { branchId: branchId || '' }))
  return write(() => put(`/api/vehicles/${id}/branch`, { branchId: branchId || null }))
}

/**
 * Move one vehicle to another Business Group (POST /api/vehicles/:id/transfer).
 * Its old BG's sub-user access, rule memberships and driver stay behind.
 */
export function transferVehicle(id, { companyId, branchId, copyGeofences = false }) {
  if (!IS_REAL) return done(mock.updateVehicle(id, { companyId, branchId: branchId || '' }))
  // Resolves to { copied, skipped } when copyGeofences was asked for, else null.
  return write(async () => {
    const body = await request(`/api/vehicles/${id}/transfer`, {
      method: 'POST', unwrap: false,
      body: { bgId: companyId, branchId: branchId || null, ...(copyGeofences ? { copyGeofences: true } : {}) },
    })
    return body?.geofences ?? null
  })
}

/** The toast text for a move that also copied geo zones. */
export function geofenceCopyNote(r) {
  if (!r) return ''
  const skipped = r.skipped ? `, ${r.skipped} skipped (name already there)` : ''
  return ` ${r.copied} geo zone${r.copied === 1 ? '' : 's'} copied${skipped}.`
}

/**
 * One vehicle in several places (client, 2026-11-13). Each call is a share
 * (routes/vehicleShares.js on the server): visibility only, the vehicle keeps
 * its owner, and the Flespi device is never touched. The demo has no server,
 * so sharing is a real-mode feature (SHARING_AVAILABLE).
 *
 *   setVehicleShares(id, [{ level, id }])   the vehicle form's "Also show in"
 *   shareVehicles(ids, level, targetId)     "Also show here", Bulk Action
 *   unshareVehicles(ids, level, targetId)   "Remove from here"
 *
 * `level` is 'group' | 'bg' | 'branch'.
 */
export const SHARING_AVAILABLE = IS_REAL

export function setVehicleShares(id, targets, { refresh = true } = {}) {
  if (!IS_REAL) return Promise.resolve([])
  const send = () => put(`/api/vehicle-shares/vehicle/${id}`, { targets })
  return refresh ? write(send) : send()
}

export function shareVehicles(vehicleIds, level, targetId) {
  if (!IS_REAL) return Promise.resolve({ added: [], skipped: { home: [], already: [] } })
  return write(() => post('/api/vehicle-shares/add', { vehicleIds, level, targetId }))
}

export function unshareVehicles(vehicleIds, level, targetId) {
  if (!IS_REAL) return Promise.resolve({ removed: [] })
  return write(() => post('/api/vehicle-shares/remove', { vehicleIds, level, targetId }))
}

/**
 * Every visible vehicle's odometer: the tracker's reading, the correction and
 * the vehicle's reading (GET /api/vehicles/odometers). Empty in the demo.
 */
export async function listVehicleOdometers() {
  if (!IS_REAL) return []
  return get('/api/vehicles/odometers')
}

/**
 * One vehicle's odometer with its latest adjustments, newest first
 * (GET /api/vehicles/:id/odometer). null in the demo.
 */
export async function getVehicleOdometer(id) {
  if (!IS_REAL) return null
  return get(`/api/vehicles/${id}/odometer`)
}

/**
 * "Update the ODO meter reading": `reading` is the vehicle's real odometer now;
 * the server keeps the difference from the tracker's (PUT /api/vehicles/:id/odometer)
 * and a line in the vehicle's adjustment history, with `note` when given.
 * Never touches the tracker. `refresh: false` lets a bulk save refresh once.
 */
export async function setVehicleOdometer(id, reading, { refresh = true, note } = {}) {
  if (!IS_REAL) throw new Error('Setting the odometer needs the server: the demo has no tracker readings')
  const row = await put(`/api/vehicles/${id}/odometer`, { reading: Number(reading), ...(note ? { note } : {}) })
  if (refresh) await refreshAll()
  return row
}

/**
 * Vehicle import from the Master Data sheet (POST /api/vehicles/import). `rows`
 * are { row, raw } as read from the sheet; `dryRun` only checks them. Needs the
 * server: the demo has no trackers to link.
 */
export async function importVehiclesFromSheet({ bgId, branchId, rows, dryRun, createDevices, deviceType }) {
  if (!IS_REAL) throw new Error('Importing vehicles needs the server: the demo has no trackers to link')
  const result = await post('/api/vehicles/import', { bgId, branchId: branchId || null, rows, dryRun: !!dryRun, createDevices: !!createDevices, deviceType: deviceType || null })
  if (!dryRun && result?.created?.length) await refreshAll()
  return result
}

/**
 * Bulk Object Update: only the fields given, and only ones that do not touch
 * the Flespi device (PATCH /api/vehicles/:id/details). `patch` uses the form's
 * names (branchId, subGroup, make, model, vehicleType, mobileNo, validUntil).
 */
export async function updateVehicleDetails(id, patch, { refresh = true } = {}) {
  if (!IS_REAL) return done(mock.updateVehicle(id, patch))
  const body = {}
  for (const k of ['branchId', 'subGroup', 'make', 'model', 'vehicleType', 'mobileNo', 'validUntil']) {
    if (k in patch) body[k] = patch[k] === '' ? null : patch[k]
  }
  const row = A.vehicle.toFe(await request(`/api/vehicles/${id}/details`, { method: 'PATCH', body }))
  if (refresh) await refreshAll()
  return row
}

export function updateVehicle(id, patch) {
  if (!IS_REAL) return done(mock.updateVehicle(id, patch))
  return write(async () =>
    A.vehicle.toFe(await put(`/api/vehicles/${id}`, A.vehicle.toApiUpdate(patch)))
  )
}

// Trackers (client, 2026-11-17: FleetmaxX is the master; nobody changes a
// tracker in the Flespi panel). Each keeps a history row with the note.
// Server only: the demo has no Flespi and no history.
export const TRACKER_ACTIONS_AVAILABLE = IS_REAL

/** How the tracker stands against Flespi, and what its old device carries now. */
export function getTrackerStatus(id) {
  return get(`/api/vehicles/${id}/tracker-status`)
}

/** Change tracker: `imei` an unregistered Flespi tracker or a new IMEI (+ deviceType). */
export function changeVehicleTracker(id, { imei, deviceType, note }) {
  return write(async () => A.vehicle.toFe(await post(`/api/vehicles/${id}/tracker`, { imei, deviceType: deviceType || null, note: note || null })))
}

/** Remove tracker / No tracker: the vehicle stays, with no tracker. */
export function removeVehicleTracker(id, note) {
  return write(async () => A.vehicle.toFe(await post(`/api/vehicles/${id}/tracker/remove`, { note: note || null })))
}

/** Put the vehicle number on its Flespi device again. */
export function syncVehicleTrackerName(id) {
  return post(`/api/vehicles/${id}/tracker/sync`, {})
}

/**
 * What merging `id` into `targetId` would move ({ source, target, plan }).
 * Changes nothing. `takeTracker`: the target also takes `id`'s tracker.
 */
export function previewVehicleMerge(id, targetId, { takeTracker = false } = {}) {
  return post(`/api/vehicles/${id}/merge`, { targetId, dryRun: true, takeTracker })
}

/** Merge `id` into `targetId`; `id` is archived with its history moved over. */
export function mergeVehicle(id, targetId, note, { takeTracker = false } = {}) {
  return write(() => post(`/api/vehicles/${id}/merge`, { targetId, note: note || null, takeTracker }))
}

/** One vehicle's latest changes, newest first (the Vehicle information dialog). */
export function listVehicleHistory(id, limit = 8) {
  if (!IS_REAL) return Promise.resolve([])
  return get('/api/vehicle-moves', { vehicleId: id, limit })
}

/** Trackers in Flespi that no vehicle points at (Super Admin; [] for others). */
export function listUnregisteredTrackers() {
  if (!IS_REAL) return Promise.resolve([])
  return get('/api/vehicles/unregistered')
}

export function removeVehicle(id) {
  if (!IS_REAL) return done(mock.removeVehicle(id))
  return write(() => del(`/api/vehicles/${id}`))
}

// User (a BG login account) ────────────────────────────────────────────────

export function addUser(row) {
  if (!IS_REAL) return done(mock.addUser(row))
  return write(async () => {
    const body = A.user.toApiCreate(row)
    // Only sent when the operator actually changed it. Omitted, the server uses
    // DEFAULT_USER_PASSWORD, which is the same value the form was showing.
    if (row.password && row.password !== mock.DEFAULT_PASSWORD) body.password = row.password
    return A.user.toFe(await post('/api/users', body))
  })
}

/**
 * Update, plus a password reset when the box was edited.
 *
 * PUT /api/users deliberately takes no password — a profile edit must not be able
 * to re-hash a credential as a side effect. So a changed password is a second,
 * explicit call to the reset endpoint, which is also what re-arms the
 * first-login gate for that account.
 */
export function updateUser(id, patch) {
  if (!IS_REAL) return done(mock.updateUser(id, patch))
  return write(async () => {
    const row = A.user.toFe(await put(`/api/users/${id}`, A.user.toApiUpdate(patch)))
    if (patch.password && patch.password !== mock.DEFAULT_PASSWORD) {
      await post(`/api/users/${id}/reset-password`, { password: patch.password })
    }
    return row
  })
}

export function removeUser(id) {
  if (!IS_REAL) return done(mock.removeUser(id))
  return write(() => del(`/api/users/${id}`))
}

// Move (a Group or a BG with everything under it) ───────────────────────────

/** Move a group, its BGs and everything under them, to another GGB. */
export function moveGroup(id, resellerId) {
  if (!IS_REAL) return done(mock.moveGroup(id, resellerId))
  return write(() => post(`/api/groups/${id}/move`, { ggbId: resellerId }))
}

/** Move a BG into a group, or straight under a GGB with groupId ''. */
export function moveCompany(id, { resellerId, groupId }) {
  if (!IS_REAL) return done(mock.moveCompany(id, { resellerId, groupId }))
  return write(() => post(`/api/bgs/${id}/move`, groupId ? { groupId } : { ggbId: resellerId, groupId: null }))
}

// Admin (GGB Admin / Group Admin login) ──────────────────────────────────────

export function addAdmin(row) {
  if (!IS_REAL) return done(mock.addAdmin(row))
  return write(async () => {
    const body = A.admin.toApiCreate(row)
    if (row.password && row.password !== mock.DEFAULT_PASSWORD) body.password = row.password
    return A.admin.toFe(await post('/api/users', body))
  })
}

/** Update, plus a password reset when the box was edited (see updateUser). */
export function updateAdmin(id, patch) {
  if (!IS_REAL) return done(mock.updateAdmin(id, patch))
  return write(async () => {
    const row = A.admin.toFe(await put(`/api/users/${id}`, A.admin.toApiUpdate(patch)))
    if (patch.password && patch.password !== mock.DEFAULT_PASSWORD) {
      await post(`/api/users/${id}/reset-password`, { password: patch.password })
    }
    return row
  })
}

export function removeAdmin(id) {
  if (!IS_REAL) return done(mock.removeAdmin(id))
  return write(() => del(`/api/users/${id}`))
}

// Sub-user ─────────────────────────────────────────────────────────────────

export function addSubuser(row) {
  if (!IS_REAL) return done(mock.addSubuser(row))
  return write(async () => {
    const body = A.subuser.toApiCreate(row)
    if (row.password && row.password !== mock.DEFAULT_PASSWORD) body.password = row.password
    return A.subuser.toFe(await post('/api/users', body))
  })
}

/**
 * Update a sub-user: the row, then its two assignment sets.
 *
 * The order is not arbitrary. The server refuses to move a sub-user to another BG
 * while it still holds vehicle assignments (they would point at vehicles it may no
 * longer see), and it validates new assignments against the sub-user's CURRENT bg.
 * So a BG change has to be: clear, move, re-assign. Doing it in the other order
 * fails on one of those two rules depending on which way the move went.
 */
export function updateSubuser(id, patch) {
  if (!IS_REAL) return done(mock.updateSubuser(id, patch))
  return write(async () => {
    const existing = mock.__snapshot('subusers').find(s => s.id === id) ?? null
    const movingBg = !!existing && !!patch.companyId && existing.companyId !== patch.companyId

    if (movingBg) {
      await put(`/api/users/${id}/vehicles`, { ids: [] })
      await put(`/api/users/${id}/branches`, { ids: [] })
    }

    const row = A.subuser.toFe(await put(`/api/users/${id}`, A.subuser.toApiUpdate(patch)))

    await put(`/api/users/${id}/vehicles`, { ids: patch.vehicleIds ?? [] })
    await put(`/api/users/${id}/branches`, { ids: patch.branchIds ?? [] })

    if (patch.password && patch.password !== mock.DEFAULT_PASSWORD) {
      await post(`/api/users/${id}/reset-password`, { password: patch.password })
    }
    return row
  })
}

export function removeSubuser(id) {
  if (!IS_REAL) return done(mock.removeSubuser(id))
  return write(() => del(`/api/users/${id}`))
}

// Alert ────────────────────────────────────────────────────────────────────

export function addAlert(row) {
  if (!IS_REAL) return done(mock.addAlert(row))
  return write(async () => A.alert.toFe(await post('/api/alerts', A.alert.toApiCreate(row))))
}

export function updateAlert(id, patch) {
  if (!IS_REAL) return done(mock.updateAlert(id, patch))
  return write(async () => A.alert.toFe(await put(`/api/alerts/${id}`, A.alert.toApiUpdate(patch))))
}

export function removeAlert(id) {
  if (!IS_REAL) return done(mock.removeAlert(id))
  return write(() => del(`/api/alerts/${id}`))
}

// Geofence ─────────────────────────────────────────────────────────────────

export function addGeofence(row) {
  if (!IS_REAL) return done(mock.addGeofence(row))
  return write(async () => A.geofence.toFe(await post('/api/geofences', A.geofence.toApiCreate(row))))
}

export function updateGeofence(id, patch) {
  if (!IS_REAL) return done(mock.updateGeofence(id, patch))
  return write(async () =>
    A.geofence.toFe(await put(`/api/geofences/${id}`, A.geofence.toApiUpdate(patch)))
  )
}

export function removeGeofence(id) {
  if (!IS_REAL) return done(mock.removeGeofence(id))
  return write(() => del(`/api/geofences/${id}`))
}

// Driver ───────────────────────────────────────────────────────────────────
//
// Add and update resolve to { row, movedFrom } in both modes. `movedFrom` sits
// BESIDE `data` in the server's answer — who lost the vehicle this driver was
// just given — so these two read the whole envelope (unwrap: false) instead of
// the usual data-only reply. The page turns it into "Vehicle moved from Ahmed".

async function driverWrite(method, path, body) {
  const payload = await request(path, { method, body, unwrap: false })
  return { row: A.driver.toFe(payload?.data ?? {}), movedFrom: payload?.movedFrom ?? null }
}

export function addDriver(row) {
  if (!IS_REAL) return done(mock.addDriver(row))
  return write(() => driverWrite('POST', '/api/drivers', A.driver.toApiCreate(row)))
}

export function updateDriver(id, patch) {
  if (!IS_REAL) return done(mock.updateDriver(id, patch))
  return write(() => driverWrite('PUT', `/api/drivers/${id}`, A.driver.toApiUpdate(patch)))
}

// Photo and scanned documents (real mode; mock mode keeps the photo as a data URL
// and has nowhere to put documents).

export function setDriverPhoto(id, base64) {
  if (!IS_REAL) return done(mock.updateDriver(id, { photoUrl: `data:image/jpeg;base64,${base64}` }))
  return write(() => put(`/api/drivers/${id}/photo`, { image: base64 }))
}

export function removeDriverPhoto(id) {
  if (!IS_REAL) return done(mock.updateDriver(id, { photoUrl: '' }))
  return write(() => del(`/api/drivers/${id}/photo`))
}

export const listDriverDocuments = id => get(`/api/drivers/${id}/documents`)
export const uploadDriverDocument = (id, body) => post(`/api/drivers/${id}/documents`, body)
export const deleteDriverDocument = (id, docId) => del(`/api/drivers/${id}/documents/${docId}`)

// Assignment history, incidents and performance (server only).
export const listDriverAssignments = id => get(`/api/drivers/${id}/assignments`)
export const addDriverAssignment = (id, body) => post(`/api/drivers/${id}/assignments`, body)
export const endDriverAssignment = (id, aid, endDate) => put(`/api/drivers/${id}/assignments/${aid}`, { endDate })
export const deleteDriverAssignment = (id, aid) => del(`/api/drivers/${id}/assignments/${aid}`)
export const listDriverIncidents = id => get(`/api/drivers/${id}/incidents`)
export const addDriverIncident = (id, body) => post(`/api/drivers/${id}/incidents`, body)
export const deleteDriverIncident = (id, iid) => del(`/api/drivers/${id}/incidents/${iid}`)
export const listDriverLeaves = id => get(`/api/drivers/${id}/leaves`)
export const addDriverLeave = (id, body) => post(`/api/drivers/${id}/leaves`, body)
export const deleteDriverLeave = (id, lid) => del(`/api/drivers/${id}/leaves/${lid}`)
export const getDriverPerformance = (from, to) => get('/api/driver-performance', { from, to })
export const getFatigueRule = () => get('/api/driver-performance/fatigue-rule')
export const getDeviceSettings = deviceId => get(`/api/device-settings/${deviceId}`)
export const setDeviceSetting = (deviceId, key, values, confirmPlatform) => put(`/api/device-settings/${deviceId}/${key}`, { values, confirmPlatform })
export const resetDevice = (deviceId, confirmPlatform) => post(`/api/device-settings/${deviceId}/reset`, { confirmPlatform })
export const setFatigueRule = rule => put('/api/driver-performance/fatigue-rule', rule)

/** Open a document in a new tab: fetched with the login token, shown from a blob. */
export async function openDriverDocument(id, docId) {
  const res = await fetch(`${API_URL}/api/drivers/${id}/documents/${docId}/file`, {
    headers: { Authorization: `Bearer ${getSessionToken()}` },
  })
  if (!res.ok) throw new Error(`Could not open the document (${res.status})`)
  const url = URL.createObjectURL(await res.blob())
  window.open(url, '_blank', 'noopener')
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/**
 * Remove a driver. The server keeps one with any history on file (archived) so
 * its trips keep its name, and frees its vehicle and Driver ID; one with none
 * is deleted. Resolves to { id, removed: 'archived' | 'deleted' }.
 */
export function removeDriver(id) {
  if (!IS_REAL) return done(mock.removeDriver(id))
  return write(() => del(`/api/drivers/${id}`))
}

/** Removed (archived) drivers, for Settings › Driver's "Show removed drivers"; [] in mock mode. */
export async function listRemovedDrivers() {
  if (!IS_REAL) return []
  const rows = await get('/api/drivers', { removed: '1' })
  return (rows ?? []).map(r => ({ ...A.driver.toFe(r), deletedAt: r.deletedAt ?? null, deletedBy: r.deletedBy ?? null }))
}

/** Bring a removed driver back to the list, without its old vehicle or Driver ID. */
export function restoreDriver(id) {
  return write(() => post(`/api/drivers/${id}/restore`, {}))
}

/**
 * The alert types switched off for one vehicle, with every type that can be
 * (GET /api/vehicles/:id/muted-alerts). null in the demo.
 */
export async function getVehicleMutedAlerts(id) {
  if (!IS_REAL) return null
  return get(`/api/vehicles/${id}/muted-alerts`)
}

/** Switch exactly `types` off for the vehicle (PUT /api/vehicles/:id/muted-alerts). */
export async function setVehicleMutedAlerts(id, types) {
  if (!IS_REAL) throw new Error('Switching alerts off needs the server')
  return put(`/api/vehicles/${id}/muted-alerts`, { types })
}
