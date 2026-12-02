import { useState } from 'react'
import { Fuel, Info, AlertTriangle } from 'lucide-react'
import ReportFrame from '../../components/reports/ReportFrame'
import PaperTable from '../../components/reports/PaperTable'
import { FuelDemoNote, FuelFilterBar, FuelToolbar } from '../../components/reports/FuelReportParts'
import { CheckRow } from '../../components/reports/controls'
import { useReportTitle, fileNameOf } from '../../components/reports/useReportTitle'
import { useHiddenColumns, visibleColumns, columnChoices } from '../../utils/reportColumns'
import FuelLineChart from '../../components/fuel/FuelLineChart'
import { CARD_SURFACE } from '../settings/formStyles'
import ToastStack from '../../components/tracking/Toasts'
import { useToasts } from '../../hooks/useToasts'
import { useFuelReport } from '../../hooks/useFuelReport'
import { IS_REAL } from '../../data/mode'
import { renderFuelChartPng } from '../../utils/fuelChartImage'
import { fmtLitres, fmtRaw } from '../../utils/fuelFormat'
import { ReportSkeleton } from '../../components/Skeleton'
import { LEVEL_COLUMNS, levelRows, faultCountOf, fmtTime, fmtDay, plain, plainRow, pdfColumns, timeTicks, axisTime, spanOf } from '../../utils/fuelReportKit'

/**
 * Reports › Fuel › Fuel Level (client, 2026-11-30: the old Fuel Report split into three).
 * Per vehicle: the fuel level over the period as a graph (litres, or the raw sensor value
 * when there is no calibration) and a small summary (start, end, lowest, highest). The
 * fills, drains and litres used are the other two reports'. Faulty readings are never
 * litres: they are marked on the graph (option) and named in a banner.
 *
 * Data: GET /api/fuel/report through hooks/useFuelReport.js; no trips, no addresses.
 */
