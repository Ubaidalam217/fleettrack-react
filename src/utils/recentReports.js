/**
 * "Recently opened" reports: the last few report pages the user opened,
 * newest first, kept per user in localStorage. Storage can be blocked (private
 * window), so every access is wrapped; losing the list only empties the strip.
 */

export const RECENT_CAP = 5

export const recentKey = user => `ft-report-recent:${user?.id ?? user?.email ?? 'anon'}`

/** Pure: `path` moved to the front, de-duplicated, cut to `cap`. */
export function pushRecent(list, path, cap = RECENT_CAP) {
  const prev = Array.isArray(list) ? list.filter(p => typeof p === 'string' && p !== path) : []
  return [...new Set([path, ...prev])].slice(0, cap)
}

export function loadRecent(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(raw) ? raw.filter(p => typeof p === 'string').slice(0, RECENT_CAP) : []
  } catch {
    return []
  }
}

/** Records one opened report and returns the new list. */
export function recordRecent(key, path) {
  const next = pushRecent(loadRecent(key), path)
  try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* storage blocked: the strip just won't remember */ }
  return next
}
