/**
 * The screens a user can be given (or denied) access to, and the signed-in
 * user's level on each — client, 2026-11-02: "give users specific permissions".
 *
 * Levels, lowest first: none < view < modify < addDelete. The two kinds:
 *   page — something you look at (Live Map, a report): No Access or View;
 *   data — a Settings page that edits records: No Access, View, Edit, Full.
 *
 * An account with no permission map, or a screen missing from it, is
 * unrestricted: the role alone decides, as it always did. The server applies the
 * same ids and rules to writes (server/src/lib/permissions.js) — this file is
 * what hides menus, pages and buttons.
 */

import { IS_REAL } from './mode.js'
import { useSession } from './session.js'
import { ALL_REPORTS } from '../components/sidebar/reportsNav'

export const LEVELS = [
  { value: 'none',      label: 'No Access', short: 'None' },
  { value: 'view',      label: 'View',      short: 'View' },
  { value: 'modify',    label: 'Edit',      short: 'Edit' },
  { value: 'addDelete', label: 'Full',      short: 'Full', hint: 'Add, edit and delete' },
]
const RANK = { none: 0, view: 1, modify: 2, addDelete: 3, customize: 3 }
const FULL = 'addDelete'

export const atLeast = (level, need) => (RANK[level] ?? 3) >= RANK[need]

/** Levels a screen of this kind offers. An approval right is off or on. */
export const levelsFor = kind => (kind === 'page' ? LEVELS.slice(0, 2)
  : kind === 'approval' ? [LEVELS[0], { ...LEVELS[2], label: 'Can approve', short: 'Approve' }]
    : kind === 'staff' ? [LEVELS[0], { ...LEVELS[2], label: 'Support staff', short: 'Staff' }]
      : LEVELS)

/**
 * Screens closed unless given (design §A.6): 'HSE must approve' only holds if
 * an account with no permission map cannot approve; support tickets are the
 * same: nobody is support staff until a Super Admin says so. Mirror of
 * DENY_BY_DEFAULT in server/src/lib/permissions.js.
 */
export const DENY_BY_DEFAULT = new Set(['journey-approval', 'tickets'])

/** The catalogue, grouped the way the permission editor shows it. */
export const SCREEN_MODULES = [
  {
    id: 'main', label: 'Main',
    screens: [
      { id: '/dashboard',     label: 'Snapshots (Dashboard)', kind: 'page' },
      { id: '/tracking',      label: 'Live Map',              kind: 'page' },
      { id: '/charts',        label: 'Charts',                kind: 'page' },
      { id: '/notifications', label: 'Notifications',         kind: 'page' },
      { id: '/announcements', label: 'Announcements',         kind: 'page' },
    ],
  },
  {
    id: 'reports', label: 'Reports',
    // Normal and Oil & Gas reports, each page once; a "Coming soon" one has no page to allow.
    screens: ALL_REPORTS.filter(r => r.ready).map(r => ({ id: r.path, label: r.label, kind: 'page' })),
  },
  {
    // Journey Management (client 2026-11-13/16/17).
    id: 'journeys', label: 'Journey Management',
    screens: [
      { id: 'journeys', label: 'Journeys', kind: 'data', hint: 'View = list and live map · Edit = plan, edit and send for approval · Full = also cancel and delete drafts' },
      { id: 'journey-approval', label: 'Journey approval', kind: 'approval', hint: 'Off unless given. Nobody approves a journey they created.' },
      { id: '/journeys/checkpoints', label: 'Checkpoints & Routes', kind: 'page', hint: 'Address book, saved routes, templates and schedules, stop forms (changing them needs Journeys = Edit)' },
      { id: '/journeys/alerts', label: 'Journey alerts', kind: 'page' },
      { id: '/settings/journey', label: 'Journey settings', kind: 'data' },
    ],
  },
  {
    id: 'settings', label: 'Settings',
    screens: [
      { id: '/settings/reseller', label: 'Group Global Admin', kind: 'data' },
      { id: '/settings/group',    label: 'Group',              kind: 'data' },
      { id: '/settings/company',  label: 'Business Group',     kind: 'data' },
      { id: '/settings/branch',   label: 'Branch',             kind: 'data' },
      { id: 'users',              label: 'User accounts',      kind: 'data', hint: 'The Users panels and the sub-user form' },
      { id: '/settings/vehicle',  label: 'Vehicle',            kind: 'data' },
      { id: '/settings/alerts',   label: 'Alert rules',        kind: 'data' },
      { id: '/settings/driver',   label: 'Driver',             kind: 'data' },
      { id: '/settings/geofence', label: 'Address - Geofence', kind: 'data' },
      { id: '/settings/expense',  label: 'Expense',            kind: 'data' },
      { id: '/settings/reminder-rule', label: 'Reminder Rule',  kind: 'data', hint: 'Also Mark done in Reminder Status' },
      { id: '/settings/fuel',     label: 'Fuel calibration',   kind: 'data', hint: 'Upload and edit fuel calibrations' },
    ],
  },
  {
    // Support tickets (client, 2026-12-24). Everybody raises and sees their own;
    // this one makes an account support staff, who see every ticket.
    id: 'support', label: 'Support',
    screens: [
      { id: 'tickets', label: 'Support tickets', kind: 'staff', hint: 'Off unless given. Support staff see every ticket, add staff-only notes and set the status and assignee.' },
    ],
  },
]

