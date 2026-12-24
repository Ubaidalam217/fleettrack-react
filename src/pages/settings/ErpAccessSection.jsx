import { useEffect, useRef } from 'react'
import { Field } from './FormKit'
import { inputStyle } from './formStyles'
import { useSession } from '../../data/session'
import { IS_REAL } from '../../data/mode'
import {
  ERP_MODULE_GROUPS, ERP_ROLE_OPTIONS, emptyErp, erpAllowedFor, erpBadge, erpGroupState,
  toggleErpGroup, toggleErpModule,
} from '../../data/erpModules'

/**
 * "ERP access" on a login account: may this account open the ERP with its
 * FleetmaxX email and password, as which ERP role, with which modules.
 *
 * Super Admin only, on both sides: this section renders for nobody else, and
 * the server refuses the field from anybody else (routes/users.js). It only
 * exists against the real API; the ERP asks the server at its own sign-in.
 * And only on a Group Global Admin account (owner, 2026-12-24): the BG user
 * and sub-user forms never show it.
 */
export function useCanManageErp() {
  const { user } = useSession()
  return IS_REAL && user?.role === 'SUPER_ADMIN'
}

const CHECK = { width: 15, height: 15, accentColor: 'var(--ft-accent)', cursor: 'pointer', flexShrink: 0 }

function GroupCheckbox({ state, onChange, label }) {
  const ref = useRef(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some'
  }, [state])
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={`All of ${label}`}
      checked={state === 'all'}
      onChange={e => onChange(e.target.checked)}
      style={CHECK}
    />
  )
}

/**
 * @param {object|null} value     draft.erp (null/undefined = nothing set yet)
 * @param {(erp) => void} onChange
 * @param {object} errors         form errors; reads 'erp.role' and 'erp.modules'
 * @param {boolean} [bare]        no heading or divider: the caller frames it
 * @param {string} role           the account's role: the section exists for a
 *                                Group Global Admin account only (owner,
 *                                2026-12-24; the server refuses it for others)
 */
export default function ErpAccessSection({ value, onChange, errors = {}, bare = false, role }) {
  const allowed = useCanManageErp()
  if (!allowed || !erpAllowedFor(role)) return null

  const erp = value ?? emptyErp()
  const set = patch => onChange({ ...erp, ...patch })

  return (
    <section
      aria-label="ERP access"
      style={bare ? undefined : { marginTop: 20, paddingTop: 14, borderTop: '1px solid var(--c-border2)' }}
    >
      {!bare && (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
          <span style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--c-text1)' }}>ERP access</span>
          <span style={{ fontSize: 10.5, fontWeight: 700, padding: '1px 7px', borderRadius: 999, color: 'var(--c-text3)', background: 'var(--c-progress)' }}>
            Super Admin only
          </span>
        </div>
      )}

      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 9, cursor: 'pointer', fontSize: 12.5, color: 'var(--c-text2)' }}>
        <input
          type="checkbox"
          name="erp.access"
          checked={erp.access}
          onChange={e => set({ access: e.target.checked })}
          style={{ ...CHECK, marginTop: 1 }}
        />
        <span>
          Allow this user to open the ERP with the same login
          <span style={{ display: 'block', fontSize: 10.5, color: 'var(--c-text3)', marginTop: 2, lineHeight: 1.45 }}>
            Same email and password as here. Changes apply at the user’s next ERP sign-in. A first or reset
            password must be changed here before the ERP accepts it.
          </span>
        </span>
      </label>

      {erp.access && (
        <div style={{ marginTop: 14, display: 'grid', gap: 14 }}>
          <div style={{ maxWidth: 320 }}>
            <Field
              label="ERP role"
              required
              error={errors['erp.role']}
              hint={ERP_ROLE_OPTIONS.find(o => o.value === erp.role)?.hint}
            >
              <select
                name="erp.role"
                value={erp.role}
                onChange={e => set({ role: e.target.value })}
                aria-invalid={!!errors['erp.role'] || undefined}
                style={inputStyle(!!errors['erp.role'])}
              >
                <option value="">— Select —</option>
                {ERP_ROLE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </Field>
          </div>

          {erp.role === 'employee' && (
            <div>
              <div style={{ fontSize: 11.5, fontWeight: 650, color: 'var(--c-text2)', marginBottom: 6 }}>
                ERP modules<span style={{ color: '#ef4444', marginLeft: 3 }}>*</span>
                <span style={{ fontWeight: 500, color: 'var(--c-text3)', marginLeft: 8 }}>{erp.modules.length} selected</span>
              </div>
              {errors['erp.modules'] && (
                <div role="alert" style={{ fontSize: 10.5, color: '#ef4444', marginBottom: 6 }}>{errors['erp.modules']}</div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10 }}>
                {ERP_MODULE_GROUPS.map(g => (
                  <fieldset
                    key={g.section}
                    style={{ margin: 0, padding: '8px 10px 10px', border: '1px solid var(--c-border2)', borderRadius: 10, minWidth: 0 }}
                  >
                    <legend style={{ padding: '0 4px', display: 'flex', alignItems: 'center', gap: 6, fontSize: 10.5, fontWeight: 700, letterSpacing: '0.05em', color: 'var(--c-text3)' }}>
                      <GroupCheckbox
                        label={g.section}
                        state={erpGroupState(erp, g.section)}
                        onChange={on => onChange(toggleErpGroup(erp, g.section, on))}
                      />
                      {g.section}
                    </legend>
                    <div style={{ display: 'grid', gap: 5 }}>
                      {g.modules.map(m => (
                        <label key={m.key} style={{ display: 'flex', alignItems: 'flex-start', gap: 7, fontSize: 12, color: 'var(--c-text2)', cursor: 'pointer', lineHeight: 1.35 }}>
                          <input
                            type="checkbox"
                            name={`erp.modules.${m.key}`}
                            checked={erp.modules.includes(m.key)}
                            onChange={e => onChange(toggleErpModule(erp, m.key, e.target.checked))}
                            style={{ ...CHECK, width: 14, height: 14, marginTop: 1 }}
                          />
                          {m.label}
                        </label>
                      ))}
                    </div>
                  </fieldset>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  )
}

/**
 * "ERP: on / off" for a list row. Renders nothing for a non-Super-Admin (no erp
 * data), or for an account whose role cannot open the ERP when `role` is given.
 */
export function ErpBadge({ erp, role }) {
  if (role !== undefined && !erpAllowedFor(role)) return null
  const b = erpBadge(erp)
  if (!b) return null
  return (
    <span
      title={b.title}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap',
        fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 999,
        color: b.on ? 'var(--ft-accent)' : 'var(--c-text3)',
        background: b.on ? 'color-mix(in srgb, var(--ft-accent) 12%, transparent)' : 'var(--c-progress)',
        border: `1px solid ${b.on ? 'color-mix(in srgb, var(--ft-accent) 30%, transparent)' : 'transparent'}`,
      }}
    >
      {b.label}
    </span>
  )
}
