/** Fuel figures as the pages show them (pure). */

const nf = (v, d) => Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })

/** 123.456 → "123.5 L"; null → "—". */
export const fmtLitres = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '—' : `${nf(v, d)} L`)

/** A raw sensor value, as sent: 3796 → "3,796". */
export const fmtRaw = v => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '—' : nf(v, Number.isInteger(Number(v)) ? 0 : 1))

/** 25 of a 45 L tank → "56% of the 45 L tank"; '' without a usable tank. */
export const tankShareText = (litres, tank) => (Number(tank) > 0 && Number.isFinite(Number(litres)) ? `${Math.round((Number(litres) / Number(tank)) * 100)}% of the ${nf(tank, Number.isInteger(Number(tank)) ? 0 : 1)} L tank` : '')

/**
 * Why a reading has no litres, in plain words. A vehicle with no calibration just shows what the
 * sensor sends (client, 2026-12-24: "show the value all the time, even raw"): no "not calibrated".
 */
export function flagText(flag) {
  switch (flag) {
    case 'out_of_range': return 'Outside the calibration — not converted'
    case 'no_calibration': return 'Raw sensor value'
    case 'no_tank': return 'Tank capacity missing'
    case 'other_port': return 'Not the calibrated port'
    case 'clamped': return 'At the end of the table'
    case 'no_reading': return 'No reading (the sensor sends 0)'
    default: return ''
  }
}

/** How old a time is: "just now", "12 min ago", "3 h ago", "2 days ago"; '' without a time. */
export function ageText(ts, nowMs = Date.now()) {
  const t = ts ? new Date(ts).getTime() : NaN
  if (!Number.isFinite(t)) return ''
  const min = Math.max(0, Math.round((nowMs - t) / 60_000))
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  if (h < 48) return `${h} h ago`
  return `${Math.round(h / 24)} days ago`
}

/**
 * A CAN port whose newest value is "no reading" (a 0 while parked, src/utils/fuelEvents.js rule 0)
 * shows its last real reading instead: "Last real reading, 25 min ago · no reading since then".
 */
export const lastRealText = p => (p?.noReadingSince ? `Last real reading, ${ageText(p.ts)} · no reading since then (0 is not shown as a level)` : '')
