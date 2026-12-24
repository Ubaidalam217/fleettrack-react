import { useEffect, useMemo, useState } from 'react'
import { useCompanies, useVehicles } from '../data/settings'
import { IS_REAL } from '../data/mode'
import { fetchFuelReport } from '../data/fuel'
import { vehicleLabel } from '../utils/vehicleLabel'
import { formatPrintDate } from '../utils/movementReport'
import { reverseGeocodeMany, geocodeKey, shortenAddress } from '../utils/geocode'
import { handleApiError } from '../pages/settings/pageChrome'
import { useTripFuel } from './useTripFuel'
import { useScopedSelectionLabel, useSettingsRowOf } from './useVehicleScope'
import { MAX_DAYS, dayStartMs, presetDays } from '../utils/fuelReportKit'

/**
 * The data side the three Fuel reports share (Fuel Level, Fill & Drain, Fuel Consumption;
 * client, 2026-11-30: three reports, each with its own options): the filters (vehicles,
 * period, and the threshold / allowance where a report has them), the server's fuel report
 * (GET /api/fuel/report: series, events, faults, summary), and, only when asked, the trips
 * with their fuel and the addresses of the places. A page loads only what it needs:
 *
 *   trips:  true  the Trip reports' trips of every vehicle (Fuel Consumption only)
 *   places: 'events' | 'trips' | null  what to reverse-geocode (Fill & Drain: the events,
 *           Fuel Consumption: the trips' ends, Fuel Level: nothing)
 *
 * Nothing runs until Generate.
 */
