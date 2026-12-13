import { useMemo, useState } from 'react'
import { FileDown, FileSpreadsheet, Printer, Search } from 'lucide-react'
import ReportFrame from '../../components/reports/ReportFrame'
import PaperTable from '../../components/reports/PaperTable'
import ColumnPicker from '../../components/reports/ColumnPicker'
import { useHiddenColumns, useVisibleColumns } from '../../utils/reportColumns'
import { LABEL, FIELD, ToolbarButton, DriverMultiSelect } from '../../components/reports/controls'
import { useDrivers, useVehicles, companyNameFor, vehicleLabel } from '../../data/settings'
import OrgScopeField from '../../components/reports/OrgScopeField'
import { useOrgScope } from '../../hooks/useVehicleScope'
import { driverInScope, findScope } from '../../utils/reportScope'
import { formatPrintDate } from '../../utils/movementReport'
import { exportGeoZonePdf, exportGeoZoneExcel } from '../../utils/geoZoneExport'
import {
  DRIVER_EXPIRY_STATUS_FILTERS, DEFAULT_WITHIN_DAYS, buildDriverExpiryRows, driverExpirySummary, groupDriverExpiryRows,
} from '../../utils/driverExpiry'

/**
 * Driver ID Expiry Report (client, 2026-12-01): the drivers whose ID, licence
 * or other documents have expired or are about to. Built from the drivers saved
 * per Business Group (Settings > Driver), listed soonest expiry first. The
 * layout and exports follow the Expiry Gate Pass report. The COMPANY field
 * picks all, or one Company, Group, Branch or GGB (utils/reportScope.js).
 */

const COLUMNS = [
  { key: 'sno',              label: 'S. NO',              width: '5%',  pdf: 4 },
  { key: 'driverName',       label: 'Driver',             width: '16%', pdf: 13 },
  { key: 'employeeId',       label: 'Employee / ID No',   width: '10%', pdf: 8 },
  { key: 'licenseNo',        label: 'Licence No',         width: '10%', pdf: 8 },
  { key: 'licenceExpiry',    label: 'Licence Expiry',     width: '9%',  pdf: 8 },
  { key: 'emiratesIdExpiry', label: 'Emirates ID Expiry', width: '10%', pdf: 8 },
  { key: 'visaExpiry',       label: 'Visa Expiry',        width: '9%',  pdf: 8 },
  { key: 'medicalExpiry',    label: 'Medical Expiry',     width: '9%',  pdf: 8 },
  { key: 'status',           label: 'Status',             width: '14%', pdf: 11 },
  { key: 'daysLeft',         label: 'Days Left',          width: '6%',  pdf: 5, align: 'right' },
]

const STATE_COLOR = { expired: '#dc2626', expiring: '#d97706', valid: '#16a34a', none: '#6b7280' }
// Which document column each doc state belongs to.
const DOC_COLUMN = { licence: 'licenceExpiry', emiratesId: 'emiratesIdExpiry', visa: 'visaExpiry', medical: 'medicalExpiry' }

