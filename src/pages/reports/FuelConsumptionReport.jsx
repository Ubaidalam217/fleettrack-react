import ReportFrame from '../../components/reports/ReportFrame'
import PaperTable from '../../components/reports/PaperTable'
import { FuelDemoNote, FuelFilterBar, FuelToolbar } from '../../components/reports/FuelReportParts'
import { useReportTitle, fileNameOf } from '../../components/reports/useReportTitle'
import { useHiddenColumns, visibleColumns, columnChoices } from '../../utils/reportColumns'
import { CARD_SURFACE } from '../settings/formStyles'
import ToastStack from '../../components/tracking/Toasts'
import { useToasts } from '../../hooks/useToasts'
import { useFuelReport } from '../../hooks/useFuelReport'
import { IS_REAL } from '../../data/mode'
import { ReportSkeleton } from '../../components/Skeleton'
import {
  CONSUMPTION_COLUMNS, TRIP_COLUMNS, BASIS_TEXT, consumptionRows, tripRows, fmtDay, plainRow, pdfColumns,
} from '../../utils/fuelReportKit'

/**
 * Reports › Fuel › Fuel Consumption (client, 2026-11-30: the old Fuel Report split into three).
 * The litres used: a row per vehicle (trips, distance, litres used, L/100 km) and every trip
 * with its fuel (start, end, from, to, distance, fuel at start and end, consumed, L/100 km,
 * fills, drains and the basis of the figure). The trips are the Trip report's own; the litres
 * the vehicle's fuel counter where it has one, else fuel at start + fills - drains - fuel at end.
 *
 * Data through hooks/useFuelReport.js with the trips (loaded one vehicle at a time after the
 * report); the fill / drain threshold is each vehicle's own, so there is no threshold option here.
 *
 * A vehicle marked "No fuel sensor" (Settings › Master › Fuel › Limits) with an expected L/100 km is
 * listed with ESTIMATED litres, distance x expected / 100, tagged "est." in the cells, "Estimated" in
 * Basis, and explained in the notes of the screen, PDF and Excel (client, 2026-12-24).
 */
const ESTIMATED_NOTE = 'est. = Estimated: the vehicle has no fuel sensor, so its litres are the distance × its expected L/100 km (Settings › Master › Fuel › Limits). No fuel level, fills or drains are made up for it.'
export default function FuelConsumptionReport(props) {
  const title = useReportTitle('Fuel Consumption')
  const { toasts, push, dismiss } = useToasts()
  const fr = useFuelReport({ trips: true, places: 'trips', push })
  const { report, list, loading, tripsOf, tripsLoading, placeAt, tripErrors } = fr
  const [hiddenCols, setHiddenCols] = useHiddenColumns('fuel-consumption')

  const sumRows = consumptionRows(list, tripsOf, { tripsLoading })
  const trips = tripRows(list, tripsOf, placeAt)
  const sumCols = visibleColumns(CONSUMPTION_COLUMNS, hiddenCols)
  const tripCols = visibleColumns(TRIP_COLUMNS, hiddenCols)
  const paperFilters = report ? [
    ['Vehicles', fr.filters.allSelected ? 'All fuel vehicles' : fr.filters.selectionLabel],
    ['From', fmtDay(report.range.from)],
    ['To', fmtDay(report.range.to)],
  ] : []
  const estimatedTrips = trips.filter(t => t.basis === BASIS_TEXT.estimated).length
  const summary = [
    { label: 'Vehicles', value: String(list.length) },
    { label: 'Trips with fuel data', value: String(trips.length) },
    ...(estimatedTrips ? [{ label: 'Of which Estimated (no fuel sensor)', value: String(estimatedTrips) }] : []),
  ]
  const exportOpts = () => ({
    title, subtitle: 'FleetmaxX', filters: paperFilters, printDate: report.printDate, systemName: 'FleetmaxX',
    reportSummary: summary, hiddenColumns: hiddenCols,
    notes: estimatedTrips || sumRows.some(r => /^Estimated/.test(r.note)) ? [ESTIMATED_NOTE] : [],
    tables: [
      { heading: 'Summary', columns: pdfColumns(CONSUMPTION_COLUMNS), rows: sumRows.map(plainRow) },
      ...(trips.length ? [{ heading: 'Trips: fuel used in each trip', columns: pdfColumns(TRIP_COLUMNS), rows: trips.map(plainRow) }] : []),
    ],
  })

  return (
    <ReportFrame title={title} desc="The litres used by each vehicle, and the fuel of each of its trips." {...props}>
      {!IS_REAL ? <FuelDemoNote /> : (
        <>
          <FuelFilterBar
            f={fr.filters} idp="fc"
            footnote="Trips as in the Trip report (ignition on to off). Each vehicle’s own fill / drain threshold is used (Settings › Master › Fuel › Limits)."
          />

          {loading && !report && <ReportSkeleton label="Generating report…" />}
          {report && (
            <>
              <div className="report-screen-only" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 12 }}>
                <span style={{ fontSize: 12.5, color: 'var(--c-text2)' }}>
                  {list.length} vehicle{list.length === 1 ? '' : 's'}{tripsLoading ? ' · loading the trips…' : ` · ${trips.length} trip${trips.length === 1 ? '' : 's'}`}
                </span>
                <FuelToolbar
                  columns={columnChoices(CONSUMPTION_COLUMNS, TRIP_COLUMNS)} hidden={hiddenCols} onHiddenChange={setHiddenCols}
                  build={exportOpts} file={fileNameOf(title)} disabled={!list.length || tripsLoading} onError={m => push(m, { tone: 'error' })}
                />
              </div>

              {list.length === 0 ? (
                <div style={{ ...CARD_SURFACE, padding: 24, fontSize: 13, color: 'var(--c-text2)' }}>
                  No fuel readings for these vehicles in this period. Fuel readings come from the vehicle’s fuel sensor (Settings › Master › Fuel).
                </div>
              ) : (
                <>
                  <PaperTable
                    title={title} company="FleetmaxX" filters={paperFilters} columns={sumCols}
                    groups={[{ key: 'summary', label: 'Summary', rows: sumRows, total: false }]}
                    printDate={report.printDate} summary={summary}
                  />
                  <div style={{ marginTop: 18 }}>
                    <PaperTable
                      title="Trips: fuel used in each trip" company="FleetmaxX" filters={paperFilters} columns={tripCols}
                      groups={trips.length ? [{ key: 'trips', label: 'Trips', rows: trips, total: false }] : []}
                      printDate={report.printDate}
                      emptyText={tripsLoading ? 'Loading the trips…' : 'No trip with fuel data in this period.'}
                    />
                    <p className="report-screen-only" style={{ margin: '8px 2px 0', fontSize: 11.5, color: 'var(--c-text3)', lineHeight: 1.5 }}>
                      Trips are the Trip report’s own (ignition on to off). Consumed = fuel at start + fills − drains − fuel at end, or the vehicle’s own fuel counter where it has one (Basis).
                      * The sensor sent faulty readings during the trip, so the figure may be incomplete. L/100 km needs a trip of at least 1 km.
                      {(estimatedTrips > 0 || sumRows.some(r => /^Estimated/.test(r.note))) && ` ${ESTIMATED_NOTE}`}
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
