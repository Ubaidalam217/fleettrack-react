import { useMemo, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Search, Star, X, Clock, History, ChevronDown, Fuel, ArrowLeft } from 'lucide-react'
import PageShell from '../../components/PageShell'
import {
  REPORT_CATEGORIES, REPORTS_MENU, OIL_GAS_CATEGORIES, OIL_GAS_MENU, REPORTS_HUB_PATH, OIL_GAS_HUB_PATH,
} from '../../components/sidebar/reportsNav'
import { useCurrentUser } from '../../services/authUser'
import { useCanOpen } from '../../data/screens'
import {
  isNewReport, splitHighlight, mergeSmallCategories, filterCategories, foldReports, resolveRecent,
} from '../../utils/reportsHub'
import { recentKey, loadRecent } from '../../utils/recentReports'

/**
 * "Run a Report" — Design B (client-approved, 2026-11-30): a search box, category
 * chips, a Favourites / Recently opened strip and a grid of same-height cards.
 *
 * Client, 2026-11-02 ("Report structure.jpeg"): reports are picked from category
 * cards, like Ctrack MaXx. Favourites are per viewer and per user, so they live
 * in localStorage (`ft-report-favs:<user>`, a list of report ids); losing them
 * (private window, cleared data) only empties the Favourites chip. Recently
 * opened is `ft-report-recent:<user>`, a list of paths kept by
 * components/reports/useRecordRecentReport.js.
 *
 * The same page is the Oil & Gas hub (`catalog="oilGas"`, client 2026-11-10):
 * the client's IVMS list, apart from the normal catalog, on its own URL so a
 * report's back link and a bookmark land on it. Favourites hold reports of both.
 */

const CATALOGS = {
  reports: {
    title: 'Reports',
    subtitle: 'Search all reports, or pick a category. Choose a report to set its vehicles, dates and filters.',
    categories: mergeSmallCategories(REPORT_CATEGORIES), menu: REPORTS_MENU, hub: REPORTS_HUB_PATH,
  },
  oilGas: {
    title: 'Oil & Gas Reports',
    subtitle: 'The IVMS reports for oil and gas operations. Choose one to set its vehicles, dates and filters.',
    categories: OIL_GAS_CATEGORIES, menu: OIL_GAS_MENU, hub: OIL_GAS_HUB_PATH,
    // Its reports open under the client's names (components/reports/useReportTitle.js).
    titles: true,
  },
}

// Starred reports of both catalogs, each opening the way its own hub opens it.
const SOURCES = [CATALOGS.reports, CATALOGS.oilGas]
const STRIP_MAX = 8

const favKey = user => `ft-report-favs:${user?.id ?? user?.email ?? 'anon'}`

function loadFavs(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(raw) ? raw : []
  } catch {
    return []
  }
}

function saveFavs(key, ids) {
  try { localStorage.setItem(key, JSON.stringify(ids)) } catch { /* storage blocked: favourites just won't persist */ }
}

/** Each report of a catalog knows the hub it opens from, so its back link returns there. */
const tagCatalog = (categories, S) =>
  categories.map(c => ({ ...c, reports: c.reports.map(r => ({ ...r, hub: S.hub, titled: S.titles })) }))

function Highlight({ text, query }) {
  return splitHighlight(text, query).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))
}

function linkState(r) {
  // The hub rides along so the report's back link returns here; a row's own `state`
  // rides along too (Device Installation History opens per tracker).
  return { ...r.state, hub: r.hub, ...(r.titled ? { title: r.label } : {}) }
}

