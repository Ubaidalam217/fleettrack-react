import { describe, expect, it } from 'vitest'
import {
  isNewReport, matchesReport, splitHighlight, mergeSmallCategories, filterCategories, foldReports, resolveRecent, FOLD_AT, NEW_DAYS,
} from './reportsHub'
import { REPORT_CATEGORIES, REPORTS_MENU } from '../components/sidebar/reportsNav'

const R = (id, label, desc = '', extra = {}) => ({ id, label, desc, path: `/reports/${id}`, ...extra })

describe('New tag', () => {
  const r = { since: '2026-11-30' }
  it('shows from the since date for 30 days', () => {
    expect(isNewReport(r, new Date(2026, 10, 30, 0, 0))).toBe(true)
    expect(isNewReport(r, new Date(2026, 11, 29, 23, 59))).toBe(true)
    expect(isNewReport(r, new Date(2026, 11, 30, 0, 0))).toBe(false)
    expect(NEW_DAYS).toBe(30)
  })
  it('is off before the date, without a date and with a bad date', () => {
    expect(isNewReport(r, new Date(2026, 10, 29))).toBe(false)
    expect(isNewReport({}, new Date())).toBe(false)
    expect(isNewReport({ since: 'soon' }, new Date())).toBe(false)
  })
  it('the catalogue marks the new fuel reports', () => {
    const now = new Date(2026, 10, 30, 12)
    const fresh = REPORTS_MENU.filter(x => isNewReport(x, now)).map(x => x.id)
    expect(fresh).toEqual(expect.arrayContaining(['fuel-level', 'fuel-fill-drain', 'fuel-consumption', 'fuel-economy', 'fuel-abnormal', 'expiry-gate-pass']))
  })
})

describe('search', () => {
  const reports = [R('a', 'Fuel Level', 'Fuel level over time.'), R('b', 'Trip Report', 'Each trip, with fuel used.'), R('c', 'GYR Report', 'Rating.')]
  it('matches name and description, ignoring case', () => {
    expect(reports.filter(x => matchesReport(x, 'FUEL')).map(x => x.id)).toEqual(['a', 'b'])
    expect(reports.filter(x => matchesReport(x, '  rating '))).toHaveLength(1)
    expect(reports.every(x => matchesReport(x, ''))).toBe(true)
  })
  it('splits text around matches', () => {
    expect(splitHighlight('Fuel Fuel x', 'fuel')).toEqual([
      { text: 'Fuel', hit: true }, { text: ' ', hit: false }, { text: 'Fuel', hit: true }, { text: ' x', hit: false },
    ])
    expect(splitHighlight('abc', '')).toEqual([{ text: 'abc', hit: false }])
  })
  it('keeps only cards with a match and only reports the user can open', () => {
    const cats = [{ id: 'x', title: 'X', reports }, { id: 'y', title: 'Y', reports: [R('d', 'Other')] }]
    const out = filterCategories(cats, { query: 'fuel' })
    expect(out.map(c => c.id)).toEqual(['x'])
    expect(out[0].reports.map(r => r.id)).toEqual(['a', 'b'])
    expect(filterCategories(cats, { canOpen: p => p !== '/reports/a', query: 'fuel' })[0].reports.map(r => r.id)).toEqual(['b'])
    expect(filterCategories(cats, { canOpen: () => false })).toEqual([])
    expect(filterCategories(cats, { only: 'y' }).map(c => c.id)).toEqual(['y'])
  })
})

describe('folding', () => {
  const list = n => Array.from({ length: n }, (_, i) => R(`r${i}`, `R${i}`))
  it('folds after five', () => {
    const f = foldReports(list(10))
    expect(f.shown).toHaveLength(FOLD_AT)
    expect(f.hidden).toBe(5)
    expect(f.foldable).toBe(true)
  })
  it('shows all when expanded, unfolded or short', () => {
    expect(foldReports(list(10), { expanded: true })).toMatchObject({ hidden: 0, foldable: true })
    expect(foldReports(list(10), { expanded: true }).shown).toHaveLength(10)
    expect(foldReports(list(10), { fold: false })).toMatchObject({ hidden: 0, foldable: false })
    expect(foldReports(list(5))).toMatchObject({ hidden: 0, foldable: false })
  })
})

describe('merged Reminder & Expense card', () => {
  it('joins the two small categories into one at the first one\'s place', () => {
    const out = mergeSmallCategories(REPORT_CATEGORIES)
    const ids = out.map(c => c.id)
    expect(ids).not.toContain('reminder')
    expect(ids).not.toContain('expense')
    const merged = out.find(c => c.id === 'reminder-expense')
    expect(merged.title).toBe('Reminder & Expense')
    expect(merged.reports.map(r => r.id)).toEqual(['reminder-status', 'reminder-history', 'expense-report'])
    expect(ids.indexOf('reminder-expense')).toBe(REPORT_CATEGORIES.findIndex(c => c.id === 'reminder'))
    expect(out.flatMap(c => c.reports)).toHaveLength(REPORTS_MENU.length)
  })
})

describe('resolving recent paths', () => {
  const S = [{ menu: [R('a', 'A'), R('b', 'B')], hub: '/reports' }, { menu: [R('c', 'C')], hub: '/reports/oil-gas', titles: true }]
  it('maps paths to reports in order, drops unknown and closed ones', () => {
    const out = resolveRecent(['/reports/c', '/reports/zzz', '/reports/a', '/reports/b'], S, p => p !== '/reports/b')
    expect(out.map(r => r.id)).toEqual(['c', 'a'])
    expect(out[0]).toMatchObject({ hub: '/reports/oil-gas', titled: true })
  })
})
