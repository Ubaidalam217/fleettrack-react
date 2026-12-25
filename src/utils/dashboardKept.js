/**
 * How the Dashboard's loader results are kept on this device between visits
 * (hooks/useDashboardStats.js, utils/persistedCache.js): only the fields the
 * cards read, so a month for hundreds of vehicles fits well under the 2 MB cap.
 * Each pair is encode (to JSON-able) / decode (back to the live shape).
 */

/** 6 hours: a kept result older than this is not shown. */
export const DASH_KEPT_MAX_AGE_MS = 6 * 3600 * 1000

const rounded = (arr, places = 2) => {
  const f = 10 ** places
  return Array.from(arr ?? [], x => Math.round((Number(x) || 0) * f) / f)
}

/** A month: Map deviceId -> derived. monthFigures() reads distanceKm[day] and ignitionSec[day] only. */
export const monthCodec = {
  encode: map => [...map].map(([id, d]) => [id, rounded(d?.distanceKm), rounded(d?.ignitionSec, 0)]),
  decode: rows => (Array.isArray(rows) ? new Map(rows.map(([id, km, sec]) => [id, { distanceKm: km, ignitionSec: sec }])) : undefined),
}

/** The alert list the cards count (normalizeAlertEvents reads these fields; the vehicle only for its label). */
export const alertEventsCodec = {
  encode: ({ rows, truncated }) => ({
    truncated: !!truncated,
    rows: rows.map(e => ({
      id: e.id, occurredAt: e.occurredAt, type: e.type, severity: e.severity, readAt: e.readAt ?? null,
      title: e.title, deviceId: e.deviceId ?? null, vehicleId: e.vehicleId ?? null,
      vehicle: e.vehicle ? { id: e.vehicle.id, plateNo: e.vehicle.plateNo, fleetNo: e.vehicle.fleetNo, imei: e.vehicle.imei } : null,
    })),
  }),
  decode: v => (v && Array.isArray(v.rows) ? { rows: v.rows, truncated: !!v.truncated } : undefined),
}

const TRIP_KEYS = ['distanceKm', 'driveSec', 'idleSec', 'open', 'startTs', 'endTs', 'maxSpeed']

/** Today's trips per vehicle (tripsByVehicle): todayFigures() reads the sums, `open` and the vehicle's name. */
export const tripsCodec = {
  encode: list => list.map(v => ({
    deviceId: v.deviceId,
    vehicleId: v.vehicleId,
    trips: (v.trips ?? []).map(t => Object.fromEntries(TRIP_KEYS.filter(k => t[k] !== undefined).map(k => [k, t[k]]))),
  })),
  decode: v => (Array.isArray(v) ? v : undefined),
}

/** Expenses: the fields expenseFigures reads. */
export const expensesCodec = {
  encode: rows => rows.map(e => ({
    type: e.type, category: e.category, amount: e.amount, fromDate: e.fromDate, toDate: e.toDate, expenseDate: e.expenseDate,
    vehicle: e.vehicle ? { id: e.vehicle.id, imei: e.vehicle.imei } : null,
  })),
  decode: v => (Array.isArray(v) ? v : undefined),
}
