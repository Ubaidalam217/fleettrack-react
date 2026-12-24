/**
 * Fuel (client, 2026-11-24): the Uffizio fuel-vehicle feed
 * (server/src/routes/uffizio.js). Real mode only — the feed and the readings
 * live on the server.
 */

import { request } from './http.js'

export const fetchUffizioStatus = () => request('/api/uffizio/status')
export const pollUffizio = () => request('/api/uffizio/poll', { method: 'POST', body: {} })
export const testUffizio = () => request('/api/uffizio/test', { method: 'POST', body: {} })
/** An Uffizio vehicle removed in FleetmaxX, back again: { id, plateNo, status }. */
export const restoreUffizioVehicle = id => request(`/api/uffizio/vehicles/${encodeURIComponent(id)}/restore`, { method: 'POST', body: {} })

// ── calibrations (server/src/routes/fuel.js) ────────────────────────────────

export const fetchFuelOverview = () => request('/api/fuel/overview')
export const fetchVehicleFuel = vehicleId => request(`/api/fuel/vehicles/${encodeURIComponent(vehicleId)}`)
/** body: { vehicleIds, method, port, tankCapacityL, points, fileName, note } */
export const applyFuelCalibration = body => request('/api/fuel/calibrations', { method: 'POST', body })
export const removeFuelCalibration = id => request(`/api/fuel/calibrations/${encodeURIComponent(id)}`, { method: 'DELETE' })
/**
 * Each vehicle's own fuel limits (2026-11-30): body { vehicleIds, fillThresholdL?, drainThresholdL?,
 * expectedLPer100Km?, tolerancePct?, noFuelSensor? (true / false, needs an expected value) }; a field
 * left out is not changed, null clears it.
 */
export const saveFuelLimits = body => request('/api/fuel/limits', { method: 'PUT', body })
/** "Import the last 2 days" of a Flespi vehicle's fuel readings: { added, source, error?, skipped? }. */
export const backfillVehicleFuel = vehicleId => request(`/api/fuel/vehicles/${encodeURIComponent(vehicleId)}/backfill`, { method: 'POST', body: {} })

/**
 * One vehicle's fuel over a period (<= 31 days): { vehicleId, label, calibrated, unit, port, calibration,
 * series: [{ ts, v }], events, summary, latest } — the Fuel report's entry plus the newest reading.
 * Used by the vehicle panel's Fuel Monitoring and the Replay fuel line.
 */
export const fetchFuelSeries = ({ vehicleId, from, to }) => request('/api/fuel/series', { query: { vehicleId, from, to } })

/**
 * The Fuel report: { from, to, threshold, vehicles: [...] } (server/src/lib/fuel.js buildFuelReport).
 * `threshold` empty = each vehicle's own (else Auto); typed = for all vehicles.
 * `estimated`: also list the vehicles marked "No fuel sensor" (Fuel Consumption shows their estimated litres).
 */
export const fetchFuelReport = ({ from, to, vehicleIds, threshold, allowance, estimated }) =>
  request('/api/fuel/report', { query: { from, to, vehicleIds: vehicleIds?.length ? vehicleIds.join(',') : undefined, threshold, allowance: allowance || undefined, estimated: estimated ? '1' : undefined } })

/**
 * The Dashboard's Fuel & Energy card (server/src/lib/fuelDashboard.js): { from, to, days: [{ date,
 * usedL, fillL, drainL, km }], vehicles, fuelVehicles, totals: { usedL, fillL, drainL, km, lPer100km },
 * top: [{ vehicleId, label, usedL, lPer100km }], updatedAt } over the last `days` UAE days.
 */
export const fetchFuelDashboard = ({ days = 7, signal } = {}) => request('/api/fuel/dashboard', { query: { days }, signal })

/**
 * Is fuel monitoring healthy? (server/src/lib/fuelMonitoring.js): { checkedAt, summary: { total, ok,
 * delayed, silent, faulty, noCalibration }, vehicles: [{ vehicleId, label, state, detail, lastReadingAt,
 * ageMin, level: { litres, at }|null, fault: { since, text }|null }], rules: [{ type, on, active, total,
 * litres, percent }], lastAlertCheckAt }.
 */
export const fetchFuelMonitoring = ({ signal } = {}) => request('/api/fuel/monitoring', { signal })

/**
 * The fuel of trips of one vehicle: `windows` [{ from, to }] in unix seconds (the Trip reports'
 * trips). Resolves { vehicleId, calibrated, windows: [{ startL, endL, fills, drains, refillL, drainL,
 * consumedL, faulty } | null] } in the same order.
 */
export const fetchTripFuel = ({ vehicleId, windows, threshold }) =>
  request('/api/fuel/trips', { query: { vehicleId, windows: windows.map(w => `${Math.floor(w.from)}-${Math.ceil(w.to)}`).join(','), threshold: threshold || undefined } })
