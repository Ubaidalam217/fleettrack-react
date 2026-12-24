import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import TicketFormFields from './TicketFormFields'
import VehiclePicker from '../settings/VehiclePicker'
import { useVehicles, vehicleLabel } from '../../data/settings'
import { ApiError } from '../../data/http'
import { checkTicketForm, createTicket, emptyTicketForm, ticketErrorMessage } from '../../data/tickets'
import { PRIMARY_BTN, SECONDARY_BTN } from '../../pages/settings/formStyles'

/**
 * The "New ticket" form, in a drawer on the right like the other Settings forms.
 * Checks the fields before it asks the server, shows a plain message next to
 * each one, and hands the new ticket to onCreated.
 */
export default function NewTicketDialog({ onClose, onCreated }) {
  const vehicles = useVehicles()
  const [form, setForm] = useState(emptyTicketForm)
  const [errors, setErrors] = useState({})
  const [banner, setBanner] = useState('')
  const [saving, setSaving] = useState(false)
  const bodyRef = useRef(null)

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !saving) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, saving])

  const change = (field, value) => {
    setForm(f => ({ ...f, [field]: value }))
    setErrors(e => (e[field] ? { ...e, [field]: undefined } : e))
  }

  const focusFirstError = errs => {
    const first = ['type', 'impact', 'vehicleId', 'area', 'title', 'description'].find(k => errs[k])
    const id = first === 'type' ? null : `tk-${first === 'vehicleId' ? 'vehicle' : first}`
    // After the messages are on screen.
    requestAnimationFrame(() => (id ? document.getElementById(id) : bodyRef.current?.querySelector('[role="radio"]'))?.focus())
  }

  const submit = async e => {
    e.preventDefault()
    if (saving) return
    setBanner('')
    const { errors: found, values } = checkTicketForm(form)
    setErrors(found)
    if (Object.keys(found).length) { focusFirstError(found); return }
    setSaving(true)
    try {
      const ticket = await createTicket(values)
      onCreated(ticket)
    } catch (err) {
      if (err instanceof ApiError && err.details && typeof err.details === 'object') {
        setErrors(err.details)
        focusFirstError(err.details)
      }
      setBanner(ticketErrorMessage(err))
      setSaving(false)
    }
  }

  return createPortal(
    <div onClick={() => !saving && onClose()} style={{ position: 'fixed', inset: 0, zIndex: 1500, background: 'rgba(5,20,28,0.45)' }}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="tk-new-title"
        onClick={e => e.stopPropagation()}
        style={{
          position: 'absolute', top: 0, right: 0, bottom: 0, width: 'min(620px, 100%)',
          background: 'var(--c-page)', borderLeft: '1px solid var(--c-border)', boxShadow: '-12px 0 40px rgba(0,0,0,0.25)',
          display: 'flex', flexDirection: 'column',
        }}
      >
        <header style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '16px 18px', borderBottom: '1px solid var(--c-border)' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2 id="tk-new-title" style={{ fontSize: 17, fontWeight: 800, color: 'var(--c-text1)', margin: 0 }}>New ticket</h2>
            <div style={{ fontSize: 11.5, color: 'var(--c-text3)', marginTop: 4, lineHeight: 1.45 }}>
              Tell us what you need. Our support team will reply here, and you will see the answer in your notifications.
            </div>
          </div>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close"
            style={{ display: 'flex', padding: 6, borderRadius: 8, border: '1px solid var(--c-border2)', background: 'transparent', color: 'var(--c-text2)', cursor: 'pointer' }}>
            <X size={16} />
          </button>
        </header>

        <form onSubmit={submit} noValidate style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
          <div ref={bodyRef} style={{ flex: 1, overflowY: 'auto', padding: 18 }}>
            <TicketFormFields
              form={form}
              errors={errors}
              onChange={change}
              vehicleSlot={(
                <VehiclePicker id="tk-vehicle" value={form.vehicleId} onChange={v => change('vehicleId', v)}
                  vehicles={vehicles} labelOf={vehicleLabel} emptyText="— None —" invalid={!!errors.vehicleId} />
              )}
            />
            {banner && <div className="tk-banner" data-tone="error" role="alert">{banner}</div>}
          </div>
          <footer style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 18px', borderTop: '1px solid var(--c-border)' }}>
            <button type="button" style={SECONDARY_BTN} onClick={onClose} disabled={saving}>Cancel</button>
            <button type="submit" style={{ ...PRIMARY_BTN, opacity: saving ? 0.7 : 1 }} disabled={saving}>{saving ? 'Sending…' : 'Send ticket'}</button>
          </footer>
        </form>
      </aside>
    </div>,
    document.body,
  )
}
