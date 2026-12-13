import { useEffect, useMemo, useState } from 'react'
import { flushSync } from 'react-dom'
import { ChevronsDown, FileDown, FileSpreadsheet, ListChecks, Printer, Search } from 'lucide-react'
import ReportFrame from '../../components/reports/ReportFrame'
import PaperTable from '../../components/reports/PaperTable'
import ColumnPicker from '../../components/reports/ColumnPicker'
import OrgScopeField from '../../components/reports/OrgScopeField'
import { useHiddenColumns, useVisibleColumns } from '../../utils/reportColumns'
import { LABEL, FIELD, Chip, ToolbarButton } from '../../components/reports/controls'
import { useDrivers, useVehicles, companyNameFor, imeiKey } from '../../data/settings'
import { useDriverHistory } from '../../data/driverHistory'
import { useFlespiData } from '../../hooks/useFlespiData'
import { useOrgScope } from '../../hooks/useVehicleScope'
import { findScope } from '../../utils/reportScope'
import { STATUS, STATUS_KEYS } from '../../utils/vehicleStatus'
import { formatDateTime, formatPrintDate } from '../../utils/movementReport'
import { exportGeoZonePdf, exportGeoZoneExcel } from '../../utils/geoZoneExport'
import {
  ASSIGNMENT_FILTERS, DRIVER_STATUSES, buildVehicleDriverRows, driversWithoutVehicle, filterVehicleDriverRows,
  groupVehicleDriverRows, limitGroups, vehicleDriverExportTables, vehicleDriverTotals,
} from '../../utils/vehicleDriverList'

/**
 * Vehicle & Driver List (client, 2026-12-13): for all companies or one GGB, Group,
 * Business Group or Branch, every vehicle with the driver assigned to it today,
 * since when, and when the vehicle last reported; then the scope's drivers who
 * have no vehicle. Built from Settings (vehicles, drivers, the assignment history),
 * which the API already limits to what the user may see. The logic is in
 * utils/vehicleDriverList.js; screen, PDF and Excel read the same rows.
 */

const TITLE = 'Vehicle & Driver List'
// Rows drawn per screen page: about 400 at once took a second to lay out.
const PAGE = 100

const COLUMNS = [
  { key: 'vehicle',       label: 'Vehicle',                 width: '10%', pdf: 9 },
  { key: 'typeModel',     label: 'Type / Make-Model',       width: '8%',  pdf: 7 },
  { key: 'bg',            label: 'Business Group',          width: '8%',  pdf: 7 },
  { key: 'group',         label: 'Group',                   width: '7%',  pdf: 6 },
  { key: 'branch',        label: 'Branch',                  width: '7%',  pdf: 6 },
  { key: 'sharedFrom',    label: 'Shared From',             width: '7%',  pdf: 7 },
  { key: 'driverName',    label: 'Driver',                  width: '9%',  pdf: 9 },
  { key: 'tagCode',       label: 'Driver ID',               width: '6%',  pdf: 7 },
  { key: 'driverNo',      label: 'Driver No / Employee No', width: '7%',  pdf: 7 },
  { key: 'mobile',        label: 'Mobile',                  width: '6%',  pdf: 6 },
  { key: 'licenceExpiry', label: 'Licence Expiry',          width: '8%',  pdf: 8 },
  { key: 'driverStatus',  label: 'Driver Status',           width: '5%',  pdf: 6 },
  { key: 'assignedSince', label: 'Assigned Since',          width: '6%',  pdf: 7 },
  { key: 'lastReport',    label: 'Last Report',             width: '6%',  pdf: 7 },
]

const LICENCE_COLOR = { expired: '#dc2626', expiring: '#b45309' }
const DRIVER_STATUS_COLOR = { Suspended: '#dc2626', Inactive: '#6b7280' }
const KIND_NAME = { bg: 'Business Group', group: 'Group', branch: 'Branch', ggb: 'GGB' }

/** The red / amber licence and status cells, and the grey "Unassigned". */
function styleOf(r) {
  const s = {}
  if (LICENCE_COLOR[r.licenceKey]) s.licenceExpiry = { color: LICENCE_COLOR[r.licenceKey], fontWeight: 700 }
  if (DRIVER_STATUS_COLOR[r.driverStatus]) s.driverStatus = { color: DRIVER_STATUS_COLOR[r.driverStatus], fontWeight: 700 }
  if (r.assigned === false) s.driverName = { color: '#b45309', fontWeight: 700 }
  if (r.vehicle === 'No vehicle') s.vehicle = { color: '#6b7280', fontStyle: 'italic' }
  return s
}

