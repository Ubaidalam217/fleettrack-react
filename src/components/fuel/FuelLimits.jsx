import { useEffect, useState } from 'react'
import { Gauge, History } from 'lucide-react'
import { saveFuelLimits } from '../../data/fuel'
import { handleApiError } from '../../pages/settings/pageChrome'
import { autoHint, checkLimits, DEFAULT_FILL_DRAIN_L, DEFAULT_TOLERANCE_PCT, LIMIT_RANGES, thresholdText } from '../../utils/fuelLimits'

/**
 * A vehicle's own fuel limits (client / lead, 2026-11-30): the fill / drain threshold (empty =
 * the default 15 L, DEFAULT_FILL_DRAIN_L) and the expected consumption with its tolerance (empty = no
 * check). `FuelLimitsFields` is the four inputs, used by the calibration dialog; `FuelLimits`
 * is the block with its own Save, used in the vehicle's Fuel section (Vehicle information and
 * the Settings › Master › Fuel row). The rules are src/utils/fuelLimits.js.
 *
 * "No fuel sensor on this vehicle" (client, 2026-12-24) sits under the Expected field: it only
 * means something with an expected L/100 km (the fuel is then estimated from distance x expected,
 * marked Estimated), so ticking it without one is refused with a plain message, not saved quietly.
 */

const CSS = `
.fl-box{border:1px solid var(--c-border);border-radius:12px;padding:12px 12px 10px;margin:4px 0 12px;background:color-mix(in srgb,var(--ft-accent) 3%,transparent)}
.fl-head{display:flex;align-items:center;gap:7px;font-size:12.5px;font-weight:800;color:var(--c-text1);margin-bottom:8px}
.fl-head svg{color:var(--ft-accent)}
.fl-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px 10px}
.fl-lbl{display:block;font-size:10px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--c-text3);margin:0 0 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fl-in{width:100%;box-sizing:border-box;height:32px;padding:0 9px;border-radius:8px;border:1px solid var(--c-border2);background:var(--c-input);color:var(--c-text1);font-size:12.5px;font-variant-numeric:tabular-nums}
.fl-in[aria-invalid="true"]{border-color:#dc2626}
.fl-in:disabled{opacity:.7}
.fl-err{font-size:11px;color:#dc2626;margin-top:3px}
.fl-chk{display:flex;align-items:flex-start;gap:7px;font-size:12.5px;font-weight:650;color:var(--c-text1);cursor:pointer;line-height:1.35}
.fl-chk input{accent-color:var(--ft-accent);margin-top:2px;flex-shrink:0}
.fl-chk input:disabled{cursor:not-allowed}
.fl-hint{font-size:11px;color:var(--c-text3);line-height:1.45;margin-top:8px}
.fl-foot{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:9px}
.fl-btn{height:30px;padding:0 12px;border-radius:9px;border:1px solid var(--ft-accent);background:var(--ft-accent);color:#fff;font-size:12px;font-weight:700;cursor:pointer}
.fl-btn:disabled{opacity:.55;cursor:not-allowed}
.fl-hist{margin:4px 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:3px}
.fl-hist li{font-size:11px;color:var(--c-text2)}
`

const FIELDS = [
  { key: 'fillThresholdL', label: 'Fill/Drain threshold (L)', placeholder: `${DEFAULT_FILL_DRAIN_L} (default)`, unit: 'L' },
  { key: 'drainThresholdL', label: 'Drain threshold (L)', placeholder: 'Same as fill', unit: 'L' },
  { key: 'expectedLPer100Km', label: 'Expected (L/100 km)', placeholder: 'No check', unit: 'L/100 km' },
  { key: 'tolerancePct', label: 'Tolerance (%)', placeholder: String(DEFAULT_TOLERANCE_PCT), unit: '%' },
]

const text = v => (v === null || v === undefined ? '' : String(v))
/** The form values of a limits view (the numbers as text, "No fuel sensor" as a true / false). */
export const limitsForm = l => ({ ...Object.fromEntries(FIELDS.map(f => [f.key, text(l?.[f.key])])), noFuelSensor: l?.noFuelSensor === true })

