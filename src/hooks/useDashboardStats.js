import { useEffect, useMemo, useState } from 'react'
import { IS_REAL } from '../data/mode'
import { get as apiGet, request } from '../data/http'
import { cacheUserId } from '../data/cacheUser'
import { readPersisted, removePersisted, writePersisted } from '../utils/persistedCache'
import { DASH_KEPT_MAX_AGE_MS, alertEventsCodec, expensesCodec, monthCodec, tripsCodec } from '../utils/dashboardKept'
import { uaeMidnightSec } from '../utils/uaeCalendar'
import { reminderStatus } from '../data/reminders'
import { listExpenses } from '../data/expenses'
import { useAlerts } from '../data/settings'
import { getAll as getLocalNotifications } from '../services/notificationStore'
import { currentUaeMonth, lastElapsedDay, loadDaywiseMonth, uaeDayStart } from '../utils/daywise'
import { fetchTodayMessages } from '../utils/todayMessages'
import { tripsByVehicle } from '../utils/usageReports'
import { compareIds, isUffizioId } from '../utils/uffizioReports'
import {
  SAFETY_WEIGHTS, monthFigures, utilization, safetyScoreFromCounts, countsFromGroups, groupsFromEvents, liveUptime, fleetScore,
  todayFigures, driveEfficiency, maintenanceFigures, expenseFigures, imeiSet, pctChange,
  ALERT_WEEK_MS, normalizeAlertEvents,
} from '../utils/dashboardStats'

/**
 * Everything the Dashboard's cards show beyond the live status, loaded once
 * for the whole fleet the account sees and cut to the Dashboard's vehicle
 * filter in memory (utils/dashboardStats.js says where each figure comes from).
 *
 * Flespi is on the free plan (50 MiB/min, account-wide), so nothing here reads
 * it per card:
 *   - the month is the Daywise reports' loadDaywiseMonth — the server's
 *     DailyUsage table in real mode, else the shared day cache the sign-in
 *     warm-up has usually filled already;
 *   - last month is asked of the server only (one small request); with no
 *     server, the comparisons that need it say so;
 *   - today is one fleet-wide read shared with Driver Info (todayMessages.js).
 * Server reads (alert events, reminders, expenses) are kept a few minutes.
 */

const REFRESH_MS = 5 * 60 * 1000
const TTL_MS = 5 * 60 * 1000
const cache = new Map() // key -> { at, promise }

function cached(key, load) {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise
  const promise = load()
  cache.set(key, { at: Date.now(), promise })
  promise.catch(() => { if (cache.get(key)?.promise === promise) cache.delete(key) })
  return promise
}

const prevMonthOf = ({ year, month }) => (month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 })

/**
 * Last month from the server, or null when it cannot answer all of it. The
 * Uffizio vehicles' month (their own samples, utils/daywise.js) is merged in,
 * so this month and last month compare the same vehicles.
 */
function loadPrevMonth(prev, uffizioIds = []) {
  if (!IS_REAL) return Promise.resolve(null)
  return cached(`prev|${prev.year}-${prev.month}|${uffizioIds.join(',')}`, async () => {
    const [data, own] = await Promise.all([
      apiGet('/api/reports/daywise', prev),
      uffizioIds.length ? loadDaywiseMonth(uffizioIds, prev.year, prev.month, { all: true }).then(r => r.derived) : null,
    ])
    if (!data || data.missingDays?.length) return null
    return new Map([...data.devices.map(d => [d.deviceId, d]), ...(own ?? [])])
  })
}

/**
 * The counted violations from the start of last month to now, as
 * `{ deviceId, type, before, after }` groups: how many of each counted type each
 * tracker raised before / from `splitTs` (the start of this month). Real mode
 * asks the server ONCE (GET /api/alert-events/counts counts in the database, so
 * nothing is cut at a row cap and ignition on/off noise never counts); it used
 * to be one list call per counted type. Mock mode has only the browser
 * engine's stored alerts.
 */
