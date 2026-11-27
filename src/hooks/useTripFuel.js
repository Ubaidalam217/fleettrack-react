import { useEffect, useState } from 'react'
import { loadVehicleTrips } from '../utils/tripFuelLoad'

/**
 * The trips of every vehicle of a Fuel report, each with its fuel (client, 2026-11-27: fuel
 * consumption during a trip). Loaded after the report, one vehicle at a time (Flespi's rate
 * limit), so the report itself never waits for it.
 *
 * @param {object|null} report  the page's report: { vehicles: [{ vehicleId }], fromMs, toMs, thresholdL }
 * @param {(vehicleId: string) => number|string|null} deviceOf  the live device id of a vehicle (Flespi id or "uffizio:<id>"), null = none
 * @returns {{ byVehicle: Map<string, { trips: object[], hasFuel: boolean, truncated: boolean, error?: string }>, loading: boolean }}
 */
export function useTripFuel(report, deviceOf) {
  const [state, setState] = useState({ byVehicle: new Map(), loading: false })
  useEffect(() => {
    if (!report?.vehicles?.length) { setState({ byVehicle: new Map(), loading: false }); return undefined }
    const ctrl = new AbortController()
    const out = new Map()
    setState({ byVehicle: out, loading: true })
    ;(async () => {
      for (const v of report.vehicles) {
        const deviceId = deviceOf(v.vehicleId)
        if (deviceId == null) continue
        try {
          const r = await loadVehicleTrips({
            deviceId, vehicleId: v.vehicleId, threshold: report.thresholdL, signal: ctrl.signal,
            fromTs: Math.floor(report.fromMs / 1000), toTs: Math.floor(report.toMs / 1000),
          })
          if (ctrl.signal.aborted) return
          out.set(v.vehicleId, r)
        } catch (err) {
          if (ctrl.signal.aborted) return
          out.set(v.vehicleId, { trips: [], hasFuel: false, truncated: false, error: err?.message || 'Could not load the trips' })
        }
        setState({ byVehicle: new Map(out), loading: true })
      }
      if (!ctrl.signal.aborted) setState({ byVehicle: new Map(out), loading: false })
    })()
    return () => ctrl.abort()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report])
  return state
}
