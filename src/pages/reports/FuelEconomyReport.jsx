import { useMemo, useState } from 'react'
import { FileDown, FileSpreadsheet, Printer, Play } from 'lucide-react'
import ReportFrame from '../../components/reports/ReportFrame'
import PaperTable from '../../components/reports/PaperTable'
import { LABEL, FIELD, Chip, ToolbarButton } from '../../components/reports/controls'
import VehicleScopeSelect from '../../components/reports/VehicleScopeSelect'
import { useScopedSelectionLabel, useSettingsRowOf } from '../../hooks/useVehicleScope'
import { useReportTitle, fileNameOf } from '../../components/reports/useReportTitle'
import { CARD_SURFACE } from '../settings/formStyles'
import ToastStack from '../../components/tracking/Toasts'
import { useToasts } from '../../hooks/useToasts'
import { handleApiError } from '../settings/pageChrome'
import { useCompanies, useVehicles } from '../../data/settings'
import { IS_REAL } from '../../data/mode'
import { fetchFuelOverview } from '../../data/fuel'
import { vehicleLabel } from '../../utils/vehicleLabel'
import { formatPrintDate } from '../../utils/movementReport'
import { exportGeoZonePdf, exportGeoZoneExcel } from '../../utils/geoZoneExport'
import { fmtLitres } from '../../utils/fuelFormat'
import { economyByDay, abnormalOf, STATUS_LABEL, MIN_TRIP_KM_FOR_ABNORMAL } from '../../utils/fuelEconomy'
import { estTag } from '../../utils/fuelReportKit'
import { DEFAULT_TOLERANCE_PCT } from '../../utils/fuelLimits'
import { uffizioNotes } from '../../utils/uffizioReports'
import UffizioFootnote from '../../components/reports/UffizioFootnote'
import { ReportSkeleton } from '../../components/Skeleton'
import { useTripFuel } from '../../hooks/useTripFuel'

/**
 * Reports › Fuel › Fuel Economy and Fuel Abnormal Consumption (client / lead, 2026-11-30,
 * after Ai Revofleet's reports of the same names and its per-vehicle "Predefined Mileage").
 *
 * The trips are the Trip report's own (utils/tripFuelLoad.js: the same distance, odometer-based
 * for Uffizio), each with its litres (the device's counter when it has one, else start + fills
 * - drains - end, with each vehicle's own fill / drain threshold). utils/fuelEconomy.js turns
 * them into a row per day per vehicle with the total; the expected L/100 km and its tolerance
 * are the vehicle's own Limits (Settings › Master › Fuel). No idling / waste figures.
 *
 *   variant 'economy'   every day: distance, litres, L/100 km, km/L, expected, difference, status
 *   variant 'abnormal'  only the days and trips above expected x (1 + tolerance)
 *
 * Estimated litres (client, 2026-12-24): a vehicle marked "No fuel sensor" with an expected value gets
 * distance x expected / 100 for the trips with no fuel figure (utils/fuelEconomy.js). Such a day or
 * total says "Estimated" in the Status column (screen, PDF and Excel), its litres and L/100 km carry
 * "est.", it is never judged above / normal, and it is left out of the abnormal lists.
 *
 * Screen, PDF and Excel on the Movement paper with the account logo (the export helper and
 * PaperTable draw it).
 */

const UAE = 4 * 3600_000
const pad = n => String(n).padStart(2, '0')
const fmtTime = ms => { const d = new Date(ms + UAE); return `${pad(d.getUTCDate())}-${pad(d.getUTCMonth() + 1)}-${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` }
const fmtDay = s => { const [y, m, d] = String(s).split('-'); return d ? `${d}-${m}-${y}` : s }
const dayStartMs = s => Date.parse(`${s}T00:00:00Z`) - UAE
const uaeDay = ms => new Date(ms + UAE).toISOString().slice(0, 10)
const MAX_DAYS = 31
const MAX_VEHICLES = 30

const PRESETS = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'd7', label: 'Last 7 Days' },
  { key: 'thisMonth', label: 'This Month' },
  { key: 'custom', label: 'Custom' },
]
function presetDays(key, now = new Date()) {
  const t = now.getTime()
  const today = uaeDay(t)
  const back = n => uaeDay(t - n * 86400_000)
  switch (key) {
    case 'today': return { from: today, to: today }
    case 'yesterday': return { from: back(1), to: back(1) }
    case 'd7': return { from: back(6), to: today }
    case 'thisMonth': return { from: `${today.slice(0, 8)}01`, to: today }
    default: return null
  }
}

