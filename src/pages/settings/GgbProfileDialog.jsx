import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Building2, ImageIcon, ImagePlus, Trash2, X } from 'lucide-react'
import { Field } from './FormKit'
import { PRIMARY_BTN, SECONDARY_BTN, inputStyle } from './formStyles'
import { handleApiError } from './pageChrome'
import { useSession } from '../../data/session'
import { IS_REAL } from '../../data/mode'
import {
  MAX_IMAGE_SIDE, PROFILE_IMAGES, PROFILE_SECTIONS, emptyProfileForm, getGgbProfile,
  imageFileProblem, profileFormFromApi, profileFormToApi, saveGgbProfile, sniffImageDataUrl,
  validateProfileForm,
} from '../../data/ggbProfile'

/**
 * "Company profile" of one Group Global Admin (owner, 2026-12-24): the legal
 * identity, logo, stamp and signature its accounts print on every ERP document.
 * Super Admin only, here and on the server (routes/ggbProfile.js). A change
 * reaches the ERP at the GGB account's next ERP sign-in.
 */
export function useCanEditGgbProfile() {
  const { user } = useSession()
  return IS_REAL && user?.role === 'SUPER_ADMIN'
}

export function CompanyProfileButton({ onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title="The company details this Group Global Admin prints on its ERP documents"
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 5, padding: '4px 10px', borderRadius: 999,
        border: '1px solid var(--c-border2)', background: 'var(--c-input)', color: 'var(--c-text2)',
        fontSize: 11.5, fontWeight: 650, cursor: 'pointer', whiteSpace: 'nowrap',
      }}
    >
      <Building2 size={13} />
      Company profile
    </button>
  )
}

const ICON_BTN = {
  display: 'flex', padding: 6, borderRadius: 7, border: '1px solid var(--c-border2)',
  background: 'transparent', color: 'var(--c-text2)', cursor: 'pointer',
}

const SECTION_TITLE = {
  fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase',
  color: 'var(--c-text3)', margin: '0 0 10px',
}

/** Read a picked file as a data: URL and check it the way the server will. */
function readImage(file, label) {
  return new Promise((resolve, reject) => {
    const problem = imageFileProblem(file, label)
    if (problem) return reject(new Error(problem))
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(`The ${label} could not be read`))
    reader.onload = () => {
      const dataUrl = String(reader.result ?? '')
      if (!sniffImageDataUrl(dataUrl)) return reject(new Error(`The ${label} is not a valid PNG or JPEG image`))
      const img = new Image()
      img.onload = () => {
        if (img.naturalWidth > MAX_IMAGE_SIDE || img.naturalHeight > MAX_IMAGE_SIDE) {
          reject(new Error(`The ${label} must be at most ${MAX_IMAGE_SIDE} x ${MAX_IMAGE_SIDE} pixels`))
        } else resolve(dataUrl)
      }
      img.onerror = () => reject(new Error(`The ${label} is not a valid PNG or JPEG image`))
      img.src = dataUrl
    }
    reader.readAsDataURL(file)
  })
}

function ImageField({ spec, value, error, onPick, onRemove, onError }) {
  const fileRef = useRef(null)
  const url = value?.dataUrl
  const label = spec.label.toLowerCase()
  const pick = async file => {
    if (!file) return
    try {
      onPick(await readImage(file, label))
    } catch (err) {
      onError(err.message)
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  }
  return (
    <div style={{
      display: 'flex', gap: 12, alignItems: 'center', padding: 10, borderRadius: 10,
      border: `1px solid ${error ? '#ef4444' : 'var(--c-border2)'}`, background: 'var(--c-card)',
    }}>
      <div style={{
        width: 84, height: 64, flexShrink: 0, borderRadius: 8, overflow: 'hidden',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        // White behind the image, as on the paper it is printed on.
        background: url ? '#fff' : 'color-mix(in srgb, var(--ft-accent) 8%, transparent)',
        border: url ? '1px solid var(--c-border2)' : '1px dashed color-mix(in srgb, var(--ft-accent) 40%, transparent)',
        color: 'var(--ft-accent)',
      }}>
        {url
          ? <img src={url} alt={`${spec.label} preview`} style={{ maxWidth: '100%', maxHeight: '100%', padding: 4, boxSizing: 'border-box', objectFit: 'contain' }} />
          : <ImageIcon size={22} strokeWidth={1.8} aria-hidden="true" />}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--c-text1)' }}>{spec.label}</div>
        <div style={{ fontSize: 10.5, color: error ? '#ef4444' : 'var(--c-text3)', marginTop: 2, lineHeight: 1.4 }} role={error ? 'alert' : undefined}>
          {error || `${spec.hint} PNG or JPEG, up to 512 KB.`}
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg"
          hidden
          aria-label={`Choose ${label} image`}
          onChange={e => pick(e.target.files?.[0])}
        />
        <button type="button" onClick={() => fileRef.current?.click()} aria-label={`${url ? 'Replace' : 'Upload'} ${label}`} style={{ ...SECONDARY_BTN, padding: '6px 10px', fontSize: 11.5 }}>
          <ImagePlus size={13} aria-hidden="true" /> {url ? 'Replace' : 'Upload'}
        </button>
        {url && (
          <button type="button" onClick={onRemove} aria-label={`Remove ${label}`} style={{ ...SECONDARY_BTN, padding: '6px 10px', fontSize: 11.5 }}>
            <Trash2 size={13} aria-hidden="true" /> Remove
          </button>
        )}
      </div>
    </div>
  )
}

/**
 * @param {{ id: string, name: string }} ggb  the GGB row
 */
