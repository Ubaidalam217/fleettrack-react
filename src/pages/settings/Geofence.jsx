import { useState, useRef, useEffect, useMemo } from 'react'
import { Plus } from 'lucide-react'
import SettingsLayout from './SettingsLayout'
import SettingsTable, { TableToolbar } from './SettingsTable'
import { Field, FormActions, FormCard } from './FormKit'
import { PRIMARY_BTN, SECONDARY_BTN, inputStyle } from './formStyles'
import ConfirmDialog from '../../components/tracking/ConfirmDialog'
import ToastStack from '../../components/tracking/Toasts'
import { useToasts } from '../../hooks/useToasts'
import GeofenceMapEditor from '../../components/settings/GeofenceMapEditor'
import {
  useGeofences, useCompanies, addGeofence, updateGeofence, removeGeofence,
  companyNameFor, emptyGeofence, geofencesForCompany, GEOFENCE_CATEGORIES,
} from '../../data/settings'
import { usePageAccess, handleApiError, modeNote } from './pageChrome'
import PageNotice from './PageNotice'
import { IS_REAL } from '../../data/mode'
import SharedChip from '../../components/SharedChip'

/**
 * Settings > Address - Geofence.
 *
 * The reference system (AI Revofleet) shows this as two sibling screens —
 * Address and Geofence — but the two differ only in which fields are
 * meaningful (a category Type vs a watched shape), not in what they fundamentally
 * are: a named polygon or circle owned by one BG. One page with a kind filter,
 * sharing the list, the form and the map editor, is the same information
 * architecture without duplicating the drawing tooling for a cosmetic split.
 * See the Geofence model's own comment in server/prisma/schema.prisma.
 */

const KIND_LABEL = { GEOFENCE: 'Geofence', ADDRESS: 'Address' }
const SHAPE_LABEL = { POLYGON: 'Polygon', CIRCLE: 'Circle' }

const KIND_TABS = [
  { id: 'ALL', label: 'All' },
  { id: 'GEOFENCE', label: 'Geofences' },
  { id: 'ADDRESS', label: 'Addresses' },
]

/** The owning BG's name: from the BG list when this account can see it, else from the server. */
const ownerName = row => {
  const known = companyNameFor(row.companyId)
  return known && known !== '—' ? known : (row.ownerBgName || '—')
}

/** "2 business groups" with the names in the tooltip; '—' when shared with none this account can see. */
function SharedWithCell({ row }) {
  const list = row.sharedWith?.length
    ? row.sharedWith
    : (row.sharedBgIds ?? []).map(id => ({ id, name: companyNameFor(id) }))
  if (!list.length) return '—'
  const names = list.map(b => b.name).join(', ')
  return <span title={names}>{list.length === 1 ? names : `${list.length} business groups`}</span>
}

const COLUMNS = [
  {
    key: 'name', label: 'Name', bold: true,
    render: row => (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        {row.name}
        {/* Shared INTO this account: read-only here, owned elsewhere. */}
        {row.shared && <SharedChip title={`Shared from ${ownerName(row)} — read-only`} />}
      </span>
    ),
  },
  { key: 'kind', label: 'Kind', render: row => KIND_LABEL[row.kind] ?? row.kind },
  { key: 'shape', label: 'Shape', render: row => SHAPE_LABEL[row.shape] ?? row.shape },
  { key: 'category', label: 'Category', muted: true, render: row => row.category || '—' },
  {
    key: 'speedLimitKmh', label: 'Speed Limit', muted: true,
    render: row => (row.speedLimitKmh ? `${row.speedLimitKmh} km/h · ${row.speedGraceSec || 0} s grace` : '—'),
  },
  { key: 'company', label: 'Business Group', render: row => (row.shared ? `Shared from ${ownerName(row)}` : ownerName(row)) },
  { key: 'createdBy', label: 'Created By', muted: true, render: row => row.createdByName || '—' },
  { key: 'sharedWith', label: 'Shared With', muted: true, render: row => <SharedWithCell row={row} /> },
]

