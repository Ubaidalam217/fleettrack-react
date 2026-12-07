import { Link } from 'react-router-dom'
import { Activity, ChevronRight } from 'lucide-react'
import Skeleton from '../Skeleton'
import {
  monitoringStatus, affectedVehicles, vehicleText, stateLabel, stateTone, ruleChips, alertCheckText, TONE_COLORS,
} from '../../utils/fuelMonitoring'

/**
 * "Is fuel monitoring healthy?" (2026-12-07, GET /api/fuel/monitoring):
 *   FuelMonitorLine      a dot and one line, linking to Settings › Fuel (Dashboard › Fuel & Energy)
 *   FuelMonitoringCard   the status, the vehicles that need a look with since when, and the four
 *                        fuel alerts on / off (top of Settings › Fuel)
 */

const Dot = ({ tone, size = 8 }) => (
  <span aria-hidden="true" style={{ width: size, height: size, borderRadius: '50%', flexShrink: 0, background: TONE_COLORS[tone] ?? TONE_COLORS.idle, boxShadow: `0 0 0 3px color-mix(in srgb, ${TONE_COLORS[tone] ?? TONE_COLORS.idle} 18%, transparent)` }} />
)

export function FuelMonitorLine({ data }) {
  const s = monitoringStatus(data)
  if (!s.text) return null
  return (
    <Link to="/settings/fuel" className="flex items-center gap-2 text-xs mt-3 pt-3" style={{ borderTop: '1px solid var(--c-border)', color: 'var(--c-text2)', textDecoration: 'none' }}
      title="Open Settings › Fuel">
      <Dot tone={s.tone} />
      <span className="font-semibold truncate" style={{ color: s.tone === 'ok' || s.tone === 'idle' ? 'var(--c-text2)' : TONE_COLORS[s.tone] }}>Fuel monitoring: {s.text}</span>
      <ChevronRight size={13} aria-hidden="true" style={{ marginLeft: 'auto', flexShrink: 0, color: 'var(--c-text3)' }} />
    </Link>
  )
}

const CSS = `
.fm-head{display:flex;flex-wrap:wrap;gap:10px 14px;align-items:center;padding:14px 16px}
.fm-status{display:flex;align-items:center;gap:10px;min-width:0;flex:1 1 260px}
.fm-status h2{margin:0;font-size:14.5px;font-weight:800;color:var(--c-text1)}
.fm-status p{margin:2px 0 0;font-size:12px;color:var(--c-text3)}
.fm-chips{display:flex;flex-wrap:wrap;gap:6px}
.fm-chip{display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:700;padding:3px 9px;border-radius:999px;border:1px solid var(--c-border2);color:var(--c-text2);white-space:nowrap}
.fm-chip b{font-weight:800}
.fm-list{list-style:none;margin:0;padding:0}
.fm-list li{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:baseline;padding:9px 16px;border-top:1px solid var(--c-border);font-size:12.5px}
.fm-veh{font-weight:750;color:var(--c-text1)}
.fm-txt{color:var(--c-text3);font-size:12px;flex:1 1 260px}
.fm-lvl{color:var(--c-text2);font-size:11.5px;white-space:nowrap}
`

export default function FuelMonitoringCard({ state }) {
  const { data, error, loading } = state
  const s = monitoringStatus(data)
  const list = affectedVehicles(data)
  const chips = ruleChips(data?.rules)
  const checked = alertCheckText(data?.lastAlertCheckAt)
  const counts = data?.summary
  const tone = TONE_COLORS[s.tone] ?? TONE_COLORS.idle

  return (
    <section className="fu-card" aria-labelledby="fm-title" style={{ borderLeft: data ? `3px solid ${tone}` : undefined }}>
      <style>{CSS}</style>
      <div className="fm-head">
        <div className="fm-status">
          {data ? <Dot tone={s.tone} size={10} /> : <Activity size={15} aria-hidden="true" style={{ color: 'var(--c-text3)' }} />}
          <div style={{ minWidth: 0 }}>
            <h2 id="fm-title">Fuel monitoring{data ? <span style={{ color: s.tone === 'ok' || s.tone === 'idle' ? 'var(--c-text1)' : tone }}>: {s.text}</span> : null}</h2>
            <p>
              {data && counts?.total
                ? `${counts.total} fuel vehicle${counts.total === 1 ? '' : 's'} · ${counts.ok} reporting${checked ? ` · ${checked}` : ''}`
                : !data && error ? error : data ? 'Shows here once a vehicle has a fuel sensor and a calibration.' : ' '}
            </p>
          </div>
        </div>
        {data && (
          <div className="fm-chips" aria-label="Fuel alerts">
            {chips.map(c => (
              <span key={c.type} className="fm-chip" title={`${c.label} alert: ${c.text}`}
                style={c.on ? { borderColor: 'color-mix(in srgb, var(--ft-accent) 40%, transparent)', background: 'color-mix(in srgb, var(--ft-accent) 8%, transparent)' } : undefined}>
                <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: '50%', background: c.on ? 'var(--ft-accent)' : 'var(--c-text3)', opacity: c.on ? 1 : 0.5 }} />
                {c.label}: <b style={{ color: c.on ? 'var(--c-text1)' : 'var(--c-text3)' }}>{c.text}</b>
              </span>
            ))}
          </div>
        )}
      </div>
      {!data && loading && <Skeleton lines={2} label="Checking fuel monitoring…" style={{ padding: '0 16px 14px' }} />}
      {list.length > 0 && (
        <ul className="fm-list">
          {list.map(v => (
            <li key={v.vehicleId}>
              <span className="fu-pill" style={{ color: TONE_COLORS[stateTone(v.state)], background: `color-mix(in srgb, ${TONE_COLORS[stateTone(v.state)]} 12%, transparent)` }}>{stateLabel(v.state)}</span>
              <span className="fm-veh">{v.label}</span>
              <span className="fm-txt">{vehicleText(v)}</span>
              {v.level && <span className="fm-lvl">Last level {v.level.litres} L</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
