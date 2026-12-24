import { useCallback, useEffect, useState } from 'react'
import { Fuel, History, Upload, SlidersHorizontal, AlertTriangle, DownloadCloud } from 'lucide-react'
import FuelCalibrationDialog from '../../pages/settings/FuelCalibrationDialog'
import ToastStack from './Toasts'
import { useToasts } from '../../hooks/useToasts'
import { usePageAccess } from '../../pages/settings/pageChrome'
import { fetchVehicleFuel, backfillVehicleFuel } from '../../data/fuel'
import { IS_REAL } from '../../data/mode'
import { methodLabel, FLESPI_FUEL_METHODS } from '../../utils/fuelCalibration'
import { handleApiError } from '../../pages/settings/pageChrome'
import { fmtLitres, fmtRaw, flagText, lastRealText, tankShareText } from '../../utils/fuelFormat'
import FuelLimits from '../fuel/FuelLimits'

/**
 * "Fuel" in Vehicle information (client, 2026-11-24): the vehicle's fuel
 * sensor as last read — the raw value and the litres the calibration in use
 * makes of it — and that calibration, with the ones it replaced. Uses the
 * dialog's vi-* styles when inside Vehicle information; stands alone in
 * Settings › Master › Fuel. Hidden when the vehicle has neither a reading nor
 * a calibration (`hideEmpty`).
 */

const CSS = `
.vf-note{font-size:11.5px;color:var(--c-text3);line-height:1.5;margin:2px 0 10px}
.vf-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px 12px;margin-bottom:10px}
.vf-tile{border:1px solid var(--c-border);border-radius:10px;padding:9px 11px;min-width:0}
.vf-k{font-size:10px;font-weight:750;letter-spacing:.05em;text-transform:uppercase;color:var(--c-text3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.vf-v{font-size:17px;font-weight:800;color:var(--c-text1);margin-top:2px;font-variant-numeric:tabular-nums}
.vf-s{font-size:11px;color:var(--c-text3);margin-top:1px}
.vf-warn{color:#b45309}
.vf-hist{margin:6px 0 0;padding:0;list-style:none;display:flex;flex-direction:column;gap:4px}
.vf-hist li{font-size:11.5px;color:var(--c-text2)}
.vf-act{display:flex;flex-wrap:wrap;gap:8px;margin:2px 0 10px}
.vf-btn{height:30px;padding:0 11px;border-radius:9px;border:1px solid var(--c-border2);background:var(--c-card);color:var(--c-text1);font-size:12px;font-weight:700;display:inline-flex;align-items:center;gap:6px;cursor:pointer;white-space:nowrap}
.vf-btn:hover{background:var(--c-hover)}
.vf-btn.primary{background:var(--ft-accent);border-color:var(--ft-accent);color:#fff}
.vf-fault{display:flex;gap:8px;align-items:flex-start;font-size:12px;line-height:1.45;color:var(--c-text1);padding:8px 10px;margin:2px 0 10px;border-radius:10px;border:1px solid color-mix(in srgb,#dc2626 40%,transparent);background:color-mix(in srgb,#dc2626 9%,transparent)}
.vf-fault svg{color:#dc2626;flex-shrink:0;margin-top:2px}
.vf-head{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:800;color:var(--c-text1);margin:16px 0 8px}
`