function ReportRow({ report, query, fav, onToggleFav }) {
  const q = query.trim()
  const descOnly = q && !report.label.toLowerCase().includes(q.toLowerCase())
  return (
    <li className="rh-row">
      <Link to={report.path} state={linkState(report)} title={report.desc} className="rh-link">
        <span className="rh-link-text"><Highlight text={report.label} query={q} /></span>
        {isNewReport(report) && <span className="rh-tag rh-tag-new">New</span>}
        {!report.ready && (
          <span className="rh-tag rh-tag-soon">
            <Clock size={11} strokeWidth={2.4} aria-hidden="true" />
            Coming soon
          </span>
        )}
        {descOnly && <span className="rh-sub"><Highlight text={report.desc} query={q} /></span>}
      </Link>
      <button
        type="button"
        className="rh-star"
        onClick={() => onToggleFav(report.id)}
        aria-pressed={fav}
        aria-label={`Favourite: ${report.label}`}
        title={fav ? 'Remove from favourites' : 'Add to favourites'}
      >
        <Star size={16} strokeWidth={2} fill={fav ? 'currentColor' : 'none'} aria-hidden="true" />
      </button>
    </li>
  )
}

function CategoryCard({ card, query, fold, favs, onToggleFav }) {
  const [expanded, setExpanded] = useState(false)
  const { shown, hidden, foldable } = foldReports(card.reports, { expanded, fold })
  const listId = `rh-list-${card.id}`
  const n = card.reports.length
  return (
    <section className="rh-card" aria-labelledby={`${listId}-h`}>
      <header className="rh-card-head" title={card.desc}>
        <h2 id={`${listId}-h`}>{card.title}</h2>
        <span>{n} {n === 1 ? 'report' : 'reports'}</span>
      </header>
      <ul className="rh-list" id={listId}>
        {shown.map(r => (
          <ReportRow key={r.id} report={r} query={query} fav={favs.includes(r.id)} onToggleFav={onToggleFav} />
        ))}
      </ul>
      {foldable && (
        <button type="button" className="rh-fold" aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded(e => !e)}>
          {expanded ? 'Show less' : `Show ${hidden} more`}
          <ChevronDown size={14} strokeWidth={2.4} aria-hidden="true" />
        </button>
      )}
    </section>
  )
}

function Pill({ report }) {
  return (
    <Link to={report.path} state={linkState(report)} title={report.desc} className="rh-pill">
      <span>{report.label}</span>
    </Link>
  )
}

