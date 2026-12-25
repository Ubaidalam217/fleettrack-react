import { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { Link, useLocation } from 'react-router-dom'
import {
  LayoutDashboard, MapPin, BarChart2,
  Bell, Megaphone, ChevronDown,
  Route, Building2, Loader2,
} from 'lucide-react'
import { useCurrentUser, initials, firstName } from '../services/authUser'
import SettingsMenu from './sidebar/SettingsMenu'
import ReportsMenu from './sidebar/ReportsMenu'
import SupportNavItem from './sidebar/SupportNavItem'
import { ALL_REPORTS } from './sidebar/reportsNav'
import { useCanOpen, useScreenLevel, atLeast } from '../data/screens'
import { useSession } from '../data/session'
import { IS_REAL } from '../data/mode'
import { launchErp, showErpEntry } from '../data/erpLaunch'

export const SIDEBAR_WIDTH = 284

// Grouped to match the Crystal reference's section model. Every item from the
// old flat list is still here; Notifications and Announcements are additions,
// not replacements — both are real routed pages (App.jsx) that the icon rail
// had no room for, so they were only ever reachable from the header bell.
const NAV_SECTIONS = [
  {
    id: 'general',
    title: 'General',
    items: [
      { label: 'Snapshots', icon: LayoutDashboard, path: '/dashboard' },
      // Label only — the route stays /tracking so every existing link still works.
      { label: 'Live Map',  icon: MapPin,          path: '/tracking' },
      // Like Settings below: not a link but its own nested tree, so the section
      // renderer hands the whole row to <ReportsMenu />.
      // Oil & Gas is a tab inside it (client, 2026-11-10), not a menu of its own.
      { id: 'reports', custom: 'reports-menu' },
      { label: 'Charts',    icon: BarChart2,       path: '/charts' },
      // One entry for the whole module (client, 2026-11-25): Live, New, Approvals,
      // Alerts, Checkpoints & Routes, Route Optimization and Settings are the tab
      // bar at the top of every journey page, so the sidebar needs no sub-items.
      { label: 'Journey Management', icon: Route, path: '/journeys', match: p => p === '/journeys' || p.startsWith('/journeys/') },
      // Not a page here: opens the ERP, signed in as this account (data/erpLaunch.js).
      // Shown only to an account with ERP access; the server checks again.
      { id: 'erp', custom: 'erp-link' },
    ],
  },
  {
    id: 'alerts',
    title: 'Alerts',
    items: [
      { label: 'Notifications', icon: Bell,      path: '/notifications' },
      { label: 'Announcements', icon: Megaphone, path: '/announcements' },
    ],
  },
  {
    id: 'fleet',
    title: 'Fleet Management',
    // Settings is not a link — it opens its own nested tree, so the section
    // renderer hands the whole row to <SettingsMenu /> instead of building a
    // <Link> from label/icon/path the way every other item is built.
    items: [
      { id: 'settings', custom: 'settings-menu' },
    ],
  },
]

const COLLAPSE_KEY = 'ft-sidebar-sections'

function loadCollapsed() {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '[]')
    return new Set(Array.isArray(raw) ? raw : [])
  } catch {
    return new Set()
  }
}

// The CSS lives here rather than in index.css because every rule is scoped to
// this component, and keeping it beside the markup is what stops the hover and
// active states drifting apart from the tokens they are built on.
const SIDEBAR_CSS = `
  /* The menu still scrolls with the wheel or a swipe; the client asked for no
     visible scrollbar (2026-10-31), the same as the page itself (.no-scrollbar). */
  .ft-sb-scroll { scrollbar-width: none; -ms-overflow-style: none; }
  .ft-sb-scroll::-webkit-scrollbar { display: none; }

  .ft-sb-item {
    display: flex; align-items: center; gap: 11px;
    padding: 11px 12px; margin: 2px 0;
    border-radius: 9px;
    font-size: 15px; font-weight: 550;
    color: var(--c-sb-inactive);
    text-decoration: none;
    transition: background .15s ease, color .15s ease;
  }
  .ft-sb-item:hover {
    background: var(--c-sb-inactive-hover);
    color: var(--c-sb-inactive-hover-text);
  }
  .ft-sb-item[data-active="true"] {
    background: var(--c-sb-active);
    color: var(--c-sb-active-text);
    font-weight: 700;
    /* A lit edge on the current page, as in the client's mobile reference. */
    box-shadow: inset 3px 0 0 var(--c-sb-active-edge);
  }
  .ft-sb-item:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }

  .ft-sb-section {
    display: flex; align-items: center; gap: 6px;
    width: 100%; padding: 9px 11px 5px;
    background: none; border: none; cursor: pointer;
    font-size: 11px; font-weight: 800; letter-spacing: .09em;
    text-transform: uppercase;
    color: var(--c-sb-section);
    transition: color .15s ease;
  }
  .ft-sb-item[aria-busy="true"] { cursor: progress; opacity: .8; }
  .ft-sb-spin { animation: ft-sb-spin .8s linear infinite; }
  @keyframes ft-sb-spin { to { transform: rotate(360deg) } }
  @media (prefers-reduced-motion: reduce) { .ft-sb-spin { animation-duration: 2.4s; } }
  /* The sidebar is dark in both themes, so one light red reads in both. */
  .ft-sb-error {
    margin: 2px 4px 6px 38px;
    font-size: 12.5px; line-height: 1.35; font-weight: 600;
    color: #fecaca;
  }

  .ft-sb-section:hover { color: rgba(255,255,255,.7); }
  .ft-sb-chev { transition: transform .2s ease; }
  .ft-sb-section[aria-expanded="false"] .ft-sb-chev { transform: rotate(-90deg); }
`

