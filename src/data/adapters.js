/**
 * API shape ⇄ frontend shape, in both directions, for every Settings entity.
 *
 * ── Why this file exists ────────────────────────────────────────────────────
 *
 * The frontend and the backend name the same things differently. The frontend's
 * names predate the client's vocabulary and are load-bearing: `companyId` is
 * referenced by eight Settings pages, the vehicle Console, the alert scope picker
 * and ~30 pure selectors in mockData.js.
 *
 *   frontend          API
 *   ────────────────  ──────────────────
 *   reseller          Ggb
 *   company           BusinessGroup
 *   resellerId        ggbId
 *   companyId         bgId
 *   vehicleNumber     plateNo
 *   vehicleId         fleetNo
 *   settings.minTemp  minTemp
 *   subuser.name      shortName
 *   permissions       screenAccess
 *
 * Renaming the frontend to match would touch every page, every selector and the
 * mock store, to buy nothing a translation at the boundary does not. So the
 * boundary translates, and everything above it speaks one language in both modes.
 *
 * ── Two invariants ──────────────────────────────────────────────────────────
 *
 * 1. `toFe` must return EVERY key the matching empty*() factory declares. A form
 *    binds inputs straight to these values, and a missing key turns a controlled
 *    input into an uncontrolled one mid-edit.
 *
 * 2. `''` and `null` are not interchangeable. The frontend uses `''` for "no
 *    selection" because it binds to <select value>, where null would flip the
 *    control to uncontrolled. The API uses null for a nullable column. Every
 *    crossing converts explicitly — `?? ''` inbound, `|| null` outbound.
 *
 * ── Updates must round-trip ─────────────────────────────────────────────────
 *
 * The server's optional fields parse an omitted key as null (see the Zod note in
 * server/src/lib/fields.js), so a PUT that leaves out `shortName` CLEARS it. Every
 * toApi update payload therefore sends the full field set, including fields no
 * form on the frontend renders — otherwise saving the User form would silently
 * wipe a shortName set from somewhere else.
 */

import { DEFAULT_PASSWORD, alertTypeOf, upgradeAlertType } from '../pages/settings/mockData'
import { API_URL } from './mode.js'
import { erpToFe, erpPayload } from './erpModules.js'

/** '' / null / undefined → null, for a nullable foreign key or text column. */
const orNull = v => {
  const s = typeof v === 'string' ? v.trim() : v
  return s === '' || s === undefined || s === null ? null : s
}

/** null / undefined → '', for anything bound to an input or <select>. */
const orBlank = v => (v === null || v === undefined ? '' : v)

/** A number column → the string the form's text input holds. */
const numToText = v => (v === null || v === undefined ? '' : String(v))

// A GGB, Group, BG or Branch logo (client, 2026-11-13), served by key.
const nodeLogoUrl = r => (r.logoKey ? `${API_URL}/api/node-logos/${r.logoKey}` : '')

// ── GGB (API: Ggb) ──────────────────────────────────────────────────────────

export const ggb = {
  toFe: r => ({
    id: r.id,
    name: r.name ?? '',
    email: orBlank(r.email),
    logoUrl: nodeLogoUrl(r),
  }),
  toApi: r => ({
    name: r.name,
    email: orNull(r.email),
  }),
}

// ── Group ───────────────────────────────────────────────────────────────────

export const group = {
  toFe: r => ({
    id: r.id,
    name: r.name ?? '',
    resellerId: r.ggbId ?? '',
    logoUrl: nodeLogoUrl(r),
  }),
  toApiCreate: r => ({
    name: r.name,
    ggbId: r.resellerId,
  }),
  // The API deliberately does not let a group change GGB: that would move every
  // BG, vehicle and account under it across a tenant boundary in one request.
  toApiUpdate: r => ({
    name: r.name,
  }),
}

// ── BG (API: BusinessGroup) ─────────────────────────────────────────────────

export const company = {
  toFe: r => ({
    id: r.id,
    name: r.name ?? '',
    email: r.email ?? '',
    resellerId: r.ggbId ?? '',
    // '' is the real state "this BG is its own group", which the frontend renders
    // as "— (own group)".
    groupId: orBlank(r.groupId),
    logoUrl: nodeLogoUrl(r),
  }),
  toApiCreate: r => ({
    name: r.name,
    email: r.email,
    ggbId: r.resellerId,
    groupId: orNull(r.groupId),
  }),
  toApiUpdate: r => ({
    name: r.name,
    email: r.email,
    groupId: orNull(r.groupId),
  }),
}