export default function GgbProfileDialog({ ggb, onClose, push }) {
  const [form, setForm] = useState(emptyProfileForm)
  const [saved, setSaved] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState({})
  const firstRef = useRef(null)
  const formRef = useRef(null)

  useEffect(() => {
    let live = true
    getGgbProfile(ggb.id)
      .then(p => {
        if (!live) return
        setSaved(p)
        setForm(profileFormFromApi(p))
      })
      .catch(err => {
        if (live) handleApiError(err, { push })
      })
      .finally(() => live && setLoading(false))
    return () => { live = false }
  }, [ggb.id, push])

  useEffect(() => {
    if (!loading) firstRef.current?.focus()
  }, [loading])

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !saving) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, saving])

  const set = (k, v) => {
    setForm(f => ({ ...f, [k]: v }))
    setErrors(e => (e[k] ? { ...e, [k]: null } : e))
  }

  const submit = async e => {
    e.preventDefault()
    if (saving) return
    const next = validateProfileForm(form)
    if (Object.keys(next).length) {
      setErrors(next)
      formRef.current?.querySelector(`[name="${Object.keys(next)[0]}"]`)?.focus()
      return
    }
    setSaving(true)
    try {
      const p = await saveGgbProfile(ggb.id, profileFormToApi(form))
      setSaved(p)
      setForm(profileFormFromApi(p))
      push?.(`Company profile of ${ggb.name} saved. It applies at the next ERP sign-in.`, { tone: 'success' })
      onClose()
    } catch (err) {
      handleApiError(err, { push, setErrors })
    } finally {
      setSaving(false)
    }
  }

  let first = true
  return createPortal(
    <div onClick={() => !saving && onClose()} style={{ position: 'fixed', inset: 0, zIndex: 1500, background: 'rgba(5,20,28,0.45)' }}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="ggb-profile-title"
        onClick={e => e.stopPropagation()}
        style={{
          position: 'absolute', top: 0, right: 0, bottom: 0, width: 'min(620px, 100%)',
          background: 'var(--c-page)', borderLeft: '1px solid var(--c-border)', boxShadow: '-12px 0 40px rgba(0,0,0,0.25)',
          display: 'flex', flexDirection: 'column',
        }}
      >
        <header style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '16px 18px', borderBottom: '1px solid var(--c-border)' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: 'var(--c-text3)' }}>
              Group Global Admin · Company profile
            </div>
            <h2 id="ggb-profile-title" style={{ fontSize: 17, fontWeight: 800, color: 'var(--c-text1)', margin: '2px 0 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {ggb.name}
            </h2>
            <div style={{ fontSize: 11.5, color: 'var(--c-text3)', marginTop: 4, lineHeight: 1.45 }}>
              Printed on this Group Global Admin's ERP documents: invoices, receipts, quotations, statements and certificates.
              Leave a field blank rather than typing a placeholder; a blank field is left off the document.
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" style={ICON_BTN}><X size={16} /></button>
        </header>

        {loading ? (
          <div role="status" style={{ padding: 24, fontSize: 12.5, color: 'var(--c-text3)' }}>Loading…</div>
        ) : (
          <form ref={formRef} onSubmit={submit} noValidate style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
            <div style={{ flex: 1, overflowY: 'auto', padding: 18, display: 'grid', gap: 20 }}>
              {PROFILE_SECTIONS.map((section, si) => (
                <section key={section.title} aria-label={section.title}>
                  <h3 style={SECTION_TITLE}>{section.title}</h3>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px 14px' }}>
                    {section.fields.map(f => {
                      const ref = first ? firstRef : undefined
                      first = false
                      return (
                        <Field key={f.key} label={f.label} required={f.required} error={errors[f.key]} hint={f.hint}>
                          <input
                            ref={ref}
                            name={f.key}
                            type={f.type ?? 'text'}
                            value={form[f.key]}
                            maxLength={f.max}
                            placeholder={f.placeholder}
                            aria-invalid={!!errors[f.key] || undefined}
                            onChange={e => set(f.key, e.target.value)}
                            style={inputStyle(!!errors[f.key])}
                          />
                        </Field>
                      )
                    })}
                  </div>
                  {si === 0 && (
                    <div style={{ display: 'grid', gap: 10, marginTop: 16 }}>
                      {PROFILE_IMAGES.map(spec => (
                        <ImageField
                          key={spec.key}
                          spec={spec}
                          value={form[spec.key]}
                          error={errors[spec.key]}
                          onPick={dataUrl => set(spec.key, { dataUrl, changed: true })}
                          onRemove={() => set(spec.key, { dataUrl: null, changed: true })}
                          onError={msg => setErrors(e => ({ ...e, [spec.key]: msg }))}
                        />
                      ))}
                    </div>
                  )}
                </section>
              ))}
              {saved?.updatedAt && (
                <div style={{ fontSize: 10.5, color: 'var(--c-text3)' }}>
                  Last saved {new Date(saved.updatedAt).toLocaleString()}{saved.updatedBy ? ` by ${saved.updatedBy}` : ''}.
                </div>
              )}
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', padding: '12px 18px', borderTop: '1px solid var(--c-border)' }}>
              <button type="button" style={SECONDARY_BTN} onClick={onClose} disabled={saving}>Cancel</button>
              <button type="submit" style={{ ...PRIMARY_BTN, opacity: saving ? 0.7 : 1 }} disabled={saving}>
                {saving ? 'Saving…' : 'Save profile'}
              </button>
            </div>
          </form>
        )}
      </aside>
    </div>,
    document.body
  )
}