export function useFuelReport({ trips = false, places = null, push }) {
  const companies = useCompanies()
  const settingsVehicles = useVehicles()
  const now = useMemo(() => new Date(), [])
  const [preset, setPreset] = useState('today')
  const [from, setFrom] = useState(() => presetDays('today', now).from)
  const [to, setTo] = useState(() => presetDays('today', now).to)
  // Empty = each vehicle's own threshold (else Auto); a number = for all vehicles, this run only.
  const [threshold, setThreshold] = useState('')
  const [allowance, setAllowance] = useState('0')
  const [selectedIds, setSelectedIds] = useState([]) // nothing until the user picks; null = every fuel vehicle
  const [report, setReport] = useState(null)
  const [loading, setLoading] = useState(false)

  // The live device of each vehicle, for its trips: a Flespi device id, or "uffizio:<id>".
  const deviceOf = id => {
    const v = (settingsVehicles ?? []).find(x => String(x.id) === String(id))
    if (!v) return null
    if (v.dataSource === 'UFFIZIO') return `uffizio:${v.id}`
    return v.flespiDeviceId != null && v.flespiDeviceId !== '' ? Number(v.flespiDeviceId) : null
  }

  const vehicles = useMemo(() => (settingsVehicles ?? [])
    .map(v => ({ id: String(v.id), label: vehicleLabel(v) || String(v.id), company: companies.find(c => String(c.id) === String(v.companyId))?.name ?? '', fuel: v.dataSource === 'UFFIZIO' }))
    .sort((a, b) => (b.fuel - a.fuel) || a.label.localeCompare(b.label)), [settingsVehicles, companies])
  const allSelected = selectedIds === null
  // The Settings row of a listed vehicle, for its company / group / branch (the company picker).
  const rowOf = useSettingsRowOf()
  const plainLabel = allSelected ? 'All fuel vehicles' : selectedIds.length === 0 ? 'Select vehicles'
    : selectedIds.length === 1 ? (vehicles.find(v => v.id === selectedIds[0])?.label ?? '1 vehicle') : `${selectedIds.length} vehicles`
  // 'Al Jaber Leasing (11)' when the vehicles chosen are one company's.
  const selectionLabel = useScopedSelectionLabel(plainLabel, vehicles, selectedIds ?? [], allSelected, rowOf)
  const toggleVehicle = id => setSelectedIds(prev => {
    const base = prev ?? []
    return base.includes(id) ? base.filter(x => x !== id) : [...base, id]
  })

  const applyPreset = key => {
    setPreset(key)
    const r = presetDays(key)
    if (r) { setFrom(r.from); setTo(r.to) }
  }
  const thresholdNum = threshold.trim() === '' ? null : Number(threshold)
  const thresholdOk = thresholdNum === null || (Number.isFinite(thresholdNum) && thresholdNum >= 1 && thresholdNum <= 1000)
  const allowanceNum = allowance.trim() === '' ? 0 : Number(allowance)
  const allowanceOk = Number.isFinite(allowanceNum) && allowanceNum >= 0 && allowanceNum <= 200
  const spanDays = from && to ? (Date.parse(to) - Date.parse(from)) / 86400_000 + 1 : 0
  const rangeValid = !!from && !!to && from <= to && spanDays <= MAX_DAYS
  const canRun = IS_REAL && rangeValid && thresholdOk && allowanceOk && (allSelected || selectedIds.length > 0) && !loading

  const run = async () => {
    setLoading(true)
    try {
      const d = await fetchFuelReport({
        from: new Date(dayStartMs(from)).toISOString(),
        to: new Date(dayStartMs(to) + 86400_000 - 1).toISOString(),
        vehicleIds: allSelected ? null : selectedIds,
        threshold: thresholdNum ?? undefined,
        allowance: allowanceNum,
        // Fuel Consumption also lists the vehicles with no fuel sensor (their litres are estimated).
        estimated: trips,
      })
      setReport({ ...d, fromMs: dayStartMs(from), toMs: Math.min(Date.now(), dayStartMs(to) + 86400_000 - 1), printDate: formatPrintDate(), range: { from, to }, thresholdL: thresholdNum, allowanceLph: allowanceNum })
    } catch (err) {
      handleApiError(err, { push })
    } finally {
      setLoading(false)
    }
  }

  const list = report?.vehicles ?? []
  // Only Fuel Consumption reads the trips: the others pass no report, so nothing is fetched.
  const tripFuel = useTripFuel(trips ? report : null, deviceOf)
  const tripsOf = vehicleId => tripFuel.byVehicle.get(vehicleId)

  // The places, as addresses when the geocoder knows them (coordinates until then).
  const [addresses, setAddresses] = useState(() => new Map())
  useEffect(() => {
    if (!places) return undefined
    const coords = places === 'events'
      ? (report?.vehicles ?? []).flatMap(v => [...v.events, ...(v.faults ?? [])]).filter(e => e.lat != null && e.lng != null).map(e => ({ lat: e.lat, lng: e.lng }))
      : [...tripFuel.byVehicle.values()].flatMap(t => t.trips).flatMap(t => [{ lat: t.startLat, lng: t.startLng }, { lat: t.endLat, lng: t.endLng }]).filter(c => c.lat != null && c.lng != null)
    if (!coords.length) return undefined
    const ctrl = new AbortController()
    reverseGeocodeMany(coords, { limit: 120, signal: ctrl.signal })
      .then(r => setAddresses(r.addresses))
      .catch(() => {})
    return () => ctrl.abort()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report, tripFuel.loading, places])
  const placeAt = (lat, lng) => (lat != null && lng != null ? shortenAddress(addresses.get(geocodeKey(lat, lng)), 4) || `${lat.toFixed(5)}, ${lng.toFixed(5)}` : '—')

  return {
    filters: { preset, applyPreset, from, setFrom, to, setTo, setPreset, threshold, setThreshold, allowance, setAllowance, selectedIds, setSelectedIds, vehicles, rowOf, allSelected, selectionLabel, toggleVehicle, thresholdOk, allowanceOk, rangeValid, canRun, loading, run },
    report, list, loading, tripFuel, tripsOf, tripsLoading: tripFuel.loading, placeAt,
    tripErrors: [...tripFuel.byVehicle.values()].filter(t => t.error).length,
  }
}
