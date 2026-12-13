import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { BellRing, ArrowRight } from 'lucide-react'
import { useAlerts, useCompanies, useVehicles, addAlert, updateAlert } from '../../data/settings'
import { usePageAccess, handleApiError } from './pageChrome'
import {
  FUEL_ALERT_ROWS, pickRule, rowFromRule, validateRow, rowChanged, ruleToSave, helpText, placeholderOf,
  severityOptions, panelBusinessGroups,
} from './fuelAlertPanel'

/**
 * Settings › Fuel › Fuel alerts (2026-12-07): the four fuel alerts of a Business Group, each
 * with an on / off switch, its threshold and its severity. Each row is that BG's ordinary alert
 * rule (Settings › Alerts has the other options: vehicles, email, more rules). Writing needs the
 * Alerts screen at Edit, like the Alerts page; adding a rule that was deleted needs Full.
 */

const CSS = `
.fa-list{display:flex;flex-direction:column}
.fa-row{display:grid;grid-template-columns:minmax(150px,1.1fr) minmax(150px,1fr) 120px;gap:10px 16px;align-items:start;padding:12px 16px;border-top:1px solid var(--c-border)}
.fa-name{display:flex;align-items:center;gap:10px;font-size:13px;font-weight:750;color:var(--c-text1)}
.fa-help{grid-column:1 / -1;margin:-2px 0 0 46px;font-size:11.5px;line-height:1.45;color:var(--c-text3)}
.fa-sw{position:relative;width:36px;height:20px;border-radius:999px;border:0;padding:0;cursor:pointer;flex-shrink:0;background:var(--c-progress, #cbd5e1);transition:background .15s}
.fa-sw[aria-checked="true"]{background:var(--ft-accent)}
.fa-sw::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.25);transition:transform .15s}
.fa-sw[aria-checked="true"]::after{transform:translateX(16px)}
.fa-sw:disabled{opacity:.5;cursor:not-allowed}
.fa-sw:focus-visible,.fa-in:focus-visible,.fa-sel:focus-visible{outline:2px solid var(--ft-accent);outline-offset:2px}
.fa-field{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--c-text3)}
.fa-in{height:32px;width:160px;max-width:100%;box-sizing:border-box;padding:0 9px;border-radius:8px;border:1px solid var(--c-border2);background:var(--c-input);color:var(--c-text1);font-size:12.5px}
.fa-in[aria-invalid="true"]{border-color:#dc2626}
.fa-sel{height:32px;width:100%;box-sizing:border-box;padding:0 8px;border-radius:8px;border:1px solid var(--c-border2);background:var(--c-input);color:var(--c-text1);font-size:12.5px}
.fa-err{font-size:11px;color:#dc2626;margin-top:3px}
.fa-foot{display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:12px 16px;border-top:1px solid var(--c-border)}
.fa-link{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:700;color:var(--ft-accent);text-decoration:none}
.fa-link:hover{text-decoration:underline}
.fa-note{font-size:11.5px;color:var(--c-text3)}
@media (max-width:640px){.fa-row{grid-template-columns:1fr 1fr}.fa-row>.fa-name{grid-column:1 / -1}.fa-help{margin-left:0}}
`

function Switch({ on, disabled, label, onChange }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className="fa-sw" disabled={disabled} onClick={() => onChange(!on)} />
}