export const ALL_SCREENS = SCREEN_MODULES.flatMap(m => m.screens.map(s => ({ ...s, moduleId: m.id })))
const SCREEN_IDS = new Set(ALL_SCREENS.map(s => s.id))

/**
 * Screens only a Super Admin or a Group Global Admin (GGB_ADMIN) opens. Not in SCREEN_MODULES, so the permission
 * editor never offers them: a Super Admin is never restricted, and nobody else
 * may be given one. Every other role's level on them is "No Access", so the
 * route gate (components/ScreenGate.jsx) closes them; the server answers 403.
 */
export const SUPER_ADMIN_SCREENS = [
  // Every tracker in the account and every user's Flespi usage (client, 2026-11-16).
  { id: '/settings/data-monitor', label: 'Device Data Monitor', kind: 'page' },
]
const SUPER_ADMIN_IDS = new Set(SUPER_ADMIN_SCREENS.map(s => s.id))

/**
 * Which screen a route belongs to. The sub-user pages are part of "User
 * accounts"; paths with no screen (account settings, the report hub, the
 * public map page) return null and are never blocked.
 */
export function screenForPath(pathname) {
  if (SCREEN_IDS.has(pathname) || SUPER_ADMIN_IDS.has(pathname)) return pathname
  if (pathname === '/settings/user' || pathname === '/settings/company-subuser') return 'users'
  // Bulk Action changes and imports vehicles: it is part of the Vehicle screen.
  if (pathname === '/settings/bulk-action') return '/settings/vehicle'
  if (pathname === '/reports/fuel') return '/reports/fuel/level'
  if (pathname === '/reports/usage-summary') return '/reports/daywise-distance'
  if (pathname === '/journeys/settings') return '/settings/journey'
  if (pathname === '/journeys/checkpoints' || pathname === '/journeys/alerts') return pathname
  if (pathname === '/journeys' || pathname.startsWith('/journeys/')) return 'journeys'
  return null
}

/** Screens that took over another one's permission: whoever could open the old Fuel Report opens all three. */
const LEGACY_SCREEN = Object.freeze({
  '/reports/fuel/level': '/reports/fuel',
  '/reports/fuel/fill-drain': '/reports/fuel',
  '/reports/fuel/consumption': '/reports/fuel',
})

/** One account's level on one screen. */
export function levelIn(access, screenId) {
  let v = access && typeof access === 'object' ? access[screenId] : undefined
  // The old Fuel Report's permission carries over to the three reports it became (2026-11-30).
  if (!(v in RANK) && screenId in LEGACY_SCREEN && access && typeof access === 'object') v = access[LEGACY_SCREEN[screenId]]
  if (v in RANK) return v === 'customize' ? FULL : v
  return DENY_BY_DEFAULT.has(screenId) ? 'none' : FULL
}

/** The signed-in user's level on a screen. Mock mode and Super Admin: Full. */
export function sessionLevel(user, screenId) {
  if (!IS_REAL || !user || !screenId) return FULL
  if (SUPER_ADMIN_IDS.has(screenId)) return user.role === 'SUPER_ADMIN' || user.role === 'GGB_ADMIN' ? FULL : 'none'
  if (user.role === 'SUPER_ADMIN') return FULL
  // A sub-user is read-only elsewhere: Journeys is View unless given (server: journeysLevel).
  if (screenId === 'journeys' && user.role === 'SUB_USER' && !(user.screenAccess?.journeys in RANK)) return 'view'
  return levelIn(user.screenAccess, screenId)
}

/** `level(screenId)` for the signed-in user, as a hook. */
export function useScreenLevel() {
  const { user } = useSession()
  return screenId => sessionLevel(user, screenId)
}

/**
 * Journey pages that also need a level on Journeys itself (their data comes
 * from /api/journeys, which checks Journeys: server lib/permissions.js
 * journeysLevel): planning pages need Edit, Checkpoints & Alerts need View.
 */
export function journeysNeed(pathname) {
  if (pathname === '/journeys/new' || pathname === '/journeys/optimize' || /^\/journeys\/[^/]+\/edit$/.test(pathname)) return 'modify'
  if (pathname === '/journeys/checkpoints' || pathname === '/journeys/alerts') return 'view'
  return null
}

/** May this user open this path? Its screen is not "No Access", and Journeys is high enough where it must be. */
export function pathOpen(user, pathname) {
  const screen = screenForPath(pathname)
  if (screen && sessionLevel(user, screen) === 'none') return false
  const need = journeysNeed(pathname)
  return !need || atLeast(sessionLevel(user, 'journeys'), need)
}

/** Can the signed-in user open this route? */
export function useCanOpen() {
  const { user } = useSession()
  return path => pathOpen(user, path)
}

/** The first screen this user may open, for when the one they asked for is closed. */
export function firstOpenPath(user) {
  const s = ALL_SCREENS.find(sc => sc.id.startsWith('/') && sessionLevel(user, sc.id) !== 'none')
  return s?.id ?? '/settings'
}

/** The highest level `editor` may give on a screen — never above its own. */
export function grantCap(editor, screenId) {
  return sessionLevel(editor, screenId)
}

/** Count of screens a map leaves open — for a row's "8 / 26" summary. */
export function openCount(access) {
  return ALL_SCREENS.filter(s => levelIn(access, s.id) !== 'none').length
}