// ── Branch ──────────────────────────────────────────────────────────────────

export const branch = {
  toFe: r => ({
    id: r.id,
    name: r.name ?? '',
    companyId: r.bgId ?? '',
    parentBranchId: orBlank(r.parentBranchId),
    logoUrl: nodeLogoUrl(r),
  }),
  toApiCreate: r => ({
    name: r.name,
    bgId: r.companyId,
    parentBranchId: orNull(r.parentBranchId),
  }),
  // bgId is not editable — moving a branch between BGs would carry its vehicles
  // and sub-user assignments across a tenant boundary.
  toApiUpdate: r => ({
    name: r.name,
    parentBranchId: orNull(r.parentBranchId),
  }),
}

// ── Vehicle ─────────────────────────────────────────────────────────────────

/** A VehicleShare as the API sends it → the frontend's vocabulary (bg = company). */
export const shareToFe = s => ({
  id: s.id,
  level: s.level,
  targetId: s.targetId,
  groupId: orBlank(s.groupId),
  companyId: orBlank(s.bgId),
  branchId: orBlank(s.branchId),
  label: s.label ?? '',
  groupName: s.group?.name ?? '',
  companyName: s.bg?.name ?? '',
  companyGroupId: orBlank(s.bg?.groupId),
  branchName: s.branch?.name ?? '',
})

export const vehicle = {
  toFe: r => ({
    id: r.id,
    companyId: r.bgId ?? '',
    branchId: orBlank(r.branchId),
    /**
     * The vehicle's own groupId when set, else inherited from its BG.
     *
     * The Vehicle form only lets the operator choose a group when the BG has none
     * of its own; otherwise it displays the BG's. Falling back to `bg.groupId`
     * reproduces that without a second request — the list and read endpoints both
     * include the BG.
     */
    groupId: orBlank(r.groupId ?? r.bg?.groupId),
    subGroup: orBlank(r.subGroup),
    vehicleNumber: orBlank(r.plateNo),
    vehicleId: orBlank(r.fleetNo),
    // '' = no tracker (Remove tracker / No tracker, 2026-11-17).
    imei: r.imei ?? '',
    // The Flespi device the vehicle was last linked to; a record, the IMEI is the join key.
    flespiDeviceId: r.flespiDeviceId ?? null,
    // Where its data comes from: 'FLESPI', or 'UFFIZIO' for the fuel vehicles
    // pulled from the client's Uffizio system (never a Flespi device).
    dataSource: r.dataSource ?? 'FLESPI',
    odometer: orBlank(r.odometer),
    make: orBlank(r.make),
    model: orBlank(r.model),
    mobileNo: orBlank(r.mobileNo),
    deviceType: orBlank(r.deviceType),
    // Collected by the Live Map's Console rather than the Settings form, so it
    // rides along untouched when a row is saved from Settings.
    vehicleType: orBlank(r.vehicleType),
    // The API sends the date as an ISO timestamp; the form binds "YYYY-MM-DD".
    validUntil: r.validUntil ? String(r.validUntil).slice(0, 10) : '',
    // Custom fields ride along read-only here: they are saved through their own
    // endpoint (updateVehicleCustomFields), never with the vehicle form.
    customFields: Array.isArray(r.customFields)
      ? r.customFields.map(f => ({ name: String(f?.name ?? ''), value: String(f?.value ?? '') }))
      : [],
    customFieldsUpdatedAt: r.customFieldsUpdatedAt ?? null,
    customFieldsUpdatedBy: r.customFieldsUpdatedBy ?? '',
    // The odometer correction (utils/odometer.js): set through its own
    // endpoint (setVehicleOdometer), never with the vehicle form.
    odometerOffsetKm: typeof r.odometerOffsetKm === 'number' ? r.odometerOffsetKm : null,
    odometerSetAt: r.odometerSetAt ?? null,
    odometerSetBy: r.odometerSetBy ?? '',
    /**
     * One vehicle in several places (client, 2026-11-13). `owned` false = the
     * vehicle is shared INTO the caller's scope: seen, not changed (its owner's
     * BG keeps the edits). `shares` = the other places it shows, as far as the
     * caller may know them (utils/vehiclePlacement.js). An API without them
     * (an older server) reads as owned with no shares, i.e. as before.
     */
    owned: r.owned !== false,
    ownerName: r.bg?.name ?? '',
    shares: Array.isArray(r.shares) ? r.shares.map(shareToFe) : [],
  }),
  toApiCreate: r => ({
    bgId: r.companyId,
    ...vehicle.fields(r),
  }),
  // A vehicle with no tracker is saved without one: the server keeps what it
  // has. Trackers change through changeVehicleTracker (data/settings.js).
  toApiUpdate: r => {
    const { imei, ...rest } = vehicle.fields(r)
    return String(imei ?? '').trim() ? { ...rest, imei } : rest
  },
  /** Everything except bgId, which only a create may set. */
  fields: r => ({
    branchId: orNull(r.branchId),
    groupId: orNull(r.groupId),
    subGroup: orNull(r.subGroup),
    plateNo: orNull(r.vehicleNumber),
    fleetNo: orNull(r.vehicleId),
    imei: r.imei,
    odometer: orNull(r.odometer),
    make: orNull(r.make),
    model: orNull(r.model),
    deviceType: orNull(r.deviceType),
    mobileNo: orNull(r.mobileNo),
    vehicleType: orNull(r.vehicleType),
    validUntil: orNull(r.validUntil),
  }),
}

