/**
 * Dashboard › Fuel & Energy (2026-12-07): what the card shows from GET /api/fuel/dashboard
 * (server/src/lib/fuelDashboard.js). Pure, so it is tested without rendering.
 */

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const fin = v => typeof v === 'number' && Number.isFinite(v)
const nf = (v, d) => Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })

/** 1234.56 → "1,234.6 L"; whole numbers of 1000 L and more without the decimal; null → "—". */
export function litresText(v) {
  if (!fin(v)) return '—'
  return `${nf(v, Math.abs(v) >= 1000 ? 0 : 1)} L`
}

/** "2026-12-07" → { day: "Mon", label: "7 Dec" } (the date is a UAE day key, read as a calendar day). */
export function dayParts(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date ?? ''))
  if (!m) return { day: '', label: '' }
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  return { day: DAY_NAMES[d.getUTCDay()], label: `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}` }
}

/** The bars of the chart: one per day, oldest first, litres used (0 for a day without any). */
export function dayBars(days) {
  return (Array.isArray(days) ? days : []).map(d => ({
    date: d.date,
    ...dayParts(d.date),
    usedL: fin(d.usedL) ? d.usedL : 0,
    km: fin(d.km) ? d.km : 0,
    fills: fin(d.fills) ? d.fills : 0,
    drains: fin(d.drains) ? d.drains : 0,
  }))
}

/** "3 fills · 420 L", "1 drain · 18 L", "None". */
export function eventsText(count, litres, one, many) {
  const n = fin(count) ? count : 0
  if (!n) return 'None'
  return `${n} ${n === 1 ? one : many} · ${litresText(litres)}`
}

/**
 * The card's state and texts.
 *   'empty'   no vehicle has a fuel calibration (nothing to measure yet)
 *   'nodata'  calibrated vehicles, but no reading and no litres in the period
 *   'ok'      figures to show
 */
export function dashboardView(data) {
  if (!data) return { state: 'loading' }
  const t = data.totals ?? {}
  if (!data.fuelVehicles) {
    return { state: 'empty', title: 'No fuel vehicles yet', text: 'Fuel use shows here once a vehicle’s fuel sensor is calibrated in Settings › Fuel.' }
  }
  const anything = data.vehicles > 0 || (fin(t.usedL) && t.usedL > 0) || (fin(t.fillL) && t.fillL > 0) || (fin(t.drainL) && t.drainL > 0)
  if (!anything) {
    return { state: 'nodata', title: 'No fuel readings in this period', text: `${data.fuelVehicles} fuel vehicle${data.fuelVehicles === 1 ? '' : 's'}, nothing measured in the last ${data.days?.length || 7} days.` }
  }
  return {
    state: 'ok',
    usedText: litresText(t.usedL ?? 0),
    rateText: fin(t.lPer100km) ? `${nf(t.lPer100km, 1)} L/100 km` : '—',
    kmText: fin(t.km) ? `${nf(t.km, 0)} km` : '—',
    fillsText: eventsText(t.fills, t.fillL, 'fill', 'fills'),
    drainsText: eventsText(t.drains, t.drainL, 'drain', 'drains'),
    hasDrains: fin(t.drains) && t.drains > 0,
    vehiclesText: `${data.vehicles} of ${data.fuelVehicles} fuel vehicle${data.fuelVehicles === 1 ? '' : 's'}`,
    bars: dayBars(data.days),
    top: (data.top ?? []).slice(0, 5).map(v => ({
      id: v.vehicleId, label: v.label, usedText: litresText(v.usedL),
      rateText: fin(v.lPer100km) ? `${nf(v.lPer100km, 1)} L/100 km` : '',
    })),
  }
}
