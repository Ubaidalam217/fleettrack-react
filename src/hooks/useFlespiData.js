import { useMemo } from 'react'
import { useFlespiMQTT, refreshLive } from './useFlespiMQTT'

// Re-exported for useNotificationEngine.js, which still does its own one-off REST snapshot fetch.
export { BASE_URL, HEADERS } from './flespiConfig'

/**
 * @param {{ withUffizio?: boolean }} [opts]  also the Uffizio vehicles (see
 *   useFlespiMQTT). Off by default: the reports read Flespi telemetry per
 *   device and leave the Uffizio vehicles out.
 */
export function useFlespiData(opts) {
  const {
    vehicles, isConnected, lastUpdated, error,
    mqttFatalError, mqttRetryNotice, noVehicles, tokenError, connecting,
  } = useFlespiMQTT(opts)

  // Loading until the MQTT session has connected at least once (or produced vehicles/errored).
  // The two MQTT banners also end the loading state: if the broker is refusing us
  // *and* the REST bootstrap came back empty, a permanent skeleton would hide the
  // very banner that explains why.
  //
  // `noVehicles` and `tokenError` end it for the same reason: both are answers. An
  // account with no vehicles assigned has finished loading — there is simply nothing
  // to load — and leaving the spinner up implied data was still on its way.
  const hasLoaded =
    isConnected || vehicles.length > 0 ||
    !!error || !!mqttFatalError || !!mqttRetryNotice ||
    noVehicles || !!tokenError

  const data = useMemo(() => {
    if (!hasLoaded) return null

    const total    = vehicles.length
    const running  = vehicles.filter(v => v.status === 'Running').length
    const idle     = vehicles.filter(v => v.status === 'Idle').length
    const stopped  = vehicles.filter(v => v.status === 'Stopped').length
    const inactive = vehicles.filter(v => v.status === 'Inactive').length
    const noData   = vehicles.filter(v => v.status === 'NoData').length
    // Active = Running + Idle only (Stopped vehicles are not considered active)
    const active   = running + idle

    // Distance, trips and scores are recorded figures, loaded by
    // hooks/useDashboardStats.js — nothing here estimates them.
    return { total, active, running, idle, stopped, inactive, noData, vehicles }
  }, [vehicles, hasLoaded])

  return {
    data,
    loading: !hasLoaded,
    error,
    mqttFatalError,
    mqttRetryNotice,
    noVehicles,
    tokenError,
    lastUpdated,
    isConnected,
    connecting,
    // Reads the live positions again now (it used to be a no-op).
    refresh: () => refreshLive().catch(() => {}),
  }
}