// ── User, BG login account (API: User, role BG_USER) ────────────────────────

export const user = {
  toFe: r => ({
    id: r.id,
    companyId: r.scope?.bgId ?? '',
    email: r.email ?? '',
    /**
     * The hash is never returned, and that is deliberate on the server.
     *
     * The form shows the default so an operator creating an account knows what to
     * hand over. On an existing row it is a write-only box: leaving it alone
     * changes nothing, typing in it triggers a reset (see settings.js
     * updateUser).
     */
    password: DEFAULT_PASSWORD,
    forceChange: !!r.mustChangePassword,
    status: r.status ?? 'Active',
    // Not on the User form, but carried so an update cannot blank them.
    shortName: orBlank(r.shortName),
    mobile: orBlank(r.mobile),
    // Per-screen permissions (data/screens.js); {} = unrestricted.
    permissions: { ...(r.screenAccess ?? {}) },
    // ERP access (data/erpModules.js): only a Super Admin is sent it; null otherwise.
    erp: erpToFe(r.erp),
  }),
  toApiCreate: r => ({
    email: r.email,
    role: 'BG_USER',
    bgId: r.companyId,
    status: r.status || 'Active',
    shortName: orNull(r.shortName),
    mobile: orNull(r.mobile),
    ...(r.permissions ? { screenAccess: r.permissions } : {}),
    ...erpPayload(r, 'BG_USER'),
  }),
  toApiUpdate: r => ({
    role: 'BG_USER',
    bgId: r.companyId,
    status: r.status || 'Active',
    shortName: orNull(r.shortName),
    mobile: orNull(r.mobile),
    ...(r.permissions ? { screenAccess: r.permissions } : {}),
    ...erpPayload(r, 'BG_USER'),
  }),
}

// ── Admin login account (API: User, role GGB_ADMIN or GROUP_ADMIN) ──────────

export const admin = {
  toFe: r => ({
    id: r.id,
    role: r.role,
    ggbId: r.scope?.ggbId ?? '',
    groupId: r.scope?.groupId ?? '',
    email: r.email ?? '',
    password: DEFAULT_PASSWORD,
    forceChange: !!r.mustChangePassword,
    status: r.status ?? 'Active',
    shortName: orBlank(r.shortName),
    mobile: orBlank(r.mobile),
    permissions: { ...(r.screenAccess ?? {}) },
    erp: erpToFe(r.erp),
  }),
  toApiCreate: r => ({
    email: r.email,
    ...admin.fields(r),
  }),
  toApiUpdate: r => admin.fields(r),
  fields: r => ({
    role: r.role,
    ...(r.role === 'GGB_ADMIN' ? { ggbId: r.ggbId } : { groupId: r.groupId }),
    status: r.status || 'Active',
    shortName: orNull(r.shortName),
    mobile: orNull(r.mobile),
    ...(r.permissions ? { screenAccess: r.permissions } : {}),
    ...erpPayload(r),
  }),
}