export default function FuelLevelReport(props) {
  const title = useReportTitle('Fuel Level')
  const { toasts, push, dismiss } = useToasts()
  const fr = useFuelReport({ push })
  const { report, list, loading } = fr
  const [showFaults, setShowFaults] = useState(true)
  const [showEvents, setShowEvents] = useState(false)
  const [hiddenCols, setHiddenCols] = useHiddenColumns('fuel-level')

  const rows = levelRows(list)
  const faultCount = faultCountOf(list)
  const cols = visibleColumns(LEVEL_COLUMNS, hiddenCols)
  const bandsOf = v => (showFaults ? (v.faults ?? []).map(f => ({ x0: f.startTs, x1: f.endTs, label: f.text ?? 'Faulty reading' })) : [])
  const eventsOf = v => (showEvents ? v.events : [])
  const paperFilters = report ? [
    ['Vehicles', fr.filters.allSelected ? 'All fuel vehicles' : fr.filters.selectionLabel],
    ['From', fmtDay(report.range.from)],
    ['To', fmtDay(report.range.to)],
    ['Faulty readings', showFaults ? 'Marked on the graph' : 'Not marked'],
  ] : []
  const summary = [
    { label: 'Vehicles', value: String(list.length) },
    ...(faultCount ? [{ label: 'Faulty readings', value: `${faultCount} event${faultCount === 1 ? '' : 's'} (never shown as litres)` }] : []),
  ]
  const exportOpts = () => ({
    title, subtitle: 'FleetmaxX', filters: paperFilters.map(([k, v]) => [k, plain(v)]), printDate: report.printDate, systemName: 'FleetmaxX',
    reportSummary: summary, hiddenColumns: hiddenCols,
    figures: list.map(v => ({
      heading: plain(`${v.label}${v.company ? ` - ${v.company}` : ''} - fuel level${v.calibrated ? ' (litres)' : ' (raw sensor value, not calibrated)'}`),
      image: renderFuelChartPng({ series: v.series, events: eventsOf(v), bands: bandsOf(v), unit: v.unit }),
      format: 'jpeg',
      aspect: 420 / 1600,
    })).filter(f => f.image),
    tables: [{ heading: 'Summary', columns: pdfColumns(LEVEL_COLUMNS), rows: rows.map(plainRow) }],
  })

  return (
    <ReportFrame title={title} desc="The fuel level of each vehicle over a period, as a graph." {...props}>
      {!IS_REAL ? <FuelDemoNote /> : (
        <>
          <FuelFilterBar
            f={fr.filters} idp="fl"
            footnote="Litres when the vehicle has a fuel calibration (Settings › Master › Fuel), else the sensor’s raw value. Fills and drains are in Fill & Drain; the litres used are in Fuel Consumption."
          >
            <div style={{ alignSelf: 'end' }}>
              <CheckRow checked={showFaults} onChange={() => setShowFaults(x => !x)} title="Mark the stretches where the sensor sent faulty readings">Show faulty readings</CheckRow>
              <CheckRow checked={showEvents} onChange={() => setShowEvents(x => !x)} title="Mark every fill and drain on the graph">Mark fills and drains</CheckRow>
            </div>
          </FuelFilterBar>

          {loading && !report && <ReportSkeleton label="Generating report…" />}
          {report && (
            <>
              <div className="report-screen-only" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 12 }}>
                <span style={{ fontSize: 12.5, color: 'var(--c-text2)' }}>{list.length} vehicle{list.length === 1 ? '' : 's'}</span>
                <FuelToolbar
                  columns={columnChoices(LEVEL_COLUMNS)} hidden={hiddenCols} onHiddenChange={setHiddenCols}
                  build={exportOpts} file={fileNameOf(title)} disabled={!list.length} onError={m => push(m, { tone: 'error' })}
                />
              </div>

              {list.length === 0 ? (
                <div style={{ ...CARD_SURFACE, padding: 24, fontSize: 13, color: 'var(--c-text2)' }}>
                  No fuel readings for these vehicles in this period. Fuel readings come from the vehicle’s fuel sensor (Settings › Master › Fuel).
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
                          <span style={{ fontSize: 12, color: 'var(--c-text3)' }}>· {v.calibrated ? 'litres' : 'raw sensor value'}{v.port ? ` · ${v.port}` : ''}</span>
                          <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--c-text2)', fontVariantNumeric: 'tabular-nums' }}>
                            {!v.summary.readings ? 'No fuel readings in this period' : v.calibrated ? `${fmtLitres(v.summary.start)} → ${fmtLitres(v.summary.end)}` : `${fmtRaw(v.summary.start)} → ${fmtRaw(v.summary.end)}`}
                          </span>
                        </div>
                        {(v.faults ?? []).length > 0 && (
                          <div role="alert" style={{ display: 'flex', gap: 6, alignItems: 'flex-start', fontSize: 12, color: 'var(--c-text1)', padding: '7px 10px', borderRadius: 9, border: '1px solid color-mix(in srgb, #dc2626 40%, transparent)', background: 'color-mix(in srgb, #dc2626 9%, transparent)', marginBottom: 8 }}>
                            <AlertTriangle size={14} aria-hidden="true" style={{ color: '#dc2626', flexShrink: 0, marginTop: 1 }} />
                            <span>
                              {v.faults.map(f => <span key={f.startTs} style={{ display: 'block' }}><b>{f.text}</b> · {fmtTime(f.startTs)} to {f.ongoing ? 'now (going on)' : fmtTime(f.endTs)}</span>)}
                              These readings are not shown as litres and are left out of the graph.
                            </span>
                          </div>
                        )}
                        {!v.calibrated && v.summary.readings > 0 && (
                          <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start', fontSize: 12, color: 'var(--c-text2)', padding: '7px 10px', borderRadius: 9, background: 'color-mix(in srgb, #d97706 10%, transparent)', marginBottom: 8 }}>
                            <Info size={14} aria-hidden="true" style={{ color: '#d97706', flexShrink: 0, marginTop: 1 }} />
                            Not calibrated: the graph shows the sensor’s raw value. Apply a calibration in Settings › Master › Fuel.
                          </div>
                        )}
                        <FuelLineChart
                          height={200}
                          ariaLabel={`Fuel level of ${v.label} over the period`}
                          points={v.series.map(p => ({ x: p.ts, y: p.v }))}
                          markers={eventsOf(v).map(e => ({ x: e.endTs, y: e.after, kind: e.kind, label: `${e.kind === 'fill' ? '+' : '−'}${Math.round(e.litres)} L` }))}
                          bands={bandsOf(v)}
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
                    title={title} company="FleetmaxX" filters={paperFilters} columns={cols}
                    groups={[{ key: 'summary', label: 'Summary', rows, total: false }]}
                    printDate={report.printDate} summary={summary}
                  />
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