function loadViolations(fromTs, splitTs) {
  if (!IS_REAL) {
    const items = getLocalNotifications()
      .filter(n => n.type === 'alert' && SAFETY_WEIGHTS[n.ruleId] != null && n.timestamp / 1000 >= fromTs)
      .map(n => ({ ts: n.timestamp / 1000, type: n.ruleId, deviceId: Number(n.vehicleId) }))
    return Promise.resolve(groupsFromEvents(items, splitTs))
  }
  return cached(`violations|${fromTs}|${splitTs}`, async () => {
    const data = await request('/api/alert-events/counts', {
      query: {
        types: Object.keys(SAFETY_WEIGHTS).join(','),
        from: new Date(fromTs * 1000).toISOString(),
        split: new Date(splitTs * 1000).toISOString(),
      },
    })
    return Array.isArray(data?.groups) ? data.groups : []
  })
}

/**
 * The last 7 days of alert events, newest first, for Alerts Overview, Alert
 * Markers and AI Insights: one request, the same server list as the bell.
 * The server returns the newest rows up to the cap, so the last 24 h stay
 * whole even when a busy week is cut. Mock mode has no server: null, and those
 * cards keep the browser engine's list.
 */
const ALERT_EVENT_CAP = 2000
function loadAlertEvents() {
  if (!IS_REAL) return Promise.resolve(null)
  return cached('alertEvents', async () => {
    const from = new Date(Date.now() - ALERT_WEEK_MS).toISOString()
    const rows = await request('/api/alert-events', { query: { limit: ALERT_EVENT_CAP, from } })
    const list = Array.isArray(rows) ? rows : []
    return { rows: list, truncated: list.length >= ALERT_EVENT_CAP }
  })
}

const loadReminders = () => (IS_REAL ? cached('reminders', () => reminderStatus()) : Promise.resolve(null))

function loadExpenses(now) {
  if (!IS_REAL) return Promise.resolve(null)
  const start = new Date(Date.UTC(now.year, now.month - 6, 1)).toISOString().slice(0, 10)
  return cached(`expenses|${start}`, () => listExpenses({ from: start }))
}

const PENDING = Object.freeze({ value: undefined, error: null })
/** A loader whose result is too big or too short-lived to keep between visits. */
const VOLATILE = Object.freeze({ volatile: true })

/**
 * One loader's result: `{ value, error }`, value undefined while loading.
 * `deps` decide what is loaded; `tick` only asks for a fresh copy, and the
 * previous value stays on screen meanwhile instead of flashing "loading".
 */