// ── Sub-user (API: User, role SUB_USER) ─────────────────────────────────────
// The six-tab form. Four of the tabs are JSON columns on the server, which is why
// the shapes below are assembled and disassembled here rather than being stored
// field by field.

const DEFAULT_SHARE_VIA = { email: false, sms: false }
const DEFAULT_NOTIFY = { inApp: true, email: false, sms: false }

export const subuser = {
  toFe: r => {
    const my = r.myAccount ?? {}
    const auth = r.authentication ?? {}
    return {
      id: r.id,
      companyId: r.scope?.bgId ?? '',
      // Keyed `name` on the frontend so the shared SettingsTable can use it for
      // row action labels the way Company and Branch rows do.
      name: orBlank(r.shortName),
      email: r.email ?? '',
      password: DEFAULT_PASSWORD,
      vehicleIds: Array.isArray(r.vehicleIds) ? [...r.vehicleIds] : [],
      branchIds: Array.isArray(r.branchIds) ? [...r.branchIds] : [],

      // ── My Account ──
      shareVia: { ...DEFAULT_SHARE_VIA, ...(my.shareVia ?? {}) },
      mobileNumber: orBlank(my.mobileNumber ?? r.mobile),
      enableSecurityPin: !!my.enableSecurityPin,
      passwordRecoveryEmail: orBlank(my.passwordRecoveryEmail),

      // ── Data Access ──
      selectionMode: my.selectionMode ?? 'object',

      // ── Screen Access ──
      permissions: { ...(r.screenAccess ?? {}) },

      // ── User Setting ──
      // Left undefined rather than defaulted when absent, so the frontend's own
      // normalizeSubuser() supplies defaultUserSetting() — one definition of the
      // defaults, in the file that owns the field catalogue.
      userSetting: r.userSetting ?? undefined,

      // ── Authentication ──
      authRequiredFor: Array.isArray(auth.authRequiredFor) ? [...auth.authRequiredFor] : [],
      deleteAuthFor: Array.isArray(auth.deleteAuthFor) ? [...auth.deleteAuthFor] : [],

      // ── SSO ──
      ssoProviders: Array.isArray(r.sso) ? r.sso.map(p => ({ ...p })) : [],

      status: r.status ?? 'Active',

      // ── ERP access (Super Admin only; null otherwise) ──
      erp: erpToFe(r.erp),
    }
  },

  /** The half that is identical on create and update. */
  fields: r => ({
    role: 'SUB_USER',
    bgId: r.companyId,
    shortName: orNull(r.name),
    mobile: orNull(r.mobileNumber),
    status: r.status || 'Active',
    userSetting: r.userSetting ?? null,
    authentication: {
      authRequiredFor: r.authRequiredFor ?? [],
      deleteAuthFor: r.deleteAuthFor ?? [],
    },
    sso: r.ssoProviders ?? [],
    screenAccess: r.permissions ?? {},
    myAccount: {
      shareVia: r.shareVia ?? DEFAULT_SHARE_VIA,
      mobileNumber: orNull(r.mobileNumber),
      enableSecurityPin: !!r.enableSecurityPin,
      passwordRecoveryEmail: orNull(r.passwordRecoveryEmail),
      selectionMode: r.selectionMode ?? 'object',
    },
    ...erpPayload(r, 'SUB_USER'),
  }),

  toApiCreate: r => ({
    email: r.email,
    ...subuser.fields(r),
    // Accepted at creation time by the API, so a new sub-user arrives with its
    // fleet already assigned rather than in two round trips.
    vehicleIds: r.vehicleIds ?? [],
    branchIds: r.branchIds ?? [],
  }),

  // No vehicleIds/branchIds: the API takes assignment replacement on its own
  // endpoints (PUT :id/vehicles, PUT :id/branches), which settings.js calls
  // alongside this. Sending them here would be ignored and read as applied.
  toApiUpdate: r => subuser.fields(r),
}

// ── Geofence ────────────────────────────────────────────────────────────────

