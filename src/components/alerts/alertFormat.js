/**
 * Text helpers for a server alert event (GET /api/alert-events), shared by the
 * header bell and the Notifications page.
 */

import { vehicleLabel } from '../../utils/vehicleLabel'
import { showsSpan, spanText } from '../../utils/eventSpan'

const UAE_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Dubai',
  day: '2-digit', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hour12: false,
})

/** "30 Oct 2026, 14:05" in UAE time, whatever the browser's own zone. */
export function uaeDateTime(iso) {
  const t = Date.parse(iso)
  return Number.isFinite(t) ? UAE_TIME.format(t) : ''
}

/** "Just now", "5 min ago", "3 hr ago", "2 days ago", then a UAE date. */
export function relativeTime(iso, now = Date.now()) {
  const t = typeof iso === 'number' ? iso : Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const diff = Math.max(0, now - t)
  if (diff < 60_000) return 'Just now'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} hr ago`
  if (diff < 7 * 86_400_000) {
    const d = Math.floor(diff / 86_400_000)
    return `${d} day${d === 1 ? '' : 's'} ago`
  }
  return uaeDateTime(new Date(t).toISOString()).split(',')[0]
}

/**
 * The vehicle's name NOW (utils/vehicleLabel.js): plate, fleet no., then IMEI,
 * read from the vehicle row the event points at, so a vehicle renamed after the
 * event shows its current number. The message text keeps the name it had when
 * the alert fired (it is what the e-mail and push said).
 */
export function eventVehicleName(e) {
  return e?.vehicleLabel || (e?.vehicle ? vehicleLabel(e.vehicle) : '')
}

/**
 * The message without the vehicle and driver the server folds into it.
 *
 * The engine writes "AD 123: Over speed: 130 km/h · Driver: Ali" so an email
 * reads on its own; on a card that shows the vehicle and the driver as fields
 * of their own, the same names twice is clutter. A licence message is prefixed
 * with the driver instead ("Ali (AD 123): Driving licence expires…").
 */
export function eventDetail(e) {
  let text = String(e?.message ?? '')
  const vehicle = eventVehicleName(e)
  const driver = e?.driver?.name
  if (vehicle && text.startsWith(`${vehicle}: `)) {
    text = text.slice(vehicle.length + 2)
  } else if (driver && text.startsWith(driver)) {
    const cut = text.indexOf(': ')
    if (cut !== -1) text = text.slice(cut + 2)
  }
  if (driver && text.endsWith(` · Driver: ${driver}`)) {
    text = text.slice(0, -` · Driver: ${driver}`.length)
  }
  return text
}

// Number(null) is 0, a real coordinate, so a missing value is caught first.
const coord = v => (v === null || v === undefined || v === '' ? NaN : Number(v))
function mapsAt(latV, lngV) {
  const lat = coord(latV)
  const lng = coord(lngV)
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`
}

/** Google Maps at the event's position (where it began), or null when it has none. */
export function mapsLink(e) {
  return mapsAt(e?.lat, e?.lng)
}

/** Google Maps where a lasting event ended, or null (still going on, single point, not known). */
export function endMapsLink(e) {
  return showsSpan(e?.type) && e?.endedAt ? mapsAt(e?.endLat, e?.endLng) : null
}

/**
 * "for 12 min · 3.4 km" for a lasting event that ended (client, 2026-12-02),
 * '' for one still going on or a single-point one.
 */
export function eventSpanText(e) {
  return showsSpan(e?.type) ? spanText(e) : ''
}
