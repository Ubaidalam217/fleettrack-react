import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Search } from 'lucide-react'
import { filterOptionGroups, matchesOption } from '../../utils/optionSearch'

/**
 * The form controls every Reports page shares.
 *
 * Lifted out of pages/Reports.jsx verbatim when the two Daywise reports needed
 * the same filter chips, dropdowns and toolbar buttons. Movement Report now
 * imports them from here, so there is one copy to restyle rather than three
 * that drift.
 */

// LABEL and FIELD live in reportStyles.js — a module exporting both components
// and constants breaks Fast Refresh — and are re-exported here so a page needs
// one import for the whole control set.
import { LABEL, FIELD } from './reportStyles'

export { LABEL, FIELD }

export function Chip({ active, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        flexShrink: 0, padding: '5px 12px', borderRadius: 999,
        border: `1px solid ${active ? 'var(--ft-accent)' : 'var(--c-border2)'}`,
        background: active ? 'color-mix(in srgb, var(--ft-accent) 12%, transparent)' : 'var(--c-input)',
        color: active ? 'var(--ft-accent)' : 'var(--c-text2)',
        fontSize: 11.5, fontWeight: active ? 700 : 600,
        cursor: 'pointer', whiteSpace: 'nowrap',
        transition: 'background 0.15s, border-color 0.15s, color 0.15s',
      }}
    >
      {children}
    </button>
  )
}

