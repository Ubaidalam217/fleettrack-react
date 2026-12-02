import { useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import ReportFrame from '../../components/reports/ReportFrame'
import PaperTable from '../../components/reports/PaperTable'
import { FuelDemoNote, FuelFilterBar, FuelToolbar } from '../../components/reports/FuelReportParts'
import { LABEL, FIELD } from '../../components/reports/controls'
import { useReportTitle, fileNameOf } from '../../components/reports/useReportTitle'
import { useHiddenColumns, visibleColumns, columnChoices } from '../../utils/reportColumns'
import { CARD_SURFACE } from '../settings/formStyles'
import ToastStack from '../../components/tracking/Toasts'
import { useToasts } from '../../hooks/useToasts'
import { useFuelReport } from '../../hooks/useFuelReport'
import { IS_REAL } from '../../data/mode'
import { fmtLitres } from '../../utils/fuelFormat'
import { locationUrl } from '../../utils/mapLink'
import { DEFAULT_FILL_DRAIN_L } from '../../utils/fuelLimits'
import { ReportSkeleton } from '../../components/Skeleton'
import {
  FD_SUMMARY_COLUMNS, EVENT_COLUMNS, EVENT_FILTERS, fillDrainSummaryRows, eventRows, eventTotals, fmtTime, fmtDay, plain, plainRow, pdfColumns,
} from '../../utils/fuelReportKit'

/**
 * Reports › Fuel › Fill & Drain (client, 2026-11-30: the old Fuel Report split into three).
 * Every fill, drain and faulty reading with its time, litres, level before and after,
 * context and place, and the counts per vehicle. Options: the vehicles, the period, one
 * threshold for all vehicles (empty = each vehicle's own, else Auto), which events to list
 * and the optional consumption allowance.
 *
 * The server finds the events (utils/fuelEvents.js rules); data through hooks/useFuelReport.js,
 * which here loads no trips - only the events' places are looked up.
 */
export default function FuelFillDrainReport(props) {
  const title = useReportTitle('Fill & Drain')
  const { toasts, push, dismiss } = useToasts()
  const fr = useFuelReport({ places: 'events', push })
  const { report, list, loading, placeAt } = fr
  const f = fr.filters
  const [kind, setKind] = useState('all')
  const [hiddenCols, setHiddenCols] = useHiddenColumns('fuel-fill-drain')

  const hrefOf = (e, label) => (e.lat != null && e.lng != null ? locationUrl({ lat: e.lat, lng: e.lng, vehicle: label, time: Math.floor(e.startTs / 1000) }) : null)
  const events = eventRows(list, { placeOf: e => placeAt(e.lat, e.lng), hrefOf, kind })
  const rows = fillDrainSummaryRows(list)
  const totals = eventTotals(list)
  // On screen the place links to our map page, as in the PDF.
  const screenEvents = events.map(r => (r.href ? { ...r, location: <a href={r.href} target="_blank" rel="noreferrer" style={{ color: '#0a7e9c' }}>{r.location}</a> } : r))
  const sumCols = visibleColumns(FD_SUMMARY_COLUMNS, hiddenCols)
  const evCols = visibleColumns(EVENT_COLUMNS, hiddenCols)
  const kindLabel = EVENT_FILTERS.find(k => k.key === kind)?.label ?? 'All events'
  const paperFilters = report ? [
    ['Vehicles', f.allSelected ? 'All fuel vehicles' : f.selectionLabel],
    ['From', fmtDay(report.range.from)],
    ['To', fmtDay(report.range.to)],
    ['Fill / drain threshold', report.thresholdL ? `${report.thresholdL} L (for all vehicles)` : `Each vehicle's own (default ${DEFAULT_FILL_DRAIN_L} L)`],
    ['Events', kindLabel],
    ...(report.allowanceLph ? [['Consumption allowance', `${report.allowanceLph} L/h`]] : []),
  ] : []
  const summary = [
    { label: 'Vehicles', value: String(list.length) },
    { label: 'Fills', value: `${totals.fills} (${fmtLitres(totals.filled)})` },
    { label: 'Drains', value: `${totals.drains} (${fmtLitres(totals.drained)})` },
    ...(totals.faults ? [{ label: 'Faulty readings', value: `${totals.faults} event${totals.faults === 1 ? '' : 's'} (never shown as litres)` }] : []),
    ...(totals.contexts.length ? [{ label: 'Drains by context', value: totals.contexts.map(([l, n]) => `${l} ${n}`).join(', ') }] : []),
  ]
  const eventsHeading = kind === 'all' ? 'Fills, drains and faulty readings' : kindLabel
  const exportOpts = () => ({
    title, subtitle: 'FleetmaxX', filters: paperFilters, printDate: report.printDate, systemName: 'FleetmaxX',
    reportSummary: summary, hiddenColumns: hiddenCols,
    tables: [
      { heading: 'Summary', columns: pdfColumns(FD_SUMMARY_COLUMNS), rows: rows.map(plainRow) },
      ...(events.length ? [{ heading: eventsHeading, columns: pdfColumns(EVENT_COLUMNS), rows: events.map(r => plainRow({ ...r, litres: r.litres.replace('−', '-') })) }] : []),
    ],
  })
  const faultVehicles = list.filter(v => (v.faults ?? []).length > 0)

  return (
    <ReportFrame title={title} desc="Every fill and drain of fuel, and the faulty readings, with litres, time and place." {...props}>
      {!IS_REAL ? <FuelDemoNote /> : (
        <>
          <FuelFilterBar
            f={f} idp="fd"
            footnote={`Any fall or rise of the threshold counts: while moving, at idle, stopped, between trips or after a gap in the data. With the engine on the new level must hold for 3 minutes (3 readings); a swing that comes back, such as fuel sloshing, is ignored. Threshold empty = each vehicle’s own (Settings › Master › Fuel › Limits), else the default ${DEFAULT_FILL_DRAIN_L} L.`}
          >
            <div>
              <label style={LABEL} htmlFor="fd-th" title={`Empty: each vehicle uses its own fill / drain threshold (Settings › Master › Fuel › Limits), else the default ${DEFAULT_FILL_DRAIN_L} L. A number here is used for every vehicle in this run.`}>THRESHOLD FOR ALL VEHICLES (L)</label>
              <input id="fd-th" type="number" min="1" max="1000" step="1" style={FIELD} value={f.threshold} placeholder="Empty = each vehicle’s own" onChange={e => f.setThreshold(e.target.value)} />
            </div>
            <div>
              <label style={LABEL} htmlFor="fd-kind">EVENT TYPE</label>
              <select id="fd-kind" style={FIELD} value={kind} onChange={e => setKind(e.target.value)}>
                {EVENT_FILTERS.map(k => <option key={k.key} value={k.key}>{k.label}</option>)}
              </select>
            </div>
            <div>
              <label style={LABEL} htmlFor="fd-allow" title="Optional: litres per hour the engine may use, taken off a fall. 0 = any fall of the threshold is a drain.">ALLOWANCE (L/H, OPTIONAL)</label>
              <input id="fd-allow" type="number" min="0" max="200" step="1" style={FIELD} value={f.allowance} onChange={e => f.setAllowance(e.target.value)} />
            </div>
          </FuelFilterBar>
          {!f.allowanceOk && <p style={{ margin: '-8px 0 12px', fontSize: 12, color: '#dc2626' }}>The allowance is 0 to 200 litres per hour.</p>}

          {loading && !report && <ReportSkeleton label="Generating report…" />}
          {report && (
            <>
              <div className="report-screen-only" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 12 }}>
                <span style={{ fontSize: 12.5, color: 'var(--c-text2)' }}>
                  {list.length} vehicle{list.length === 1 ? '' : 's'} · {totals.fills} fill{totals.fills === 1 ? '' : 's'} · {totals.drains} drain{totals.drains === 1 ? '' : 's'}
                  {totals.contexts.length > 0 && ` (${totals.contexts.map(([l, n]) => `${l.toLowerCase()} ${n}`).join(', ')})`}
                </span>
                <FuelToolbar
                  columns={columnChoices(FD_SUMMARY_COLUMNS, EVENT_COLUMNS)} hidden={hiddenCols} onHiddenChange={setHiddenCols}
                  build={exportOpts} file={fileNameOf(title)} disabled={!list.length} onError={m => push(m, { tone: 'error' })}
                />
              </div>

              {list.length === 0 ? (
                <div style={{ ...CARD_SURFACE, padding: 24, fontSize: 13, color: 'var(--c-text2)' }}>
                  No fuel readings for these vehicles in this period. Fuel readings come from the vehicle’s fuel sensor (Settings › Master › Fuel).
                </div>
              ) : (
                <>
                  {faultVehicles.length > 0 && (
                    <div className="report-screen-only" role="alert" style={{ display: 'flex', gap: 6, alignItems: 'flex-start', fontSize: 12, color: 'var(--c-text1)', padding: '7px 10px', borderRadius: 9, border: '1px solid color-mix(in srgb, #dc2626 40%, transparent)', background: 'color-mix(in srgb, #dc2626 9%, transparent)', marginBottom: 14 }}>
                      <AlertTriangle size={14} aria-hidden="true" style={{ color: '#dc2626', flexShrink: 0, marginTop: 1 }} />
                      <span>
                        {faultVehicles.map(v => v.faults.map(x => <span key={`${v.vehicleId}-${x.startTs}`} style={{ display: 'block' }}><b>{v.label}: {x.text}</b> · {fmtTime(x.startTs)} to {x.ongoing ? 'now (going on)' : fmtTime(x.endTs)}</span>))}
                        These readings are not shown as litres and are left out of the fills, drains and consumption.
                      </span>
                    </div>
                  )}
                  <PaperTable
                    title={title} company="FleetmaxX" filters={paperFilters} columns={sumCols}
                    groups={[{ key: 'summary', label: 'Summary', rows, total: false }]}
                    printDate={report.printDate} summary={summary}
                  />
                  <div style={{ marginTop: 18 }}>
                    <PaperTable
                      title={eventsHeading} company="FleetmaxX" filters={paperFilters} columns={evCols}
                      groups={events.length ? [{ key: 'events', label: eventsHeading, rows: screenEvents, total: false }] : []}
                      printDate={report.printDate}
                      emptyText={kind === 'all'
                        ? (report.thresholdL ? `No fill or drain of ${report.thresholdL} L or more, and no faulty reading, in this period.` : 'No fill or drain of each vehicle’s threshold or more, and no faulty reading, in this period.')
                        : `No ${kindLabel.toLowerCase()} in this period.`}
                    />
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
