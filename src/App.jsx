import { useState, useEffect } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom'
import Login               from './pages/Login'
import Dashboard           from './pages/Dashboard'
import Tracking            from './pages/Tracking'
import Charts              from './pages/Charts'
import Reports             from './pages/Reports'
import SettingsPage        from './pages/Settings'
import Notifications       from './pages/Notifications'
import Announcements       from './pages/Announcements'
// Settings module (Phase 1 — navigation shell, placeholder pages only)
import SettingsReseller       from './pages/settings/Reseller'
import SettingsGroup          from './pages/settings/Group'
import SettingsUser           from './pages/settings/User'
import SettingsCompany        from './pages/settings/Company'
import SettingsCompanySubuser from './pages/settings/CompanySubuser'
import SettingsBranch         from './pages/settings/Branch'
import SettingsVehicle        from './pages/settings/Vehicle'
import SettingsAlerts         from './pages/settings/Alerts'
import SettingsGeofence       from './pages/settings/Geofence'
import SettingsDriver         from './pages/settings/Driver'
import SettingsExpense        from './pages/settings/Expense'
import SettingsReminderRule   from './pages/settings/ReminderRule'
import ReminderStatusReport   from './pages/reports/ReminderStatusReport'
import ReminderHistoryReport  from './pages/reports/ReminderHistoryReport'
import ExpenseReport          from './pages/reports/ExpenseReport'
import FuelLevelReport        from './pages/reports/FuelLevelReport'
import FuelFillDrainReport    from './pages/reports/FuelFillDrainReport'
import FuelConsumptionReport  from './pages/reports/FuelConsumptionReport'
import FuelEconomyReport      from './pages/reports/FuelEconomyReport'
import UtilizationReport      from './pages/reports/UtilizationReport'
import ViolationOverviewReport from './pages/reports/ViolationOverviewReport'
import PowerFailureReport     from './pages/reports/PowerFailureReport'
import TachoReport            from './pages/reports/TachoReport'
import ReallocationHistoryReport from './pages/reports/ReallocationHistoryReport'
import HeatMapReport          from './pages/reports/HeatMapReport'
import SettingsBulkAction     from './pages/settings/BulkAction'
import SettingsDataMonitor    from './pages/settings/DataMonitor'
import SettingsFuel           from './pages/settings/Fuel'
// Reports module — Movement Report, plus the two Daywise sheets (step 2)
import WorkingHourReport       from './pages/reports/WorkingHourReport'
import SummaryUsageReport      from './pages/reports/SummaryUsageReport'
import GeoZoneReport           from './pages/reports/GeoZoneReport'
import ReportsHub              from './pages/reports/ReportsHub'
import { useRecordRecentReport } from './components/reports/useRecordRecentReport'
import LocationPage            from './pages/LocationPage'
import SharedReplay            from './pages/SharedReplay'
import SharedLocation          from './pages/SharedLocation'
import Privacy                 from './pages/Privacy'
import ResetPassword           from './pages/ResetPassword'
import VehicleListReport       from './pages/reports/VehicleListReport'
import DriverListReport        from './pages/reports/DriverListReport'
import VehicleDriverListReport from './pages/reports/VehicleDriverListReport'
import ExpiryGatePassReport    from './pages/reports/ExpiryGatePassReport'
import DriverExpiryReport      from './pages/reports/DriverExpiryReport'
import EventOccurrenceReport   from './pages/reports/EventOccurrenceReport'
import UsageReportPage         from './pages/reports/UsageReportPage'
import ViolationReportPage     from './pages/reports/ViolationReportPage'
import ReportPlaceholder       from './pages/reports/ReportPlaceholder'
import DriverPerformanceReport from './pages/reports/DriverPerformanceReport'
// Journey Management (client 2026-11-13/16/17)
import JourneyList             from './pages/journeys/JourneyList'
import JourneyForm             from './pages/journeys/JourneyForm'
import JourneyDetail           from './pages/journeys/JourneyDetail'
import LiveJourneys            from './pages/journeys/LiveJourneys'
import HseApprovals            from './pages/journeys/HseApprovals'
import JourneySettings         from './pages/journeys/JourneySettings'
import CheckpointsRoutes       from './pages/journeys/CheckpointsRoutes'
import JourneyAlerts           from './pages/journeys/JourneyAlerts'
import RouteOptimization       from './pages/journeys/RouteOptimization'
import PublicJourney           from './pages/journeys/PublicJourney'
import JourneyReport           from './pages/reports/JourneyReport'
// Support tickets (client 2026-12-24)
import TicketList              from './pages/support/TicketList'
import TicketDetail            from './pages/support/TicketDetail'
import PushPermissionModal from './components/PushPermissionModal'
import ErrorBoundary       from './components/ErrorBoundary'
import AuthGate            from './components/AuthGate'
import ScreenGate          from './components/ScreenGate'
import { useNotificationEngine } from './hooks/useNotificationEngine'
import { useReportWarmup } from './hooks/useReportWarmup'
import * as store from './services/notificationStore'
import { shouldShowPrompt } from './services/pushNotifications'
import { IS_REAL } from './data/mode'
import { PHASE, restore, useSession } from './data/session'
import { useSettingsData } from './data/settings'
import { useFleetScopeLoader } from './data/fleetScope'
import { useAlertEventsLoader } from './data/alertEvents'

