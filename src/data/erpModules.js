/**
 * ERP access on a login account: the roles and module checklist a Super Admin
 * picks from, and the pure form logic behind the "ERP access" section
 * (pages/settings/ErpAccessSection.jsx).
 *
 * KEEP IN SYNC, BY HAND, with the ERP's src/lib/moduleRegistry.ts MODULE_GROUPS
 * (same keys, same labels, same groups; its CLIENT section is left out: those
 * pages are for company-restricted ERP client users, phase 2) and with
 * server/src/lib/erpModules.js, which validates the keys. erpModules.test.js
 * fails when this file and the server copy disagree.
 *
 * A change saved here applies at the account's next ERP sign-in.
 */

export const ERP_ROLE_OPTIONS = Object.freeze([
  { value: 'master_admin', label: 'Master admin', hint: 'Opens every ERP screen and manages ERP employees.' },
  { value: 'employee', label: 'Employee', hint: 'Opens only the modules ticked below.' },
])

export const ERP_MODULE_GROUPS = Object.freeze([
  {
    section: 'MAIN',
    modules: [
      { key: 'dashboard', label: 'Dashboard' },
      { key: 'wall_board', label: 'Wall Board' },
      { key: 'activity', label: 'Activity' },
      { key: 'certificates', label: 'Certificates' },
      { key: 'pending_certificates', label: 'Pending for Certificate' },
      { key: 'quotations', label: 'Quotations' },
    ],
  },
  {
    section: 'FLEET',
    modules: [
      { key: 'vehicles', label: 'Vehicles' },
      { key: 'clients', label: 'Clients' },
      { key: 'technician_activity', label: 'Technician Activity' },
    ],
  },
  {
    section: 'TECHNICAL',
    modules: [
      { key: 'inventory_vendors', label: 'Vendors' },
      { key: 'inventory_products', label: 'Products' },
      { key: 'inventory_devices', label: 'Devices' },
      { key: 'inventory_sims', label: 'SIM Cards' },
      { key: 'inventory_tech_stock', label: 'Technician Stock' },
      { key: 'inventory_device_summary', label: 'Product Summary' },
    ],
  },
  {
    section: 'INVOICE REQUESTS',
    modules: [
      { key: 'unquoted_certificates', label: 'Unquoted Certificates' },
      { key: 'requested_invoices', label: 'Requested Invoices' },
    ],
  },
  {
    section: 'FINANCE',
    modules: [
      { key: 'finance_receivables', label: 'Receivables Dashboard' },
      { key: 'finance_invoices', label: 'All Invoices' },
      { key: 'finance_record_payment', label: 'Record Payment' },
      { key: 'finance_payments', label: 'Payment History' },
      { key: 'finance_aging', label: 'Aging Report' },
      { key: 'finance_forecast', label: 'Monthly Forecast' },
      { key: 'finance_statements', label: 'Statement of Account' },
      { key: 'finance_payment_report', label: 'Payment Received Report' },
      { key: 'finance_manager', label: 'Finance Manager (Credit Notes, Edit, Void, Reverse)' },
    ],
  },
  {
    section: 'PAYABLE',
    modules: [
      { key: 'payables_bills', label: 'All Payables' },
      { key: 'payables_debit_notes', label: 'Debit Notes' },
      { key: 'payables_record_payment', label: 'Record Payment (Payables)' },
      { key: 'payables_payments', label: 'Payment History (Payables)' },
      { key: 'payables_report', label: 'Payment Paid Report' },
      { key: 'payables_statements', label: 'Vendor Statement of Account' },
    ],
  },
  {
    section: 'SYSTEM',
    modules: [
      { key: 'notifications', label: 'Notifications' },
      { key: 'sim_verification', label: 'SIM Verification' },
      { key: 'bulk_upload', label: 'Bulk Upload' },
      { key: 'technicians', label: 'Technicians' },
      { key: 'settings', label: 'Settings' },
    ],
  },
])

export const ERP_MODULE_KEYS = Object.freeze(ERP_MODULE_GROUPS.flatMap(g => g.modules.map(m => m.key)))
const KEY_SET = new Set(ERP_MODULE_KEYS)

