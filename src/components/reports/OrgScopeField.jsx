import { useId } from 'react'
import { SearchSelect } from './controls'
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
  const labelOf = s => `${s.label} (${count(s)})`
  const all = groups.flatMap(g => g.scopes)
  const picked = value === 'all' ? null : all.find(s => s.key === value)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth }}>
      <SearchSelect
        label="COMPANY"
        id={id}
        searchLabel="Search companies"
        summary={picked ? labelOf(picked) : allLabel}
        current={value}
        onPick={onChange}
        top={[{ value: 'all', label: allLabel }]}
        groups={groups.map(g => ({ title: g.title, options: g.scopes.map(sc => ({ value: sc.key, label: labelOf(sc) })) }))}
      />
    </div>
  )
}
