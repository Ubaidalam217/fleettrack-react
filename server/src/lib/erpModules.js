/**
 * The ERP's roles and module keys, for validating what a Super Admin sets on an
 * account (routes/users.js) and what POST /api/erp/verify hands back.
 *
 * KEEP IN SYNC, BY HAND, WITH TWO OTHER LISTS:
 *   - the ERP's src/lib/moduleRegistry.ts MODULE_GROUPS (the source of truth;
 *     the CLIENT section is left out on purpose: those pages exist only for
 *     company-restricted ERP client users, which is phase 2), and
 *   - src/data/erpModules.js in the web app (same keys, with labels).
 * src/data/erpModules.test.js fails when this file and the web copy disagree.
 * A key the ERP does not know is dropped by the ERP at sign-in, so a stale
 * list here fails closed (a module is not granted) rather than open.
 */

export const ERP_ROLES = Object.freeze(['master_admin', 'employee'])

export const ERP_MODULE_KEYS = Object.freeze([
  // MAIN
  'dashboard', 'wall_board', 'activity', 'certificates', 'pending_certificates', 'quotations',
  // FLEET
  'vehicles', 'clients', 'technician_activity',
  // TECHNICAL
  'inventory_vendors', 'inventory_products', 'inventory_devices', 'inventory_sims',
  'inventory_tech_stock', 'inventory_device_summary',
  // INVOICE REQUESTS
  'unquoted_certificates', 'requested_invoices',
  // FINANCE
  'finance_receivables', 'finance_invoices', 'finance_record_payment', 'finance_payments',
  'finance_aging', 'finance_forecast', 'finance_statements', 'finance_payment_report',
  'finance_manager',
  // PAYABLE
  'payables_bills', 'payables_debit_notes', 'payables_record_payment', 'payables_payments',
  'payables_report', 'payables_statements',
  // SYSTEM
  'notifications', 'sim_verification', 'bulk_upload', 'technicians', 'settings',
])

const KEY_SET = new Set(ERP_MODULE_KEYS)

export const isErpModule = key => typeof key === 'string' && KEY_SET.has(key)

/**
 * The stored module list → what the ERP receives: known keys only, de-duplicated,
 * in registry order. A master admin gets none (the ERP lets a master open
 * everything, so a list would only be noise).
 */
export function erpModulesFor(role, stored) {
  if (role !== 'employee') return []
  const held = new Set(Array.isArray(stored) ? stored : [])
  return ERP_MODULE_KEYS.filter(k => held.has(k))
}