const DESKTOP_MIN = 1024

// ── ERP ────────────────────────────────────────────────────────────────────
/**
 * Opens the ERP in this tab, already signed in as this account. A button, not
 * a link: there is no address to follow until the server has made a one-time
 * ticket (data/erpLaunch.js), in the browser tab named "erp": a second click comes back to it.
 */
function ErpNavItem() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // Coming back with the browser's Back button can restore this page as it was
  // left, still busy; make the entry usable again.
  useEffect(() => {
    const onShow = e => { if (e.persisted) setBusy(false) }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [])

  const open = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await launchErp()
      // The ERP opens in its own tab, so this one stays: the entry is ready again at once
      // (when the browser refused a new tab the ERP opens here and the pageshow handler resets it).
      setBusy(false)
    } catch (err) {
      setError(err?.message || 'ERP is not available right now')
      setBusy(false)
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={open}
        className="ft-sb-item"
        aria-label={busy ? 'Opening ERP' : 'Open ERP'}
        aria-busy={busy ? 'true' : 'false'}
        aria-describedby={error ? 'ft-sb-erp-error' : undefined}
        style={{ width: '100%', border: 'none', cursor: 'pointer', background: 'transparent', textAlign: 'left', fontFamily: 'inherit' }}
      >
        {busy
          ? <Loader2 size={19} strokeWidth={2} className="ft-sb-spin" style={{ flexShrink: 0 }} aria-hidden="true" />
          : <Building2 size={19} strokeWidth={1.9} style={{ flexShrink: 0 }} aria-hidden="true" />}
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          ERP
        </span>
      </button>
      {error && (
        <div id="ft-sb-erp-error" role="alert" className="ft-sb-error">{error}</div>
      )}
    </>
  )
}

// ── Sidebar ────────────────────────────────────────────────────────────────
/**
 * @param {boolean} [sidebarOpen] Controlled open state. Charts and Settings
 *        render `<Sidebar />` with no props at all, so when this is undefined
 *        the component falls back to deciding for itself by viewport. The old
 *        72px rail treated undefined as falsy and collapsed to zero width,
 *        which is why those two pages had no sidebar; at 260px the same bug
 *        would instead park a panel across the whole phone screen with no
 *        control wired up to dismiss it.
 */
/**
 * The nav's scroll position, kept across pages.
 *
 * Every page renders its own <Sidebar />, so following a link mounts a fresh
 * one that starts at the top — the menu jumped back up on every click (client,
 * 2026-11-02). Module scope outlives that remount for the life of the tab.
 */
let savedNavScroll = 0