export default function ReportsHub({ catalog = 'reports', ...props }) {
  const { state } = useLocation()
  const C = catalog === 'oilGas' ? CATALOGS.oilGas : CATALOGS.reports
  const user = useCurrentUser()
  const key = favKey(user)
  const [favState, setFavState] = useState(() => ({ key, ids: loadFavs(key) }))
  // A different user signing in on the same tab gets their own list.
  const favs = favState.key === key ? favState.ids : loadFavs(key)
  const recKey = recentKey(user)
  // Read when the hub opens: the report pages record themselves as they are opened.
  const recent = useMemo(() => loadRecent(recKey), [recKey])

  const [chip, setChip] = useState(() => (state?.tab === 'favs' ? 'favs' : 'all'))
  const [query, setQuery] = useState('')
  const q = query.trim()

  const toggleFav = id => {
    const next = favs.includes(id) ? favs.filter(x => x !== id) : [...favs, id]
    saveFavs(key, next)
    setFavState({ key, ids: next })
  }

  // Permissions: reports this user has No Access to are not offered.
  const canOpen = useCanOpen()
  const view = useMemo(() => {
    const open = canOpen
    const categories = tagCatalog(C.categories, C)
    const favOnly = chip === 'favs'
    const search = { canOpen: open, query: q }
    let cards
    if (favOnly) {
      // Every starred report of both catalogs, kept in the card of its category.
      cards = SOURCES.flatMap(S => {
        const cs = tagCatalog(S.categories, S).map(c => ({
          ...c, title: S === CATALOGS.oilGas ? `${c.title} · Oil & Gas` : c.title,
          reports: c.reports.filter(r => favs.includes(r.id)),
        }))
        return filterCategories(cs, search)
      })
    } else {
      cards = filterCategories(categories, { ...search, only: chip === 'all' ? null : chip })
    }
    const favReports = SOURCES.flatMap(S => S.menu
      .filter(r => favs.includes(r.id) && open(r.path))
      .map(r => ({ ...r, hub: S.hub, titled: S.titles })))
    const recentReports = resolveRecent(recent, SOURCES, open).slice(0, 5)
    // Chips only for categories this user can open something in.
    const chips = filterCategories(categories, { canOpen: open }).map(c => ({ id: c.id, title: c.title }))
    return { cards, favReports, recentReports, chips }
  // canOpen changes with the session only.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [C, chip, q, favs, recent])

  const total = view.cards.reduce((n, c) => n + c.reports.length, 0)
  // A single category, a search and the favourites list always show everything.
  const fold = chip === 'all' && !q
  const chipOn = id => chip === id

  return (
    <PageShell title={C.title} {...props}>
      <div className="rh">
        <p className="rh-subtitle">{C.subtitle}</p>
        <div className="rh-search" role="search">
          <Search size={17} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search reports by name or description"
            aria-label="Search reports"
          />
          {query && (
            <button type="button" className="rh-search-clear" onClick={() => setQuery('')} aria-label="Clear search">
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="rh-chips" role="group" aria-label="Report categories">
          {catalog === 'oilGas' && (
            <>
              <Link to={REPORTS_HUB_PATH} className="rh-chip"><ArrowLeft size={14} aria-hidden="true" />All reports</Link>
              <span className="rh-chip-sep" aria-hidden="true" />
            </>
          )}
          <button type="button" className="rh-chip" aria-pressed={chipOn('all')} onClick={() => setChip('all')}>All</button>
          <button type="button" className="rh-chip" aria-pressed={chipOn('favs')} onClick={() => setChip('favs')}>
            <Star size={13} fill={chipOn('favs') ? 'currentColor' : 'none'} aria-hidden="true" />
            Favourites
            {view.favReports.length > 0 && <span className="rh-chip-count">{view.favReports.length}</span>}
          </button>
          {view.chips.map(c => (
            <button key={c.id} type="button" className="rh-chip" aria-pressed={chipOn(c.id)} onClick={() => setChip(c.id)}>{c.title}</button>
          ))}
          {catalog !== 'oilGas' && (
            <>
              <span className="rh-chip-sep" aria-hidden="true" />
              <Link to={OIL_GAS_HUB_PATH} className="rh-chip"><Fuel size={14} aria-hidden="true" />Oil &amp; Gas</Link>
            </>
          )}
        </div>

        <p className="sr-only" role="status" aria-live="polite">
          {q ? `${total} ${total === 1 ? 'report matches' : 'reports match'} ${q}` : ''}
        </p>

        {chip === 'all' && !q && (
          <div className="rh-strips">
            <section className="rh-box" aria-label="Favourites">
              <h2><Star size={13} aria-hidden="true" />Favourites</h2>
              {view.favReports.length ? (
                <div className="rh-pills">
                  {view.favReports.slice(0, STRIP_MAX).map(r => <Pill key={r.id} report={r} />)}
                  {view.favReports.length > STRIP_MAX && (
                    <button type="button" className="rh-pill" onClick={() => setChip('favs')}>
                      <span>+{view.favReports.length - STRIP_MAX} more</span>
                    </button>
                  )}
                </div>
              ) : <p className="rh-empty-note">Star a report to keep it here</p>}
            </section>
            <section className="rh-box" aria-label="Recently opened">
              <h2><History size={13} aria-hidden="true" />Recently opened</h2>
              {view.recentReports.length ? (
                <div className="rh-pills">{view.recentReports.map(r => <Pill key={r.path} report={r} />)}</div>
              ) : <p className="rh-empty-note">Reports you open will show up here</p>}
            </section>
          </div>
        )}

        {view.cards.length ? (
          <div className="rh-grid">
            {view.cards.map(c => (
              <CategoryCard key={c.id} card={c} query={q} fold={fold} favs={favs} onToggleFav={toggleFav} />
            ))}
          </div>
        ) : (
          <div className="rh-none">
            {q
              ? `No report matches “${q}”.`
              : chip === 'favs'
                ? 'No favourites yet. Tap the star next to a report to keep it here.'
                : 'No reports to show.'}
            {q && <button type="button" onClick={() => setQuery('')}>Clear search</button>}
          </div>
        )}
      </div>
    </PageShell>
  )
}

