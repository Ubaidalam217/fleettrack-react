import { useEffect, useState } from 'react'
import { IS_REAL } from '../data/mode'
import { errorMessage } from '../data/http'
import { fetchFuelDashboard, fetchFuelMonitoring } from '../data/fuel'

/**
 * Dashboard › Fuel & Energy and Settings › Fuel: server reads that are polled while the card is
 * open. Read when the card mounts and every `refreshMs` while it stays open (skipped while the tab
 * is hidden); the request in flight is cancelled when the card unmounts or `key` changes. A failed
 * refresh keeps what is shown. In demo mode nothing is read: { demo: true }.
 *
 * @returns {{ data: object|null, error: string|null, loading: boolean, demo: boolean }}
 */
export const FUEL_DASHBOARD_REFRESH_MS = 5 * 60 * 1000

function usePolled(fetcher, key, refreshMs, fallback) {
  const [state, setState] = useState({ data: null, error: null, loading: IS_REAL })

  useEffect(() => {
    if (!IS_REAL) return undefined
    let alive = true
    let ctrl = null
    const load = () => {
      ctrl?.abort()
      const c = new AbortController()
      ctrl = c
      fetcher(c.signal)
        .then(data => { if (alive && !c.signal.aborted) setState({ data, error: null, loading: false }) })
        .catch(err => {
          if (!alive || c.signal.aborted) return
          setState(s => ({ data: s.data, error: errorMessage(err, fallback), loading: false }))
        })
    }
    load()
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      load()
    }, refreshMs)
    return () => {
      alive = false
      clearInterval(timer)
      ctrl?.abort()
    }
  // `fetcher` is rebuilt every render; `key` says when the request really changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refreshMs])

  return { ...state, demo: !IS_REAL }
}

/** GET /api/fuel/dashboard (the server keeps each answer 2 minutes), every 5 minutes. */
export function useFuelDashboard({ days = 7 } = {}) {
  return usePolled(signal => fetchFuelDashboard({ days, signal }), `d${days}`, FUEL_DASHBOARD_REFRESH_MS, 'Fuel figures could not be loaded')
}

/** GET /api/fuel/monitoring, every 5 minutes; `reloadKey` reads it again at once (a calibration saved). */
export function useFuelMonitoring({ reloadKey = 0 } = {}) {
  return usePolled(signal => fetchFuelMonitoring({ signal }), `m${reloadKey}`, FUEL_DASHBOARD_REFRESH_MS, 'Fuel monitoring could not be loaded')
}
