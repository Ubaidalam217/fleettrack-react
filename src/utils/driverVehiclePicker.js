/**
 * Pure filtering for the single-choice vehicle picker used by the driver forms.
 * A scope is one entry of the report scope index ({ key, ids }); null = every vehicle.
 */
import { matchesSearch } from './reportScope.js'

/** Look a scope up by key in the index ({bg, group, branch}). */
export function findScope(index, key) {
  if (!key || key === 'all') return null
  return ['bg', 'group', 'branch'].flatMap(k => index?.[k] ?? []).find(s => s.key === key) ?? null
}

/**
 * The vehicles the picker lists: inside the scope, matching the search, sorted by label.
 * The currently chosen vehicle always stays in the list so the select can show it.
 */
export function pickerVehicles(vehicles, { scope = null, q = '', labelOf, noteOf, keepId = '' } = {}) {
  const inScope = scope ? new Set(scope.ids) : null
  return [...(vehicles ?? [])]
    .filter(v => v.id === keepId || (
      (!inScope || inScope.has(v.id)) && (matchesSearch(labelOf(v), q) || matchesSearch(noteOf?.(v), q))
    ))
    .sort((a, b) => String(labelOf(a)).localeCompare(String(labelOf(b))))
}