// ── Seed announcements once on first load ──────────────────────────────────
const SEED_KEY = 'announcements_seeded'
// Demo copy for the mock build only. In real mode they read as real notices
// to a client ("Scheduled maintenance - Sunday 2 to 4 AM GST", "monitoring
// all 10 vehicles") that nobody wrote, so they are never added there, and
// copies an earlier build already put in this browser are removed.
const DEMO_TITLES = new Set([
  'FleetmaX Solutions v2.0 is live',
  'Scheduled maintenance - Sunday 2 to 4 AM GST',
  'Overspeed alerts now active',
])
function seedAnnouncements() {
  if (IS_REAL) {
    for (const n of store.getAll()) {
      if (n.type === 'announcement' && DEMO_TITLES.has(n.title)) store.deleteOne(n.id)
    }
    return
  }
  if (localStorage.getItem(SEED_KEY)) return
  const now = Date.now()
  store.addMany([
    {
      id:        crypto.randomUUID(),
      type:      'announcement',
      severity:  'success',
      title:     'FleetmaX Solutions v2.0 is live',
      message:   'We\'ve redesigned the dashboard with live telemetry, real-time map tracking, and a new notification engine. Enjoy the update!',
      author:    'FleetmaX Team',
      timestamp: now - 2 * 86_400_000,
      read:      false,
    },
    {
      id:        crypto.randomUUID(),
      type:      'announcement',
      severity:  'warning',
      title:     'Scheduled maintenance - Sunday 2 to 4 AM GST',
      message:   'The data pipeline will be briefly offline for infrastructure upgrades. Live tracking will resume automatically after the window.',
      author:    'Ops Team',
      timestamp: now - 5 * 86_400_000,
      read:      false,
    },
    {
      id:        crypto.randomUUID(),
      type:      'announcement',
      severity:  'info',
      title:     'Overspeed alerts now active',
      message:   'The notification engine is monitoring all 10 vehicles for overspeed (>80 km/h), idle time, GPS loss, and off-hours operation. Alerts appear in the bell icon in real time.',
      author:    'System',
      timestamp: now - 7 * 86_400_000,
      read:      false,
    },
  ])
  localStorage.setItem(SEED_KEY, '1')
}

