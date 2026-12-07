import { useEffect, useState } from 'react'
import { IS_REAL } from '../data/mode'
import { errorMessage } from '../data/http'
import { fetchFuelDashboard } from '../data/fuel'

/**
 * Dashboard › Fuel & Energy: GET /api/fuel/dashboard (the server keeps each answer 2 minutes),
 * read when the card mounts and every 5 minutes while it stays open (skipped while the tab is
 * hidden). The request in flight is cancelled when the card unmounts. In demo mode nothing is
 * read: { demo: true }.
 *
 * @returns {{ data: object|null, error: string|null, loading: boolean, demo: boolean }}
 */
export const FUEL_DASHBOARD_REFRESH_MS = 5 * 60 * 1000

export function useFuelDashboard({ days = 7 } = {}) {
  const [state, setState] = useState({ data: null, error: null, loading: IS_REAL })

  useEffect(() => {
    if (!IS_REAL) return undefined
    let alive = true
    let ctrl = null
    const load = () => {
      ctrl?.abort()
      const c = new AbortController()
      ctrl = c
      fetchFuelDashboard({ days, signal: c.signal })
        .then(data => { if (alive && !c.signal.aborted) setState({ data, error: null, loading: false }) })
        .catch(err => {
          if (!alive || c.signal.aborted) return
          // A failed refresh keeps the figures already shown.
          setState(s => ({ data: s.data, error: errorMessage(err, 'Fuel figures could not be loaded'), loading: false }))
        })
    }
    load()
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      load()
    }, FUEL_DASHBOARD_REFRESH_MS)
    return () => {
      alive = false
      clearInterval(timer)
      ctrl?.abort()
    }
  }, [days])

  return { ...state, demo: !IS_REAL }
}
