import { useEffect, useMemo, useState } from 'react'
import { FileDown, FileSpreadsheet, Printer, Play, Fuel, Info, AlertTriangle } from 'lucide-react'
import ReportFrame from '../../components/reports/ReportFrame'
import PaperTable from '../../components/reports/PaperTable'
import ColumnPicker from '../../components/reports/ColumnPicker'
import { LABEL, FIELD, Chip, MultiSelect, CheckRow, ToolbarButton } from '../../components/reports/controls'
import { useReportTitle, fileNameOf } from '../../components/reports/useReportTitle'
import { useHiddenColumns, visibleColumns, columnChoices } from '../../utils/reportColumns'
import FuelLineChart from '../../components/fuel/FuelLineChart'
import { CARD_SURFACE } from '../settings/formStyles'
import ToastStack from '../../components/tracking/Toasts'
import { useToasts } from '../../hooks/useToasts'
import { handleApiError } from '../settings/pageChrome'
import { useCompanies, useVehicles } from '../../data/settings'
import { IS_REAL } from '../../data/mode'
import { fetchFuelReport } from '../../data/fuel'
import { vehicleLabel } from '../../utils/vehicleLabel'
import { formatPrintDate } from '../../utils/movementReport'
import { locationUrl } from '../../utils/mapLink'
import { reverseGeocodeMany, geocodeKey, shortenAddress } from '../../utils/geocode'
import { exportGeoZonePdf, exportGeoZoneExcel } from '../../utils/geoZoneExport'
import { renderFuelChartPng } from '../../utils/fuelChartImage'
import { fmtLitres, fmtRaw } from '../../utils/fuelFormat'
import { contextText } from '../../utils/fuelEvents'
import { thresholdText, AUTO_MIN_L, AUTO_TANK_PCT } from '../../utils/fuelLimits'
import { ReportSkeleton } from '../../components/Skeleton'
import { useTripFuel } from '../../hooks/useTripFuel'

/**
 * Reports › Fuel › Fuel Report (client, 2026-11-24: "We need a fuel graph
 * report"). Per vehicle: the fuel level over the period as a graph, the
 * figures (start, end, lowest, highest, litres used, fills and drains) and
 * every fill and drain with its time, place and the level before and after.
 *
 * The server builds it (GET /api/fuel/report, server/src/lib/fuel.js) with
 * the shared rules of utils/fuelEvents.js: readings outside the calibration
 * and short dropouts left out, noise filtered with a median of 3, then any
 * fall of at least the threshold is a drain and any rise a fill - moving, at
 * (the threshold: each vehicle's own, else Auto = 5 L or 2 % of the tank; the
 * "Threshold for all vehicles" field overrides them for one run, 2026-11-30)
 * -
 * idle, stopped, between trips or after a gap in the data (client,
 * 2026-11-25) - each with that context. "Used" is the consumption without
 * the drains and fills. An optional allowance (L/h) takes what the engine may
 * have used off a fall. A vehicle without a calibration shows its raw sensor
 * values and says so.
 *
 * Screen, PDF and Excel on the Movement paper; the graphs go into the PDF and
 * Excel as images.
 */

