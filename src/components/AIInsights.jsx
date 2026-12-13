import { useNotifications } from '../hooks/useNotifications'
import { IS_REAL } from '../data/mode'
import { computeAtRisk } from '../utils/fleetAnalytics'
import { recentOfType } from '../utils/dashboardStats'

const LAST_HOUR = 60 * 60 * 1000
const LAST_24H  = 24 * 60 * 60 * 1000

// Visual style palette keyed by insight type
const STYLES = {
  critical: {
    bg: 'rgba(239,68,68,0.15)',    heroBg: 'rgba(248,113,113,0.15)',
    border: 'rgba(239,68,68,0.2)', heroBorder: 'rgba(248,113,113,0.25)',
    titleColor: '#dc2626',         heroTitleColor: '#f87171',
  },
  warning: {
    bg: 'rgba(245,158,11,0.15)',   heroBg: 'rgba(251,191,36,0.15)',
    border: 'rgba(245,158,11,0.2)', heroBorder: 'rgba(251,191,36,0.25)',
    titleColor: '#d97706',          heroTitleColor: '#fbbf24',
  },
  success: {
    bg: 'rgba(34,197,94,0.12)',    heroBg: 'rgba(74,222,128,0.15)',
    border: 'rgba(34,197,94,0.2)', heroBorder: 'rgba(74,222,128,0.25)',
    titleColor: '#16a34a',         heroTitleColor: '#4ade80',
  },
  info: {
    bg: 'color-mix(in srgb, var(--ft-accent) 15%, transparent)',    heroBg: 'rgba(96,165,250,0.15)',
    border: 'color-mix(in srgb, var(--ft-accent) 20%, transparent)', heroBorder: 'rgba(96,165,250,0.25)',
    titleColor: 'var(--ft-accent)',  heroTitleColor: '#8fd087',
  },
}

const ICONS = {
  critical: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="#ef4444">
      <path fillRule="evenodd" clipRule="evenodd" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 11a1 1 0 01-1-1V8a1 1 0 012 0v4a1 1 0 01-1 1zm1 4a1 1 0 11-2 0 1 1 0 012 0z"/>
    </svg>
  ),
  warning: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="#f59e0b">
      <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/>
    </svg>
  ),
  success: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#22c55e" strokeWidth="2.5" strokeLinecap="round">
      <polyline points="20 6 9 17 4 12"/>
    </svg>
  ),
  info: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
      <path d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" stroke="var(--ft-accent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  ),
}

/**
 * Over-speed and idle events as `{ vehicleName }`, newest first. Real mode:
 * the server alert engine's events (types `overspeed` and `idle`, at each
 * rule's own limit), the same list as the bell. Mock mode: the browser
 * engine's stored alerts (`overspeed`, `high_idle`).
 */
function eventsOf(kind, windowMs, alerts, stats, now) {
  if (IS_REAL) return recentOfType(stats?.alerts?.events, kind, windowMs, now)
  const ruleId = kind === 'idle' ? 'high_idle' : kind
  return alerts.filter(n => n.ruleId === ruleId && now - n.timestamp < windowMs)
}

/** Real mode: is the alert history in ('ready'), loading ('pending') or unreadable ('failed')? */
function alertsStateOf(stats) {
  if (!IS_REAL) return 'ready'
  if (stats?.alerts === undefined) return 'pending'
  return stats.alerts === null ? 'failed' : 'ready'
}