/** The four inputs (controlled). `values` / `errors` keyed by field; onChange(key, value). */
export function FuelLimitsFields({ values, errors = {}, onChange, disabled = false, idPrefix = 'fl', tankCapacityL = null }) {
  return (
    <>
      <style>{CSS}</style>
      <div className="fl-grid">
        {FIELDS.map(f => (
          <div key={f.key}>
            <label className="fl-lbl" htmlFor={`${idPrefix}-${f.key}`} title={f.label}>{f.label}</label>
            <input
              id={`${idPrefix}-${f.key}`} className="fl-in" inputMode="decimal" placeholder={f.placeholder}
              value={values[f.key] ?? ''} disabled={disabled} aria-invalid={!!errors[f.key] || undefined}
              onChange={e => onChange(f.key, e.target.value)}
            />
            {errors[f.key] && <div className="fl-err">{errors[f.key]}{/^\d/.test(errors[f.key]) ? ` ${f.unit}` : ''}</div>}
          </div>
        ))}
      </div>
      <div style={{ marginTop: 10 }}>
        <label className="fl-chk" htmlFor={`${idPrefix}-noFuelSensor`}>
          <input
            id={`${idPrefix}-noFuelSensor`} type="checkbox" checked={values.noFuelSensor === true} disabled={disabled}
            aria-invalid={!!errors.noFuelSensor || undefined} aria-describedby={`${idPrefix}-noFuelSensor-h`}
            onChange={e => onChange('noFuelSensor', e.target.checked)}
          />
          <span>No fuel sensor on this vehicle</span>
        </label>
        <div className="fl-hint" id={`${idPrefix}-noFuelSensor-h`} style={{ marginTop: 3, marginLeft: 22 }}>Fuel is estimated from distance × expected L/100 km and marked Estimated.</div>
        {errors.noFuelSensor && <div className="fl-err" role="alert" style={{ marginLeft: 22 }}>{errors.noFuelSensor}</div>}
      </div>
      <div className="fl-hint">
        {autoHint(tankCapacityL)}. Drain empty = the same as fill. Expected empty = no consumption check; tolerance empty = {DEFAULT_TOLERANCE_PCT} %.
        {' '}Ranges: threshold {LIMIT_RANGES.fillThresholdL.join(' – ')} L, expected {LIMIT_RANGES.expectedLPer100Km.join(' – ')} L/100 km, tolerance {LIMIT_RANGES.tolerancePct.join(' – ')} %.
      </div>
    </>
  )
}

const when = iso => (iso ? new Date(iso).toLocaleString([], { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')
const onOff = v => (v === true ? 'on' : 'off')
const changeText = c => [
  ...FIELDS
    .filter(f => (c.before?.[f.key] ?? null) !== (c.after?.[f.key] ?? null))
    .map(f => `${f.label.replace(/ \(.*\)$/, '')}: ${c.before?.[f.key] ?? 'empty'} → ${c.after?.[f.key] ?? 'empty'}`),
  // Rows from before 2026-12-24 do not have the flag: they read as off.
  ...((c.before?.noFuelSensor === true) !== (c.after?.noFuelSensor === true) ? [`No fuel sensor: ${onOff(c.before?.noFuelSensor)} → ${onOff(c.after?.noFuelSensor)}`] : []),
].join(', ')

/**
 * The Limits block with its own Save.
 * @param {{ vehicleId: string, limits: object|null, history?: object[], tankCapacityL?: number|null, canWrite: boolean, onSaved?: Function, push?: Function }} props
 */
export default function FuelLimits({ vehicleId, limits, history = [], tankCapacityL = null, canWrite, onSaved, push }) {
  const [values, setValues] = useState(() => limitsForm(limits))
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  useEffect(() => { setValues(limitsForm(limits)); setErrors({}) }, [limits])

  const dirty = JSON.stringify(values) !== JSON.stringify(limitsForm(limits))
  const save = async () => {
    const { values: clean, errors: errs } = checkLimits(values)
    setErrors(errs)
    if (Object.keys(errs).length) return
    setSaving(true)
    try {
      await saveFuelLimits({ vehicleIds: [vehicleId], ...clean })
      push?.('Fuel limits saved', { tone: 'success' })
      onSaved?.()
    } catch (err) {
      handleApiError(err, { push, setErrors })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fl-box" aria-labelledby={`fl-${vehicleId}-h`}>
      <style>{CSS}</style>
      <div className="fl-head" id={`fl-${vehicleId}-h`}><Gauge size={14} aria-hidden="true" />Limits</div>
      <FuelLimitsFields
        values={values} errors={errors} disabled={!canWrite || saving} idPrefix={`fl-${vehicleId}`} tankCapacityL={tankCapacityL}
        onChange={(k, v) => setValues(p => ({ ...p, [k]: v }))}
      />
      <div className="fl-foot">
        {canWrite && <button type="button" className="fl-btn" onClick={save} disabled={!dirty || saving}>{saving ? 'Saving…' : 'Save'}</button>}
        <span className="fl-hint" style={{ marginTop: 0 }}>
          In use: {thresholdText(limits?.thresholds)}
          {limits?.expected ? ` · expected ${limits.expected.lPer100} L/100 km, abnormal above ${limits.expected.limitLPer100}` : ''}
          {limits?.expected?.noSensor ? ' · no fuel sensor: fuel estimated from distance × expected' : ''}
          {limits?.updatedAt ? ` · changed ${when(limits.updatedAt)}${limits.updatedByName ? ` by ${limits.updatedByName}` : ''}` : ''}
        </span>
      </div>
      {history.length > 0 && (
        <details style={{ marginTop: 6 }}>
          <summary className="fl-hint" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, marginTop: 0 }}>
            <History size={12} aria-hidden="true" />{history.length} change{history.length === 1 ? '' : 's'}
          </summary>
          <ul className="fl-hist">
            {history.map((h, i) => <li key={i}>{when(h.at)}{h.byName ? ` · ${h.byName}` : ''} · {changeText(h) || 'no change'}</li>)}
          </ul>
        </details>
      )}
    </div>
  )
}
