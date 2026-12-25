import { useState } from 'react'
import { Search } from 'lucide-react'
import { MultiSelect, CheckRow, SearchSelect } from './controls'
import { useVehicleScope } from '../../hooks/useVehicleScope'
import { findScope, hasScopes, isEmptySelection, matchesSearch, NO_VEHICLE_HINT, resolveScopeView, scopeOptionGroups, selectionForScope } from '../../utils/reportScope'

const RULE = <div style={{ height: 1, background: 'var(--c-border)', margin: '4px 2px' }} />

/**
 * The report's vehicle choice, two fields: COMPANY (all companies / one company, group or branch =
 * that scope's vehicles, client 2026-12-02/03) and VEHICLES (the ticks, limited to the chosen scope).
 *
 * It only changes the page's own selection: `selectedIds` is null (all) or an array of
 * vehicle ids and `onChange` receives the same, so a page keeps its state and its loading.
 * Every report starts with NO vehicle chosen (selection [], owner 2026-12-13): the
 * field says "Select at least one vehicle" until one is ticked or a company picked.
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
  const [chosenKey, setChosenKey] = useState(null)
  const index = useVehicleScope(vehicles, rowOf)
  const allIds = vehicles.map(v => v.id)
  const showScopes = hasScopes(index)
  const view = resolveScopeView(index, selectedIds, allIds, chosenKey)
  const listed = view.scope ? vehicles.filter(v => view.listIds.includes(v.id)) : vehicles
  const listedIds = listed.map(v => v.id)
  const selected = new Set(selectedIds ?? allIds)
  const allSelected = listedIds.length > 0 && listedIds.every(id => selected.has(id))
  const searching = q.trim() !== ''

  const apply = next => onChange(next.length === allIds.length ? null : allIds.filter(x => next.includes(x)))
  const toggleVehicle = id => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id); else next.add(id)
    apply([...next])
  }
  const toggleAll = () => {
    if (!view.scope) return onChange(allSelected ? [] : null)
    const next = new Set(selected)
    for (const id of listedIds) { if (allSelected) next.delete(id); else next.add(id) }
    apply([...next])
  }
  const pickScope = key => {
    const scope = findScope(index, key)
    setChosenKey(scope ? scope.key : null)
    setQ('')
    onChange(selectionForScope(scope, allIds))
  }
  const shown = listed.filter(v => matchesSearch(labelOf(v), q) || matchesSearch(noteOf?.(v), q))
  const optionText = s => {
    const partial = view.key === s.key && view.selectedCount !== s.ids.length
    return partial ? `${s.label} (${view.selectedCount} of ${s.ids.length})` : `${s.label} (${s.ids.length})`
  }

  const customText = view.selectedCount === 0 ? 'Choose a company…' : `Custom selection (${view.selectedCount})`
  const pickedScope = view.scope ? scopeOptionGroups(index).flatMap(g => g.scopes).find(x => x.key === view.key) : null
  const companySummary = view.key === 'all' ? 'All companies' : view.key === 'custom' ? customText : (pickedScope ? optionText(pickedScope) : view.scope?.label ?? 'All companies')

  return (
    <>
      {showScopes && (
        <SearchSelect
          label="COMPANY"
          id="report-company-select"
          searchLabel="Search companies"
          disabled={disabled}
          current={view.key}
          summary={companySummary}
          onPick={pickScope}
          top={[
            { value: 'all', label: 'All companies' },
            ...(view.key === 'custom' ? [{ value: 'custom', label: customText, disabled: true }] : []),
          ]}
          groups={scopeOptionGroups(index).map(g => ({
            title: g.title,
            options: g.scopes.map(sc => ({ value: sc.key, label: optionText(sc) })),
          }))}
        />
      )}
      <MultiSelect
        label={label} summary={summary} disabled={disabled ?? vehicles.length === 0}
        hint={!disabled && vehicles.length > 0 && isEmptySelection(selectedIds) ? NO_VEHICLE_HINT : null}
      >
        <div style={{ position: 'sticky', top: -6, zIndex: 1, background: 'var(--c-card)', padding: '2px 2px 6px', margin: '-6px -6px 2px', paddingTop: 6 }}>
          <div style={{ position: 'relative', margin: '0 6px' }}>
            <Search size={13} aria-hidden style={{ position: 'absolute', left: 8, top: 8, color: 'var(--c-text3)' }} />
            <input
              type="search"
              aria-label="Search vehicles"
              placeholder="Search vehicles"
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
            <CheckRow checked={allSelected} onChange={toggleAll}>
              <strong>{view.scope ? `All of ${view.scope.label} (${listedIds.length})` : allLabel}</strong>
            </CheckRow>
            {RULE}
          </>
        )}
        {shown.map(v => (
          <CheckRow key={v.id} checked={selected.has(v.id)} onChange={() => toggleVehicle(v.id)} note={noteOf?.(v) ?? null}>
            {labelOf(v)}
          </CheckRow>
        ))}
        {searching && shown.length === 0 && (
          <div style={{ padding: '8px', fontSize: 12, color: 'var(--c-text3)' }}>Nothing matches.</div>
        )}
      </MultiSelect>
    </>
  )
}