export default function FuelAlertsPanel({ calibratedIds, push, onSaved }) {
  const alerts = useAlerts()
  const companies = useCompanies()
  const vehicles = useVehicles()
  const access = usePageAccess('alerts')
  const bgs = useMemo(() => panelBusinessGroups(companies, vehicles, calibratedIds), [companies, vehicles, calibratedIds])
  const [bgId, setBgId] = useState('')
  const current = bgs.find(b => b.id === bgId) ? bgId : (bgs[0]?.id ?? '')

  const picked = useMemo(
    () => Object.fromEntries(FUEL_ALERT_ROWS.map(r => [r.type, pickRule(alerts, current, r.type)])),
    [alerts, current],
  )
  const fromRules = useMemo(
    () => Object.fromEntries(FUEL_ALERT_ROWS.map(r => [r.type, rowFromRule(picked[r.type].rule, r.type)])),
    [picked],
  )
  const [rows, setRows] = useState(fromRules)
  // A new BG, or the rules saved / changed elsewhere: the form follows them.
  useEffect(() => { setRows(fromRules) }, [fromRules])
  const [saving, setSaving] = useState(false)

  const errors = Object.fromEntries(FUEL_ALERT_ROWS.map(r => [r.type, validateRow(r.type, rows[r.type] ?? fromRules[r.type])]))
  const changed = FUEL_ALERT_ROWS.filter(r => rows[r.type] && rowChanged(picked[r.type].rule, r.type, rows[r.type]))
  const canEdit = access.canWrite
  const set = (type, patch) => setRows(p => ({ ...p, [type]: { ...p[type], ...patch } }))

  const save = async () => {
    if (saving || !changed.length || Object.values(errors).some(Boolean)) return
    setSaving(true)
    let done = 0
    try {
      for (const r of changed) {
        const rule = picked[r.type].rule
        const next = ruleToSave(rule, r.type, rows[r.type], current)
        if (rule) await updateAlert(rule.id, next)
        else await addAlert(next)
        done++
      }
      push?.(`Fuel alerts saved (${done} changed)`, { tone: 'success' })
      onSaved?.()
    } catch (err) {
      handleApiError(err, { push })
    } finally {
      setSaving(false)
    }
  }

  if (!bgs.length) return null

  return (
    <section className="fu-card" aria-labelledby="fa-title">
      <style>{CSS}</style>
      <div className="fu-bar">
        <div style={{ minWidth: 0, flex: '1 1 240px' }}>
          <h2 id="fa-title" style={{ display: 'flex', alignItems: 'center', gap: 7 }}><BellRing size={15} aria-hidden="true" />Fuel alerts</h2>
          <p>Which fuel alerts are raised for {bgs.length > 1 ? 'this Business Group' : 'your vehicles'}, from what amount, and how urgent they are.</p>
        </div>
        {bgs.length > 1 && (
          <div className="fu-tools">
            <label className="fa-field" htmlFor="fa-bg">Business Group
              <select id="fa-bg" className="fa-sel" style={{ width: 200 }} value={current} onChange={e => setBgId(e.target.value)} disabled={saving}>
                {bgs.map(b => <option key={b.id} value={b.id}>{b.name || b.id}</option>)}
              </select>
            </label>
          </div>
        )}
      </div>

      <div className="fa-list">
        {FUEL_ALERT_ROWS.map(meta => {
          const row = rows[meta.type] ?? fromRules[meta.type]
          const { rule, others } = picked[meta.type]
          // A deleted rule is added again only by someone who may add rules.
          const locked = !canEdit || (!rule && !access.canAdd)
          const err = errors[meta.type]
          const id = `fa-${meta.type}`
          return (
            <div className="fa-row" key={meta.type}>
              <div className="fa-name">
                <Switch on={row.on} disabled={locked || saving} label={`${meta.label} alert ${row.on ? 'on' : 'off'}`} onChange={on => set(meta.type, { on })} />
                <span>{meta.label}{others > 0 && <span className="fa-note" style={{ fontWeight: 500 }}> · +{others} more in Alerts</span>}</span>
              </div>
              <div>
                {meta.field && !row.lowLitres ? (
                  <label className="fa-field" htmlFor={`${id}-v`}>
                    <span className="sr-only">{meta.label} threshold</span>
                    <input
                      id={`${id}-v`} className="fa-in" inputMode="decimal" value={row.value} placeholder={placeholderOf(meta.type)}
                      aria-invalid={!!err} aria-describedby={`${id}-help`} disabled={locked || saving}
                      onChange={e => set(meta.type, { value: e.target.value })}
                    />
                    {meta.unit}
                  </label>
                ) : meta.field ? (
                  <span className="fa-note">{row.lowLitres} L (set in Alerts)</span>
                ) : (
                  <span className="fa-note">No threshold</span>
                )}
                {err && <div className="fa-err" role="alert">{err}</div>}
              </div>
              <div>
                <label className="sr-only" htmlFor={`${id}-s`}>{meta.label} severity</label>
                <select id={`${id}-s`} className="fa-sel" value={row.severity} disabled={locked || saving} onChange={e => set(meta.type, { severity: e.target.value })}>
                  {severityOptions(row.severity).map(s => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
              <p className="fa-help" id={`${id}-help`}>{helpText(meta.type, row)}</p>
            </div>
          )
        })}
      </div>

      <div className="fa-foot">
        {canEdit ? (
          <>
            <button type="button" className="fu-btn primary" onClick={save} disabled={saving || !changed.length || Object.values(errors).some(Boolean)}>
              {saving ? 'Saving…' : 'Save'}
            </button>
            {changed.length > 0 && !saving && (
              <button type="button" className="fu-btn" onClick={() => setRows(fromRules)}>Cancel</button>
            )}
          </>
        ) : (
          <span className="fa-note">View only: your access does not allow changing alerts.</span>
        )}
        <Link to="/settings/alerts" className="fa-link" style={{ marginLeft: 'auto' }}>More options in Settings › Alerts<ArrowRight size={13} aria-hidden="true" /></Link>
      </div>
    </section>
  )
}
