import { useState } from 'react'
import { Search } from 'lucide-react'
import { MultiSelect, CheckRow } from './controls'
import { useVehicleScope } from '../../hooks/useVehicleScope'
import { SCOPE_KINDS, hasScopes, matchesSearch, scopeState, toggleScope } from '../../utils/reportScope'

const RULE = <div style={{ height: 1, background: 'var(--c-border)', margin: '4px 2px' }} />

const HEAD = {
  padding: '8px 8px 2px', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em',
  textTransform: 'uppercase', color: 'var(--c-text3)',
}

/**
 * The VEHICLES control of every report: All vehicles, then by company / group / branch,
 * then the single vehicles (client, 2026-12-02: pick a company and get all its vehicles).
 *
 * It only changes the page's own selection: `selectedIds` is null (all) or an array of
 * vehicle ids and `onChange` receives the same, so a page keeps its state and its loading.
 * Without company data (demo mode, unregistered vehicles) it is the plain vehicle list.
 *
 * @param {object[]} vehicles  { id, ident, ... } the vehicles the user may see
 * @param {string} summary  the closed control's text (the page's selection label)
 * @param {(v) => any} labelOf  a vehicle row's name
 * @param {(v) => any} noteOf  its small second line, if any
 * @param {string} allLabel  'All vehicles' (the Fuel reports say 'All fuel vehicles')
 * @param {(v) => object|null} rowOf  the Settings registration, when it is not found by `ident`
 */
export default function VehicleScopeSelect({
  vehicles, selectedIds, onChange, summary, labelOf = v => v.label, noteOf, allLabel = 'All vehicles',
  label = 'VEHICLES', disabled, rowOf,
}) {
  const [q, setQ] = useState('')
  const index = useVehicleScope(vehicles, rowOf)
  const allIds = vehicles.map(v => v.id)
  const allSelected = selectedIds == null || (allIds.length > 0 && allIds.every(id => selectedIds.includes(id)))
  const selected = new Set(selectedIds ?? allIds)
  const searching = q.trim() !== ''

  const toggleVehicle = id => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id); else next.add(id)
    const arr = allIds.filter(x => next.has(x))
    onChange(arr.length === allIds.length ? null : arr)
  }
  const shown = vehicles.filter(v => matchesSearch(labelOf(v), q) || matchesSearch(noteOf?.(v), q))

  return (
    <MultiSelect label={label} summary={summary} disabled={disabled ?? vehicles.length === 0}>
      <div style={{ position: 'sticky', top: -6, zIndex: 1, background: 'var(--c-card)', padding: '2px 2px 6px', margin: '-6px -6px 2px', paddingTop: 6 }}>
        <div style={{ position: 'relative', margin: '0 6px' }}>
          <Search size={13} aria-hidden style={{ position: 'absolute', left: 8, top: 8, color: 'var(--c-text3)' }} />
          <input
            type="search"
            aria-label="Search vehicles and companies"
            placeholder="Search vehicles or companies"
            value={q}
            onChange={e => setQ(e.target.value)}
            style={{
              width: '100%', boxSizing: 'border-box', padding: '6px 8px 6px 27px', fontSize: 12.5,
              border: '1px solid var(--c-border2)', borderRadius: 7, background: 'var(--c-input)', color: 'var(--c-text1)',
            }}
          />
        </div>
      </div>
      {!searching && (
        <>
          <CheckRow checked={allSelected} onChange={() => onChange(allSelected ? [] : null)}>
            <strong>{allLabel}</strong>
          </CheckRow>
          {RULE}
        </>
      )}
      {hasScopes(index) && SCOPE_KINDS.map(({ kind, title }) => {
        const rows = index[kind].filter(s => matchesSearch(s.label, q))
        if (!rows.length) return null
        return (
          <div key={kind} role="group" aria-label={title}>
            <div style={HEAD}>{title}</div>
            {rows.map(s => {
              const st = scopeState(s, selected)
              return (
                <CheckRow
                  key={s.key}
                  checked={st === 'all'}
                  indeterminate={st === 'some'}
                  onChange={() => onChange(toggleScope(s, selectedIds, allIds))}
                >
                  {s.label} <span style={{ color: 'var(--c-text3)', fontSize: 11 }}>({s.ids.length})</span>
                </CheckRow>
              )
            })}
            {RULE}
          </div>
        )
      })}
      {(hasScopes(index) || searching) && shown.length > 0 && <div style={HEAD}>Vehicles</div>}
      {shown.map(v => (
        <CheckRow key={v.id} checked={selected.has(v.id)} onChange={() => toggleVehicle(v.id)} note={noteOf?.(v) ?? null}>
          {labelOf(v)}
        </CheckRow>
      ))}
      {searching && shown.length === 0 && !hasScopes(index) && (
        <div style={{ padding: '8px', fontSize: 12, color: 'var(--c-text3)' }}>Nothing matches.</div>
      )}
    </MultiSelect>
  )
}