// ── Inner component — needs BrowserRouter context for hooks + prompt ───────
function AppInner({ isDark, toggleTheme, themeMode, setTheme }) {
  useNotificationEngine()
  useReportWarmup()
  // The hub's "Recently opened" strip: every report page opened, however it was reached.
  useRecordRecentReport()

  const location = useLocation()
  const session  = useSession()
  const [showPermissionPrompt, setShowPermissionPrompt] = useState(false)

  /**
   * Real mode: load the Settings data and the Live Map's visible-fleet allowlist
   * whenever a session becomes ready, and clear both on sign-out.
   *
   * Mounted here, once, rather than per page. The eight Settings pages share one
   * set of stores, so a per-page fetch would re-request everything on every
   * navigation between them; and the fleet allowlist has to be in place before the
   * Live Map renders, which is a different route entirely. Both are no-ops in mock
   * mode.
   */
  useSettingsData()
  useFleetScopeLoader()
  // The server's alert history for the bell and the Notifications page.
  useAlertEventsLoader()

  // Seed once on mount
  useEffect(() => {
    seedAnnouncements()
  }, [])

  // Real mode: validate any token left in sessionStorage before rendering a
  // protected route. AuthGate holds on a splash until this settles.
  useEffect(() => {
    restore()
  }, [])

  // Show push permission prompt on first authenticated page visit
  // Runs when location changes so it also fires if user navigates back after login
  useEffect(() => {
    // Real mode has a real session to ask; mock mode keeps reading the flag the
    // demo has always used. Asking for notification permission while the
    // change-password gate is up would be a second modal over a blocking screen.
    const isAuth = IS_REAL
      ? session.phase === PHASE.READY
      : !!localStorage.getItem('fleetAuth')
    if (!isAuth) return
    if (!shouldShowPrompt()) return

    const timer = setTimeout(() => setShowPermissionPrompt(true), 2000)
    return () => clearTimeout(timer)
  }, [location.pathname, session.phase])

  const themeProps = { isDark, toggleTheme, themeMode, setTheme }

  /**
   * Every route below except /login goes through the gate, so a route added later
   * is protected by default rather than by remembering to wrap it.
   */
  // AuthGate: signed in. ScreenGate: this user may open this screen (permissions).
  const guard = el => <AuthGate><ScreenGate>{el}</ScreenGate></AuthGate>

  return (
    <>
      <Routes>
        <Route path="/"               element={<Navigate to="/login" replace />} />
        <Route path="/login"          element={<Login />} />
        {/* Public: where a location link in an exported report opens (utils/mapLink.js). */}
        <Route path="/location"       element={<LocationPage />} />
        {/* Public: the privacy policy (Google Play lists the app with this address). */}
        <Route path="/privacy"        element={<Privacy />} />
        {/* Public: the link in the "Reset your password" e-mail. */}
        <Route path="/reset-password" element={<ResetPassword />} />
        {/* Public: a shared replay, no sign-in; refused by the server once expired. */}
        <Route path="/share/replay/:token" element={<SharedReplay />} />
        <Route path="/share/location/:token" element={<SharedLocation />} />
        {/* Public: a journey's tracking link and driver link (client 2026-11-21). */}
        <Route path="/share/journey/:token" element={<PublicJourney />} />
        <Route path="/driver/journey/:token" element={<PublicJourney driver />} />
        <Route path="/dashboard"      element={guard(<Dashboard      {...themeProps} />)} />
        <Route path="/tracking"       element={guard(<Tracking       {...themeProps} />)} />
        <Route path="/charts"         element={guard(<Charts         {...themeProps} />)} />
        {/* "Run a Report": the category cards every report is opened from. */}
        <Route path="/reports"        element={guard(<ReportsHub key="reports" {...themeProps} />)} />
        <Route path="/reports/oil-gas" element={guard(<ReportsHub key="oil-gas" catalog="oilGas" {...themeProps} />)} />
        <Route path="/settings"       element={guard(<SettingsPage   {...themeProps} />)} />
        <Route path="/settings/profile" element={guard(<SettingsPage {...themeProps} />)} />
        <Route path="/notifications"  element={guard(<Notifications  {...themeProps} />)} />
        <Route path="/announcements"  element={guard(<Announcements  {...themeProps} />)} />

        {/* Settings module — the five leaves with real pages this phase… */}
        <Route path="/settings/reseller"        element={guard(<SettingsReseller       {...themeProps} />)} />
        <Route path="/settings/group"           element={guard(<SettingsGroup          {...themeProps} />)} />
        <Route path="/settings/user"            element={guard(<SettingsUser           {...themeProps} />)} />
        <Route path="/settings/company"         element={guard(<SettingsCompany        {...themeProps} />)} />
        <Route path="/settings/company-subuser" element={guard(<SettingsCompanySubuser {...themeProps} />)} />
        <Route path="/settings/branch"          element={guard(<SettingsBranch         {...themeProps} />)} />
        <Route path="/settings/vehicle"         element={guard(<SettingsVehicle        {...themeProps} />)} />
        <Route path="/settings/alerts"          element={guard(<SettingsAlerts         {...themeProps} />)} />
        <Route path="/settings/geofence"        element={guard(<SettingsGeofence       {...themeProps} />)} />
        <Route path="/settings/driver"          element={guard(<SettingsDriver         {...themeProps} />)} />
        <Route path="/settings/expense"         element={guard(<SettingsExpense        {...themeProps} />)} />
        <Route path="/settings/reminder-rule"   element={guard(<SettingsReminderRule   {...themeProps} />)} />
        <Route path="/settings/fuel"            element={guard(<SettingsFuel           {...themeProps} />)} />
        {/* Master is a group now (Expense under it); old links land on its first page. */}
        <Route path="/settings/master"          element={<Navigate to="/settings/expense" replace />} />
        {/* …and the branches that share one placeholder until they get built. */}
        {/* Technician was removed from Settings (client, 2026-11-02); old links land on Settings. */}
        <Route path="/settings/technician"      element={<Navigate to="/settings" replace />} />
        <Route path="/settings/bulk-action"     element={guard(<SettingsBulkAction     {...themeProps} />)} />
        {/* Super Admin only (client, 2026-11-16): trackers sending too much, and our Flespi usage. */}
        <Route path="/settings/data-monitor"    element={guard(<SettingsDataMonitor    {...themeProps} />)} />

        {/* Reports module — Movement Report is the page that already existed… */}
        <Route path="/reports/movement"      element={guard(<Reports            {...themeProps} />)} />
        {/* …the rest share one placeholder, each on its own path so the sidebar
            can highlight exactly the row that was clicked. Order matches
            components/sidebar/reportsNav.js, which is the client's order. */}
        <Route path="/reports/vehicles"      element={guard(<VehicleListReport  {...themeProps} />)} />
        <Route path="/reports/daily-usage"   element={guard(<UsageReportPage variant="dailyUsage" {...themeProps} />)} />
        <Route path="/reports/usage-full"    element={guard(<UsageReportPage variant="fullUsage" {...themeProps} />)} />
        <Route path="/reports/daywise-distance" element={guard(<SummaryUsageReport {...themeProps} />)} />
        {/* The client renamed "Summary Usage Report" to "Daywise Distance Report"; old links still land. */}
        <Route path="/reports/usage-summary" element={<Navigate to="/reports/daywise-distance" replace />} />
        <Route path="/reports/summary-usage" element={guard(<UsageReportPage variant="summary" {...themeProps} />)} />
        <Route path="/reports/trip"          element={guard(<UsageReportPage variant="trip" {...themeProps} />)} />
        {/* Oil & Gas (client, 2026-11-11): the four reports of the client's sample PDFs. */}
        <Route path="/reports/trip-details"   element={guard(<UsageReportPage variant="tripDetails" {...themeProps} />)} />
        <Route path="/reports/trip-locations" element={guard(<UsageReportPage variant="tripLocations" {...themeProps} />)} />
        <Route path="/reports/trip-summary"   element={guard(<UsageReportPage variant="tripSummary" {...themeProps} />)} />
        <Route path="/reports/distance-driven" element={guard(<UsageReportPage variant="distanceDriven" {...themeProps} />)} />
        {/* Oil & Gas (client, 2026-11-13): the violation reports of the client's Ctrack samples. */}
        <Route path="/reports/violation-details"    element={guard(<ViolationReportPage variant="details" {...themeProps} />)} />
        <Route path="/reports/violation-locations"  element={guard(<ViolationReportPage variant="locations" {...themeProps} />)} />
        <Route path="/reports/violations-summary"   element={guard(<ViolationReportPage variant="summary" {...themeProps} />)} />
        <Route path="/reports/violation-statistics" element={guard(<ViolationReportPage variant="statistics" {...themeProps} />)} />
        {/* The Oil & Gas reports with no page yet ("Coming soon" on the hub). */}
        <Route path="/reports/oil-gas/:slug" element={guard(<ReportPlaceholder {...themeProps} />)} />
        <Route path="/reports/event"         element={guard(<EventOccurrenceReport {...themeProps} />)} />
        <Route path="/reports/reminder-status"  element={guard(<ReminderStatusReport  {...themeProps} />)} />
        <Route path="/reports/reminder-history" element={guard(<ReminderHistoryReport {...themeProps} />)} />
        <Route path="/reports/expense"          element={guard(<ExpenseReport {...themeProps} />)} />
        <Route path="/reports/fuel"             element={<Navigate to="/reports/fuel/level" replace />} />
        <Route path="/reports/fuel/level"       element={guard(<FuelLevelReport {...themeProps} />)} />
        <Route path="/reports/fuel/fill-drain"  element={guard(<FuelFillDrainReport {...themeProps} />)} />
        <Route path="/reports/fuel/consumption" element={guard(<FuelConsumptionReport {...themeProps} />)} />
        <Route path="/reports/fuel-economy"     element={guard(<FuelEconomyReport {...themeProps} />)} />
        <Route path="/reports/fuel-abnormal"    element={guard(<FuelEconomyReport variant="abnormal" {...themeProps} />)} />
        <Route path="/reports/asset-utilization" element={guard(<UtilizationReport variant="asset" {...themeProps} />)} />
        <Route path="/reports/over-utilization"  element={guard(<UtilizationReport variant="over"  {...themeProps} />)} />
        <Route path="/reports/under-utilization" element={guard(<UtilizationReport variant="under" {...themeProps} />)} />
        <Route path="/reports/not-used-assets"   element={guard(<UtilizationReport variant="notUsed" {...themeProps} />)} />
        <Route path="/reports/violation-overview" element={guard(<ViolationOverviewReport {...themeProps} />)} />
        <Route path="/reports/power-failure"     element={guard(<PowerFailureReport {...themeProps} />)} />
        <Route path="/reports/tacho-graph"       element={guard(<TachoReport variant="graph" {...themeProps} />)} />
        <Route path="/reports/tacho-data"        element={guard(<TachoReport variant="data"  {...themeProps} />)} />
        <Route path="/reports/reallocation-history" element={guard(<ReallocationHistoryReport {...themeProps} />)} />
        <Route path="/reports/heat-map"          element={guard(<HeatMapReport {...themeProps} />)} />
        <Route path="/reports/working-hour"  element={guard(<WorkingHourReport  {...themeProps} />)} />
        <Route path="/reports/private-usage" element={guard(<UsageReportPage variant="privateUsage" {...themeProps} />)} />
        <Route path="/reports/geo-zone"      element={guard(<GeoZoneReport      {...themeProps} />)} />
        <Route path="/reports/time-sheet"    element={guard(<UsageReportPage variant="timeSheet" {...themeProps} />)} />
        <Route path="/reports/drivers"       element={guard(<DriverListReport   {...themeProps} />)} />
        <Route path="/reports/vehicle-drivers" element={guard(<VehicleDriverListReport {...themeProps} />)} />
        <Route path="/reports/driver-expiry" element={guard(<DriverExpiryReport {...themeProps} />)} />
        <Route path="/reports/expiry-gate-pass" element={guard(<ExpiryGatePassReport {...themeProps} />)} />
        <Route path="/reports/gyr"           element={guard(<UsageReportPage variant="gyr" {...themeProps} />)} />
        <Route path="/reports/driver-performance" element={guard(<DriverPerformanceReport {...themeProps} />)} />
        <Route path="/reports/journey/:slug" element={guard(<JourneyReport {...themeProps} />)} />

        {/* Journey Management (client 2026-11-13/16/17, design §A.7). */}
        <Route path="/journeys"            element={guard(<JourneyList     {...themeProps} />)} />
        <Route path="/journeys/live"       element={guard(<LiveJourneys    {...themeProps} />)} />
        <Route path="/journeys/new"        element={guard(<JourneyForm     key="new" {...themeProps} />)} />
        <Route path="/journeys/approvals"  element={guard(<HseApprovals    {...themeProps} />)} />
        <Route path="/journeys/settings"   element={guard(<JourneySettings {...themeProps} />)} />
        <Route path="/journeys/checkpoints" element={guard(<CheckpointsRoutes {...themeProps} />)} />
        <Route path="/journeys/alerts"     element={guard(<JourneyAlerts   {...themeProps} />)} />
        <Route path="/journeys/optimize"   element={guard(<RouteOptimization {...themeProps} />)} />
        <Route path="/journeys/:id"        element={guard(<JourneyDetail   {...themeProps} />)} />
        <Route path="/journeys/:id/edit"   element={guard(<JourneyForm     key="edit" {...themeProps} />)} />

        {/* Support tickets (client 2026-12-24): the sidebar's Support entry. Open to every signed-in account. */}
        <Route path="/support/tickets"     element={guard(<TicketList      {...themeProps} />)} />
        <Route path="/support/tickets/:id" element={guard(<TicketDetail    {...themeProps} />)} />

        <Route path="*"               element={<Navigate to="/login" replace />} />
      </Routes>

      {showPermissionPrompt && (
        <PushPermissionModal onClose={() => setShowPermissionPrompt(false)} />
      )}
    </>
  )
}

