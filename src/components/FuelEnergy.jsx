import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts'
import { Droplet } from 'lucide-react'
import Skeleton, { ChartSkeleton } from './Skeleton'
import { useFuelDashboard, useFuelMonitoring } from '../hooks/useFuelDashboard'
import { FuelMonitorLine } from './fuel/FuelMonitorStatus'
import { dashboardView, litresText } from '../utils/fuelDashboard'

/**
 * Dashboard › Fuel & Energy (2026-12-07): the fuel used by the visible fuel vehicles over the
 * last 7 days, per day, with the fills, the drains, the average L/100 km and the vehicles that
 * used the most. The same figures as the Fuel Economy / Fuel Consumption reports and the Fuel
 * report for those days (server/src/lib/fuelDashboard.js). Under it, one line says whether fuel
 * monitoring is healthy (GET /api/fuel/monitoring), linking to Settings › Fuel. Refreshed every 5 minutes.
 */

function DayTooltip({ active, payload, isDark }) {
  if (!active || !payload?.length) return null
  const d = payload[0].payload
  const bg = isDark ? '#162035' : '#ffffff'
  const ttl = isDark ? '#ffffff' : '#1e293b'
  const bd = isDark ? '#253055' : '#e2e8f0'
  const body = isDark ? '#9ca3af' : '#64748b'
  return (
    <div style={{ background: bg, border: `1px solid ${bd}`, borderRadius: 8, padding: '8px 12px', fontSize: 11 }}>
      <p style={{ color: ttl, fontWeight: 600, marginBottom: 3 }}>{d.day} {d.label}</p>
      <p style={{ color: body, margin: '2px 0' }}>Fuel used: <strong style={{ color: ttl }}>{litresText(d.usedL)}</strong></p>
      <p style={{ color: body, margin: '2px 0' }}>Distance: <strong style={{ color: ttl }}>{Math.round(d.km).toLocaleString('en-US')} km</strong></p>
      {(d.fills > 0 || d.drains > 0) && (
        <p style={{ color: body, margin: '2px 0' }}>{d.fills} fill{d.fills === 1 ? '' : 's'} · {d.drains} drain{d.drains === 1 ? '' : 's'}</p>
      )}
    </div>
  )
}

function Message({ title, text, tone = 'var(--ft-accent)' }) {
  return (
    <div className="ft-inset" style={{ padding: '22px 16px', textAlign: 'center' }}>
      <span style={{
        width: 40, height: 40, borderRadius: 12, margin: '0 auto 10px', display: 'flex', alignItems: 'center', justifyContent: 'center',
        color: tone, background: `color-mix(in srgb, ${tone} 12%, transparent)`,
      }} aria-hidden="true"><Droplet size={18} /></span>
      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--c-text1)' }}>{title}</div>
      {text && <div style={{ fontSize: 11.5, lineHeight: 1.5, color: 'var(--c-text3)', marginTop: 4 }}>{text}</div>}
    </div>
  )
}

function Stat({ label, value, color }) {
  return (
    <div className="ft-inset" style={{ padding: '8px 10px', minWidth: 0 }}>
      <div className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: 'var(--c-text3)' }}>{label}</div>
      <div className="text-xs font-bold truncate" style={{ color: color ?? 'var(--c-text1)', marginTop: 2 }} title={value}>{value}</div>
    </div>
  )
}

export default function FuelEnergy({ isDark }) {
  const { data, error, loading, demo } = useFuelDashboard({ days: 7 })
  const monitor = useFuelMonitoring()
  const view = dashboardView(data)
  const grid = isDark ? 'rgba(37,48,85,0.6)' : 'rgba(226,232,240,0.8)'
  const tick = isDark ? '#9ca3af' : '#64748b'

  let body
  if (demo) {
    body = <Message title="Fuel figures are not available in demo mode" />
  } else if (!data && loading) {
    body = (
      <>
        <div style={{ height: 120 }}><ChartSkeleton label="Loading fuel figures…" /></div>
        <Skeleton lines={3} label="Loading fuel figures…" style={{ marginTop: 12 }} />
      </>
    )
  } else if (!data && error) {
    body = <Message title="Fuel figures could not be loaded" text={error} tone="#dc2626" />
  } else if (view.state !== 'ok') {
    body = <Message title={view.title} text={view.text} />
  } else {
    body = (
      <>
        <div className="flex items-end justify-between gap-3 mb-2">
          <div>
            <div className="text-xl font-bold leading-none" style={{ color: 'var(--c-text1)', fontVariantNumeric: 'tabular-nums' }}>{view.usedText}</div>
            <div className="text-[10px] mt-1" style={{ color: 'var(--c-text3)' }}>used · {view.kmText}</div>
          </div>
          <div className="text-right">
            <div className="text-sm font-bold leading-none" style={{ color: 'var(--c-text1)' }}>{view.rateText}</div>
            <div className="text-[10px] mt-1" style={{ color: 'var(--c-text3)' }}>average</div>
          </div>
        </div>

        <div style={{ height: 110 }} role="img" aria-label={`Fuel used per day: ${view.bars.map(b => `${b.day} ${litresText(b.usedL)}`).join(', ')}`}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={view.bars} margin={{ top: 4, right: 4, bottom: 0, left: -20 }}>
              <CartesianGrid stroke={grid} vertical={false} />
              <XAxis dataKey="day" tick={{ fontSize: 9, fill: tick }} axisLine={false} tickLine={false} />
              <YAxis width={34} tick={{ fontSize: 9, fill: tick }} axisLine={false} tickLine={false} allowDecimals={false} />
              <Tooltip cursor={{ fill: 'color-mix(in srgb, var(--ft-accent) 8%, transparent)' }} content={<DayTooltip isDark={isDark} />} />
              <Bar dataKey="usedL" name="Fuel used (L)" fill="var(--ft-accent)" radius={[4, 4, 0, 0]} maxBarSize={22} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>

        <div className="grid grid-cols-2 gap-2 mt-3">
          <Stat label="Fills" value={view.fillsText} />
          <Stat label="Drains" value={view.drainsText} color={view.hasDrains ? '#dc2626' : undefined} />
        </div>

        {view.top.length > 0 && (
          <div className="mt-3">
            <div className="text-[10px] font-semibold uppercase tracking-wide mb-1.5" style={{ color: 'var(--c-text3)' }}>Top vehicles</div>
            <ol className="space-y-1.5" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
              {view.top.map((v, i) => (
                <li key={v.id} className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex items-center gap-2 min-w-0" style={{ color: 'var(--c-text2)' }}>
                    <span className="text-[10px] font-bold shrink-0" style={{ color: 'var(--c-text3)', width: 12 }}>{i + 1}</span>
                    <span className="truncate" title={v.label}>{v.label}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="font-bold" style={{ color: 'var(--c-text1)' }}>{v.usedText}</span>
                    {v.rateText && <span className="text-[10px] ml-1.5" style={{ color: 'var(--c-text3)' }}>{v.rateText}</span>}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </>
    )
  }

  return (
    <div className="ft-card">
      <div style={{ marginBottom: 12 }}>
        <h3 className="ft-card-title">Fuel &amp; Energy</h3>
        <p className="ft-card-sub">{view.state === 'ok' ? `Fuel used, last 7 days · ${view.vehiclesText}` : 'Fuel used, last 7 days'}</p>
      </div>
      {body}
      {!demo && <FuelMonitorLine data={monitor.data} />}
    </div>
  )
}