export default function Sidebar({ sidebarOpen }) {
  const location = useLocation()
  const [collapsed, setCollapsed]     = useState(loadCollapsed)
  const [autoOpen, setAutoOpen]       = useState(
    () => typeof window === 'undefined' || window.innerWidth >= DESKTOP_MIN
  )
  const user = useCurrentUser()
  const session = useSession()
  const canOpen = useCanOpen()
  const screenLevel = useScreenLevel()

  // Put the menu back where it was before this page mounted (see savedNavScroll).
  // Before paint, so it never flashes at the top; once more on the next frame in
  // case a nested menu finished opening after the first layout.
  const navRef = useRef(null)
  useLayoutEffect(() => {
    const nav = navRef.current
    if (!nav) return
    nav.scrollTop = savedNavScroll
    const id = requestAnimationFrame(() => { if (navRef.current) navRef.current.scrollTop = savedNavScroll })
    return () => cancelAnimationFrame(id)
  }, [])
  const anyReportOpen = ALL_REPORTS.some(r => canOpen(r.path))

  // Only matters in the uncontrolled case, but it is cheap and keeps the
  // fallback honest across a resize.
  useEffect(() => {
    if (sidebarOpen !== undefined) return
    const onResize = () => setAutoOpen(window.innerWidth >= DESKTOP_MIN)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [sidebarOpen])

  const isOpen = sidebarOpen ?? autoOpen

  const toggleSection = id => {
    setCollapsed(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...next])) } catch { /* private mode */ }
      return next
    })
  }

  return (
    <>
      <style>{SIDEBAR_CSS}</style>

      <aside
        className="ft-sidebar fixed lg:relative inset-y-0 left-0 flex-shrink-0 z-50"
        style={{
          width:    isOpen ? SIDEBAR_WIDTH : 0,
          minWidth: isOpen ? SIDEBAR_WIDTH : 0,
          overflow: 'hidden',
          transition: 'width 0.3s ease, min-width 0.3s ease',
          background: 'var(--c-sb-bg)',
          height: '100vh',
        }}
      >
        {/* Fixed inner width so the contents do not reflow mid-animation. */}
        <div style={{
          width: SIDEBAR_WIDTH, height: '100%',
          display: 'flex', flexDirection: 'column',
        }}>

          {/* Logo */}
          <div style={{
            padding: '18px 16px 14px',
            borderBottom: '1px solid var(--c-sb-divider)',
          }}>
            <Link to="/dashboard" style={{ display: 'block', lineHeight: 0 }} aria-label="FleetmaX Solutions — go to dashboard">
              <img
                className="ft-logo-light"
                src="/logo/fleetmax-logo-sea-white.png"
                alt="FleetmaX Solutions"
                style={{ height: 34, width: 'auto', display: 'block' }}
              />
              <img
                className="ft-logo-dark"
                src="/logo/fleetmax-logo-aqua-white.png"
                alt="FleetmaX Solutions"
                style={{ height: 34, width: 'auto', display: 'block' }}
              />
            </Link>
          </div>

          {/* Nav — starts directly under the logo now that the search box is
              gone, so the sections gain its row back. */}
          <nav
            ref={navRef}
            onScroll={e => { savedNavScroll = e.currentTarget.scrollTop }}
            className="ft-sb-scroll"
            style={{ flex: 1, overflowY: 'auto', padding: '12px 10px 10px', minHeight: 0 }}
          >
            {NAV_SECTIONS.map(section => {
              const open = !collapsed.has(section.id)
              return (
                <div key={section.id} style={{ marginBottom: 2 }}>
                  <button
                    className="ft-sb-section"
                    aria-expanded={open}
                    onClick={() => toggleSection(section.id)}
                  >
                    <ChevronDown size={11} strokeWidth={3} className="ft-sb-chev" />
                    {section.title}
                  </button>

                  {open && section.items.map(item => {
                    if (item.custom === 'settings-menu') {
                      return <SettingsMenu key={item.id} />
                    }
                    if (item.custom === 'reports-menu') {
                      return anyReportOpen ? <ReportsMenu key={item.id} /> : null
                    }
                    if (item.custom === 'erp-link') {
                      return showErpEntry({ isReal: IS_REAL, user: session.user }) ? <ErpNavItem key={item.id} /> : null
                    }

                    // Permissions: a screen this user has No Access to is not listed.
                    if (!canOpen(item.path)) return null
                    if (item.minLevel && !atLeast(screenLevel('journeys'), item.minLevel)) return null
                    const active = item.match ? item.match(location.pathname) : location.pathname === item.path
                    return (
                      <Link
                        key={item.path}
                        to={item.path}
                        className="ft-sb-item"
                        data-active={active ? 'true' : 'false'}
                        aria-current={active ? 'page' : undefined}
                      >
                        <item.icon size={19} strokeWidth={active ? 2.3 : 1.9} style={{ flexShrink: 0 }} />
                        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {item.label}
                        </span>
                      </Link>
                    )
                  })}
                </div>
              )
            })}
          </nav>

          {/* Footer — pinned */}
          <div style={{ borderTop: '1px solid var(--c-sb-divider)', padding: '12px 14px 14px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <div style={{
                display: 'flex', height: 34, width: 34, flexShrink: 0,
                alignItems: 'center', justifyContent: 'center', borderRadius: '50%',
                background: 'var(--ft-accent)',
                fontSize: 12, fontWeight: 700, color: '#fff',
              }}>
                {initials(user)}
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {firstName(user)}
                </div>
                <div style={{ fontSize: 12, color: 'rgba(255,255,255,.55)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {user.role}
                </div>
              </div>
            </div>

            {/* Support tickets (client, 2026-12-24); replaced a form that sent nothing. */}
            <SupportNavItem />
          </div>

        </div>
      </aside>
    </>
  )
}