export const geofence = {
  toFe: r => ({
    id: r.id,
    companyId: r.bgId ?? '',
    kind: r.kind ?? 'GEOFENCE',
    shape: r.shape ?? 'POLYGON',
    name: r.name ?? '',
    points: Array.isArray(r.points) ? r.points.map(p => ({ ...p })) : [],
    centerLat: r.centerLat ?? null,
    centerLng: r.centerLng ?? null,
    // A text input, like Vehicle.odometer — the editor's radius box is a
    // number input, but '' reads as empty rather than as "0".
    radius: r.radius ?? null,
    category: orBlank(r.category),
    color: orBlank(r.color) || '#2563eb',
    description: orBlank(r.description),
    active: r.active ?? true,
    // Text inputs: '' is "no limit".
    speedLimitKmh: r.speedLimitKmh == null ? '' : String(r.speedLimitKmh),
    speedGraceSec: String(r.speedGraceSec ?? 0),
    // Sharing and authorship (client, 2026-12-10). `ownerBgName` comes from the
    // server so a zone shared from a BG this account cannot list still names
    // its owner; `sharedBgIds` are only the BGs this account can see.
    ownerBgName: r.bg?.name ?? '',
    createdByName: orBlank(r.createdByName),
    sharedWith: Array.isArray(r.sharedWith) ? r.sharedWith.map(b => ({ id: b.id, name: b.name })) : [],
    sharedBgIds: Array.isArray(r.sharedWith) ? r.sharedWith.map(b => b.id) : [],
    // true = owned by another BG and shared with this account: read-only here.
    shared: !!r.shared,
  }),
  toApiCreate: r => ({
    bgId: r.companyId,
    ...geofence.fields(r),
    ...geofence.shareFields(r),
  }),
  // A zone shared INTO this account never sends a share list (the server
  // would refuse the edit anyway); an owner's edit replaces the set.
  toApiUpdate: r => ({ ...geofence.fields(r), ...(r.shared ? {} : geofence.shareFields(r)) }),
  shareFields: r => (Array.isArray(r.sharedBgIds) ? { sharedBgIds: [...new Set(r.sharedBgIds.filter(id => id && id !== r.companyId))] } : {}),
  /** Everything except bgId, which only a create may set. */
  fields: r => ({
    name: r.name,
    kind: r.kind,
    shape: r.shape,
    // Only the fields the current shape actually uses are sent — the server
    // nulls out the other set regardless, but sending stale polygon points on
    // a row just switched to CIRCLE would round-trip through validation for
    // fields it is about to discard.
    points: r.shape === 'POLYGON' ? r.points : null,
    centerLat: r.shape === 'CIRCLE' ? numOrNull(r.centerLat) : null,
    centerLng: r.shape === 'CIRCLE' ? numOrNull(r.centerLng) : null,
    radius: r.shape === 'CIRCLE' ? numOrNull(r.radius) : null,
    category: orNull(r.category),
    color: orNull(r.color),
    description: orNull(r.description),
    active: !!r.active,
    speedLimitKmh: numOrNull(r.speedLimitKmh),
    speedGraceSec: numOrNull(r.speedLimitKmh) === null ? 0 : (numOrNull(r.speedGraceSec) ?? 0),
  }),
}