/** Dropdown with checkboxes. Closes on outside click and on Escape. */
export function MultiSelect({ label, summary, children, disabled, hint }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)

  useEffect(() => {
    if (!open) return
    const onDown = e => { if (!ref.current?.contains(e.target)) setOpen(false) }
    const onKey = e => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <label style={LABEL}>{label}</label>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(o => !o)}
        style={{
          ...FIELD, textAlign: 'left', cursor: disabled ? 'not-allowed' : 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
          opacity: disabled ? 0.6 : 1,
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{summary}</span>
        <ChevronDown size={14} style={{ flexShrink: 0, color: 'var(--c-text3)', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }} />
      </button>
      {/* Under the field without moving the row; the open list covers it. */}
      {hint && !open && (
        <div role="status" style={{ position: 'absolute', top: '100%', left: 2, marginTop: 2, fontSize: 11, lineHeight: 1.2, color: '#f97316', whiteSpace: 'nowrap' }}>{hint}</div>
      )}
      {open && (
        // Tall enough for a ten-vehicle fleet without scrolling, and the bar is
        // hidden when a longer list does scroll — the client asked for no
        // visible scrollbar on the report pages (2026-10-31).
        <div className="no-scrollbar ft-pop" style={{
          position: 'absolute', zIndex: 30, top: 'calc(100% + 4px)', left: 0, right: 0,
          background: 'var(--c-card)', border: '1px solid var(--c-border2)', borderRadius: 10,
          boxShadow: '0 12px 32px rgba(0,0,0,0.18)', padding: 6,
          maxHeight: 'min(460px, 65vh)', overflowY: 'auto',
        }}>
          {children}
        </div>
      )}
    </div>
  )
}

/**
 * Pick-one dropdown with a search box (client, 2026-12-25: the reports' Company field had none, with
 * hundreds of companies). `top` are loose options above the groups ("All companies");
 * `groups` are [{ title, options: [{ value, label }] }]. A click or Enter on the first match picks it;
 * Escape or a click outside closes. `current` is the picked value, shown highlighted.
 */
export function SearchSelect({ label, id, summary, top = [], groups = [], current, onPick, disabled, searchLabel = 'Search', buttonClassName, hideLabel = false }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const ref = useRef(null)
  const shownTop = top.filter(o => matchesOption(o.label, q))
  const shownGroups = filterOptionGroups(groups, q)
  const first = shownTop.find(o => !o.disabled) ?? shownGroups[0]?.options[0] ?? null

  useEffect(() => {
    if (!open) return
    const onDown = e => { if (!ref.current?.contains(e.target)) { setOpen(false); setQ('') } }
    const onKey = e => { if (e.key === 'Escape') { setOpen(false); setQ('') } }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const pick = o => { if (o.disabled) return; onPick(o.value); setOpen(false); setQ('') }
  const row = o => (
    <button
      key={o.value}
      type="button"
      role="option"
      aria-selected={o.value === current}
      disabled={o.disabled}
      onClick={() => pick(o)}
      style={{
        display: 'block', width: '100%', textAlign: 'left', padding: '7px 10px', borderRadius: 7, border: 'none',
        background: o.value === current ? 'color-mix(in srgb, var(--ft-accent) 12%, transparent)' : 'transparent',
        color: o.disabled ? 'var(--c-text3)' : 'var(--c-text1)', fontSize: 12.5, cursor: o.disabled ? 'default' : 'pointer',
        fontWeight: o.value === current ? 700 : 500,
      }}
    >
      {o.label}
    </button>
  )

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <label style={hideLabel ? undefined : LABEL} className={hideLabel ? 'sr-only' : undefined} htmlFor={id}>{label}</label>
      <button
        id={id}
        type="button"
        className={buttonClassName}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(o => !o)}
        style={{
          ...(buttonClassName ? null : FIELD), textAlign: 'left', cursor: disabled ? 'not-allowed' : 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, opacity: disabled ? 0.6 : 1,
          ...(buttonClassName ? { width: '100%' } : null),
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{summary}</span>
        <ChevronDown size={14} style={{ flexShrink: 0, color: 'var(--c-text3)', transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }} />
      </button>
      {open && (
        <div className="no-scrollbar ft-pop" role="listbox" aria-label={label} style={{
          position: 'absolute', zIndex: 30, top: 'calc(100% + 4px)', left: 0, right: 0, minWidth: 240,
          background: 'var(--c-card)', border: '1px solid var(--c-border2)', borderRadius: 10,
          boxShadow: '0 12px 32px rgba(0,0,0,0.18)', padding: 6, maxHeight: 'min(460px, 65vh)', overflowY: 'auto',
        }}>
          <div style={{ position: 'sticky', top: -6, zIndex: 1, background: 'var(--c-card)', padding: '2px 2px 6px', margin: '-6px -6px 2px', paddingTop: 6 }}>
            <div style={{ position: 'relative', margin: '0 6px' }}>
              <Search size={13} aria-hidden style={{ position: 'absolute', left: 8, top: 8, color: 'var(--c-text3)' }} />
              <input
                type="search"
                autoFocus
                aria-label={searchLabel}
                placeholder={searchLabel}
                value={q}
                onChange={e => setQ(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (first) pick(first) } }}
                style={{
                  width: '100%', boxSizing: 'border-box', padding: '6px 8px 6px 27px', fontSize: 12.5,
                  border: '1px solid var(--c-border2)', borderRadius: 7, background: 'var(--c-input)', color: 'var(--c-text1)',
                }}
              />
            </div>
          </div>
          {shownTop.map(row)}
          {shownGroups.map(g => (
            <div key={g.title}>
              <div style={{ padding: '8px 10px 3px', fontSize: 11, fontWeight: 800, letterSpacing: '.04em', color: 'var(--c-text2)' }}>{g.title}</div>
              {g.options.map(row)}
            </div>
          ))}
          {shownTop.length === 0 && shownGroups.length === 0 && (
            <div style={{ padding: '8px', fontSize: 12, color: 'var(--c-text3)' }}>Nothing matches.</div>
          )}
        </div>
      )}
    </div>
  )
}

export function CheckRow({ checked, onChange, disabled, title, children, note, indeterminate = false }) {
  return (
    <label
      title={title}
      style={{
        display: 'flex', alignItems: 'flex-start', gap: 8, padding: '6px 8px', borderRadius: 7,
        cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.55 : 1,
        fontSize: 12.5, color: 'var(--c-text1)',
      }}
      onMouseEnter={e => { if (!disabled) e.currentTarget.style.background = 'var(--c-hover)' }}
      onMouseLeave={e => { e.currentTarget.style.background = 'transparent' }}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        ref={el => { if (el) el.indeterminate = !!indeterminate && !checked }}
        aria-checked={indeterminate && !checked ? 'mixed' : checked}
        style={{ marginTop: 2, accentColor: 'var(--ft-accent)', cursor: disabled ? 'not-allowed' : 'pointer' }}
      />
      <span style={{ minWidth: 0 }}>
        <span style={{ display: 'block' }}>{children}</span>
        {note && <span style={{ display: 'block', fontSize: 10.5, color: 'var(--c-text3)', marginTop: 1 }}>{note}</span>}
      </span>
    </label>
  )
}

export function ToolbarButton({ onClick, icon: Icon, children, disabled, primary, title }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 7,
        padding: '8px 14px', borderRadius: 8,
        border: primary ? 'none' : '1px solid var(--c-border2)',
        background: primary ? 'var(--ft-accent)' : 'var(--c-card)',
        color: primary ? '#fff' : 'var(--c-text1)',
        fontSize: 12.5, fontWeight: 600,
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Icon size={14} />
      {children}
    </button>
  )
}

/**
 * A "?" that explains how a report's numbers are produced.
 *
 * Hover and focus, not click: the reference puts a help affordance in the
 * toolbar, and the thing it has to explain — what counts as an hour, which field
 * the kilometres come from — is a paragraph nobody should have to open a dialog
 * for.
 */
export function HelpTip({ title, children }) {
  const [open, setOpen] = useState(false)
  return (
    <span
      style={{ position: 'relative', display: 'inline-flex' }}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={title}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen(o => !o)}
        style={{
          width: 28, height: 28, borderRadius: 8, cursor: 'help',
          border: '1px solid var(--c-border2)', background: 'var(--c-card)',
          color: 'var(--c-text2)', fontSize: 13, fontWeight: 700, lineHeight: 1,
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        }}
      >
        ?
      </button>
      {open && (
        <div
          role="tooltip"
          className="ft-pop"
          style={{
            position: 'absolute', zIndex: 40, top: 'calc(100% + 6px)', right: 0,
            width: 320, padding: '12px 14px',
            background: 'var(--c-card)', border: '1px solid var(--c-border)',
            borderRadius: 10, boxShadow: '0 14px 36px rgba(0,0,0,0.22)',
            fontSize: 11.5, lineHeight: 1.65, color: 'var(--c-text2)',
            whiteSpace: 'normal', textAlign: 'left', fontWeight: 400,
          }}
        >
          <div style={{ fontWeight: 700, color: 'var(--c-text1)', marginBottom: 6 }}>{title}</div>
          {children}
        </div>
      )}
    </span>
  )
}

