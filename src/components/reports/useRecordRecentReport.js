import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { ALL_REPORTS } from '../sidebar/reportsNav'
import { useCurrentUser } from '../../services/authUser'
import { recentKey, recordRecent } from '../../utils/recentReports'

const REPORT_PATHS = new Set(ALL_REPORTS.map(r => r.path))

/**
 * Notes every report page the user opens for the hub's "Recently opened" strip.
 * Mounted once in the router layer, so it counts however the report was
 * reached: a hub card, the sidebar, a bookmark or a typed link.
 */
export function useRecordRecentReport() {
  const { pathname } = useLocation()
  const user = useCurrentUser()
  const key = recentKey(user)
  useEffect(() => {
    // No identity yet (the session is still loading): wait, the key changes when it lands.
    if (!user?.id && !user?.email) return
    if (REPORT_PATHS.has(pathname)) recordRecent(key, pathname)
  }, [pathname, key, user?.id, user?.email])
}