const numOrNull = v => {
  if (v === '' || v === null || v === undefined) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// ── Driver ──────────────────────────────────────────────────────────────────
// `vehicleId` is a vehicle RECORD id on both sides (see emptyDriver()), so it
// crosses unrenamed — unlike Vehicle's own `vehicleId`, which is the fleet number.

export const driver = {
  toFe: r => ({
    id: r.id,
    driverNo: r.driverNo ?? null,
    companyId: r.bgId ?? '',
    name: r.name ?? '',
    photoUrl: r.photoKey ? `${API_URL}/api/driver-photos/${r.photoKey}` : '',
    mobile: orBlank(r.mobile),
    email: orBlank(r.email),
    nationality: orBlank(r.nationality),
    dateOfBirth: orBlank(r.dateOfBirth),
    employeeId: orBlank(r.employeeId),
    department: orBlank(r.department),
    joiningDate: orBlank(r.joiningDate),
    licenseNo: orBlank(r.licenseNo),
    licenseCategory: orBlank(r.licenseCategory),
    licenseIssueDate: orBlank(r.licenseIssueDate),
    licenseCountry: orBlank(r.licenseCountry),
    visaExpiry: orBlank(r.visaExpiry),
    emiratesId: orBlank(r.emiratesId),
    emiratesIdExpiry: orBlank(r.emiratesIdExpiry),
    medicalExpiry: orBlank(r.medicalExpiry),
    ibuttonCode: orBlank(r.ibuttonCode),
    // Already "YYYY-MM-DD" from the API, which is what <input type="date"> binds.
    licenseExpiry: orBlank(r.licenseExpiry),
    vehicleId: orBlank(r.vehicleId),
    notes: orBlank(r.notes),
    status: r.status ?? 'Active',
    contactNumber2: orBlank(r.contactNumber2),
    country: orBlank(r.country),
    state: orBlank(r.state),
    city: orBlank(r.city),
    zipCode: orBlank(r.zipCode),
    street1: orBlank(r.street1),
    street2: orBlank(r.street2),
    tagType: orBlank(r.tagType),
    leavingDate: orBlank(r.leavingDate),
    retirementDate: orBlank(r.retirementDate),
    drivingSince: orBlank(r.drivingSince),
    licenseAvailable: r.licenseAvailable ?? true,
    lifeInsuranceNo: orBlank(r.lifeInsuranceNo),
    lifeInsuranceExpiry: orBlank(r.lifeInsuranceExpiry),
    mediclaimNo: orBlank(r.mediclaimNo),
    mediclaimExpiry: orBlank(r.mediclaimExpiry),
    gatePassTag: orBlank(r.gatePassTag),
    gatePassExpiry: orBlank(r.gatePassExpiry),
    contractorName: orBlank(r.contractorName),
  }),
  toApiCreate: r => ({
    bgId: r.companyId,
    ...driver.fields(r),
  }),
  // bgId only at creation: the API keeps a driver in its BG, and a vehicle
  // assignment is validated against it.
  toApiUpdate: r => driver.fields(r),
  fields: r => ({
    name: r.name,
    mobile: orNull(r.mobile),
    email: orNull(r.email),
    nationality: orNull(r.nationality),
    dateOfBirth: orNull(r.dateOfBirth),
    employeeId: orNull(r.employeeId),
    department: orNull(r.department),
    joiningDate: orNull(r.joiningDate),
    licenseNo: orNull(r.licenseNo),
    licenseCategory: orNull(r.licenseCategory),
    licenseIssueDate: orNull(r.licenseIssueDate),
    licenseCountry: orNull(r.licenseCountry),
    visaExpiry: orNull(r.visaExpiry),
    emiratesId: orNull(r.emiratesId),
    emiratesIdExpiry: orNull(r.emiratesIdExpiry),
    medicalExpiry: orNull(r.medicalExpiry),
    ibuttonCode: orNull(r.ibuttonCode),
    licenseExpiry: orNull(r.licenseExpiry),
    vehicleId: orNull(r.vehicleId),
    notes: orNull(r.notes),
    status: r.status || 'Active',
    contactNumber2: orNull(r.contactNumber2),
    country: orNull(r.country),
    state: orNull(r.state),
    city: orNull(r.city),
    zipCode: orNull(r.zipCode),
    street1: orNull(r.street1),
    street2: orNull(r.street2),
    tagType: orNull(r.tagType),
    leavingDate: orNull(r.leavingDate),
    retirementDate: orNull(r.retirementDate),
    drivingSince: orNull(r.drivingSince),
    licenseAvailable: r.licenseAvailable !== false,
    lifeInsuranceNo: orNull(r.lifeInsuranceNo),
    lifeInsuranceExpiry: orNull(r.lifeInsuranceExpiry),
    mediclaimNo: orNull(r.mediclaimNo),
    mediclaimExpiry: orNull(r.mediclaimExpiry),
    gatePassTag: orNull(r.gatePassTag),
    gatePassExpiry: orNull(r.gatePassExpiry),
    contractorName: orNull(r.contractorName),
  }),
}

// ── Alert ───────────────────────────────────────────────────────────────────

/**
 * The form keeps one flat `settings` bag per type; the API splits it in two.
 * Temperature bounds are columns of their own (minTemp / maxTemp, which predate
 * the other types), and everything else rides in the `params` JSON whose shape
 * the server's cleanParams() checks per type.
 */
function alertSettingsToFe(type, r) {
  const defaults = alertTypeOf(type)?.defaults() ?? {}
  if (type === 'temperature') {
    // The form's bounds are text inputs, so a numeric column has to arrive as a
    // string — and null has to arrive as '' for a one-sided rule to render empty
    // rather than as "null".
    return { ...defaults, minTemp: numToText(r.minTemp), maxTemp: numToText(r.maxTemp) }
  }
  const out = { ...defaults }
  for (const [k, v] of Object.entries(r.params ?? {})) {
    out[k] = Array.isArray(v) ? [...v] : typeof v === 'number' ? String(v) : v
  }
  if (Array.isArray(out.geofenceIds)) out.allGeofences = out.geofenceIds.length === 0
  return out
}

function alertParams(type, s) {
  switch (type) {
    case 'overspeed':
      return { speedKmh: numOrNull(s.speedKmh) }
    case 'idle':
    case 'offline':
      return { minutes: numOrNull(s.minutes) }
    case 'geofence':
      // [] is the server's "every geofence of the BG", so the All box sends that
      // rather than today's ids — a fence drawn next month is covered too.
      return { geofenceIds: s.allGeofences ? [] : [...(s.geofenceIds ?? [])], direction: s.direction || 'both' }
    case 'geofence_speed':
      return { geofenceIds: s.allGeofences ? [] : [...(s.geofenceIds ?? [])] }
    case 'night_driving':
      return { from: s.from, to: s.to, minSpeedKmh: numOrNull(s.minSpeedKmh) }
    case 'license_expiry':
      return { days: numOrNull(s.days) }
    case 'custom':
      return { parameter: String(s.parameter ?? '').trim(), operator: s.operator, value: String(s.value ?? '').trim() }
    case 'fuel_theft':
      return { litres: numOrNull(s.litres), allowanceLph: numOrNull(s.allowanceLph) ?? 0 }
    case 'fuel_fill':
      return { litres: numOrNull(s.litres) }
    case 'low_fuel':
      // Litres when typed; otherwise the % of the tank.
      return numOrNull(s.litres) !== null ? { litres: numOrNull(s.litres), percent: null } : { litres: null, percent: numOrNull(s.percent) }
    default:
      return {}
  }
}

export const alert = {
  toFe: r => {
    const { type, settings } = upgradeAlertType(r.type ?? 'temperature', alertSettingsToFe(r.type ?? 'temperature', r))
    return {
      id: r.id,
      name: r.name ?? '',
      type,
      severity: r.severity ?? 'Medium',
      companyId: r.bgId ?? '',
      allVehicles: !!r.allVehicles,
      vehicleIds: Array.isArray(r.vehicleIds) ? [...r.vehicleIds] : [],
      settings,
      notify: { ...DEFAULT_NOTIFY, ...(r.notify ?? {}) },
      emails: Array.isArray(r.emails) ? [...r.emails] : [],
      status: r.status ?? 'Active',
    }
  },
  toApiCreate: r => ({
    bgId: r.companyId,
    ...alert.fields(r),
  }),
  toApiUpdate: r => alert.fields(r),
  fields: r => {
    const type = r.type || 'temperature'
    const s = r.settings ?? {}
    // Licence expiry watches drivers, not vehicles: it is always sent as
    // all-vehicles so a stale explicit list from another type is not validated.
    const byVehicle = alertTypeOf(type)?.vehicles !== false
    return {
      name: r.name,
      type,
      severity: r.severity || 'Medium',
      params: alertParams(type, s),
      emails: r.emails ?? [],
      allVehicles: byVehicle ? !!r.allVehicles : true,
      // Only read by the server when allVehicles is false, but sent either way so
      // toggling the mode back and forth in one edit session cannot lose the list.
      vehicleIds: byVehicle ? (r.vehicleIds ?? []) : [],
      // A PUT that leaves these out clears them anyway (see the note at the top);
      // sending null for other types says so on purpose.
      minTemp: type === 'temperature' ? orNull(s.minTemp) : null,
      maxTemp: type === 'temperature' ? orNull(s.maxTemp) : null,
      notify: r.notify ?? DEFAULT_NOTIFY,
      status: r.status || 'Active',
    }
  },
}