/** Access off, nothing chosen: what a new account starts with. */
export const emptyErp = () => ({ access: false, role: '', modules: [] })

/**
 * The API's `erp` object → form state. `null` when the API did not send one,
 * which is every caller that is not a Super Admin: the section is then neither
 * shown nor sent back.
 */
export function erpToFe(apiErp) {
  if (!apiErp || typeof apiErp !== 'object') return null
  const held = new Set(Array.isArray(apiErp.modules) ? apiErp.modules : [])
  return {
    access: apiErp.access === true,
    role: apiErp.role === 'master_admin' || apiErp.role === 'employee' ? apiErp.role : '',
    modules: ERP_MODULE_KEYS.filter(k => held.has(k)),
  }
}

/** Form state → the API's `erp` object. Unknown keys are dropped; a master admin sends none. */
export function erpToApi(erp) {
  const role = erp.role || null
  return {
    access: !!erp.access,
    role,
    modules: role === 'employee' ? sortModules(erp.modules) : [],
  }
}

/**
 * The one account role that may open the ERP (owner, 2026-12-24). The server
 * enforces the same rule (server/src/lib/erpAccess.js); this only decides
 * which forms show the section.
 */
export const ERP_ACCESS_ROLE = 'GGB_ADMIN'
export const erpAllowedFor = role => role === ERP_ACCESS_ROLE

/**
 * The `erp` key for a create/update body: present only when the form holds an
 * ERP section (a Super Admin is editing) AND the account is a GGB admin, so
 * nothing is ever sent for other roles (the server switches theirs off).
 *
 * @param {object} row
 * @param {string} [role] the account's role; defaults to row.role
 */
export const erpPayload = (row, role = row?.role) =>
  row && row.erp && erpAllowedFor(role) ? { erp: erpToApi(row.erp) } : {}

const sortModules = list => {
  const held = new Set(Array.isArray(list) ? list : [])
  return ERP_MODULE_KEYS.filter(k => held.has(k) && KEY_SET.has(k))
}

/** Field errors keyed like the server's ('erp.role', 'erp.modules'); {} when fine. */
export function validateErp(erp) {
  if (!erp || !erp.access) return {}
  const errors = {}
  if (!erp.role) errors['erp.role'] = 'Choose an ERP role'
  else if (erp.role === 'employee' && sortModules(erp.modules).length === 0) {
    errors['erp.modules'] = 'Choose at least one module'
  }
  return errors
}

/** Tick or untick one module. */
export function toggleErpModule(erp, key, on) {
  if (!KEY_SET.has(key)) return erp
  const held = new Set(erp.modules)
  if (on) held.add(key)
  else held.delete(key)
  return { ...erp, modules: sortModules([...held]) }
}

/** Tick or untick a whole group. */
export function toggleErpGroup(erp, section, on) {
  const group = ERP_MODULE_GROUPS.find(g => g.section === section)
  if (!group) return erp
  const held = new Set(erp.modules)
  for (const m of group.modules) (on ? held.add(m.key) : held.delete(m.key))
  return { ...erp, modules: sortModules([...held]) }
}

/** 'all' | 'some' | 'none' of a group's modules are ticked. */
export function erpGroupState(erp, section) {
  const group = ERP_MODULE_GROUPS.find(g => g.section === section)
  if (!group) return 'none'
  const held = new Set(erp.modules)
  const n = group.modules.filter(m => held.has(m.key)).length
  return n === 0 ? 'none' : n === group.modules.length ? 'all' : 'some'
}

/**
 * The list badge: null when there is no ERP section to show (not a Super Admin),
 * else { on, label, title }.
 */
export function erpBadge(erp) {
  if (!erp) return null
  if (!erp.access) return { on: false, label: 'ERP: off', title: 'Cannot open the ERP' }
  const role = ERP_ROLE_OPTIONS.find(o => o.value === erp.role)?.label ?? 'No role'
  const detail = erp.role === 'employee' ? `${role}, ${erp.modules.length} module${erp.modules.length === 1 ? '' : 's'}` : role
  return { on: true, label: 'ERP: on', title: `Opens the ERP as ${detail}` }
}