function useLoad(name, load, deps, tick = 0, codec = null) {
  // Stale-while-revalidate: the loader's last result for this user (memory, else
  // localStorage, at most 6 h old) is the first value, so the card paints at once;
  // the fresh read then replaces it. A failed refresh keeps what is shown.
  const keep = codec?.volatile !== true
  const [state, setState] = useState(() => {
    const kept = keep ? readPersisted(cacheUserId(), `dash-${name}`, { maxAgeMs: DASH_KEPT_MAX_AGE_MS, decode: codec?.decode }) : null
    return { base: null, key: null, value: kept?.value, error: null }
  })
  const base = deps.join('|')
  const key = `${base}#${tick}`
  useEffect(() => {
    if (deps.includes('')) return undefined
    let live = true
    const owner = cacheUserId()
    load().then(
      value => {
        if (!live) return
        setState({ base, key, value, error: null })
        // Only a real answer is kept (not "nothing yet"), and only for the user who asked.
        if (keep && value !== undefined && value !== null && owner !== null && owner === cacheUserId()) {
          writePersisted(owner, `dash-${name}`, codec?.encode ? codec.encode(value) : value, { memoryValue: value })
        }
      },
      err => { if (live) setState(s => ({ base, key, value: s.value ?? null, error: err?.message || 'Could not load' })) },
    )
    return () => { live = false }
    // `key` stands for deps and tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  // Before this loader has answered for these deps, the kept value (if any) stands in.
  return state.base === base || state.value !== undefined ? state : PENDING
}

/**
 * @param {object[]} allVehicles       the live feed's vehicles (the account's whole fleet)
 * @param {object[]} selectedVehicles  the Dashboard filter's vehicles
 */
export function useDashboardStats(allVehicles, selectedVehicles) {
  // A safety score needs something watching for violations: with no active
  // speeding / harsh-driving / idle rule, no events can exist, and 100 would
  // claim a clean record nobody measured.
  const rules = useAlerts()
  const watched = (rules ?? []).some(r => r.status === 'Active' && SAFETY_WEIGHTS[r.type] != null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), REFRESH_MS)
    return () => clearInterval(id)
  }, [])

  const now = currentUaeMonth()
  const prev = prevMonthOf(now)
  const allIds = useMemo(() => (allVehicles ?? []).map(v => v.id).sort(compareIds), [allVehicles])
  const allKey = allIds.join(',')
  const monthKey = `${now.year}-${now.month}`
  const prevStart = uaeDayStart(prev.year, prev.month, 1)

  // Every loader below is independent: each card fills as ITS read answers (or at
  // once from the last kept result), and nothing waits for the slowest one.
  // The Uffizio vehicles' months are one server call each (`all`), not a chain of batches.
  // (The kept results are named by month/day, so a kept October is never shown as November.)
  const month = useLoad(`month-${monthKey}`, () => loadDaywiseMonth(allIds, now.year, now.month, { all: true }).then(r => r.derived), [allKey, monthKey], tick, monthCodec)
  const prevMonth = useLoad(`prevMonth-${monthKey}`, () => loadPrevMonth(prev, allIds.filter(isUffizioId)), [allKey, monthKey], 0, monthCodec)
  // Today's messages for the whole fleet are far too big to keep: the trips cut from them are (below).
  const today = useLoad('today', () => fetchTodayMessages(allIds), [allKey], tick, VOLATILE)
  const violations = useLoad(`violations-${monthKey}`, () => loadViolations(prevStart, uaeDayStart(now.year, now.month, 1)), [allKey, monthKey], tick)
  const reminders = useLoad('reminders', loadReminders, [allKey], tick)
  const alertEvents = useLoad('alertEvents', loadAlertEvents, [allKey], tick, alertEventsCodec)
  const expenses = useLoad(`expenses-${monthKey}`, () => loadExpenses(now), [allKey, monthKey], 0, expensesCodec)

  // Cutting today into trips is the costly step, so it runs when today's
  // messages change — not on every live update that re-renders the page. Until
  // today's messages answer, today's trips kept from the last visit stand in.
  const [dayKey] = useState(() => uaeMidnightSec())
  const [keptTrips] = useState(() => readPersisted(cacheUserId(), `dash-todayTrips-${dayKey}`, { maxAgeMs: DASH_KEPT_MAX_AGE_MS, decode: tripsCodec.decode })?.value ?? null)
  const todayTrips = useMemo(
    // UAE time (the trip engine's default), like "today" itself — not the browser's zone.
    () => (today.value ? tripsByVehicle(today.value, allVehicles ?? []) : keptTrips),
    // allVehicles only supplies names; the ids are allKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [today.value, allKey, keptTrips],
  )
  useEffect(() => {
    const owner = cacheUserId()
    if (today.value && todayTrips && owner !== null) {
      writePersisted(owner, `dash-todayTrips-${dayKey}`, tripsCodec.encode(todayTrips), { memoryValue: todayTrips })
      removePersisted(owner, `dash-todayTrips-${dayKey - 86400}`) // yesterday's
    }
  }, [today.value, todayTrips, dayKey])

  return useMemo(() => {
    const selected = selectedVehicles ?? []
    const ids = selected.map(v => v.id)
    const idSet = new Set(ids)
    // The vehicle filter only narrows server records when it narrows anything.
    const imeis = selected.length < (allVehicles?.length ?? 0) ? imeiSet(selected) : null
    const elapsed = lastElapsedDay(now.year, now.month)
    const prevDays = new Date(Date.UTC(prev.year, prev.month, 0)).getUTCDate()

    const cur = month.value ? monthFigures(month.value, ids, elapsed) : null
    const last = prevMonth.value ? monthFigures(prevMonth.value, ids, prevDays) : null
    const lastSamePeriod = prevMonth.value ? monthFigures(prevMonth.value, ids, Math.min(elapsed, prevDays)) : null

    // The server's per-vehicle, per-type counts, cut to the filter's vehicles.
    const curCounts = violations.value ? countsFromGroups(violations.value, 'after', idSet) : null
    const prevCounts = violations.value ? countsFromGroups(violations.value, 'before', idSet) : null

    const todayStats = todayTrips ? todayFigures(todayTrips, ids) : null

    // Safety is violations per km: only over the vehicles that can have
    // violations (the Uffizio ones send none, 2-minute samples), or their km
    // would dilute the rate.
    const watchIds = ids.filter(id => !isUffizioId(id))
    const curWatched = month.value && watchIds.length < ids.length ? monthFigures(month.value, watchIds, elapsed) : cur
    const lastWatched = prevMonth.value && watchIds.length < ids.length ? monthFigures(prevMonth.value, watchIds, prevDays) : last
    const safety = watched && curWatched && curCounts ? safetyScoreFromCounts(curCounts, curWatched.totalKm) : null
    const safetyPrev = watched && lastWatched && prevCounts ? safetyScoreFromCounts(prevCounts, lastWatched.totalKm) : null
    const util = utilization(cur)
    const utilPrev = utilization(last)
    const uptime = liveUptime(selected)
    // Trackers that answered at all in the last 24 h (the radar's Response).
    const responded = liveUptime(selected, Date.now() / 1000, 24 * 3600)
    const maintenance = reminders.value ? maintenanceFigures(reminders.value, imeis) : null
    // Narrowed only when the filter narrows anything, like `imeis` above.
    const alertIds = imeis ? idSet : null
    const alerts = alertEvents.value
      ? { events: normalizeAlertEvents(alertEvents.value.rows, alertIds), truncated: alertEvents.value.truncated }
      : null

    return {
      loading: !!allKey && month.value === undefined,
      month: cur,
      monthError: month.error,
      lastMonth: last,
      lastMonthSamePeriod: lastSamePeriod,
      distanceChange: cur && lastSamePeriod ? pctChange(cur.totalKm, lastSamePeriod.totalKm, 0.1) : null,
      today: todayStats,
      todayError: today.error,
      safety,
      safetyPrev,
      violations: curCounts,
      safetyWatched: watched,
      utilization: util,
      utilizationPrev: utilPrev,
      uptime,
      responded,
      efficiency: driveEfficiency(todayStats),
      maintenance,
      // Real mode only (mock mode keeps the browser engine's list): undefined
      // while loading, null when the server could not be read.
      alerts: alertEvents.value === undefined ? undefined : alerts,
      alertsError: alertEvents.error,
      expenses: expenses.value ? expenseFigures(expenses.value, now, 6, imeis) : null,
      expensesError: expenses.error,
      // Month figures only, so this month and last month compare like for like
      // (uptime is a live reading with no history).
      score: fleetScore({ safety, utilization: util }),
      scorePrev: last ? fleetScore({ safety: safetyPrev, utilization: utilPrev }) : null,
      isReal: IS_REAL,
    }
    // now/prev follow monthKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, prevMonth, todayTrips, today.error, violations, reminders, alertEvents, expenses, selectedVehicles, allVehicles, allKey, monthKey, watched])
}