export default function VehicleDriverListReport(props) {
  const [hiddenCols, setHiddenCols] = useHiddenColumns('vehicle-driver-list')
  const shownCols = useVisibleColumns(COLUMNS, hiddenCols)
  const vehicles = useVehicles()
  const drivers = useDrivers()
  const history = useDriverHistory()
  const { ctx, index } = useOrgScope()
  // The last report of each vehicle, by IMEI (the same snapshot as List of Vehicles).
  const { data } = useFlespiData({ withUffizio: true })

  const [scopeKey, setScopeKey] = useState('all')
  const [assignment, setAssignment] = useState('all')
  const [driverStatus, setDriverStatus] = useState('all')
  const [vehicleStatus, setVehicleStatus] = useState('all')
  const [query, setQuery] = useState('')
  const [printDate] = useState(() => formatPrintDate())

  const scope = findScope(index, scopeKey)
  const live = useMemo(() => new Map((data?.vehicles ?? []).map(v => [imeiKey(v.ident), v])), [data])

  const allRows = useMemo(() => buildVehicleDriverRows(vehicles, {
    drivers, ctx, scope, history,
    liveOf: reg => { const k = imeiKey(reg.imei); return k ? live.get(k) ?? null : null },
    formatTs: formatDateTime,
  }), [vehicles, drivers, ctx, scope, history, live])

  const rows = useMemo(
    () => filterVehicleDriverRows(allRows, { assignment, driverStatus, vehicleStatus, query }),
    [allRows, assignment, driverStatus, vehicleStatus, query],
  )
  const totals = vehicleDriverTotals(rows)

  // Drivers with no vehicle: not when only vehicles with a driver, or a vehicle status, are asked for.
  const spare = useMemo(
    () => (assignment === 'assigned' || vehicleStatus !== 'all'
      ? []
      : driversWithoutVehicle(drivers, { scope, ctx, driverStatus, query, companyName: companyNameFor })),
    [drivers, scope, ctx, driverStatus, query, assignment, vehicleStatus],
  )
  const spareHeading = `Drivers without a vehicle — ${spare.length} driver${spare.length === 1 ? '' : 's'}`

  const groups = useMemo(() => {
    const out = groupVehicleDriverRows(rows).map(g => ({ ...g, rows: g.rows.map(r => ({ ...r, cellStyle: styleOf(r) })) }))
    if (spare.length) out.push({ key: 'spare-drivers', label: spareHeading, rows: spare.map(r => ({ ...r, cellStyle: styleOf(r) })), total: false })
    return out
  }, [rows, spare, spareHeading])

  // A long list renders PAGE rows at a time on screen; printing shows them all, the
  // files always hold everything. Any filter change starts again at the first page.
  const viewKey = [scopeKey, assignment, driverStatus, vehicleStatus, query].join('|')
  const [paging, setPaging] = useState({ key: viewKey, n: PAGE })
  const limit = paging.key === viewKey ? paging.n : PAGE
  const page = useMemo(() => limitGroups(groups, limit), [groups, limit])
  const showMore = n => setPaging({ key: viewKey, n })
  useEffect(() => {
    const all = () => flushSync(() => setPaging({ key: viewKey, n: Infinity }))
    window.addEventListener('beforeprint', all)
    return () => window.removeEventListener('beforeprint', all)
  }, [viewKey])
  const print = () => { flushSync(() => setPaging({ key: viewKey, n: Infinity })); window.print() }

  const scopeText = scope ? (scope.kind === 'bg' ? scope.label : `${scope.label} (${KIND_NAME[scope.kind]})`)
    : index.bg.length === 1 ? index.bg[0].label : 'All companies'
  const filters = [
    ['Company', scopeText],
    ['Vehicles', ASSIGNMENT_FILTERS.find(f => f.key === assignment)?.label],
    ['Driver Status', driverStatus === 'all' ? 'All' : driverStatus],
    ['Vehicle Status', vehicleStatus === 'all' ? 'All' : STATUS[vehicleStatus]?.label ?? vehicleStatus],
    ['Search', query.trim() || '—'],
    ['Total Vehicles', String(totals.vehicles)],
  ]
  const summary = [
    { label: 'Vehicles', value: String(totals.vehicles) },
    { label: 'With a driver', value: String(totals.assigned) },
    { label: 'Without a driver', value: String(totals.unassigned) },
    ...(spare.length ? [{ label: 'Drivers without a vehicle', value: String(spare.length) }] : []),
  ]

  const exportOpts = () => ({
    title: TITLE,
    subtitle: scopeText,
    filtersText: filters.map(([k, v]) => `${k}: ${v}`).join('     '),
    printDate,
    systemName: 'FleetmaxX',
    reportSummary: summary,
    tables: vehicleDriverExportTables(
      groups.filter(g => g.key !== 'spare-drivers'),
      shownCols,
      spare.length ? { heading: spareHeading, rows: spare, columns: shownCols } : null,
    ),
  })
  const fileName = 'Vehicle_and_Driver_List'
  const nothing = !rows.length && !spare.length

  return (
    <ReportFrame
      title={TITLE}
      desc="Every vehicle with the driver assigned to it, for all companies or one GGB, Group, Business Group or Branch, and the drivers without a vehicle."
      {...props}
    >
      <div className="report-screen-only" style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 12, padding: 16, marginBottom: 18 }}>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <OrgScopeField index={index} value={scope ? scopeKey : 'all'} onChange={setScopeKey} />
          <label style={{ display: 'flex', flexDirection: 'column', minWidth: 150 }}>
            <span style={LABEL}>DRIVER STATUS</span>
            <select value={driverStatus} onChange={e => setDriverStatus(e.target.value)} style={FIELD}>
              <option value="all">All</option>
              {DRIVER_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', minWidth: 150 }}>
            <span style={LABEL}>VEHICLE STATUS</span>
            <select value={vehicleStatus} onChange={e => setVehicleStatus(e.target.value)} style={FIELD}>
              <option value="all">All</option>
              {STATUS_KEYS.map(k => <option key={k} value={k}>{STATUS[k].label}</option>)}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 220 }}>
            <span style={LABEL}>SEARCH</span>
            <div style={{ position: 'relative' }}>
              <Search size={14} aria-hidden style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--c-text3)' }} />
              <input
                type="search" value={query} onChange={e => setQuery(e.target.value)}
                placeholder="Plate, fleet no, driver, Driver ID or mobile"
                style={{ ...FIELD, paddingLeft: 30 }}
              />
            </div>
          </label>
        </div>
        <div role="group" aria-label="Vehicles" style={{ display: 'flex', gap: 7, flexWrap: 'wrap', marginTop: 14 }}>
          {ASSIGNMENT_FILTERS.map(f => (
            <Chip key={f.key} active={assignment === f.key} onClick={() => setAssignment(f.key)}>{f.label}</Chip>
          ))}
        </div>
      </div>

      <div className="report-screen-only" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ fontSize: 12.5, color: 'var(--c-text2)' }} aria-live="polite">
          {totals.vehicles} vehicle{totals.vehicles === 1 ? '' : 's'} · {totals.assigned} with a driver · {totals.unassigned} without
          {spare.length > 0 && ` · ${spare.length} driver${spare.length === 1 ? '' : 's'} without a vehicle`}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <ColumnPicker columns={COLUMNS} hidden={hiddenCols} onChange={setHiddenCols} />
          <ToolbarButton onClick={() => exportGeoZonePdf(exportOpts(), fileName)} icon={FileDown} primary disabled={nothing}>Download PDF</ToolbarButton>
          <ToolbarButton onClick={() => exportGeoZoneExcel(exportOpts(), fileName)} icon={FileSpreadsheet} disabled={nothing}>Download Excel</ToolbarButton>
          <ToolbarButton onClick={print} icon={Printer} disabled={nothing}>Print</ToolbarButton>
        </div>
      </div>

      <PaperTable
        title={TITLE}
        company={scopeText}
        filters={filters}
        columns={shownCols}
        groups={page.groups}
        summary={page.shown < page.total ? [] : summary}
        printDate={printDate}
        emptyText={vehicles.length ? 'No vehicle matches this selection.' : 'No vehicles yet. Add them under Settings > Vehicle.'}
      />
      {page.shown < page.total && (
        <div className="report-screen-only" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, flexWrap: 'wrap', marginTop: 12, fontSize: 12.5, color: 'var(--c-text2)' }}>
          <span aria-live="polite">Showing {page.shown} of {page.total} rows. The PDF, Excel and print hold them all.</span>
          <ToolbarButton onClick={() => showMore(limit + PAGE)} icon={ChevronsDown}>Show {Math.min(PAGE, page.total - page.shown)} more</ToolbarButton>
          <ToolbarButton onClick={() => showMore(Infinity)} icon={ListChecks}>Show all</ToolbarButton>
        </div>
      )}
    </ReportFrame>
  )
}
