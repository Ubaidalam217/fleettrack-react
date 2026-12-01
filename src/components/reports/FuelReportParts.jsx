import { FileDown, FileSpreadsheet, Printer, Play } from 'lucide-react'
import { LABEL, FIELD, Chip, MultiSelect, CheckRow, ToolbarButton } from './controls'
import ColumnPicker from './ColumnPicker'
import { CARD_SURFACE } from '../../pages/settings/formStyles'
import { PRESETS, MAX_DAYS } from '../../utils/fuelReportKit'
import { exportGeoZonePdf, exportGeoZoneExcel } from '../../utils/geoZoneExport'

/**
 * The pieces the three Fuel reports (Fuel Level, Fill & Drain, Fuel Consumption) share: the
 * option bar with the vehicles and the period (a report's own options go in as children), the
 * message for demo mode, and the Download / Print row. The data comes from hooks/useFuelReport.js.
 */

export function FuelDemoNote() {
  return <div style={{ ...CARD_SURFACE, padding: 24, fontSize: 13, color: 'var(--c-text2)' }}>Fuel readings are kept on the server, so this report needs the server and is not available in demo mode.</div>
}

/** `f` = useFuelReport().filters; `idp` = a prefix for the field ids; children = this report's own options. */
export function FuelFilterBar({ f, idp, children, footnote }) {
  return (
    <div className="report-screen-only" style={{ ...CARD_SURFACE, padding: 16, marginBottom: 18 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
        {PRESETS.map(p => <Chip key={p.key} active={f.preset === p.key} onClick={() => f.applyPreset(p.key)}>{p.label}</Chip>)}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, alignItems: 'end' }}>
        <MultiSelect label="VEHICLES" summary={f.selectionLabel} disabled={f.vehicles.length === 0}>
          <CheckRow checked={f.allSelected} onChange={() => f.setSelectedIds(f.allSelected ? [] : null)}><strong>All fuel vehicles</strong></CheckRow>
          <div style={{ height: 1, background: 'var(--c-border)', margin: '4px 2px' }} />
          {f.vehicles.map(v => (
            <CheckRow key={v.id} checked={!f.allSelected && f.selectedIds.includes(v.id)} onChange={() => f.toggleVehicle(v.id)} note={v.fuel ? 'Fuel feed' : v.company || null}>{v.label}</CheckRow>
          ))}
        </MultiSelect>
        <div>
          <label style={LABEL} htmlFor={`${idp}-from`}>FROM DATE</label>
          <input id={`${idp}-from`} type="date" style={FIELD} value={f.from} max={f.to || undefined} onChange={e => { f.setFrom(e.target.value); f.setPreset('custom') }} />
        </div>
        <div>
          <label style={LABEL} htmlFor={`${idp}-to`}>TO DATE</label>
          <input id={`${idp}-to`} type="date" style={FIELD} value={f.to} min={f.from || undefined} onChange={e => { f.setTo(e.target.value); f.setPreset('custom') }} />
        </div>
        {children}
        <ToolbarButton onClick={f.run} icon={Play} primary disabled={!f.canRun}>{f.loading ? 'Generating report…' : 'Generate'}</ToolbarButton>
      </div>
      {!f.rangeValid && <p style={{ margin: '10px 0 0', fontSize: 12, color: '#dc2626' }}>{f.from > f.to ? 'The From date must be on or before the To date.' : `Choose up to ${MAX_DAYS} days.`}</p>}
      {!f.thresholdOk && <p style={{ margin: '10px 0 0', fontSize: 12, color: '#dc2626' }}>The threshold is a number of litres from 1 to 1000, or empty for each vehicle’s own.</p>}
      {footnote && <p style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--c-text3)' }}>{footnote}</p>}
    </div>
  )
}

/** Column picker + Download PDF / Excel + Print. `build` makes the export options when clicked. */
export function FuelToolbar({ columns, hidden, onHiddenChange, build, file, disabled, onError }) {
  const fail = err => onError(err.message || String(err))
  return (
    <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      <ColumnPicker columns={columns} hidden={hidden} onChange={onHiddenChange} />
      <ToolbarButton onClick={() => exportGeoZonePdf(build(), file).catch(fail)} icon={FileDown} primary disabled={disabled}>Download PDF</ToolbarButton>
      <ToolbarButton onClick={() => exportGeoZoneExcel(build(), file).catch(fail)} icon={FileSpreadsheet} disabled={disabled}>Download Excel</ToolbarButton>
      <ToolbarButton onClick={() => window.print()} icon={Printer} disabled={disabled}>Print</ToolbarButton>
    </div>
  )
}