// Every insight is read off recorded data: the alert events, the live feed and
// the Dashboard's figures (hooks/useDashboardStats.js). None is a template.
// Priority: 0 = critical, 1 = warning, 2 = info/success
function buildInsights(alerts, fleetData, stats) {
  const now      = Date.now()
  const vehicles = fleetData?.vehicles ?? []
  const atRisk   = computeAtRisk(vehicles)

  const pool = []

  // ── Critical: overspeed events in the last 24 hours ───────────────────────
  const overspeedAlerts = eventsOf('overspeed', LAST_24H, alerts, stats, now)
  if (overspeedAlerts.length > 0) {
    const first = overspeedAlerts[0]
    const count = overspeedAlerts.length
    pool.push({
      priority: 0,
      type: 'critical',
      title: 'Overspeed Alert',
      desc: `${count} overspeed event${count > 1 ? 's' : ''} in the last 24 hours.${first.vehicleName ? ` Most recent: ${first.vehicleName}.` : ''}`,
    })
  }

  // ── Warning: vehicles at risk (offline or unresponsive) ───────────────────
  if (atRisk > 0) {
    pool.push({
      priority: 1,
      type: 'warning',
      title: 'Vehicles At Risk',
      desc: `${atRisk} vehicle${atRisk > 1 ? 's have' : ' has'} not reported for over 30 minutes. Check ${atRisk > 1 ? 'their' : 'its'} power and GPS connection.`,
    })
  }

  // ── Warning: high idle detected in the last hour ──────────────────────────
  // Only shown when NOT already crowded by critical + at-risk warnings
  const idleAlerts = eventsOf('idle', LAST_HOUR, alerts, stats, now)
  if (idleAlerts.length > 0) {
    const first = idleAlerts[0]
    const count = idleAlerts.length
    pool.push({
      priority: 1,
      type: 'warning',
      title: 'High Idle Time Detected',
      desc: `${first.vehicleName || 'A vehicle'} engine running without movement (${count} event${count > 1 ? 's' : ''} in the last hour).`,
    })
  }

  // ── Warning: reminders past their due point (Reminders module) ───────────
  const overdue = stats?.maintenance?.overdueVehicles ?? 0
  if (overdue > 0) {
    pool.push({
      priority: 1,
      type: 'warning',
      title: 'Service Overdue',
      desc: `${overdue} vehicle${overdue > 1 ? 's have' : ' has'} an overdue reminder. See Reports › Reminder Status.`,
    })
  }

  // ── Warning: much of today's engine time spent standing ─────────────────
  const eff = stats?.efficiency
  const idleH = (stats?.today?.idleSec ?? 0) / 3600
  if (eff != null && eff < 75 && idleH >= 1) {
    pool.push({
      priority: 1,
      type: 'warning',
      title: 'Idling Today',
      desc: `${100 - eff}% of today's engine-on time (${idleH.toFixed(1)} h) was spent standing still.`,
    })
  }

  // Sort by priority so critical surfaces first
  pool.sort((a, b) => a.priority - b.priority)

  // ── All clear: shown only when nothing is wrong ────────────────────────────
  // …and only once the alert history is in: while it loads (undefined) or when
  // it could not be read (null) "All Systems Normal" would be a guess.
  const alertsState = alertsStateOf(stats)
  if (pool.length === 0 && alertsState !== 'ready') {
    pool.push(alertsState === 'pending'
      ? { priority: 2, type: 'info', title: 'Checking your fleet', desc: 'Reading the latest alerts…' }
      : { priority: 2, type: 'info', title: 'Alerts unavailable', desc: 'The latest alerts could not be read just now. They will show here once they load.' })
  } else if (pool.length === 0) {
    pool.push({
      priority: 2,
      type: 'success',
      title: 'All Systems Normal',
      desc: 'No overspeed, idle, overdue-service or connectivity issues right now.',
    })
  }

  // ── Info: how the month compares with last month (same days) ─────────────
  const change = stats?.distanceChange
  if (pool.length < 3 && change != null && stats?.month) {
    pool.push({
      priority: 2,
      type: 'info',
      title: 'Distance This Month',
      desc: `${Math.round(stats.month.totalKm).toLocaleString()} km so far, ${Math.abs(change)}% ${change >= 0 ? 'more' : 'less'} than the same days last month.`,
    })
  }

  // ── Info: today's driving so far ──────────────────────────────────────────
  const today = stats?.today
  if (pool.length < 3 && today) {
    pool.push({
      priority: 2,
      type: 'info',
      title: 'Today So Far',
      desc: today.trips
        ? `${today.vehiclesMoved} vehicle${today.vehiclesMoved === 1 ? '' : 's'} drove ${today.km.toFixed(1)} km in ${today.trips} trip${today.trips === 1 ? '' : 's'}${today.inProgress ? `; ${today.inProgress} still on the road` : ''}.`
        : 'No vehicle has driven yet today.',
    })
  }

  return pool.slice(0, 3)
}

export default function AIInsights({ heroMode = false, fleetData, stats }) {
  const { alerts } = useNotifications()
  const insights   = buildInsights(alerts, fleetData, stats)

  const actionable = insights.filter(i => i.type === 'critical' || i.type === 'warning').length

  const badgeColor = actionable > 0
    ? {
        color:      heroMode ? '#fca5a5'              : '#dc2626',
        background: heroMode ? 'rgba(252,165,165,0.15)' : 'rgba(239,68,68,0.1)',
        border:     heroMode ? '1px solid rgba(252,165,165,0.25)' : '1px solid rgba(239,68,68,0.2)',
      }
    : {
        color:      heroMode ? '#8fd087'              : 'var(--ft-accent)',
        background: heroMode ? 'rgba(147,197,253,0.15)' : 'color-mix(in srgb, var(--ft-accent) 10%, transparent)',
        border:     heroMode ? '1px solid rgba(147,197,253,0.25)' : '1px solid color-mix(in srgb, var(--ft-accent) 20%, transparent)',
      }

  return (
    <div className={heroMode ? 'ft-glass' : 'ft-card'} style={heroMode ? { padding: 18 } : undefined}>
      <div className="ft-card-head">
        <div>
          <h3
            className="ft-card-title"
            style={heroMode ? { color: '#ffffff' } : undefined}
          >
            AI Insights
          </h3>
          <p
            className="ft-card-sub"
            style={heroMode ? { color: 'rgba(255,255,255,0.6)' } : undefined}
          >
            From your fleet's own data
          </p>
        </div>
        <span className="rounded-full px-2 py-0.5 text-[10px] font-bold shrink-0" style={badgeColor}>
          {actionable > 0 ? `${actionable} alert${actionable > 1 ? 's' : ''}` : alertsStateOf(stats) === 'ready' ? 'all clear' : alertsStateOf(stats) === 'pending' ? 'checking' : 'no data'}
        </span>
      </div>

      <div className="flex flex-col gap-3 flex-1">
        {insights.map((ins, idx) => {
          const s = STYLES[ins.type]
          return (
            <div
              key={idx}
              className="p-3 flex items-center"
              style={{
                background: heroMode ? s.heroBg : 'var(--ft-inset)',
                border: `1px solid ${heroMode ? s.heroBorder : s.border}`,
                borderRadius: 'var(--ft-radius-inner)',
                /* Share the card height evenly so the list fills the row
                   rather than stacking at the top. */
                flex: '1 1 0',
              }}
            >
              <div className="flex items-start gap-2.5">
                <div
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
                  style={{ background: heroMode ? s.heroBg : s.bg }}
                >
                  {ICONS[ins.type]}
                </div>
                <div>
                  <div
                    className="text-xs font-semibold mb-0.5"
                    style={{ color: heroMode ? s.heroTitleColor : s.titleColor }}
                  >
                    {ins.title}
                  </div>
                  <div
                    className="text-[10px] leading-relaxed"
                    style={{ color: heroMode ? 'rgba(255,255,255,0.62)' : 'var(--c-text3)' }}
                  >
                    {ins.desc}
                  </div>
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
