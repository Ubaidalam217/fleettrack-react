/**
 * The search inside a pick-one dropdown with many options (client, 2026-12-25: the Company field of the
 * reports had no search box while the Vehicles field had one; hundreds of companies).
 * Pure: no React.
 */

const norm = s => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim()

/** Does an option's text match the typed words? Every word must be found, in any order. */
export function matchesOption(label, q) {
  const words = norm(q).split(' ').filter(Boolean)
  if (words.length === 0) return true
  const text = norm(label)
  return words.every(w => text.includes(w))
}

/**
 * Keep only the matching options of each group and drop the groups left empty.
 * @param {{ title: string, options: { value: string, label: string }[] }[]} groups
 * @returns {{ title: string, options: { value: string, label: string }[] }[]}
 */
export function filterOptionGroups(groups, q) {
  return (groups ?? [])
    .map(g => ({ ...g, options: g.options.filter(o => matchesOption(o.label, q)) }))
    .filter(g => g.options.length > 0)
}

/** The first option Enter would pick, or null. */
export function firstOption(groups, q) {
  return filterOptionGroups(groups, q)[0]?.options[0] ?? null
}
