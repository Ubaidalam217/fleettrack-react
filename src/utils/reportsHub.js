/**
 * The pure parts of the "Run a Report" hub (pages/reports/ReportsHub.jsx):
 * search, the "New" window, folding long cards and merging the tiny ones.
 * No React, no storage, so each rule is tested on its own.
 */

/** A card folds after this many reports; the rest sit behind "Show N more". */
export const FOLD_AT = 5
/** A report wears the "New" tag for this many days after its `since` date. */
export const NEW_DAYS = 30

const DAY_MS = 86_400_000

/** 'YYYY-MM-DD' as local midnight (new Date('2026-11-30') would be UTC). */
function parseDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? ''))
  if (!m) return null
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
}

/**
 * Is this report new? True from its `since` date for NEW_DAYS days. `now` is
 * injectable so the window can be tested; a report with no (or a bad, or a
 * future) `since` is not new.
 */
export function isNewReport(report, now = new Date()) {
  const start = parseDay(report?.since)
  if (!start) return false
  const age = (now.getTime() - start.getTime()) / DAY_MS
  return age >= 0 && age < NEW_DAYS
}

const norm = s => String(s ?? '').trim().toLowerCase()

/** Does a report match the search text, by name or by description? Empty text matches everything. */
export function matchesReport(report, query) {
  const q = norm(query)
  if (!q) return true
  return norm(report.label).includes(q) || norm(report.desc).includes(q)
}

/** Splits `text` around the (case-insensitive) matches of `query`: [{ text, hit }]. */
export function splitHighlight(text, query) {
  const s = String(text ?? '')
  const q = norm(query)
  if (!q) return [{ text: s, hit: false }]
  const parts = []
  const lower = s.toLowerCase()
  let at = 0
  for (;;) {
    const i = lower.indexOf(q, at)
    if (i < 0) break
    if (i > at) parts.push({ text: s.slice(at, i), hit: false })
    parts.push({ text: s.slice(i, i + q.length), hit: true })
    at = i + q.length
  }
  if (at < s.length) parts.push({ text: s.slice(at), hit: false })
  return parts.length ? parts : [{ text: s, hit: false }]
}

/**
 * Reminder (2 reports) and Expense (1) are too small for a card each: they
 * share one, "Reminder & Expense", placed where the first of them was.
 */
export const MERGED_CARDS = [
  { id: 'reminder-expense', title: 'Reminder & Expense', from: ['reminder', 'expense'],
    desc: 'Maintenance and renewal reminders, and what each vehicle costs.' },
]

export function mergeSmallCategories(categories, merges = MERGED_CARDS) {
  const out = []
  const done = new Set()
  for (const c of categories) {
    const m = merges.find(x => x.from.includes(c.id))
    if (!m) { out.push(c); continue }
    if (done.has(m.id)) continue
    done.add(m.id)
    const parts = m.from.map(id => categories.find(x => x.id === id)).filter(Boolean)
    out.push({ id: m.id, title: m.title, desc: m.desc, reports: parts.flatMap(p => p.reports) })
  }
  return out
}

/**
 * The cards to draw: each category cut down to the reports the user may open
 * and that match the search; a card left empty is dropped. `only` limits it to
 * one card (a category chip).
 */
export function filterCategories(categories, { canOpen = () => true, query = '', only = null } = {}) {
  return categories
    .filter(c => !only || c.id === only)
    .map(c => ({ ...c, reports: c.reports.filter(r => canOpen(r.path) && matchesReport(r, query)) }))
    .filter(c => c.reports.length)
}

/**
 * Which rows of a card show. A card folds after FOLD_AT reports unless it is
 * `expanded` or folding is off (a search, or a single category, shows the lot).
 */
export function foldReports(reports, { expanded = false, fold = true, at = FOLD_AT } = {}) {
  if (!fold || expanded || reports.length <= at) return { shown: reports, hidden: 0, foldable: reports.length > at && fold }
  return { shown: reports.slice(0, at), hidden: reports.length - at, foldable: true }
}

/** Resolves stored paths to reports (the first catalogue that lists the path), dropping unknown or closed ones. */
export function resolveRecent(paths, sources, canOpen = () => true) {
  const out = []
  for (const p of paths) {
    for (const S of sources) {
      const r = S.menu.find(x => x.path === p)
      if (r) {
        if (canOpen(r.path)) out.push({ ...r, hub: S.hub, titled: S.titles })
        break
      }
    }
  }
  return out
}