const ECONOMY_COLUMNS = [
  { key: 'day',      label: 'Date',          width: '11%', pdf: 11 },
  { key: 'trips',    label: 'Trips',         width: '6%',  pdf: 6, align: 'right' },
  { key: 'km',       label: 'Distance (km)', width: '10%', pdf: 10, align: 'right' },
  { key: 'litres',   label: 'Litres',        width: '10%', pdf: 10, align: 'right' },
  { key: 'lPer100',  label: 'L/100 km',      width: '9%',  pdf: 9, align: 'right' },
  { key: 'kmPerL',   label: 'km/L',          width: '8%',  pdf: 8, align: 'right' },
  { key: 'expected', label: 'Expected L/100 km', width: '12%', pdf: 12, align: 'right' },
  { key: 'diff',     label: 'Difference',    width: '10%', pdf: 10, align: 'right' },
  { key: 'status',   label: 'Status',        width: '24%', pdf: 24 },
]
const ABN_DAY_COLUMNS = [
  { key: 'vehicle',  label: 'Vehicle',       width: '18%', pdf: 18 },
  { key: 'day',      label: 'Date',          width: '11%', pdf: 11 },
  { key: 'km',       label: 'Distance (km)', width: '11%', pdf: 11, align: 'right' },
  { key: 'litres',   label: 'Litres',        width: '10%', pdf: 10, align: 'right' },
  { key: 'actual',   label: 'Actual L/100 km', width: '12%', pdf: 12, align: 'right' },
  { key: 'expected', label: 'Expected L/100 km', width: '13%', pdf: 13, align: 'right' },
  { key: 'limit',    label: 'Abnormal above', width: '12%', pdf: 12, align: 'right' },
  { key: 'excess',   label: 'Excess',        width: '13%', pdf: 13, align: 'right' },
]
const ABN_TRIP_COLUMNS = [
  { key: 'vehicle',  label: 'Vehicle',       width: '15%', pdf: 15 },
  { key: 'start',    label: 'Trip start',    width: '13%', pdf: 13 },
  { key: 'end',      label: 'Trip end',      width: '13%', pdf: 13 },
  { key: 'km',       label: 'Distance (km)', width: '10%', pdf: 10, align: 'right' },
  { key: 'litres',   label: 'Litres',        width: '9%',  pdf: 9, align: 'right' },
  { key: 'actual',   label: 'Actual L/100 km', width: '11%', pdf: 11, align: 'right' },
  { key: 'expected', label: 'Expected L/100 km', width: '11%', pdf: 11, align: 'right' },
  { key: 'limit',    label: 'Abnormal above', width: '9%',  pdf: 9, align: 'right' },
  { key: 'excess',   label: 'Excess',        width: '9%',  pdf: 9, align: 'right' },
]

const STATUS_COLOR = { normal: '#15803d', above: '#dc2626', missing: '#b45309', faulty: '#9f1239', estimated: '#2563eb' }
const num = (v, d = 1) => (v === null || v === undefined ? '-' : Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }))
const pct = v => (v === null || v === undefined ? '-' : `${v > 0 ? '+' : ''}${num(v)} %`)
const chip = s => (s ? (
  <span style={{ display: 'inline-block', padding: '1px 8px', borderRadius: 999, fontSize: 10.5, fontWeight: 700, color: STATUS_COLOR[s], background: `${STATUS_COLOR[s]}1a`, border: `1px solid ${STATUS_COLOR[s]}55`, whiteSpace: 'nowrap' }}>{STATUS_LABEL[s]}</span>
) : '-')
const plain = v => (typeof v === 'string' ? v.replace(/\s*·\s*/g, ' - ').replace(/[–—]/g, '-') : v)
const plainRow = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(v)]))
const expectedText = e => (e ? `${num(e.lPer100)}` : 'Not set')