const when = iso => (iso ? new Date(iso).toLocaleString([], { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—')

export function calibrationText(c) {
  if (!c) return 'None'
  if (c.method === 'CAN') return `CAN %, tank ${fmtLitres(c.tankCapacityL)}`
  if (c.method === 'CAN_VOLUME') return `CAN litres${c.tankCapacityL ? `, tank ${fmtLitres(c.tankCapacityL)}` : ''}`
  return `${methodLabel(c.method)}${c.method === 'PORT' ? ` (${c.port})` : ''} · ${c.points.length} points${c.tankCapacityL ? ` · tank ${fmtLitres(c.tankCapacityL)}` : ''}`
}

/**
 * "Upload calibration" and "Calibrate" for ONE vehicle (client, 2026-11-27: "Calibration
 * file upload can be possible from the device level"): the same dialog as Settings ›
 * Fuel — file upload, typed table, tank capacity, reading method, curve preview — for
 * Uffizio and Flespi vehicles, with the same rights (Fuel screen at Edit; a vehicle
 * shared in is read-only). Renders nothing for a user who cannot write.
 */
export function FuelCalibrateActions({ vehicle, calibration = null, limits = null, ports = [], onApplied, push }) {
  const access = usePageAccess('fuel')
  const own = useToasts()
  const [mode, setMode] = useState(null) // 'file' | 'manual'
  if (!IS_REAL || !vehicle?.id || !access.canWrite || vehicle.owned === false) return null
  const notify = push ?? own.push
  const known = [...new Set(ports.map(p => p.port).filter(p => !['ain.1', 'ain.2', 'can', 'can.fuel.level', 'can.fuel.volume'].includes(p)))].sort()
  return (
    <>
      <style>{CSS}</style>
      <div className="vf-act">
        <button type="button" className="vf-btn primary" onClick={() => setMode('file')}><Upload size={13} aria-hidden="true" />Upload calibration</button>
        <button type="button" className="vf-btn" onClick={() => setMode('manual')}><SlidersHorizontal size={13} aria-hidden="true" />{calibration ? 'Calibrate again' : 'Calibrate'}</button>
      </div>
      {mode && (
        <FuelCalibrationDialog
          vehicles={[{ id: vehicle.id, label: vehicle.label, company: vehicle.company ?? '', hasFuel: ports.length > 0 }]}
          initialIds={[vehicle.id]}
          current={calibration}
          currentLimits={limits}
          knownPorts={known}
          initialMode={mode}
          push={notify}
          onClose={() => setMode(null)}
          onApplied={onApplied}
        />
      )}
      {!push && <ToastStack toasts={own.toasts} onDismiss={own.dismiss} />}
    </>
  )
}

export default function FuelSection({ vehicleId, vehicleName = '', hideEmpty = false, inDialog = true, reloadKey = 0, showActions = false, owned = true, onChanged }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const access = usePageAccess('fuel')
  const toasts = useToasts()
  const [importing, setImporting] = useState(false)

  const load = useCallback(() => {
    if (!IS_REAL || !vehicleId) return
    fetchVehicleFuel(vehicleId).then(d => { setData(d); setError(null) }).catch(err => setError(err?.message || 'Could not load'))
  }, [vehicleId])
  useEffect(load, [load, reloadKey])

  if (!IS_REAL) return null
  const canCalibrate = showActions && access.canWrite && owned
  if (hideEmpty && data && !data.calibration && !data.ports.length && !data.history.length && !canCalibrate) return null

  const title = inDialog
    ? <div className="vi-sechead"><div className="vi-sectitle"><Fuel size={15} />Fuel</div></div>
    : <div className="vf-head"><Fuel size={15} aria-hidden="true" />Fuel sensor</div>
  const cal = data?.calibration
  const uffizio = data?.vehicle?.dataSource === 'UFFIZIO'
  const canImport = !!cal && !uffizio && FLESPI_FUEL_METHODS.includes(cal.method) && access.canWrite && owned
  const lastImport = data?.backfills?.[0] ?? null
  const importNow = async () => {
    setImporting(true)
    try {
      const r = await backfillVehicleFuel(vehicleId)
      if (r.error) toasts.push(r.error, { tone: 'error' })
      else toasts.push(r.added ? `Imported ${r.added} fuel reading${r.added === 1 ? '' : 's'} of the last 2 days` : 'Nothing to import: every reading of the last 2 days is here already', { tone: 'success' })
      load()
      if (r.added) onChanged?.()
    } catch (err) {
      handleApiError(err, { push: toasts.push })
    } finally {
      setImporting(false)
    }
  }

  return (
    <>
      <style>{CSS}</style>
      {title}
      {error && <div className="vf-note" style={{ color: '#ef4444' }}>{error}</div>}
      {!data ? (!error && <div className="vf-note">Loading…</div>) : (
        <>
          {showActions && (
            <FuelCalibrateActions
              vehicle={{ id: vehicleId, label: vehicleName || data.vehicle.label, owned }}
              calibration={data.calibration}
              limits={data.limits}
              ports={data.ports}
              push={toasts.push}
              onApplied={() => { load(); onChanged?.() }}
            />
          )}
          {data.fault && (
            <div className="vf-fault" role="alert">
              <AlertTriangle size={14} aria-hidden="true" />
              <span><b>{data.fault.text}</b><br />Not shown as litres and left out of fills, drains and consumption. Check the sensor or its calibration.</span>
            </div>
          )}
          {data.ports.length === 0 && data.limits?.expected?.noSensor ? (
            <div className="vf-note">No fuel sensor on this vehicle: its fuel is estimated from distance × expected {data.limits.expected.lPer100} L/100 km and marked Estimated in the fuel reports.</div>
          ) : data.ports.length === 0 ? (
            <div className="vf-note">No fuel reading in the last 7 days.{data.vehicle.dataSource === 'UFFIZIO' ? ' No fuel value has been received for this vehicle.' : ' A tracker is read once a fuel input is chosen with Calibrate (Input 1 / 2, CAN litres or CAN percent).'}</div>
          ) : (
            <div className="vf-grid">
              {data.ports.map(p => (
                <div key={p.port} className="vf-tile">
                  <div className="vf-k" title={p.port}>{p.port}</div>
                  <div className="vf-v">{p.litres !== null ? fmtLitres(p.litres) : fmtRaw(p.raw)}</div>
                  <div className={`vf-s${p.flag && p.flag !== 'clamped' ? ' vf-warn' : ''}`}>
                    {p.litres !== null ? `raw ${fmtRaw(p.raw)}${cal?.tankCapacityL ? ` · ${tankShareText(p.litres, cal.tankCapacityL)}` : ''}` : flagText(p.flag)}
                    {p.flag === 'clamped' ? ' · at the end of the table' : ''}
                  </div>
                  <div className="vf-s">{when(p.ts)}{p.ign === true ? ' · ignition on' : p.ign === false ? ' · ignition off' : ''}</div>
                  {p.noReadingSince && <div className="vf-s">{lastRealText(p)}</div>}
                </div>
              ))}
            </div>
          )}
          <div className="vf-note" style={{ marginBottom: 4 }}>
            <b style={{ color: 'var(--c-text2)' }}>Calibration in use:</b> {calibrationText(cal)}
            {cal && <> · {cal.fileName ? `from ${cal.fileName}` : 'typed in'} · {when(cal.createdAt)}{cal.createdByName ? ` · ${cal.createdByName}` : ''}</>}
            {!cal && !data.limits?.expected?.noSensor && ' — readings show the sensor’s raw value until one is applied in Settings › Master › Fuel.'}
          </div>
          {(cal || data.limits?.updatedAt || (access.canWrite && owned)) && data.limits && (
            // The vehicle's own fill / drain threshold and expected consumption (2026-11-30); also for a vehicle
            // with no calibration, so "No fuel sensor" can be set on one that has none (2026-12-24).
            <FuelLimits
              vehicleId={vehicleId}
              limits={data.limits}
              history={data.limitsHistory ?? []}
              tankCapacityL={cal?.tankCapacityL ?? null}
              canWrite={access.canWrite && owned}
              push={toasts.push}
              onSaved={() => { load(); onChanged?.() }}
            />
          )}
          {cal && uffizio && (
            <div className="vf-note">Past readings cannot be imported for this vehicle; readings start from the first one received.</div>
          )}
          {canImport && (
            <div className="vf-act" style={{ alignItems: 'center' }}>
              <button type="button" className="vf-btn" onClick={importNow} disabled={importing}>
                <DownloadCloud size={13} aria-hidden="true" />{importing ? 'Importing…' : 'Import the last 2 days'}
              </button>
              <span className="vf-note" style={{ margin: 0 }}>
                {lastImport
                  ? `Last import ${when(lastImport.at)}: ${lastImport.error ? lastImport.error : `${lastImport.added} reading${lastImport.added === 1 ? '' : 's'} added${lastImport.source ? ` (${lastImport.source === 'local' ? 'from stored history' : 'from the tracker'})` : ''}`}`
                  : 'Fills in fuel readings missing from the last 48 hours (e.g. after a tracker change). Existing readings are never changed; no alerts are raised for the past.'}
              </span>
            </div>
          )}
          {data.history.length > 0 && (
            <details>
              <summary className="vf-note" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5, margin: 0 }}>
                <History size={12} aria-hidden="true" />{data.history.length} earlier calibration{data.history.length === 1 ? '' : 's'}
              </summary>
              <ul className="vf-hist">
                {data.history.map(h => (
                  <li key={h.id}>{calibrationText(h)} · {h.fileName || 'typed in'} · used {when(h.createdAt)} – {when(h.replacedAt)}{h.replacedByName ? ` (replaced by ${h.replacedByName})` : ''}</li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      <ToastStack toasts={toasts.toasts} onDismiss={toasts.dismiss} />
    </>
  )
}