// ── Root ───────────────────────────────────────────────────────────────────
function App() {
  const [themeMode, setThemeMode] = useState(() => {
    const saved = localStorage.getItem('fleetTheme')
    if (saved === 'dark' || saved === 'true') return 'dark'
    if (saved === 'system') return 'system'
    return 'light'
  })

  const systemDark = typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
  const isDark = themeMode === 'dark' || (themeMode === 'system' && systemDark)

  const setTheme = mode => {
    setThemeMode(mode)
    localStorage.setItem('fleetTheme', mode)
  }

  const toggleTheme = () => setTheme(isDark ? 'light' : 'dark')

  // The theme class also goes on <html>, not just on the wrapper below.
  //
  // Every dialog in the app — the vehicle Console, ConfirmDialog, the nearest-
  // assets modal, the action menu, the toast stack, the AI panel — is portalled
  // to document.body so the panels that clip them cannot. That puts them
  // *outside* the wrapper div, where the custom properties are declared, so
  // they inherited the light :root values no matter what the theme was set to.
  // Both carry the class: the wrapper keeps working exactly as before and the
  // portalled subtree finally resolves the same variables as the page.
  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('dark', isDark)
    return () => root.classList.remove('dark')
  }, [isDark])

  return (
    <ErrorBoundary>
      <div className={isDark ? 'dark' : ''} style={{ minHeight: '100vh', backgroundColor: 'var(--c-page)', overflowX: 'hidden' }}>
        <BrowserRouter>
          <AppInner
            isDark={isDark}
            toggleTheme={toggleTheme}
            themeMode={themeMode}
            setTheme={setTheme}
          />
        </BrowserRouter>
      </div>
    </ErrorBoundary>
  )
}

export default App
