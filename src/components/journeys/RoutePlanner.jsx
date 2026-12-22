import { useRef, useState } from 'react'
import { Search, X, MapPin, Loader2 } from 'lucide-react'
import { duration, searchPlaces } from '../../data/journeys'
import { errorMessage } from '../../data/http'
import { AVOID_LABEL, PREFERENCE_LABEL, cleanRouteOptions } from '../../utils/roadRoute'

/**
 * New Journey's "like Google Maps" route controls (owner 2026-12-22):
 * the route options, the route cards to pick an alternative, and the address
 * search that puts a start, a destination or a stop on the map.
 */

/** Recommended / Fastest / Shortest, and the roads to avoid (as Google's route options). */
export function RouteOptions({ value, onChange, disabled, note }) {
  const v = cleanRouteOptions(value)
  const toggle = a => onChange(cleanRouteOptions({ ...v, avoid: v.avoid.includes(a) ? v.avoid.filter(x => x !== a) : [...v.avoid, a] }))
  return (
    <div className="j-route-opts" data-testid="route-options">
      <span className="j-label j-strong" style={{ fontSize: 12 }}>Route options</span>
      <div className="j-seg" role="group" aria-label="Best route by">
        {Object.entries(PREFERENCE_LABEL).map(([k, label]) => (
          <button key={k} type="button" aria-pressed={v.preference === k} disabled={disabled} onClick={() => onChange({ ...v, preference: k })}>{label}</button>
        ))}
      </div>
      <div className="j-route-avoid" role="group" aria-label="Avoid">
        <span className="j-label">Avoid</span>
        {Object.entries(AVOID_LABEL).map(([k, label]) => (
          <label key={k}>
            <input type="checkbox" checked={v.avoid.includes(k)} disabled={disabled} onChange={() => toggle(k)} /> {label}
          </label>
        ))}
      </div>
      {note && <div className="j-label" style={{ flexBasis: '100%' }}>{note}</div>}
    </div>
  )
}

/**
 * The routes to choose from, fastest first, as Google's list: time, distance,
 * which one it is. A radio group: arrow keys move the choice, Tab leaves it.
 */
export function RouteCards({ routes, selected, onSelect, busy }) {
  const refs = useRef([])
  const onKey = (e, i) => {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!d) return
    e.preventDefault()
    const j = (i + d + routes.length) % routes.length
    onSelect(j)
    refs.current[j]?.focus()
  }
  return (
    <div className="j-route-cards" role="radiogroup" aria-label="Routes" aria-busy={busy || undefined} data-testid="route-cards">
      {routes.map((r, i) => {
        const on = i === selected
        return (
          <button
            key={r.id ?? i}
            ref={el => { refs.current[i] = el }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            className="j-route-card"
            onClick={() => onSelect(i)}
            onKeyDown={e => onKey(e, i)}
          >
            <span className="j-route-radio" aria-hidden="true" />
            <span style={{ minWidth: 0, flex: 1 }}>
              <span className="j-route-time">{duration(r.durationMin)}</span>
              <span className="j-label" style={{ display: 'block', marginTop: 2 }}>
                {Math.round(r.distanceKm)} km · <b className="j-strong" style={{ fontWeight: 600 }}>{r.label}</b>
              </span>
              {r.via && <span className="j-label j-clip" style={{ display: 'block', marginTop: 1 }} title={`via ${r.via}`}>via {r.via}</span>}
            </span>
          </button>
        )
      })}
    </div>
  )
}

const TARGET_LABEL = { start: 'As the start', destination: 'As the destination', stop: 'As a new stop' }

/**
 * Find a place by typing it. The search runs on Enter or the button only — never
 * while typing (the free address service forbids that) — through the server
 * (GET /api/geocode/search), UAE first. Picking a result puts it where `target`
 * says; the route is drawn again by the form.
 */
export function PlaceSearch({ defaultTarget, onPick }) {
  const [q, setQ] = useState('')
  const [target, setTarget] = useState(null) // null = the form's suggestion (the first empty end)
  const [state, setState] = useState({ busy: false, results: null, error: null })
  const listRef = useRef(null)
  const where = target ?? defaultTarget

  async function run(e) {
    e.preventDefault()
    const text = q.trim()
    if (text.length < 2 || state.busy) return
    setState({ busy: true, results: null, error: null })
    try {
      const results = await searchPlaces(text)
      // Anything but a list (an HTML page from a proxy, an old server) is "did not answer", not a crash.
      if (!Array.isArray(results)) throw new Error('The address search did not answer')
      setState({ busy: false, results, error: null })
      if (results.length) setTimeout(() => listRef.current?.querySelector('button')?.focus(), 0)
    } catch (err) {
      setState({ busy: false, results: null, error: errorMessage(err, 'The address search did not answer') })
    }
  }
  const close = () => setState(s => ({ ...s, results: null, error: null }))
  const pick = p => { close(); setTarget(null); onPick(p, where) }

  return (
    <div className="j-place" onKeyDown={e => { if (e.key === 'Escape') close() }}>
      <form className="j-place-form" onSubmit={run} role="search">
        <label className="j-search" style={{ flex: '1 1 200px', minWidth: 0 }}>
          <Search size={15} />
          <input
            className="j-input" type="search" value={q} maxLength={120} enterKeyHint="search"
            onChange={e => setQ(e.target.value)} placeholder="Search an address or place" aria-label="Search an address or place"
          />
        </label>
        <select className="j-select" style={{ flex: '0 1 auto', width: 'auto', minHeight: 38 }} value={where} onChange={e => setTarget(e.target.value)} aria-label="Put the place">
          {Object.entries(TARGET_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <button type="submit" className="j-btn j-btn--sm" style={{ height: 38 }} disabled={state.busy || q.trim().length < 2}>
          {state.busy ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />} Search
        </button>
      </form>
      {(state.results || state.error) && (
        <div className="j-place-results" ref={listRef} role="region" aria-label="Places found">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '2px 4px 6px' }}>
            <span className="j-caps" style={{ flex: 1 }}>{state.error ? 'Search' : state.results.length ? `${TARGET_LABEL[where]}…` : 'Nothing found'}</span>
            <button type="button" className="j-iconbtn" style={{ width: 26, height: 26 }} onClick={close} aria-label="Close the results"><X size={13} /></button>
          </div>
          {state.error && <div className="j-err" style={{ padding: '0 4px 4px' }}>{state.error}</div>}
          {state.results?.length === 0 && <div className="j-label" style={{ padding: '0 4px 4px' }}>No place matches “{q.trim()}”. Try another spelling, or click the map.</div>}
          {state.results?.map(p => (
            <button key={`${p.lat},${p.lng},${p.name}`} type="button" className="j-place-row" onClick={() => pick(p)}>
              <MapPin size={14} />
              <span style={{ minWidth: 0 }}>
                <span className="j-strong j-clip" style={{ display: 'block', fontSize: 13 }}>{p.name}</span>
                {p.address && <span className="j-label j-clip" style={{ display: 'block' }}>{p.address}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
