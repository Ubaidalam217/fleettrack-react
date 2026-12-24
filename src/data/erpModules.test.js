import { describe, expect, it } from 'vitest'
import {
  ERP_MODULE_GROUPS, ERP_MODULE_KEYS, ERP_ROLE_OPTIONS, emptyErp, erpAllowedFor, erpBadge, erpGroupState,
  erpPayload, erpToApi, erpToFe, toggleErpGroup, toggleErpModule, validateErp,
} from './erpModules'
import * as serverCopy from '../../server/src/lib/erpModules.js'
import { user, admin, subuser } from './adapters'

describe('the ERP module list', () => {
  it('is the same, in the same order, as the server copy that validates it', () => {
    expect([...ERP_MODULE_KEYS]).toEqual([...serverCopy.ERP_MODULE_KEYS])
    expect(ERP_ROLE_OPTIONS.map(o => o.value)).toEqual([...serverCopy.ERP_ROLES])
  })

  it('has no duplicate keys and no client-only pages', () => {
    expect(new Set(ERP_MODULE_KEYS).size).toBe(ERP_MODULE_KEYS.length)
    expect(ERP_MODULE_KEYS).not.toContain('client_invoices')
    expect(ERP_MODULE_KEYS).not.toContain('client_statement')
    expect(ERP_MODULE_GROUPS.map(g => g.section)).toEqual(['MAIN', 'FLEET', 'TECHNICAL', 'INVOICE REQUESTS', 'FINANCE', 'PAYABLE', 'SYSTEM'])
  })
})

describe('ERP form logic', () => {
  it('starts off with nothing chosen', () => {
    expect(emptyErp()).toEqual({ access: false, role: '', modules: [] })
    expect(validateErp(emptyErp())).toEqual({})
  })

  it('reads the API object, dropping unknown keys and keeping registry order', () => {
    expect(erpToFe(null)).toBeNull()
    expect(erpToFe(undefined)).toBeNull()
    expect(erpToFe({ access: true, role: 'employee', modules: ['settings', 'nope', 'dashboard'] }))
      .toEqual({ access: true, role: 'employee', modules: ['dashboard', 'settings'] })
    expect(erpToFe({ access: true, role: 'owner', modules: null })).toEqual({ access: true, role: '', modules: [] })
  })

  it('writes the API object: a master admin sends no modules, unknown keys never leave', () => {
    expect(erpToApi({ access: true, role: 'master_admin', modules: ['dashboard'] }))
      .toEqual({ access: true, role: 'master_admin', modules: [] })
    expect(erpToApi({ access: true, role: 'employee', modules: ['settings', 'x', 'dashboard'] }))
      .toEqual({ access: true, role: 'employee', modules: ['dashboard', 'settings'] })
    expect(erpToApi({ access: false, role: '', modules: [] })).toEqual({ access: false, role: null, modules: [] })
  })

  it('validates: a role is needed, and an employee needs a module', () => {
    expect(validateErp({ access: true, role: '', modules: [] })).toEqual({ 'erp.role': 'Choose an ERP role' })
    expect(validateErp({ access: true, role: 'employee', modules: [] })).toEqual({ 'erp.modules': 'Choose at least one module' })
    expect(validateErp({ access: true, role: 'employee', modules: ['not_real'] })).toEqual({ 'erp.modules': 'Choose at least one module' })
    expect(validateErp({ access: true, role: 'employee', modules: ['dashboard'] })).toEqual({})
    expect(validateErp({ access: true, role: 'master_admin', modules: [] })).toEqual({})
    // Access off: nothing to check, whatever is left in the form.
    expect(validateErp({ access: false, role: '', modules: [] })).toEqual({})
    expect(validateErp(null)).toEqual({})
  })

  it('ticks and unticks one module, ignoring unknown keys', () => {
    let erp = { access: true, role: 'employee', modules: [] }
    erp = toggleErpModule(erp, 'settings', true)
    erp = toggleErpModule(erp, 'dashboard', true)
    expect(erp.modules).toEqual(['dashboard', 'settings'])
    erp = toggleErpModule(erp, 'settings', false)
    expect(erp.modules).toEqual(['dashboard'])
    expect(toggleErpModule(erp, 'drop_tables', true)).toBe(erp)
  })

  it('ticks a whole group and reports all / some / none', () => {
    let erp = { access: true, role: 'employee', modules: [] }
    expect(erpGroupState(erp, 'FLEET')).toBe('none')
    erp = toggleErpModule(erp, 'vehicles', true)
    expect(erpGroupState(erp, 'FLEET')).toBe('some')
    erp = toggleErpGroup(erp, 'FLEET', true)
    expect(erp.modules).toEqual(['vehicles', 'clients', 'technician_activity'])
    expect(erpGroupState(erp, 'FLEET')).toBe('all')
    erp = toggleErpGroup(erp, 'FLEET', false)
    expect(erp.modules).toEqual([])
    expect(toggleErpGroup(erp, 'NOPE', true)).toBe(erp)
  })

  it('makes the list badge, and none without ERP data', () => {
    expect(erpBadge(null)).toBeNull()
    expect(erpBadge({ access: false, role: 'employee', modules: ['dashboard'] })).toMatchObject({ on: false, label: 'ERP: off' })
    expect(erpBadge({ access: true, role: 'master_admin', modules: [] })).toMatchObject({ on: true, label: 'ERP: on', title: 'Opens the ERP as Master admin' })
    expect(erpBadge({ access: true, role: 'employee', modules: ['dashboard', 'settings'] }).title).toBe('Opens the ERP as Employee, 2 modules')
  })
})