/**
 * "Report By: Vehicle | Driver" (client, 2026-11-12: every report Vehicle wise
 * or Driver wise). The one switch the driver-aware reports share: Vehicle picks
 * vehicles and groups by vehicle; Driver covers every vehicle the user can see,
 * picks drivers and groups by driver.
 */
export function ReportByToggle({ value, onChange, id = 'report-by' }) {
  const opts = [['vehicle', 'Vehicle'], ['driver', 'Driver']]
  return (
    <div>
      <label style={LABEL} id={`${id}-label`}>REPORT BY</label>
      <div role="radiogroup" aria-labelledby={`${id}-label`}
        style={{ ...FIELD, display: 'flex', padding: 3, gap: 3 }}>
        {opts.map(([v, label]) => {
          const on = value === v
          return (
            <button key={v} type="button" role="radio" aria-checked={on} onClick={() => onChange(v)}
              style={{
                flex: 1, border: 'none', borderRadius: 6, cursor: 'pointer', fontSize: 12, fontWeight: 700,
                padding: '4px 0', fontFamily: 'inherit',
                background: on ? 'var(--ft-accent)' : 'transparent',
                color: on ? '#fff' : 'var(--c-text2)',
              }}>
              {label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/**
 * Which drivers a Driver-wise report covers. `options` are { key, label };
 * `value` is a Set of keys, or null for every driver (emitted again once every
 * driver is ticked).
 */
export function DriverMultiSelect({ options, value, onChange, disabled, label = 'DRIVERS' }) {
  const all = value == null
  const toggle = key => {
    const cur = value ?? new Set(options.map(o => o.key))
    const next = new Set(cur)
    if (next.has(key)) next.delete(key); else next.add(key)
    onChange(next.size === options.length ? null : next)
  }
  const summary = all ? `All drivers (${options.length})`
    : value.size === 0 ? 'Select drivers'
      : value.size === 1 ? (options.find(o => value.has(o.key))?.label ?? '1 driver')
        : `${value.size} drivers`
  return (
    <MultiSelect label={label} summary={summary} disabled={disabled || options.length === 0}>
      <CheckRow checked={all} onChange={() => onChange(all ? new Set() : null)}><strong>All drivers</strong></CheckRow>
      <div style={{ height: 1, background: 'var(--c-border)', margin: '4px 2px' }} />
      {options.map(o => (
        <CheckRow key={o.key} checked={all || value.has(o.key)} onChange={() => toggle(o.key)}>{o.label}</CheckRow>
      ))}
    </MultiSelect>
  )
}