export default function DriverExpiryReport(props) {
  const [hiddenCols, setHiddenCols] = useHiddenColumns('driver-expiry')
  const shownCols = useVisibleColumns(COLUMNS, hiddenCols)
  const drivers = useDrivers()
  const vehicles = useVehicles()
  const { ctx, index } = useOrgScope()

  const [scopeKey, setScopeKey] = useState('all')
  const [status, setStatus] = useState('attention')
  const [within, setWithin] = useState(String(DEFAULT_WITHIN_DAYS))
  const [vehicleId, setVehicleId] = useState('')
  const [driverSel, setDriverSel] = useState(null) // null = every driver
  const [driverStatus, setDriverStatus] = useState('Active')
  const [query, setQuery] = useState('')
  const [printDate] = useState(() => formatPrintDate())

  const withinNum = Math.min(365, Math.max(0, Math.round(Number(within))) || 0)
  const vehicleById = useMemo(() => new Map(vehicles.map(v => [v.id, v])), [vehicles])
  const scope = findScope(index, scopeKey)
  // The drivers of the chosen Company, Group, Branch or GGB (by BG, or by their vehicle).
  const scopedDrivers = useMemo(() => drivers.filter(d => driverInScope(d, scope, ctx)), [drivers, scope, ctx])
  const driverCount = s => {
    const n = drivers.filter(d => !d.deletedAt && driverInScope(d, s, ctx)).length
    return `${n} driver${n === 1 ? '' : 's'}`
  }
  const driverOptions = useMemo(
    () => scopedDrivers.filter(d => !d.deletedAt).map(d => ({ key: d.id, label: d.name || '—' }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    [scopedDrivers]
  )

  const rows = useMemo(
    () => buildDriverExpiryRows(scopedDrivers, {
      status, within: withinNum, driverStatus, vehicleId, query,
      driverIds: driverSel ? [...driverSel] : null,
      vehicleName: id => vehicleLabel(vehicleById.get(id)),
    }),
    [scopedDrivers, status, withinNum, driverStatus, vehicleId, query, driverSel, vehicleById]
  )

  const groups = useMemo(() => groupDriverExpiryRows(rows, companyNameFor).map(g => ({
    ...g,
    rows: g.rows.map(r => {
      const cellStyle = { status: { color: STATE_COLOR[r.state], fontWeight: 700 } }
      for (const [doc, col] of Object.entries(DOC_COLUMN)) {
        const st = r.docState[doc]
        if (st === 'expired' || st === 'expiring') cellStyle[col] = { color: STATE_COLOR[st], fontWeight: 700 }
      }
      if (r.state === 'expired') cellStyle.daysLeft = { color: STATE_COLOR.expired, fontWeight: 700 }
      return { ...r, cellStyle }
    }),
  })), [rows])

  const company = scope ? scope.label : index.bg.length === 1 ? index.bg[0].label : 'All companies'
  const statusLabel = DRIVER_EXPIRY_STATUS_FILTERS.find(f => f.key === status)?.label
  const filters = [
    ['Company', company],
    ['Status', statusLabel],
    ['Expiring within', `${withinNum} days`],
    ['Vehicle', vehicleId ? vehicleLabel(vehicleById.get(vehicleId)) : 'All'],
    ['Total Drivers', String(rows.length)],
  ]
  const summary = useMemo(() => driverExpirySummary(rows), [rows])

  const exportOpts = () => ({
    title: 'Driver ID Expiry Report',
    subtitle: company,
    filtersText: filters.map(([k, v]) => `${k}: ${v}`).join('     '),
    printDate,
    systemName: 'FleetmaxX',
    reportSummary: summary,
    tables: groups.map(g => ({
      heading: `${g.label} — ${g.total}`,
      columns: shownCols.map(c => ({ key: c.key, label: c.label, width: c.pdf, align: c.align })),
      rows: g.rows,
    })),
  })

  return (
    <ReportFrame
      title="Driver ID Expiry Report"
      desc="Drivers whose ID, licence or other documents have expired or are about to, soonest first, from the drivers saved against each Business Group."
      {...props}
    >
      <div className="report-screen-only" style={{ background: 'var(--c-card)', border: '1px solid var(--c-border)', borderRadius: 12, padding: 16, marginBottom: 18 }}>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <OrgScopeField index={index} value={scope ? scopeKey : 'all'} onChange={k => { setScopeKey(k); setDriverSel(null) }} countOf={driverCount} />
          <label style={{ display: 'flex', flexDirection: 'column', minWidth: 190 }}>
            <span style={LABEL}>STATUS</span>
            <select value={status} onChange={e => setStatus(e.target.value)} style={FIELD}>
              {DRIVER_EXPIRY_STATUS_FILTERS.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', width: 150 }}>
            <span style={LABEL}>EXPIRING WITHIN (DAYS)</span>
            <input type="number" min="0" max="365" value={within} onChange={e => setWithin(e.target.value)} style={FIELD} />
          </label>
          <DriverMultiSelect options={driverOptions} value={driverSel} onChange={setDriverSel} />
          <label style={{ display: 'flex', flexDirection: 'column', minWidth: 190 }}>
            <span style={LABEL}>VEHICLE</span>
            <select value={vehicleId} onChange={e => setVehicleId(e.target.value)} style={FIELD}>
              <option value="">All vehicles</option>
              {vehicles.map(v => <option key={v.id} value={v.id}>{vehicleLabel(v)}</option>)}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', minWidth: 140 }}>
            <span style={LABEL}>DRIVER STATUS</span>
            <select value={driverStatus} onChange={e => setDriverStatus(e.target.value)} style={FIELD}>
              <option value="Active">Active</option>
              <option value="Inactive">Inactive</option>
              <option value="Suspended">Suspended</option>
              <option value="all">All</option>
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 200 }}>
            <span style={LABEL}>SEARCH</span>
            <div style={{ position: 'relative' }}>
              <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--c-text3)' }} />
              <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Name, ID or licence number" style={{ ...FIELD, paddingLeft: 30 }} />
            </div>
          </label>
        </div>
      </div>

      <div className="report-screen-only" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        <div style={{ fontSize: 12.5, color: 'var(--c-text2)' }}>{rows.length} driver{rows.length === 1 ? '' : 's'}</div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <ColumnPicker columns={COLUMNS} hidden={hiddenCols} onChange={setHiddenCols} />
          <ToolbarButton onClick={() => exportGeoZonePdf(exportOpts(), 'Driver_ID_Expiry_Report')} icon={FileDown} primary disabled={!rows.length}>Download PDF</ToolbarButton>
          <ToolbarButton onClick={() => exportGeoZoneExcel(exportOpts(), 'Driver_ID_Expiry_Report')} icon={FileSpreadsheet} disabled={!rows.length}>Download Excel</ToolbarButton>
          <ToolbarButton onClick={() => window.print()} icon={Printer} disabled={!rows.length}>Print</ToolbarButton>
        </div>
      </div>

      <PaperTable
        title="Driver ID Expiry Report"
        company={company}
        filters={filters}
        columns={shownCols}
        groups={groups}
        summary={summary}
        printDate={printDate}
        emptyText="No driver matches this selection."
      />
    </ReportFrame>
  )
}