const UAE = 4 * 3600_000
const pad = n => String(n).padStart(2, '0')
/** UAE time "20-11-2026 14:05". */
function fmtTime(ms) {
  const d = new Date(ms + UAE)
  return `${pad(d.getUTCDate())}-${pad(d.getUTCMonth() + 1)}-${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}
const fmtDay = s => { const [y, m, d] = String(s).split('-'); return d ? `${d}-${m}-${y}` : s }
/** "YYYY-MM-DD" UAE day → the UTC instant it starts. */
const dayStartMs = s => Date.parse(`${s}T00:00:00Z`) - UAE

const PRESETS = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'd7', label: 'Last 7 Days' },
  { key: 'thisMonth', label: 'This Month' },
  { key: 'custom', label: 'Custom' },
]
/** The days are UAE days, whatever the browser's own time zone. */
const uaeDay = ms => new Date(ms + UAE).toISOString().slice(0, 10)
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

const SUMMARY_COLUMNS = [
  { key: 'vehicle', label: 'Vehicle',          width: '14%', pdf: 13 },
  { key: 'start',   label: 'Start',            width: '8%',  pdf: 8, align: 'right' },
  { key: 'end',     label: 'End',              width: '8%',  pdf: 8, align: 'right' },
  { key: 'min',     label: 'Lowest',           width: '8%',  pdf: 8, align: 'right' },
  { key: 'max',     label: 'Highest',          width: '8%',  pdf: 8, align: 'right' },
  { key: 'used',    label: 'Used',             width: '9%',  pdf: 9, align: 'right' },
  { key: 'fills',   label: 'Fills',            width: '10%', pdf: 10, align: 'right' },
  { key: 'drains',  label: 'Drains',           width: '10%', pdf: 10, align: 'right' },
  { key: 'note',    label: 'Note',             width: '13%', pdf: 14 },
  { key: 'threshold', label: 'Fill / drain at', width: '12%', pdf: 12 },
]
const EVENT_COLUMNS = [
  { key: 'time',     label: 'Time',          width: '13%', pdf: 12 },
  { key: 'vehicle',  label: 'Vehicle',       width: '11%', pdf: 10 },
  { key: 'kind',     label: 'Event',         width: '9%',  pdf: 9 },
  { key: 'litres',   label: 'Litres',        width: '8%',  pdf: 7, align: 'right' },
  { key: 'before',   label: 'Before',        width: '8%',  pdf: 7, align: 'right' },
  { key: 'after',    label: 'After',         width: '8%',  pdf: 7, align: 'right' },
  { key: 'duration', label: 'Time span',     width: '8%',  pdf: 8 },
  { key: 'context',  label: 'Context',       width: '13%', pdf: 14 },
  { key: 'location', label: 'Location',      width: '22%', pdf: 19, hrefKey: 'href' },
]

// Trips with their fuel (client, 2026-11-27): the Trip reports' own trips, the litres used in each.
const TRIP_COLUMNS = [
  { key: 'vehicle',   label: 'Vehicle',       width: '9%',  pdf: 9 },
  { key: 'tStart',    label: 'Trip start',    width: '9%',  pdf: 9 },
  { key: 'tEnd',      label: 'Trip end',      width: '9%',  pdf: 9 },
  { key: 'from',      label: 'From',          width: '11%', pdf: 11 },
  { key: 'to',        label: 'To',            width: '11%', pdf: 11 },
  { key: 'distance',  label: 'Distance',      width: '6%',  pdf: 6, align: 'right' },
  { key: 'fuelStart', label: 'Fuel start',    width: '6%',  pdf: 6, align: 'right' },
  { key: 'fuelEnd',   label: 'Fuel end',      width: '6%',  pdf: 6, align: 'right' },
  { key: 'consumed',  label: 'Consumed',      width: '7%',  pdf: 7, align: 'right' },
  { key: 'per100',    label: 'L/100 km',      width: '6%',  pdf: 6, align: 'right' },
  { key: 'fills',     label: 'Fills',         width: '6%',  pdf: 6, align: 'right' },
  { key: 'drains',    label: 'Drains',        width: '6%',  pdf: 6, align: 'right' },
  { key: 'basis',     label: 'Basis',         width: '8%',  pdf: 8 },
]
const BASIS_TEXT = { counter: 'Fuel counter', level: 'Level' }

const dur = ms => {
  const m = Math.round(ms / 60_000)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}
const plain = v => (typeof v === 'string' ? v.replace(/\s*·\s*/g, ' - ').replace(/[–—]/g, '-') : v)
const plainRow = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plain(v)]))

export default function FuelReport(props) {
  const title = useReportTitle('Fuel Report')
  const { toasts, push, dismiss } = useToasts()
  const companies = useCompanies()
  const settingsVehicles = useVehicles()
  const now = useMemo(() => new Date(), [])
  const [preset, setPreset] = useState('today')
  const [from, setFrom] = useState(() => presetDays('today', now).from)
  const [to, setTo] = useState(() => presetDays('today', now).to)
  // Empty = each vehicle's own threshold (else Auto); a number = for all vehicles, this run only.
  const [threshold, setThreshold] = useState('')
  const [allowance, setAllowance] = useState('0')
  const [selectedIds, setSelectedIds] = useState(null) // null = every fuel vehicle
  const [report, setReport] = useState(null)
  const [loading, setLoading] = useState(false)
  const [hiddenCols, setHiddenCols] = useHiddenColumns('fuel')
  // The live device of each vehicle, for its trips: a Flespi device id, or "uffizio:<id>".
  const deviceOf = id => {
    const v = (settingsVehicles ?? []).find(x => String(x.id) === String(id))
    if (!v) return null
    if (v.dataSource === 'UFFIZIO') return `uffizio:${v.id}`
    return v.flespiDeviceId != null && v.flespiDeviceId !== '' ? Number(v.flespiDeviceId) : null
  }

  const vehicles = useMemo(() => (settingsVehicles ?? [])
    .map(v => ({ id: String(v.id), label: vehicleLabel(v) || String(v.id), company: companies.find(c => String(c.id) === String(v.companyId))?.name ?? '', fuel: v.dataSource === 'UFFIZIO' }))
    .sort((a, b) => (b.fuel - a.fuel) || a.label.localeCompare(b.label)), [settingsVehicles, companies])
  const allSelected = selectedIds === null
  const selectionLabel = allSelected ? 'All fuel vehicles' : selectedIds.length === 0 ? 'Select vehicles'
    : selectedIds.length === 1 ? (vehicles.find(v => v.id === selectedIds[0])?.label ?? '1 vehicle') : `${selectedIds.length} vehicles`
  const toggleVehicle = id => setSelectedIds(prev => {
    const base = prev ?? []
    return base.includes(id) ? base.filter(x => x !== id) : [...base, id]
  })

  const applyPreset = key => {
    setPreset(key)
    const r = presetDays(key)
    if (r) { setFrom(r.from); setTo(r.to) }
  }
  const thresholdNum = threshold.trim() === '' ? null : Number(threshold)
  const thresholdOk = thresholdNum === null || (Number.isFinite(thresholdNum) && thresholdNum >= 1 && thresholdNum <= 1000)
  const allowanceNum = allowance.trim() === '' ? 0 : Number(allowance)
  const allowanceOk = Number.isFinite(allowanceNum) && allowanceNum >= 0 && allowanceNum <= 200
  const spanDays = from && to ? (Date.parse(to) - Date.parse(from)) / 86400_000 + 1 : 0
  const rangeValid = !!from && !!to && from <= to && spanDays <= 31
  const canRun = IS_REAL && rangeValid && thresholdOk && allowanceOk && (allSelected || selectedIds.length > 0) && !loading

  const run = async () => {
    setLoading(true)
    try {
      const d = await fetchFuelReport({
        from: new Date(dayStartMs(from)).toISOString(),
        to: new Date(dayStartMs(to) + 86400_000 - 1).toISOString(),
        vehicleIds: allSelected ? null : selectedIds,
        threshold: thresholdNum ?? undefined,
        allowance: allowanceNum,
      })
      setReport({ ...d, fromMs: dayStartMs(from), toMs: Math.min(Date.now(), dayStartMs(to) + 86400_000 - 1), printDate: formatPrintDate(), range: { from, to }, thresholdL: thresholdNum, allowanceLph: allowanceNum })
    } catch (err) {
      handleApiError(err, { push })
    } finally {
      setLoading(false)
    }
  }

  const list = report?.vehicles ?? []
  const tripFuel = useTripFuel(report, deviceOf)

  // The events' places, as addresses when the geocoder knows them (coordinates until then).
  const [addresses, setAddresses] = useState(() => new Map())
  useEffect(() => {
    const coords = (report?.vehicles ?? []).flatMap(v => [...v.events, ...(v.faults ?? [])]).filter(e => e.lat != null && e.lng != null).map(e => ({ lat: e.lat, lng: e.lng }))
    const tripCoords = [...tripFuel.byVehicle.values()].flatMap(t => t.trips).flatMap(t => [{ lat: t.startLat, lng: t.startLng }, { lat: t.endLat, lng: t.endLng }]).filter(c => c.lat != null && c.lng != null)
    if (!coords.length && !tripCoords.length) return
    const ctrl = new AbortController()
    reverseGeocodeMany([...coords, ...tripCoords], { limit: 120, signal: ctrl.signal })
      .then(r => setAddresses(r.addresses))
      .catch(() => {})
    return () => ctrl.abort()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report, tripFuel.loading])
  const placeOf = e => (e.lat != null && e.lng != null ? shortenAddress(addresses.get(geocodeKey(e.lat, e.lng)), 4) || `${e.lat.toFixed(5)}, ${e.lng.toFixed(5)}` : '—')
  const val = (v, unit) => (v === null || v === undefined ? '—' : unit === 'L' ? fmtLitres(v) : fmtRaw(v))
  const summaryRows = list.map(v => ({
    key: v.vehicleId,
    vehicle: v.label,
    start: val(v.summary.start, v.unit), end: val(v.summary.end, v.unit), min: val(v.summary.min, v.unit), max: val(v.summary.max, v.unit),
    used: v.calibrated ? val(v.summary.used, 'L') : '—',
    fills: v.calibrated ? `${v.summary.fills}${v.summary.fills ? ` (${fmtLitres(v.summary.filled)})` : ''}` : '—',
    drains: v.calibrated ? `${v.summary.drains}${v.summary.drains ? ` (${fmtLitres(v.summary.drained)})` : ''}` : '—',
    threshold: v.calibrated ? thresholdText(v.thresholds) : '—',
    note: !v.summary.readings && !v.faults?.length ? 'No readings' : !v.calibrated ? 'Not calibrated: raw values' : v.faults?.length ? `${v.faults.length} faulty reading event${v.faults.length === 1 ? '' : 's'}: ${v.outOfRange} reading${v.outOfRange === 1 ? '' : 's'} left out` : v.outOfRange ? `${v.outOfRange} reading${v.outOfRange === 1 ? '' : 's'} outside the calibration left out` : '',
  }))
  const eventRows = list.flatMap(v => [
    ...v.events.map((e, i) => ({
      key: `${v.vehicleId}-${i}`,
      time: fmtTime(e.startTs),
      vehicle: v.label,
      kind: e.kind === 'fill' ? 'Fill' : 'Drain',
      litres: `${e.kind === 'fill' ? '+' : '−'}${fmtLitres(e.litres)}`,
      before: fmtLitres(e.before), after: fmtLitres(e.after),
      duration: dur(e.endTs - e.startTs),
      context: contextText(e),
      location: placeOf(e),
      href: e.lat != null && e.lng != null ? locationUrl({ lat: e.lat, lng: e.lng, vehicle: v.label, time: Math.floor(e.startTs / 1000) }) : null,
      ts: e.startTs,
    })),
    // Faulty readings (client, 2026-11-27): shown, never turned into litres.
    ...(v.faults ?? []).map((f, i) => ({
      key: `${v.vehicleId}-f${i}`,
      time: fmtTime(f.startTs),
      vehicle: v.label,
      kind: 'Faulty reading',
      litres: '—', before: '—', after: '—',
      duration: f.ongoing ? `${dur(f.endTs - f.startTs)} (going on)` : dur(f.endTs - f.startTs),
      context: `Raw ${f.value}, ${f.readings} readings`,
      location: placeOf(f),
      href: f.lat != null && f.lng != null ? locationUrl({ lat: f.lat, lng: f.lng, vehicle: v.label, time: Math.floor(f.startTs / 1000) }) : null,
      ts: f.startTs,
    })),
  ]).sort((a, b) => a.ts - b.ts)
  const tripPlace = (lat, lng) => (lat != null && lng != null ? shortenAddress(addresses.get(geocodeKey(lat, lng)), 4) || `${lat.toFixed(5)}, ${lng.toFixed(5)}` : '—')
  const tripRows = list.flatMap(v => (tripFuel.byVehicle.get(v.vehicleId)?.trips ?? []).filter(t => t.fuel).map(t => {
    const f = t.fuel
    const L = x => (x == null ? '—' : fmtLitres(x))
    return {
      key: `${v.vehicleId}-t${t.startTs}`,
      vehicle: v.label,
      tStart: fmtTime(t.startTs * 1000), tEnd: fmtTime(t.endTs * 1000),
      from: tripPlace(t.startLat, t.startLng), to: tripPlace(t.endLat, t.endLng),
      distance: `${t.distanceKm.toFixed(1)} km`,
      fuelStart: L(f.startL), fuelEnd: L(f.endL),
      consumed: `${fmtLitres(f.consumedL)}${f.faulty ? ' *' : ''}`,
      per100: f.lPer100 == null ? '—' : f.lPer100.toFixed(1),
      fills: f.fills ? `${f.fills} (${fmtLitres(f.refillL)})` : '0',
      drains: f.drains ? `${f.drains} (${fmtLitres(f.drainL)})` : '0',
      basis: `${BASIS_TEXT[f.source]}${f.faulty ? ', faulty reading' : ''}`,
      ts: t.startTs,
    }
  })).sort((a, b) => a.ts - b.ts)
  const tripsLoading = tripFuel.loading
  const tripErrors = [...tripFuel.byVehicle.values()].filter(t => t.error).length
  const faultCount = list.reduce((n, v) => n + (v.faults?.length ?? 0), 0)

  // On screen the place links to our map page, as in the PDF.
  const screenEventRows = eventRows.map(r => (r.href ? { ...r, location: <a href={r.href} target="_blank" rel="noreferrer" style={{ color: '#0a7e9c' }}>{r.location}</a> } : r))
  const sumCols = visibleColumns(SUMMARY_COLUMNS, hiddenCols)
  const evCols = visibleColumns(EVENT_COLUMNS, hiddenCols)
  const tripCols = visibleColumns(TRIP_COLUMNS, hiddenCols)
  const totals = list.reduce((s, v) => ({ fills: s.fills + (v.summary.fills ?? 0), drains: s.drains + (v.summary.drains ?? 0), filled: s.filled + (v.summary.filled ?? 0), drained: s.drained + (v.summary.drained ?? 0) }), { fills: 0, drains: 0, filled: 0, drained: 0 })
  // Drains by where they happened (moving, idle, stopped, between trips, after a gap).
  const drainContexts = DRAIN_CONTEXTS
    .map(([key, label]) => [label, list.reduce((n, v) => n + (v.summary.drainsByContext?.[key] ?? 0), 0)])
    .filter(([, n]) => n > 0)
  const paperFilters = report ? [
    ['Vehicles', allSelected ? 'All fuel vehicles' : selectionLabel],
    ['From', fmtDay(report.range.from)],
    ['To', fmtDay(report.range.to)],
    ['Fill / drain threshold', report.thresholdL ? `${report.thresholdL} L (for all vehicles)` : `Each vehicle's own (Auto = ${AUTO_MIN_L} L or ${AUTO_TANK_PCT} % of the tank)`],
    ...(report.allowanceLph ? [['Consumption allowance', `${report.allowanceLph} L/h`]] : []),
  ] : []
  const summary = [
    { label: 'Vehicles', value: String(list.length) },
    { label: 'Fills', value: `${totals.fills} (${fmtLitres(totals.filled)})` },
    { label: 'Drains', value: `${totals.drains} (${fmtLitres(totals.drained)})` },
    ...(faultCount ? [{ label: 'Faulty readings', value: `${faultCount} event${faultCount === 1 ? '' : 's'} (never shown as litres)` }] : []),
    ...(drainContexts.length ? [{ label: 'Drains by context', value: drainContexts.map(([l, n]) => `${l} ${n}`).join(', ') }] : []),
  ]

  const exportOpts = () => ({
    title,
    subtitle: 'FleetmaxX',
    filters: paperFilters,
    printDate: report.printDate,
    systemName: 'FleetmaxX',
    reportSummary: summary,
    hiddenColumns: hiddenCols,
    figures: list.map(v => ({
      heading: plain(`${v.label}${v.company ? ` - ${v.company}` : ''} - fuel level${v.calibrated ? ' (litres)' : ' (raw sensor value, not calibrated)'}`),
      image: renderFuelChartPng({ series: v.series, events: v.events, unit: v.unit }),
      format: 'jpeg',
      aspect: 420 / 1600,
    })).filter(f => f.image),
    tables: [
      { heading: 'Summary', columns: SUMMARY_COLUMNS.map(c => ({ key: c.key, label: c.label, width: c.pdf, align: c.align })), rows: summaryRows.map(plainRow) },
      ...(tripRows.length ? [{ heading: 'Trips: fuel used in each trip', columns: TRIP_COLUMNS.map(c => ({ key: c.key, label: c.label, width: c.pdf, align: c.align })), rows: tripRows.map(plainRow) }] : []),
      ...(eventRows.length ? [{ heading: 'Fills, drains and faulty readings', columns: EVENT_COLUMNS.map(c => ({ key: c.key, label: c.label, width: c.pdf, align: c.align, hrefKey: c.hrefKey })), rows: eventRows.map(r => plainRow({ ...r, litres: r.litres.replace('−', '-') })) }] : []),
    ],
  })
  const fail = err => push(err.message || String(err), { tone: 'error' })
  const file = fileNameOf(title)

  return (
    <ReportFrame title={title} desc="The fuel level of each vehicle over a period, its fills and drains, and the litres used." {...props}>
      {!IS_REAL ? (
        <div style={{ ...CARD_SURFACE, padding: 24, fontSize: 13, color: 'var(--c-text2)' }}>Fuel readings are kept on the server, so this report needs the server and is not available in demo mode.</div>
      ) : (
        <>
          <div className="report-screen-only" style={{ ...CARD_SURFACE, padding: 16, marginBottom: 18 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
              {PRESETS.map(p => <Chip key={p.key} active={preset === p.key} onClick={() => applyPreset(p.key)}>{p.label}</Chip>)}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, alignItems: 'end' }}>
              <MultiSelect label="VEHICLES" summary={selectionLabel} disabled={vehicles.length === 0}>
                <CheckRow checked={allSelected} onChange={() => setSelectedIds(allSelected ? [] : null)}><strong>All fuel vehicles</strong></CheckRow>
                <div style={{ height: 1, background: 'var(--c-border)', margin: '4px 2px' }} />
                {vehicles.map(v => (
                  <CheckRow key={v.id} checked={!allSelected && selectedIds.includes(v.id)} onChange={() => toggleVehicle(v.id)} note={v.fuel ? 'Uffizio' : v.company || null}>{v.label}</CheckRow>
                ))}
              </MultiSelect>
              <div>
                <label style={LABEL} htmlFor="fuel-from">FROM DATE</label>
                <input id="fuel-from" type="date" style={FIELD} value={from} max={to || undefined} onChange={e => { setFrom(e.target.value); setPreset('custom') }} />
              </div>
              <div>
                <label style={LABEL} htmlFor="fuel-to">TO DATE</label>
                <input id="fuel-to" type="date" style={FIELD} value={to} min={from || undefined} onChange={e => { setTo(e.target.value); setPreset('custom') }} />
              </div>
              <div>
                <label style={LABEL} htmlFor="fuel-th" title="Empty: each vehicle uses its own fill / drain threshold (Settings › Master › Fuel › Limits), else Auto = 5 L or 2 % of the tank. A number here is used for every vehicle in this run.">THRESHOLD FOR ALL VEHICLES (L)</label>
                <input id="fuel-th" type="number" min="1" max="1000" step="1" style={FIELD} value={threshold} placeholder="Empty = each vehicle’s own" onChange={e => setThreshold(e.target.value)} />
              </div>
              <div>
                <label style={LABEL} htmlFor="fuel-allow" title="Optional: litres per hour the engine may use, taken off a fall. 0 = any fall of the threshold is a drain.">ALLOWANCE (L/H, OPTIONAL)</label>
                <input id="fuel-allow" type="number" min="0" max="200" step="1" style={FIELD} value={allowance} onChange={e => setAllowance(e.target.value)} />
              </div>
              <ToolbarButton onClick={run} icon={Play} primary disabled={!canRun}>{loading ? 'Generating report…' : 'Generate'}</ToolbarButton>
            </div>
            {!rangeValid && <p style={{ margin: '10px 0 0', fontSize: 12, color: '#dc2626' }}>{from > to ? 'The From date must be on or before the To date.' : 'Choose up to 31 days.'}</p>}
            {!thresholdOk && <p style={{ margin: '10px 0 0', fontSize: 12, color: '#dc2626' }}>The threshold is a number of litres from 1 to 1000, or empty for each vehicle’s own.</p>}
            {!allowanceOk && <p style={{ margin: '10px 0 0', fontSize: 12, color: '#dc2626' }}>The allowance is 0 to 200 litres per hour.</p>}
            <p style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--c-text3)' }}>
              Any fall or rise of the threshold between two readings counts: while moving, at idle, stopped, between trips or after a gap in the data.
              {' '}Threshold empty = each vehicle’s own (Settings › Master › Fuel › Limits), else Auto = {AUTO_MIN_L} L or {AUTO_TANK_PCT} % of the tank.
            </p>
          </div>

          {loading && !report && <ReportSkeleton label="Generating report…" />}
          {report && (
            <>
              <div className="report-screen-only" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 12 }}>
                <span style={{ fontSize: 12.5, color: 'var(--c-text2)' }}>
                  {list.length} vehicle{list.length === 1 ? '' : 's'} · {totals.fills} fill{totals.fills === 1 ? '' : 's'} · {totals.drains} drain{totals.drains === 1 ? '' : 's'}
                  {drainContexts.length > 0 && ` (${drainContexts.map(([l, n]) => `${l.toLowerCase()} ${n}`).join(', ')})`}
                </span>
                <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <ColumnPicker columns={columnChoices(SUMMARY_COLUMNS, EVENT_COLUMNS, TRIP_COLUMNS)} hidden={hiddenCols} onChange={setHiddenCols} />
                  <ToolbarButton onClick={() => exportGeoZonePdf(exportOpts(), file).catch(fail)} icon={FileDown} primary disabled={!list.length}>Download PDF</ToolbarButton>
                  <ToolbarButton onClick={() => exportGeoZoneExcel(exportOpts(), file).catch(fail)} icon={FileSpreadsheet} disabled={!list.length}>Download Excel</ToolbarButton>
                  <ToolbarButton onClick={() => window.print()} icon={Printer} disabled={!list.length}>Print</ToolbarButton>
                </div>
              </div>

              {list.length === 0 ? (
                <div style={{ ...CARD_SURFACE, padding: 24, fontSize: 13, color: 'var(--c-text2)' }}>
                  No fuel readings for these vehicles in this period. Fuel comes from the Uffizio feed (Settings › Master › Fuel).
                </div>
              ) : (
                <>
                  <div className="report-screen-only" style={{ display: 'grid', gap: 14, marginBottom: 18 }}>
                    {list.map(v => (
                      <section key={v.vehicleId} style={{ ...CARD_SURFACE, padding: '14px 16px' }} aria-label={`Fuel level of ${v.label}`}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                          <Fuel size={15} aria-hidden="true" style={{ color: 'var(--ft-accent)' }} />
                          <span style={{ fontSize: 14, fontWeight: 800, color: 'var(--c-text1)' }}>{v.label}</span>
                          {v.company && <span style={{ fontSize: 12, color: 'var(--c-text3)' }}>{v.company}</span>}
                          <span style={{ fontSize: 12, color: 'var(--c-text3)' }}>· {v.calibrated ? 'litres' : 'raw sensor value'}{v.port ? ` · ${v.port}` : ''}{v.calibrated && v.thresholds ? ` · fill / drain at ${thresholdText(v.thresholds)}` : ''}</span>
                          <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--c-text2)', fontVariantNumeric: 'tabular-nums' }}>
                            {!v.summary.readings ? 'No fuel readings in this period' : v.calibrated ? `${fmtLitres(v.summary.start)} → ${fmtLitres(v.summary.end)} · used ${fmtLitres(v.summary.used)}` : `${fmtRaw(v.summary.start)} → ${fmtRaw(v.summary.end)}`}
                          </span>
                        </div>
                        {(v.faults ?? []).length > 0 && (
                          <div role="alert" style={{ display: 'flex', gap: 6, alignItems: 'flex-start', fontSize: 12, color: 'var(--c-text1)', padding: '7px 10px', borderRadius: 9, border: '1px solid color-mix(in srgb, #dc2626 40%, transparent)', background: 'color-mix(in srgb, #dc2626 9%, transparent)', marginBottom: 8 }}>
                            <AlertTriangle size={14} aria-hidden="true" style={{ color: '#dc2626', flexShrink: 0, marginTop: 1 }} />
                            <span>
                              {v.faults.map(f => <span key={f.startTs} style={{ display: 'block' }}><b>{f.text}</b> · {fmtTime(f.startTs)} to {f.ongoing ? 'now (going on)' : fmtTime(f.endTs)}</span>)}
                              These readings are not shown as litres and are left out of the graph, fills, drains and consumption.
                            </span>
                          </div>
                        )}
                        {!v.calibrated && v.summary.readings > 0 && (
                          <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start', fontSize: 12, color: 'var(--c-text2)', padding: '7px 10px', borderRadius: 9, background: 'color-mix(in srgb, #d97706 10%, transparent)', marginBottom: 8 }}>
                            <Info size={14} aria-hidden="true" style={{ color: '#d97706', flexShrink: 0, marginTop: 1 }} />
                            Not calibrated: the graph shows the sensor’s raw value, and no fills or drains are worked out. Apply a calibration in Settings › Master › Fuel.
                          </div>
                        )}
                        <FuelLineChart
                          height={200}
                          ariaLabel={`Fuel level of ${v.label} over the period`}
                          points={v.series.map(p => ({ x: p.ts, y: p.v }))}
                          markers={v.events.map(e => ({ x: e.endTs, y: e.after, kind: e.kind, label: `${e.kind === 'fill' ? '+' : '−'}${Math.round(e.litres)} L` }))}
                          xTicks={timeTicks}
                          xFormat={x => axisTime(x, spanOf(v.series))}
                          yFormat={y => (v.unit === 'L' ? `${y} L` : fmtRaw(y))}
                          tipX={x => fmtTime(x)}
                          tipY={y => (v.unit === 'L' ? fmtLitres(y) : `raw ${fmtRaw(y)}`)}
                          yMin={v.unit === 'L' ? 0 : undefined}
                        />
                      </section>
                    ))}
                  </div>
                  <PaperTable
                    title={title}
                    company="FleetmaxX"
                    filters={paperFilters}
                    columns={sumCols}
                    groups={[{ key: 'summary', label: 'Summary', rows: summaryRows, total: false }]}
                    printDate={report.printDate}
                    summary={summary}
                  />
                  <div style={{ marginTop: 18 }}>
                    <PaperTable
                      title="Fills, drains and faulty readings"
                      company="FleetmaxX"
                      filters={paperFilters}
                      columns={evCols}
                      groups={eventRows.length ? [{ key: 'events', label: 'Fills, drains and faulty readings', rows: screenEventRows, total: false }] : []}
                      printDate={report.printDate}
                      emptyText={report.thresholdL ? `No fill or drain of ${report.thresholdL} L or more, and no faulty reading, in this period.` : 'No fill or drain of each vehicle’s threshold or more, and no faulty reading, in this period.'}
                    />
                  </div>
                  <div style={{ marginTop: 18 }}>
                    <PaperTable
                      title="Trips: fuel used in each trip"
                      company="FleetmaxX"
                      filters={paperFilters}
                      columns={tripCols}
                      groups={tripRows.length ? [{ key: 'trips', label: 'Trips', rows: tripRows, total: false }] : []}
                      printDate={report.printDate}
                      emptyText={tripsLoading ? 'Loading the trips…' : 'No trip with fuel data in this period.'}
                    />
                    <p className="report-screen-only" style={{ margin: '8px 2px 0', fontSize: 11.5, color: 'var(--c-text3)', lineHeight: 1.5 }}>
                      Trips are the Trip report’s own (ignition on to off). Consumed = fuel at start + fills − drains − fuel at end, or the vehicle’s own fuel counter where it has one (Basis).
                      * The sensor sent faulty readings during the trip, so the figure may be incomplete. L/100 km needs a trip of at least 1 km.
                      {tripErrors > 0 && ` The trips of ${tripErrors} vehicle${tripErrors === 1 ? '' : 's'} could not be loaded.`}
                    </p>
                  </div>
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

const DRAIN_CONTEXTS = [['moving', 'While moving'], ['idle', 'At idle'], ['stopped', 'Stopped'], ['between_trips', 'Between trips'], ['gap', 'After a data gap'], ['unknown', 'Ignition not known']]

const spanOf = series => (series.length ? series[series.length - 1].ts - series[0].ts : 0)

/** Ticks on round UAE hours or midnights, about one per 120 px. */
function timeTicks(from, to, width = 760) {
  const span = to - from
  const want = Math.max(2, Math.floor(width / 120))
  const steps = [3600_000, 2 * 3600_000, 3 * 3600_000, 6 * 3600_000, 12 * 3600_000, 86400_000, 2 * 86400_000, 5 * 86400_000, 7 * 86400_000]
  const step = steps.find(st => span / st <= want) ?? steps[steps.length - 1]
  const first = Math.ceil((from + UAE) / step) * step - UAE
  const out = []
  for (let t = first; t <= to; t += step) out.push(t)
  return out
}
function axisTime(ms, span) {
  const d = new Date(ms + UAE)
  return span > 36 * 3600_000 ? `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}${d.getUTCHours() ? ` ${pad(d.getUTCHours())}h` : ''}` : `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}