export default function Geofence(props) {
  const geofences = useGeofences()
  const companies = useCompanies()
  const { toasts, push, dismiss } = useToasts()
  const access = usePageAccess('geofence')

  const [kindFilter, setKindFilter] = useState('ALL')
  const [draft,   setDraft]   = useState(null)
  const [errors,  setErrors]  = useState({})
  const [pending, setPending] = useState(null)
  const [saving,  setSaving]  = useState(false)
  const firstRef = useRef(null)
  const formRef  = useRef(null)

  const editing = draft !== null

  useEffect(() => {
    if (editing) firstRef.current?.focus()
  }, [editing])

  const rows = useMemo(() => {
    const filtered = kindFilter === 'ALL' ? geofences : geofences.filter(g => g.kind === kindFilter)
    return [...filtered].sort((a, b) => a.name.localeCompare(b.name))
  }, [geofences, kindFilter])

  // The selected BG's other shapes, for the editor map's context layer.
  const contextGeofences = useMemo(
    () => (draft?.companyId ? geofencesForCompany(draft.companyId) : []),
    [geofences, draft?.companyId]
  )

  const openAdd = () => {
    setErrors({})
    setDraft({ ...emptyGeofence(), kind: kindFilter === 'ADDRESS' ? 'ADDRESS' : 'GEOFENCE' })
  }
  const openEdit  = row  => { setErrors({}); setDraft({ ...row, points: [...(row.points ?? [])] }) }
  const closeForm = ()   => { setErrors({}); setDraft(null) }

  // Who a zone can be shared with: the BGs this account can see, but not the
  // zone's own BG (client, 2026-12-10). No other BG's name is ever offered.
  const shareOptions = useMemo(
    () => (draft ? companies.filter(c => c.id !== draft.companyId) : []),
    [companies, draft?.companyId] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const toggleShare = id => setDraft(d => {
    const cur = d.sharedBgIds ?? []
    return { ...d, sharedBgIds: cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id] }
  })
  const shareCount = (draft?.sharedBgIds ?? []).filter(id => id !== draft?.companyId).length

  const set = (key, value) => {
    setDraft(d => ({ ...d, [key]: value }))
    setErrors(e => (e[key] ? { ...e, [key]: null } : e))
  }

  const onShapeChange = patch => {
    setDraft(d => ({ ...d, ...patch }))
    setErrors(e => (e.points || e.radius || e.centerLat ? { ...e, points: null, radius: null, centerLat: null } : e))
  }

  const submit = async e => {
    e.preventDefault()
    if (saving) return

    const next = {}
    if (!draft.companyId)   next.companyId = 'Business Group is required'
    if (!draft.name.trim()) next.name      = 'Name is required'
    if (draft.shape === 'POLYGON') {
      if ((draft.points ?? []).length < 3) {
        next.points = 'Draw a polygon with at least 3 points'
      }
    } else if (!draft.radius || Number(draft.radius) <= 0 || draft.centerLat == null) {
      next.radius = 'Draw a circle on the map'
    }
    const limit = String(draft.speedLimitKmh ?? '').trim()
    const grace = String(draft.speedGraceSec ?? '').trim()
    if (limit && !(Number.isInteger(Number(limit)) && Number(limit) >= 1 && Number(limit) <= 300)) {
      next.speedLimitKmh = 'A whole number from 1 to 300 km/h'
    }
    if (limit && grace && !(Number.isInteger(Number(grace)) && Number(grace) >= 0 && Number(grace) <= 3600)) {
      next.speedGraceSec = 'Whole seconds, 0 to 3600'
    }
    if (Object.keys(next).length) {
      setErrors(next)
      return
    }

    const clean = {
      ...draft,
      name: draft.name.trim(),
      // Never the zone's own BG (it already sees it).
      sharedBgIds: (draft.sharedBgIds ?? []).filter(id => id !== draft.companyId),
    }
    setSaving(true)
    try {
      if (draft.id) {
        await updateGeofence(draft.id, clean)
        push(`${clean.name} updated`, { tone: 'success' })
      } else {
        await addGeofence(clean)
        push(`${clean.name} added`, { tone: 'success' })
      }
      setDraft(null)
    } catch (err) {
      handleApiError(err, { push, setErrors })
    } finally {
      setSaving(false)
    }
  }

  const confirmDelete = async () => {
    const row = pending
    setPending(null)
    try {
      await removeGeofence(row.id)
      push(`${row.name} deleted`, { tone: 'success' })
    } catch (err) {
      handleApiError(err, { push })
    }
  }

  const noCompanies = companies.length === 0
  const title = !editing ? 'Address - Geofence' : draft.id ? 'Edit Geofence' : 'Add Geofence'

  return (
    <SettingsLayout title={title} {...props}>
      {editing ? (
        <form ref={formRef} onSubmit={submit} noValidate>
          <FormCard
            title={draft.id ? 'Geofence details' : 'New geofence'}
            subtitle="Fields marked with * are required. Draw the shape on the map before saving."
          >
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
              gap: '14px 16px',
            }}>
              <Field
                label="Business Group"
                required
                error={errors.companyId}
                hint={IS_REAL && draft.id ? 'A geofence cannot be moved to another Business Group.' : undefined}
              >
                <select
                  ref={firstRef}
                  name="companyId"
                  value={draft.companyId}
                  onChange={e => set('companyId', e.target.value)}
                  disabled={IS_REAL && !!draft.id}
                  aria-invalid={!!errors.companyId || undefined}
                  style={
                    IS_REAL && draft.id
                      ? { ...inputStyle(!!errors.companyId), opacity: 0.6, cursor: 'not-allowed' }
                      : inputStyle(!!errors.companyId)
                  }
                >
                  <option value="">— Select —</option>
                  {companies.map(c => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </Field>

              <Field label="Name" required error={errors.name}>
                <input
                  name="name"
                  value={draft.name}
                  onChange={e => set('name', e.target.value)}
                  aria-invalid={!!errors.name || undefined}
                  placeholder="Kizad Industrial Zone"
                  style={inputStyle(!!errors.name)}
                />
              </Field>

              <Field label="Kind">
                <select
                  name="kind"
                  value={draft.kind}
                  onChange={e => set('kind', e.target.value)}
                  style={inputStyle(false)}
                >
                  <option value="GEOFENCE">Geofence</option>
                  <option value="ADDRESS">Address</option>
                </select>
              </Field>

              <Field label="Shape">
                <select
                  name="shape"
                  value={draft.shape}
                  onChange={e => set('shape', e.target.value)}
                  style={inputStyle(false)}
                >
                  <option value="POLYGON">Polygon</option>
                  <option value="CIRCLE">Circle</option>
                </select>
              </Field>

              <Field label="Category">
                <input
                  name="category"
                  list="geofence-category-options"
                  value={draft.category}
                  onChange={e => set('category', e.target.value)}
                  placeholder="Factory, Depot, Warehouse…"
                  style={inputStyle(false)}
                />
                <datalist id="geofence-category-options">
                  {GEOFENCE_CATEGORIES.map(c => <option key={c} value={c} />)}
                </datalist>
              </Field>

              <Field label="Color">
                <input
                  type="color"
                  name="color"
                  value={draft.color || '#2563eb'}
                  onChange={e => set('color', e.target.value)}
                  style={{ ...inputStyle(false), padding: 3, height: 36, cursor: 'pointer' }}
                />
              </Field>

              <Field label="Active">
                <label style={{ display: 'flex', alignItems: 'center', gap: 9, height: 36, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={draft.active}
                    onChange={e => set('active', e.target.checked)}
                    style={{ width: 15, height: 15, accentColor: 'var(--ft-accent)', cursor: 'pointer' }}
                  />
                  <span style={{ fontSize: 12.5, color: 'var(--c-text2)' }}>
                    {draft.active ? 'Active' : 'Inactive'}
                  </span>
                </label>
              </Field>
            </div>

            <div style={{ marginTop: 14 }}>
              <Field label="Description">
                <textarea
                  name="description"
                  value={draft.description}
                  onChange={e => set('description', e.target.value)}
                  rows={2}
                  style={{ ...inputStyle(false), resize: 'vertical', fontFamily: 'inherit' }}
                />
              </Field>
            </div>

            {draft.id && (
              <p style={{ margin: '12px 0 0', fontSize: 11.5, color: 'var(--c-text3)' }}>
                {draft.createdByName
                  ? <>Created by <strong style={{ color: 'var(--c-text2)' }}>{draft.createdByName}</strong></>
                  : 'Creator not recorded'}
                {' · '}{ownerName(draft)}
              </p>
            )}

            <fieldset style={{ marginTop: 18, border: 0, padding: 0, minWidth: 0 }}>
              <legend className="ft-label" style={{ display: 'block', marginBottom: 4, padding: 0 }}>Share with</legend>
              <p style={{ margin: '0 0 10px', fontSize: 11.5, lineHeight: 1.5, color: 'var(--c-text3)' }}>
                Other Business Groups that may see this zone and use it in their alert rules and on their map. They cannot change or delete it.
              </p>
              {!draft.companyId ? (
                <p style={{ fontSize: 12, color: 'var(--c-text3)', margin: 0 }}>Pick a Business Group first.</p>
              ) : shareOptions.length === 0 ? (
                <p style={{ fontSize: 12, color: 'var(--c-text3)', margin: 0 }}>
                  There are no other Business Groups you can share with. An administrator above your Business Group can share this zone.
                </p>
              ) : (
                <>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                    <button
                      type="button"
                      style={{ ...SECONDARY_BTN, padding: '5px 10px', fontSize: 11.5 }}
                      onClick={() => setDraft(d => ({ ...d, sharedBgIds: shareOptions.map(c => c.id) }))}
                    >
                      Select all ({shareOptions.length})
                    </button>
                    <button
                      type="button"
                      style={{ ...SECONDARY_BTN, padding: '5px 10px', fontSize: 11.5, opacity: shareCount ? 1 : 0.55 }}
                      disabled={!shareCount}
                      onClick={() => setDraft(d => ({ ...d, sharedBgIds: [] }))}
                    >
                      Clear
                    </button>
                  </div>
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
                    gap: '2px 16px',
                    maxHeight: 180,
                    overflowY: 'auto',
                    padding: '6px 10px',
                    border: '1px solid var(--c-border2)',
                    borderRadius: 8,
                  }}>
                    {shareOptions.map(c => (
                      <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', fontSize: 12.5, color: 'var(--c-text2)', cursor: 'pointer', minWidth: 0 }}>
                        <input
                          type="checkbox"
                          checked={(draft.sharedBgIds ?? []).includes(c.id)}
                          onChange={() => toggleShare(c.id)}
                          style={{ width: 15, height: 15, accentColor: 'var(--ft-accent)', cursor: 'pointer', flexShrink: 0 }}
                        />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name}</span>
                      </label>
                    ))}
                  </div>
                  <span style={{ fontSize: 10.5, color: 'var(--c-text3)', display: 'block', marginTop: 4 }} aria-live="polite">
                    {shareCount ? `Shared with ${shareCount} Business Group${shareCount === 1 ? '' : 's'}.` : 'Not shared: only its own Business Group sees it.'}
                  </span>
                </>
              )}
              {errors.sharedBgIds && (
                <span style={{ fontSize: 10.5, color: '#ef4444', display: 'block', marginTop: 3 }}>{errors.sharedBgIds}</span>
              )}
            </fieldset>

            <div style={{ marginTop: 18 }}>
              <span className="ft-label" style={{ display: 'block', marginBottom: 4 }}>Speed limit in this zone</span>
              <p style={{ margin: '0 0 10px', fontSize: 11.5, lineHeight: 1.5, color: 'var(--c-text3)' }}>
                Used by the <strong style={{ color: 'var(--c-text2)' }}>Geo Zone Speed Violation</strong> alert. Leave the limit empty for no limit here.
              </p>
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                gap: '14px 16px',
              }}>
                <Field label="Speed limit (km/h)" error={errors.speedLimitKmh}>
                  <input
                    name="speedLimitKmh"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={300}
                    value={draft.speedLimitKmh ?? ''}
                    onChange={e => set('speedLimitKmh', e.target.value)}
                    placeholder="No limit"
                    aria-invalid={!!errors.speedLimitKmh || undefined}
                    style={inputStyle(!!errors.speedLimitKmh)}
                  />
                </Field>
                <Field
                  label="Grace time (seconds)"
                  error={errors.speedGraceSec}
                  hint={String(draft.speedLimitKmh ?? '').trim()
                    ? 'Over the limit for less than this is only recorded. 0 alerts at once.'
                    : 'Set a speed limit first.'}
                >
                  <input
                    name="speedGraceSec"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={3600}
                    value={draft.speedGraceSec ?? ''}
                    onChange={e => set('speedGraceSec', e.target.value)}
                    placeholder="0"
                    disabled={!String(draft.speedLimitKmh ?? '').trim()}
                    aria-invalid={!!errors.speedGraceSec || undefined}
                    style={{
                      ...inputStyle(!!errors.speedGraceSec),
                      ...(!String(draft.speedLimitKmh ?? '').trim() && { opacity: 0.55, cursor: 'not-allowed' }),
                    }}
                  />
                </Field>
              </div>
            </div>

            <div style={{ marginTop: 18 }}>
              <span className="ft-label" style={{ display: 'block', marginBottom: 8 }}>
                Shape
                {(errors.points || errors.radius || errors.centerLat) && (
                  <span style={{ color: '#ef4444', fontWeight: 600, marginLeft: 8 }}>
                    {errors.points || errors.radius || errors.centerLat}
                  </span>
                )}
              </span>
              {!draft.companyId ? (
                <p style={{ fontSize: 12, color: 'var(--c-text3)' }}>Pick a Business Group first.</p>
              ) : (
                <GeofenceMapEditor
                  draft={draft}
                  onChange={onShapeChange}
                  contextGeofences={contextGeofences}
                  resetKey={draft.id ?? 'new'}
                />
              )}
            </div>

            <FormActions
              onBack={closeForm}
              onReset={() => {
                setErrors({})
                const saved = draft.id ? geofences.find(g => g.id === draft.id) : null
                setDraft(saved ? { ...saved, points: [...(saved.points ?? [])] } : emptyGeofence())
              }}
              saveLabel={draft.id ? 'Save Changes' : 'Save'}
              saving={saving}
            />
          </FormCard>
        </form>
      ) : (
        <>
          <PageNotice {...access} />

          {!access.loading && (
            <>
              <div style={{ display: 'flex', gap: 6, marginTop: 14 }}>
                {KIND_TABS.map(t => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setKindFilter(t.id)}
                    style={{
                      ...SECONDARY_BTN,
                      ...(kindFilter === t.id
                        ? { background: 'var(--ft-accent)', color: '#fff', border: '1px solid var(--ft-accent)' }
                        : {}),
                      padding: '7px 14px',
                    }}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <TableToolbar count={rows.length} noun="geofence" plural="geofences">
                {access.canAdd && (
                  <button
                    type="button"
                    style={{ ...PRIMARY_BTN, opacity: noCompanies ? 0.5 : 1, cursor: noCompanies ? 'not-allowed' : 'pointer' }}
                    disabled={noCompanies}
                    title={noCompanies ? 'Add a Business Group first' : undefined}
                    onClick={openAdd}
                  >
                    <Plus size={14} strokeWidth={2.6} />
                    Add Geofence
                  </button>
                )}
              </TableToolbar>

              <SettingsTable
                columns={COLUMNS}
                rows={rows}
                onEdit={openEdit}
                onDelete={access.canDelete ? setPending : null}
                canWrite={access.canWrite}
                // A zone another BG shared with this account: no Edit or Delete.
                rowReadOnly={row => row.shared}
                emptyLabel={
                  !access.canWrite
                    ? 'No geofences to show.'
                    : noCompanies
                      ? 'No Business Groups on file — add one before creating geofences.'
                      : 'No geofences yet — use Add Geofence to create one.'
                }
              />
            </>
          )}
        </>
      )}

      {pending && (
        <ConfirmDialog
          title="Delete geofence?"
          body={`${pending.name} will be removed from ${ownerName(pending)}${pending.sharedBgIds?.length ? ' and from every Business Group it is shared with' : ''}.`}
          note={modeNote(null, 'This is mock data — nothing is sent to a server.')}
          confirmLabel="Delete"
          onConfirm={confirmDelete}
          onClose={() => setPending(null)}
        />
      )}

      <ToastStack toasts={toasts} onDismiss={dismiss} />
    </SettingsLayout>
  )
}
