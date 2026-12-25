/**
 * What the vehicle panel's Sensors tab shows besides fuel and temperature
 * history (client, 2026-12-25: "Sensors should show temperature and all the
 * other data the device sends"). Pure: no React, no fetch.
 *
 * A group is { id, title, rows: [{ label, value, color? }] }. A row's value is
 * a text or null (the card shows "—"); a group is returned only when at least
 * one of its rows has a value, so a vehicle never gets an empty section and
 * nothing is invented.
 */

import { fuelText } from './uffizioLive'
import { probeTemperature } from './sensorReadings'

const fin = v => typeof v === 'number' && Number.isFinite(v)
const unit = (n, u, digits = 1) => (fin(n) ? `${Number(n.toFixed(digits))}${u}` : null)
const onOff = (b, yes = 'On', no = 'Off') => (b === true ? yes : b === false ? no : null)
const blank = v => v === null || v === undefined || (typeof v === 'string' && /^(|--|-|null|n\/a|na|undefined)$/i.test(v.trim()))

/** "ExternalVolt" / "ble_temp_2" → "External volt" / "Ble temp 2". */
export function humaniseKey(key) {
  const s = String(key ?? '')
    .replace(/[_.]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
  return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : ''
}

// The fields the Vehicle data card already reads from the row: never listed twice as "other".
const CONSUMED = new Set([
  'imeino', 'imei', 'latitude', 'longitude', 'speed', 'ign', 'odometer', 'externalvolt', 'location', 'datetime',
  'gpsactualtime', 'ibutton/rfid', 'ibutton', 'rfid', 'driver_first_name', 'driver_middle_name', 'driver_last_name',
  'fuel', 'angle', 'course', 'status', 'battery_percentage', 'temperature', 'temperature1', 'sos', 'power',
  'satellite_count', 'vehicletype', 'vehicle_name', 'vehicle_no', 'devicemodel', 'company', 'branch',
])

// Which raw fields are readings of a sensor, and which group they belong to.
const TEMPERATURE_KEY = /temp|humid/i
const POWER_KEY = /volt|batt|charg|^power|ac_?power/i
const ENGINE_KEY = /rpm|coolant|engine|throttle|pto|brake|gear|load/i
const INPUT_KEY = /^(din|dout|di|do|ain|aout)[\s_.\-]*\d*$|input|output|digital|analog|door|seat|belt|ac$|^ac[\s_]|panic|tamper|immobil|alarm|harsh|crash|lock|cover|sensor|weight/i

function rawValueText(v) {
  if (blank(v)) return null
  if (typeof v === 'boolean') return v ? 'On' : 'Off'
  if (typeof v === 'number') return Number.isFinite(v) ? String(Number.isInteger(v) ? v : +v.toFixed(3)) : null
  if (typeof v === 'string') return v.trim()
  if (Array.isArray(v) || typeof v === 'object') {
    try { const s = JSON.stringify(v); return s === '[]' || s === '{}' ? null : s } catch { return null }
  }
  return null
}

/**
 * The other readings a row carries (everything not already in the card), grouped:
 * { temperature, power, engine, inputs } each a list of { label, value }.
 */
export function extraReadings(raw) {
  const out = { temperature: [], power: [], engine: [], inputs: [] }
  for (const [key, value] of Object.entries(raw ?? {})) {
    if (CONSUMED.has(key.toLowerCase())) continue
    const text = rawValueText(value)
    if (text === null) continue
    const row = { label: humaniseKey(key), value: text }
    if (TEMPERATURE_KEY.test(key)) out.temperature.push(row)
    else if (ENGINE_KEY.test(key)) out.engine.push(row)
    else if (POWER_KEY.test(key)) out.power.push(row)
    else if (INPUT_KEY.test(key)) out.inputs.push(row)
  }
  for (const list of Object.values(out)) list.sort((a, b) => a.label.localeCompare(b.label))
  return out
}

const keep = groups => groups.filter(g => g.rows.some(r => r.value !== null && r.value !== undefined))

/**
 * Sensor groups of a vehicle whose data comes from the periodic feed (the live
 * row: v.uffizio, plus v.temperature and v.ignition).
 */
export function periodicSensorGroups(v) {
  const u = v?.uffizio ?? {}
  const raw = u.raw ?? {}
  const extra = extraReadings(raw)

  // Every fuel port the row carries; the first line is the calibrated / newest one.
  const ports = (Array.isArray(raw.Fuel) ? raw.Fuel : [])
    .map(f => ({ port: String(f?.port_name ?? '').trim() || 'Fuel', value: f?.value }))
    .filter(p => !blank(p.value) && Number.isFinite(Number(p.value)))
  const fuelRows = [{ label: 'Fuel', value: fuelText(u.fuel) }]
  if (ports.length > 1) for (const p of ports) fuelRows.push({ label: `Fuel · ${p.port}`, value: `${Number(p.value)} raw` })

  // "analog 2 : 85.16" style text of a second probe, when it says more than the number.
  const tempText = rawValueText(raw.Temperature)
  const tempRows = [
    { label: 'Temperature', value: unit(v?.temperature, ' °C', 1) },
    ...(tempText && !/^-?\d+(\.\d+)?$/.test(tempText) ? [{ label: 'Temperature input', value: tempText }] : []),
    ...extra.temperature.filter(r => !/^temperature ?1$/i.test(r.label)),
  ]

  return keep([
    { id: 'fuel', title: 'Fuel', rows: fuelRows },
    { id: 'temperature', title: 'Temperature', rows: tempRows },
    {
      id: 'power', title: 'Power & battery',
      rows: [
        { label: 'External voltage', value: unit(u.externalVolt, ' V', 2) },
        { label: 'Battery', value: unit(u.batteryPct, ' %', 0) },
        { label: 'Main power', value: onOff(u.power) },
        ...extra.power,
      ],
    },
    {
      id: 'engine', title: 'Engine & odometer',
      rows: [
        { label: 'Ignition (IGN)', value: onOff(v?.ignition) },
        { label: 'Odometer', value: unit(u.odometerKm, ' km', 1) },
        ...extra.engine,
      ],
    },
    {
      id: 'inputs', title: 'Inputs & alarms',
      rows: [
        { label: 'SOS', value: onOff(u.sos, 'Pressed', 'No'), color: u.sos ? '#ef4444' : undefined },
        { label: 'Satellites', value: fin(u.satellites) ? String(u.satellites) : null },
        ...extra.inputs,
      ],
    },
  ])
}

/** The newest non-null value of each field over `messages` (oldest first). */
export function latestFields(messages) {
  const out = {}
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i--) {
    for (const [k, val] of Object.entries(messages[i] ?? {})) {
      if (!(k in out) && val !== null && val !== undefined) out[k] = val
    }
  }
  return out
}

