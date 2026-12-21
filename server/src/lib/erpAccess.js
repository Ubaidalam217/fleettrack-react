/**
 * Who may open the ERP from FleetmaxX, and as what.
 *
 * Shared by the sidebar flag on the account's own session (routes/auth.js),
 * POST /api/erp-launch and POST /api/erp/redeem (routes/erpLaunch.js), so the
 * menu, the launch and the redeem can never disagree.
 *
 *   SUPER_ADMIN             always; enters the ERP as master_admin. Implicit,
 *                           because no form can give a Super Admin ERP access
 *                           (nobody edits an account of equal or higher rank).
 *   every other role        only with erpAccess on AND an ERP role set; enters
 *                           with that role and, for an employee, its modules.
 *
 * Launching also needs an Active account that is no longer on a handed-over
 * password (the same rule POST /api/erp/verify applies).
 */

import { ERP_ROLES, erpModulesFor } from './erpModules.js'

const SUPER_ADMIN = 'SUPER_ADMIN'

/** Should this account see the ERP entry at all? Its own session only. */
export function hasErpAccess(user) {
  if (!user) return false
  if (user.role === SUPER_ADMIN) return true
  return user.erpAccess === true && ERP_ROLES.includes(user.erpRole)
}

/**
 * Why this account may not open the ERP right now, or null when it may.
 * A reason code for the audit line, never shown to anybody.
 */
export function erpRefusal(user) {
  if (!user) return 'no_account'
  if (user.status !== 'Active') return 'inactive'
  if (user.mustChangePassword) return 'must_change_password'
  if (user.role !== SUPER_ADMIN) {
    if (user.erpAccess !== true) return 'no_erp_access'
    if (!ERP_ROLES.includes(user.erpRole)) return 'no_erp_role'
  }
  return null
}

/** What the ERP receives for an account erpRefusal() lets through. */
export function erpIdentity(user) {
  const superAdmin = user.role === SUPER_ADMIN
  const role = superAdmin ? 'master_admin' : user.erpRole
  return {
    ok: true,
    email: user.email,
    name: user.shortName || user.email,
    role,
    modules: superAdmin ? [] : erpModulesFor(role, user.erpModules),
    // Tells the ERP the account is FleetmaxX's Super Admin, the one case in
    // which it may sign the person in as an existing LOCAL master admin row of
    // the same email without converting it (the ERP's fleetmaxLogin.ts).
    superAdmin,
  }
}
