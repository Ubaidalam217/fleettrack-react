import { useId } from 'react'
import { LABEL, FIELD } from './reportStyles'
import { scopeOptionGroups } from '../../utils/reportScope'

/**
 * One COMPANY field for the list reports that start from Settings (Vehicle & Driver
 * List, List of Drivers, Driver ID Expiry): All, or one Company, Group, Branch or GGB.
 * `index` comes from useOrgScope(); `value` is 'all' or a scope key ('bg:<id>').
 * Hidden when there is only the one company and nothing else to choose.
 *
 * @param {(scope) => string} [countOf]  the option's count text; vehicles by default
 */
export default function OrgScopeField({ index, value, onChange, countOf, allLabel = 'All companies', minWidth = 220 }) {
  const id = useId()
  const groups = scopeOptionGroups(index)
  const options = groups.reduce((n, g) => n + g.scopes.length, 0)
  if (options <= 1 && value === 'all') return null
  const count = countOf ?? (s => `${s.ids.length} vehicle${s.ids.length === 1 ? '' : 's'}`)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth }}>
      <label style={LABEL} htmlFor={id}>COMPANY</label>
      <select id={id} value={value} onChange={e => onChange(e.target.value)} style={{ ...FIELD, cursor: 'pointer' }}>
        <option value="all">{allLabel}</option>
        {groups.map(g => (
          <optgroup key={g.kind} label={g.title}>
            {g.scopes.map(s => <option key={s.key} value={s.key}>{s.label} ({count(s)})</option>)}
          </optgroup>
        ))}
      </select>
    </div>
  )
}
