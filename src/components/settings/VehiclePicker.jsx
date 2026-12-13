import { useState } from 'react'
import { useVehicleScope } from '../../hooks/useVehicleScope'
import { hasScopes, scopeOptionGroups } from '../../utils/reportScope'
import { findScope, pickerVehicles } from '../../utils/driverVehiclePicker'
import { ctl } from '../../pages/settings/alignedFormStyles'

const sameRow = v => v

/**
 * Single-choice vehicle field with Company / Group / Branch narrowing and search.
 * `vehicles` are Settings vehicle rows. `labelOf(v)` names one, `noteOf(v)` adds a
 * suffix (e.g. 'currently Ali'). The final select keeps `id` so the form label works.
 */
export default function VehiclePicker({
  id, name, value, onChange, vehicles, labelOf, noteOf, disabled, invalid, emptyText = '— None —', noneText,
}) {
  const [scopeKey, setScopeKey] = useState('all')
  const [q, setQ] = useState('')
  const index = useVehicleScope(vehicles, sameRow)
  const showScopes = hasScopes(index)
  const scope = findScope(index, scopeKey)
  const shown = pickerVehicles(vehicles, { scope, q, labelOf, noteOf, keepId: value })
  const narrow = { ...ctl(false), flex: '1 1 160px', minWidth: 0 }
  const off = disabled || vehicles.length === 0
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {showScopes && (
        <select aria-label="Narrow vehicles by company, group or branch" value={scopeKey} disabled={off}
          onChange={e => setScopeKey(e.target.value)} style={narrow}>
          <option value="all">All companies, groups, branches</option>
          {scopeOptionGroups(index).map(g => (
            <optgroup key={g.kind} label={g.title}>
              {g.scopes.map(s => <option key={s.key} value={s.key}>{s.label} ({s.ids.length})</option>)}
            </optgroup>
          ))}
        </select>
      )}
      {vehicles.length > 8 && (
        <input type="search" aria-label="Search vehicles" placeholder="Search vehicles" value={q} disabled={off}
          onChange={e => setQ(e.target.value)} style={narrow} />
      )}
      <select id={id} name={name} value={value} onChange={e => onChange(e.target.value)} disabled={off}
        aria-invalid={invalid || undefined} style={{ ...ctl(!!invalid, { opacity: off ? 0.6 : 1 }), flex: '1 1 100%' }}>
        <option value="">{vehicles.length === 0 && noneText ? noneText : emptyText}</option>
        {shown.map(v => <option key={v.id} value={v.id}>{labelOf(v)}{noteOf?.(v) ? ` — ${noteOf(v)}` : ''}</option>)}
      </select>
      {(scope || q.trim()) && <span aria-live="polite" style={{ fontSize: 11, color: 'var(--c-text-muted, #64748b)' }}>
        {shown.length} vehicle{shown.length === 1 ? '' : 's'} shown
      </span>}
    </div>
  )
}
