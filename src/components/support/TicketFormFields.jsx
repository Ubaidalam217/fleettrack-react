import '../../pages/support/support.css'
import { ctl } from '../../pages/settings/alignedFormStyles'
import { inputStyle } from '../../pages/settings/formStyles'
import { IMPACTS, MAX_AREA, MAX_DESCRIPTION, MAX_TITLE, TICKET_TYPES, titleCounter } from '../../data/tickets'

/**
 * The fields of the new-ticket form (client, 2026-12-24), after the vendor portal
 * the client showed: three type cards, the impact, the vehicle, a title with its
 * "n / 100" counter and a description. Presentational: the dialog owns the values,
 * the checks (data/tickets.js checkTicketForm) and the sending.
 *
 * `vehicleSlot` is the vehicle picker, handed in so this stays plain markup.
 */
function Field({ id, label, required, error, hint, aside, children }) {
  return (
    <div className="tk-field">
      <div className="tk-title-row">
        <label htmlFor={id} className="tk-label">{label}{required && <span className="tk-req" aria-hidden="true">*</span>}</label>
        {aside}
      </div>
      {children}
      {error ? <span className="tk-err" id={`${id}-error`} role="alert">{error}</span> : hint ? <span className="tk-hint">{hint}</span> : null}
    </div>
  )
}

export default function TicketFormFields({ form, errors = {}, onChange, vehicleSlot = null, idPrefix = 'tk' }) {
  const impact = IMPACTS.find(i => i.value === form.impact)
  const titleLength = String(form.title ?? '').length
  return (
    <div className="tk-form">
      <div className="tk-field">
        <span className="tk-label" id={`${idPrefix}-type-label`}>What kind of ticket is this?<span className="tk-req" aria-hidden="true">*</span></span>
        <div className="tk-types" role="radiogroup" aria-labelledby={`${idPrefix}-type-label`}>
          {TICKET_TYPES.map(t => (
            <button
              key={t.value}
              type="button"
              role="radio"
              aria-checked={form.type === t.value}
              data-invalid={errors.type ? 'true' : undefined}
              className="tk-type"
              onClick={() => onChange('type', t.value)}
            >
              <b>{t.label}</b>
              <span>{t.help}</span>
            </button>
          ))}
        </div>
        {errors.type && <span className="tk-err" role="alert">{errors.type}</span>}
      </div>

      <Field id={`${idPrefix}-impact`} label="Impact" required error={errors.impact} hint={impact?.help}>
        <select id={`${idPrefix}-impact`} value={form.impact} onChange={e => onChange('impact', e.target.value)}
          aria-invalid={errors.impact ? 'true' : undefined} style={ctl(!!errors.impact)}>
          {IMPACTS.map(i => <option key={i.value} value={i.value}>{i.label}</option>)}
        </select>
      </Field>

      <Field id={`${idPrefix}-vehicle`} label="Vehicle (optional)" error={errors.vehicleId} hint="Choose one if this is about a particular vehicle.">
        {vehicleSlot}
      </Field>

      <Field id={`${idPrefix}-area`} label="Where did it happen? (optional)" error={errors.area}>
        <input id={`${idPrefix}-area`} value={form.area} maxLength={MAX_AREA} placeholder="For example Live Map, Trip report"
          onChange={e => onChange('area', e.target.value)} aria-invalid={errors.area ? 'true' : undefined} style={ctl(!!errors.area)} />
      </Field>

      <Field
        id={`${idPrefix}-title`} label="Title" required error={errors.title}
        aside={<span className="tk-count" data-full={titleLength >= MAX_TITLE ? 'true' : undefined} aria-live="polite">{titleCounter(form.title)}</span>}
      >
        <input id={`${idPrefix}-title`} value={form.title} maxLength={MAX_TITLE} placeholder="A short summary"
          onChange={e => onChange('title', e.target.value)} aria-invalid={errors.title ? 'true' : undefined} style={ctl(!!errors.title)} />
      </Field>

      <Field id={`${idPrefix}-description`} label="Description" required error={errors.description} hint="Plain text. Say what you did, what you expected and what happened.">
        <textarea id={`${idPrefix}-description`} value={form.description} rows={7} maxLength={MAX_DESCRIPTION}
          onChange={e => onChange('description', e.target.value)} aria-invalid={errors.description ? 'true' : undefined}
          style={{ ...inputStyle(!!errors.description), resize: 'vertical', minHeight: 130, fontFamily: 'inherit', lineHeight: 1.5 }} />
      </Field>
    </div>
  )
}