/**
 * Sensor groups of a tracker that reports every field (messages = today's, in
 * the Flespi shape). Fuel and the temperature history have their own sections
 * in the tab; this adds the probes one by one, voltages, ignition, odometer,
 * RPM and the digital inputs the tracker last reported.
 */
export function trackerSensorGroups(messages, v) {
  const f = latestFields(messages)
  const probes = [1, 2, 3, 4].map(n => ({ n, t: probeTemperature(f, n) })).filter(p => p.t !== null)
  const probeRows = probes.length > 1
    ? probes.map(p => ({ label: `Probe ${p.n} temperature`, value: unit(p.t, ' °C', 1) }))
    : []
  const humidity = [1, 2, 3, 4]
    .filter(n => probeTemperature(f, n) !== null)
    .map(n => ({ label: `Probe ${n} humidity`, value: unit(f[`ble.sensor.humidity.${n}`], ' %', 0) }))
  const mileage = fin(f['vehicle.mileage']) ? f['vehicle.mileage'] : null
  const coolant = fin(f['can.engine.coolant.temperature']) && f['can.engine.coolant.temperature'] !== 0 ? f['can.engine.coolant.temperature'] : null
  const rpm = fin(f['can.engine.rpm']) && f['can.engine.rpm'] > 0 ? f['can.engine.rpm'] : null
  const digital = Object.keys(f)
    .filter(k => /^(din|dout)(\.\d+)?$/.test(k) || /^ble\.sensor\.magnet\.status\.\d+$/.test(k))
    .sort()
    .map(k => ({ label: /magnet/.test(k) ? `Contact sensor ${k.split('.').pop()}` : `${k.startsWith('din') ? 'Digital input' : 'Digital output'}${k.includes('.') ? ` ${k.split('.').pop()}` : ''}`, value: rawValueText(f[k]) }))

  return keep([
    { id: 'probes', title: 'Temperature probes', rows: [...probeRows, ...(probeRows.length ? humidity : [])] },
    {
      id: 'power', title: 'Power & battery',
      rows: [
        { label: 'External voltage', value: unit(f['external.powersource.voltage'], ' V', 2) },
        { label: 'Battery voltage', value: unit(f['battery.voltage'], ' V', 2) },
        { label: 'Battery level', value: unit(f['battery.level'], ' %', 0) },
      ],
    },
    {
      id: 'engine', title: 'Engine & odometer',
      rows: [
        { label: 'Ignition (IGN)', value: onOff(typeof f['engine.ignition.status'] === 'boolean' ? f['engine.ignition.status'] : v?.ignition) },
        { label: 'Odometer', value: unit(mileage, ' km', 1) },
        { label: 'Engine RPM', value: unit(rpm, ' rpm', 0) },
        { label: 'Coolant temperature', value: unit(coolant, ' °C', 0) },
      ],
    },
    { id: 'inputs', title: 'Inputs', rows: digital },
  ])
}

/**
 * The edit entry of a vehicle in the panel's toolbar: who may use it and what
 * the button says otherwise. `canWrite` is the Vehicle page's own right
 * (usePageAccess('vehicle').canWrite: role + the user's screen permission);
 * `shared` is a vehicle shown here from another Business Group (its owner keeps
 * the edits); `loading` is the first load of the register.
 */
export function editAccess({ canWrite, shared, loading }) {
  if (loading) return { enabled: false, hint: 'Loading…' }
  if (shared) return { enabled: false, hint: 'This vehicle belongs to another Business Group. Only its owner can edit it.' }
  if (!canWrite) return { enabled: false, hint: 'You do not have permission to edit vehicles.' }
  return { enabled: true, hint: 'Edit this vehicle’s registration' }
}

/** The Settings link that opens one vehicle's edit form. */
export const vehicleEditPath = registerId => `/settings/vehicle?edit=${encodeURIComponent(registerId)}`