export default function FuelEconomyReport({ variant = 'economy', ...props }) {
  const abnormal = variant === 'abnormal'
  const title = useReportTitle(abnormal ? 'Fuel Abnormal Consumption' : 'Fuel Economy')
  const { toasts, push, dismiss } = useToasts()
  const companies = useCompanies()
  const settingsVehicles = useVehicles()
  const now = useMemo(() => new Date(), [])
  const [preset, setPreset] = useState('d7')
  const [from, setFrom] = useState(() => presetDays('d7', now).from)
  const [to, setTo] = useState(() => presetDays('d7', now).to)
  const [bgId, setBgId] = useState('')
  const [selectedIds, setSelectedIds] = useState([]) // nothing until the user picks; null = every fuel vehicle of the BG
  const [report, setReport] = useState(null)
  const [loading, setLoading] = useState(false)

  const deviceOf = id => {
    const v = (settingsVehicles ?? []).find(x => String(x.id) === String(id))
    if (!v) return null
    if (v.dataSource === 'UFFIZIO') return `uffizio:${v.id}`
    return v.flespiDeviceId != null && v.flespiDeviceId !== '' ? Number(v.flespiDeviceId) : null
  }
  const vehicles = useMemo(() => (settingsVehicles ?? [])
    .filter(v => !bgId || String(v.companyId) === String(bgId))
    .map(v => ({ id: String(v.id), label: vehicleLabel(v) || String(v.id), company: companies.find(c => String(c.id) === String(v.companyId))?.name ?? '', uffizio: v.dataSource === 'UFFIZIO' }))
    .sort((a, b) => a.label.localeCompare(b.label)), [settingsVehicles, companies, bgId])
  const allSelected = selectedIds === null
  const plainSelectionLabel = allSelected ? 'All fuel vehicles' : selectedIds.length === 0 ? 'Select vehicles'
    : selectedIds.length === 1 ? (vehicles.find(v => v.id === selectedIds[0])?.label ?? '1 vehicle') : `${selectedIds.length} vehicles`
  const rowOf = useSettingsRowOf()
  const selectionLabel = useScopedSelectionLabel(plainSelectionLabel, vehicles, selectedIds ?? [], allSelected, rowOf)
  const toggleVehicle = id => setSelectedIds(prev => ((prev ?? []).includes(id) ? prev.filter(x => x !== id) : [...(prev ?? []), id]))
  const applyPreset = key => {
    setPreset(key)
    const r = presetDays(key)
    if (r) { setFrom(r.from); setTo(r.to) }
  }
  const spanDays = from && to ? (Date.parse(to) - Date.parse(from)) / 86400_000 + 1 : 0
  const rangeValid = !!from && !!to && from <= to && spanDays <= MAX_DAYS
  const canRun = IS_REAL && rangeValid && (allSelected || selectedIds.length > 0) && !loading

  const run = async () => {
    setLoading(true)
    try {
      // Each vehicle's calibration and Limits (expected L/100 km, tolerance).
      const overview = await fetchFuelOverview()
      const byId = new Map((overview ?? []).map(o => [String(o.vehicleId), o]))
      // "All fuel vehicles": the ones with a calibration, and the ones marked "No fuel sensor" (their litres are estimated).
      const pool = vehicles.filter(v => (allSelected ? (byId.get(v.id)?.calibration || byId.get(v.id)?.limits?.noFuelSensor) : selectedIds.includes(v.id)))
      const list = pool.slice(0, MAX_VEHICLES).map(v => {
        const o = byId.get(v.id)
        return { vehicleId: v.id, label: v.label, company: v.company, uffizio: v.uffizio, calibrated: !!o?.calibration, expected: o?.limits?.expected ?? null, noSensor: !!o?.limits?.expected?.noSensor, hasDevice: deviceOf(v.id) != null }
      })
      setReport({
        vehicles: list, cut: Math.max(0, pool.length - MAX_VEHICLES),
        fromMs: dayStartMs(from), toMs: Math.min(Date.now(), dayStartMs(to) + 86400_000 - 1),
        printDate: formatPrintDate(), range: { from, to }, bgName: bgId ? companies.find(c => String(c.id) === String(bgId))?.name ?? '' : '',
      })
    } catch (err) {
      handleApiError(err, { push })
    } finally {
      setLoading(false)
    }
  }

  // The trips with their fuel, one vehicle at a time (hooks/useTripFuel.js, each vehicle's own threshold).
  const tripFuel = useTripFuel(report, deviceOf)
  const list = report?.vehicles ?? []
  const stillLoading = tripFuel.loading

  const statusOf = v => {
    if (!v.hasDevice) return 'No tracker linked to this vehicle.'
    const t = tripFuel.byVehicle.get(v.vehicleId)
    if (!t) return stillLoading ? 'Loading the trips…' : 'No trips in this period.'
    if (t.error) return `The trips could not be loaded: ${t.error}`
    return null
  }

  // ── Fuel Economy ──
  const economy = list.map(v => {
    const trips = tripFuel.byVehicle.get(v.vehicleId)?.trips ?? []
    return { v, ...economyByDay(trips, v.expected), trips }
  })
  const economyGroups = economy.map(({ v, days, total }) => {
    const note = statusOf(v)
    const head = `${v.label}${v.company ? `   ·   ${v.company}` : ''}   ·   ${v.expected ? `expected ${num(v.expected.lPer100)} L/100 km, abnormal above ${num(v.expected.limitLPer100)} (+${num(v.expected.tolerancePct, 0)} %)` : 'no expected consumption set'}${v.noSensor ? '   ·   no fuel sensor: litres estimated from distance' : !v.calibrated ? '   ·   no fuel calibration' : ''}`
    const row = (key, d, strong = false) => ({
      key, strong,
      day: strong ? 'Total' : fmtDay(d.day), trips: String(d.trips), km: num(d.km), litres: d.litres === null ? '-' : estTag(num(d.litres), d.estimated),
      lPer100: d.lPer100 === null ? '-' : estTag(num(d.lPer100), d.estimated), kmPerL: d.kmPerL === null ? '-' : estTag(num(d.kmPerL, 2), d.estimated), expected: expectedText(v.expected), diff: pct(d.diffPct),
      status: chip(d.status), statusText: d.status ? STATUS_LABEL[d.status] : '-',
    })
    // A vehicle with nothing to show says why, across the row (a band, not a squeezed Date cell).
    const band = label => ({ key: `${v.vehicleId}-note`, kind: 'band', label, day: label, statusText: '' })
    const rows = note && !days.length
      ? [band(note)]
      : [...days.map(d => row(`${v.vehicleId}-${d.day}`, d)), ...(days.length ? [row(`${v.vehicleId}-total`, total, true)] : [])]
    if (!rows.length) rows.push(band(v.calibrated || v.noSensor ? 'No trips in this period.' : 'No fuel data for this vehicle.'))
    return { key: v.vehicleId, label: head, rows, total: false }
  })

  // ── Fuel Abnormal Consumption ──
  const abn = list.map(v => ({ v, ...abnormalOf(tripFuel.byVehicle.get(v.vehicleId)?.trips ?? [], v.expected) }))
  const abnDayRows = abn.flatMap(({ v, days }) => days.map(d => ({
    key: `${v.vehicleId}-${d.day}`, vehicle: v.label, day: fmtDay(d.day), km: num(d.km), litres: num(d.litres),
    actual: num(d.lPer100), expected: num(v.expected.lPer100), limit: num(v.expected.limitLPer100), excess: pct(d.excessPct),
  })))
  const abnTripRows = abn.flatMap(({ v, trips }) => trips.map(r => ({
    key: `${v.vehicleId}-${r.trip.startTs}`, vehicle: v.label, start: fmtTime(r.trip.startTs * 1000), end: fmtTime(r.trip.endTs * 1000),
    km: num(r.km), litres: num(r.litres), actual: num(r.lPer100), expected: num(v.expected.lPer100), limit: num(v.expected.limitLPer100), excess: pct(r.excessPct),
  })))
  const withoutExpected = list.filter(v => !v.expected)
  // Estimated fuel is never checked (an estimate equals the expected value), so these vehicles are named, not silently skipped.
  const estimatedOnly = list.filter(v => v.noSensor)
  const anyEstimated = economy.some(e => e.total.estimated)
  // Never a quiet "nothing abnormal" for a vehicle whose trips could not be read.
  const notLoaded = list.filter(v => v.expected && (!v.hasDevice || tripFuel.byVehicle.get(v.vehicleId)?.error))

  const totals = economy.reduce((s, e) => ({ km: s.km + (e.total.km ?? 0), litres: s.litres + (e.total.litres ?? 0) }), { km: 0, litres: 0 })
  const paperFilters = report ? [
    ['Vehicles', allSelected ? 'All fuel vehicles' : selectionLabel],
    ...(report.bgName ? [['Business Group', report.bgName]] : []),
    ['From', fmtDay(report.range.from)],
    ['To', fmtDay(report.range.to)],
  ] : []
  const summary = abnormal
    ? [
        { label: 'Vehicles', value: String(list.length) },
        { label: 'Abnormal days', value: String(abnDayRows.length) },
        { label: `Abnormal trips (${MIN_TRIP_KM_FOR_ABNORMAL} km or more)`, value: String(abnTripRows.length) },
        ...(withoutExpected.length ? [{ label: 'Without an expected value (not checked)', value: withoutExpected.map(v => v.label).join(', ') }] : []),
        ...(estimatedOnly.length ? [{ label: 'Estimated fuel, no fuel sensor (not checked)', value: estimatedOnly.map(v => v.label).join(', ') }] : []),
        ...(notLoaded.length ? [{ label: 'Trips could not be loaded (not checked)', value: notLoaded.map(v => v.label).join(', ') }] : []),
      ]
    : [
        { label: 'Vehicles', value: String(list.length) },
        { label: 'Distance', value: `${num(totals.km)} km` },
        { label: 'Litres', value: `${fmtLitres(totals.litres)}${anyEstimated ? ' (includes Estimated)' : ''}` },
      ]
  const uffizioPresent = list.some(v => v.uffizio)
  const notes = [
    ...uffizioNotes({ present: uffizioPresent }),
    'L/100 km is worked out over the trips that have a fuel figure; under 1 km a day shows "-". Litres: the vehicle\'s fuel counter where it has one, else fuel at start + fills - drains - fuel at end.',
    `Status: Above expected = more than the expected L/100 km plus its tolerance (default ${DEFAULT_TOLERANCE_PCT} %). Expected values are set per vehicle in Settings > Master > Fuel > Limits.`,
    ...(anyEstimated || estimatedOnly.length ? ['Estimated (est.): the vehicle has no fuel sensor, so its litres are the distance x its expected L/100 km. They are not measured and are never compared with the expected value or listed as abnormal.'] : []),
  ]

  const exportOpts = () => ({
    notes,
    title,
    subtitle: 'FleetmaxX',
    filters: paperFilters.map(([k, v]) => [k, plain(v)]),
    printDate: report.printDate,
    systemName: 'FleetmaxX',
    reportSummary: summary.map(s => ({ ...s, value: plain(s.value) })),
    tables: abnormal
      ? [
          { heading: 'Abnormal days', columns: ABN_DAY_COLUMNS.map(c => ({ key: c.key, label: c.label, width: c.pdf, align: c.align })), rows: abnDayRows.map(plainRow) },
          { heading: `Abnormal trips (${MIN_TRIP_KM_FOR_ABNORMAL} km or more)`, columns: ABN_TRIP_COLUMNS.map(c => ({ key: c.key, label: c.label, width: c.pdf, align: c.align })), rows: abnTripRows.map(plainRow) },
        ]
      : economyGroups.map(g => ({
          heading: plain(g.label),
          columns: ECONOMY_COLUMNS.map(c => ({ key: c.key, label: c.label, width: c.pdf, align: c.align })),
          rows: g.rows.map(({ kind, label, ...r }) => plainRow({ ...r, status: r.statusText ?? '' })), // eslint-disable-line no-unused-vars
        })),
  })
  const fail = err => push(err.message || String(err), { tone: 'error' })
  const file = fileNameOf(title)
  const nothing = abnormal ? !abnDayRows.length && !abnTripRows.length : !list.length

  return (
    <ReportFrame title={title} desc={abnormal ? 'The days and trips where a vehicle used more fuel per 100 km than its expected value plus the tolerance.' : 'Distance, litres, L/100 km and km/L per vehicle per day, against each vehicle’s expected consumption.'} {...props}>
      {!IS_REAL ? (
        <div style={{ ...CARD_SURFACE, padding: 24, fontSize: 13, color: 'var(--c-text2)' }}>Fuel readings are kept on the server, so this report needs the server and is not available in demo mode.</div>
      ) : (
        <>
          <div className="report-screen-only" style={{ ...CARD_SURFACE, padding: 16, marginBottom: 18 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
              {PRESETS.map(p => <Chip key={p.key} active={preset === p.key} onClick={() => applyPreset(p.key)}>{p.label}</Chip>)}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, alignItems: 'end' }}>
              {companies.length > 1 && (
                <div>
                  <label style={LABEL} htmlFor="fe-bg">BUSINESS GROUP</label>
                  <select id="fe-bg" style={FIELD} value={bgId} onChange={e => { setBgId(e.target.value); setSelectedIds(e.target.value ? null : []) }}>
                    <option value="">All</option>
                    {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
              )}
              <VehicleScopeSelect vehicles={vehicles} selectedIds={selectedIds} onChange={setSelectedIds} summary={selectionLabel}
                labelOf={v => v.label} noteOf={v => v.company || null} rowOf={rowOf} allLabel="All fuel vehicles" />
              <div>
                <label style={LABEL} htmlFor="fe-from">FROM DATE</label>
                <input id="fe-from" type="date" style={FIELD} value={from} max={to || undefined} onChange={e => { setFrom(e.target.value); setPreset('custom') }} />
              </div>
              <div>
                <label style={LABEL} htmlFor="fe-to">TO DATE</label>
                <input id="fe-to" type="date" style={FIELD} value={to} min={from || undefined} onChange={e => { setTo(e.target.value); setPreset('custom') }} />
              </div>
              <ToolbarButton onClick={run} icon={Play} primary disabled={!canRun}>{loading ? 'Generating report…' : 'Generate'}</ToolbarButton>
            </div>
            {!rangeValid && <p style={{ margin: '10px 0 0', fontSize: 12, color: '#dc2626' }}>{from > to ? 'The From date must be on or before the To date.' : `Choose up to ${MAX_DAYS} days.`}</p>}
            <p style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--c-text3)' }}>
              {abnormal
                ? 'Lists only what used more than the vehicle’s expected L/100 km plus its tolerance. Vehicles without an expected value are not checked: set it in Settings › Master › Fuel › Limits.'
                : 'Trips as in the Trip report. Expected consumption and tolerance come from each vehicle’s Limits (Settings › Master › Fuel).'}
            </p>
          </div>

          {loading && !report && <ReportSkeleton label="Generating report…" />}
          {report && (
            <>
              <div className="report-screen-only" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 12 }}>
                <span style={{ fontSize: 12.5, color: 'var(--c-text2)' }}>
                  {list.length} vehicle{list.length === 1 ? '' : 's'}{stillLoading ? ' · loading the trips…' : ''}
                  {report.cut > 0 && ` · ${report.cut} more not included (up to ${MAX_VEHICLES} at a time)`}
                </span>
                <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <ToolbarButton onClick={() => exportGeoZonePdf(exportOpts(), file).catch(fail)} icon={FileDown} primary disabled={nothing || stillLoading}>Download PDF</ToolbarButton>
                  <ToolbarButton onClick={() => exportGeoZoneExcel(exportOpts(), file).catch(fail)} icon={FileSpreadsheet} disabled={nothing || stillLoading}>Download Excel</ToolbarButton>
                  <ToolbarButton onClick={() => window.print()} icon={Printer} disabled={nothing}>Print</ToolbarButton>
                </div>
              </div>
              {!list.length ? (
                <div style={{ ...CARD_SURFACE, padding: 24, fontSize: 13, color: 'var(--c-text2)' }}>No fuel vehicle in this selection. A vehicle counts once it has a fuel calibration or is marked No fuel sensor (Settings › Master › Fuel).</div>
              ) : abnormal ? (
                <div style={{ display: 'grid', gap: 18 }}>
                  <PaperTable
                    title={title} company="FleetmaxX" filters={paperFilters} columns={ABN_DAY_COLUMNS} printDate={report.printDate} summary={summary}
                    groups={abnDayRows.length ? [{ key: 'days', label: 'Abnormal days', rows: abnDayRows, total: false }] : []}
                    emptyText={stillLoading ? 'Loading the trips…' : 'No day above the expected consumption in this period.'}
                  />
                  <PaperTable
                    title={`Abnormal trips (${MIN_TRIP_KM_FOR_ABNORMAL} km or more)`} company="FleetmaxX" filters={paperFilters} columns={ABN_TRIP_COLUMNS} printDate={report.printDate}
                    groups={abnTripRows.length ? [{ key: 'trips', label: 'Abnormal trips', rows: abnTripRows, total: false }] : []}
                    emptyText={stillLoading ? 'Loading the trips…' : 'No trip above the expected consumption in this period.'}
                  />
                  <UffizioFootnote notes={notes} style={{ margin: 0 }} />
                </div>
              ) : (
                <>
                  <PaperTable
                    title={title} company="FleetmaxX" filters={paperFilters} columns={ECONOMY_COLUMNS} printDate={report.printDate} summary={summary}
                    groups={economyGroups} emptyText="No trips in this period."
                  />
                  <UffizioFootnote notes={notes} style={{ margin: '8px 2px 0' }} />
                </>
              )}
            </>
          )}
        </>
      )}
      <ToastStack toasts={toasts} onDismiss={dismiss} />
    </ReportFrame>
  )
}