describe('ERP fields through the adapters', () => {
  it('sends erp only when the form holds an ERP section, for a GGB admin account', () => {
    expect(erpPayload({})).toEqual({})
    expect(erpPayload({ erp: null })).toEqual({})
    const erp = { access: true, role: 'master_admin', modules: [] }
    expect(erpPayload({ erp }, 'GGB_ADMIN')).toEqual({ erp })
    expect(erpPayload({ role: 'GGB_ADMIN', erp })).toEqual({ erp })
    for (const role of ['SUPER_ADMIN', 'GROUP_ADMIN', 'BG_USER', 'SUB_USER', undefined]) {
      expect(erpPayload({ erp }, role), String(role)).toEqual({})
    }
    expect(erpAllowedFor('GGB_ADMIN')).toBe(true)
    expect(erpAllowedFor('BG_USER')).toBe(false)
  })

  it('a row read without ERP data (not a Super Admin) is saved without it', () => {
    const apiRow = { id: 'u1', email: 'a@b.ae', role: 'BG_USER', status: 'Active', scope: { bgId: 'bg1' } }
    const fe = user.toFe(apiRow)
    expect(fe.erp).toBeNull()
    expect(user.toApiUpdate(fe)).not.toHaveProperty('erp')
    expect(user.toApiCreate(fe)).not.toHaveProperty('erp')
  })

  it('a Super Admin row round-trips its ERP access on a GGB admin only; other kinds never send it', () => {
    const erp = { access: true, role: 'employee', modules: ['activity'] }
    const base = { id: 'u1', email: 'a@b.ae', status: 'Active', erp }
    expect(admin.toApiUpdate(admin.toFe({ ...base, role: 'GGB_ADMIN', scope: { ggbId: 'g1' } })).erp).toEqual(erp)
    expect(admin.toApiUpdate(admin.toFe({ ...base, role: 'GROUP_ADMIN', scope: { groupId: 'gr1' } }))).not.toHaveProperty('erp')
    expect(user.toApiUpdate(user.toFe({ ...base, role: 'BG_USER', scope: { bgId: 'bg1' } }))).not.toHaveProperty('erp')
    expect(user.toApiCreate(user.toFe({ ...base, role: 'BG_USER', scope: { bgId: 'bg1' } }))).not.toHaveProperty('erp')
    expect(subuser.toApiUpdate(subuser.toFe({ ...base, role: 'SUB_USER', scope: { bgId: 'bg1' } }))).not.toHaveProperty('erp')
  })
})
