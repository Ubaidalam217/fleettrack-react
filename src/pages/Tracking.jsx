import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { vehicleLabel } from '../utils/vehicleLabel'
import { MapContainer, TileLayer, Polyline, ZoomControl, useMap } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import Sidebar from '../components/Sidebar'
import Header from '../components/Header'
import VehicleDetailPanel from '../components/tracking/VehicleDetailPanel'
import VehicleListCard, { LIST_CARD_CSS } from '../components/tracking/VehicleListCard'
import VehiclePopup, { VEHICLE_POPUP_CSS } from '../components/tracking/VehiclePopup'
import VehicleMarker, { VEHICLE_MARKER_CSS, VEHICLE_ICON_PX } from '../components/tracking/VehicleMarker'
import VehicleClusterLayer, { VEHICLE_CLUSTER_CSS } from '../components/tracking/VehicleClusterLayer'
import { useLiveRefreshSec, useThrottledValue, vehiclesGained, liveRefreshTag } from '../data/liveRefresh'
import ReplayPanel from '../components/tracking/ReplayPanel'
import ReplayPlayerBar from '../components/tracking/ReplayPlayerBar'
import useReplayFuel from '../hooks/useReplayFuel'
import ReplayMapLayers, { REPLAY_LAYERS_CSS } from '../components/tracking/ReplayMapLayers'
import ReplayInfoCard, { ReplayDockedCard, REPLAY_INFO_CSS } from '../components/tracking/ReplayInfoCard'
import GeozoneControls from '../components/tracking/GeozoneControls'
import GeozoneLayer, { GEOZONE_LAYER_CSS } from '../components/tracking/GeozoneLayer'
import { useGeozoneView } from '../hooks/useGeozoneView'
import { loadCardPrefs, saveCardPrefs, normalizeCardPrefs } from '../utils/replayCard'
import { useReplayView } from '../hooks/useReplayView'
import { DEFAULT_REPLAY_FIELDS } from '../components/tracking/replayFields'
import VehicleActionMenu from '../components/tracking/VehicleActionMenu'
import VehicleConsole from '../components/tracking/VehicleConsole'
import VehicleInfoDialog from '../components/tracking/VehicleInfoDialog'
import UnregisteredDriverDialog from '../components/tracking/UnregisteredDriverDialog'
import NearestAssetsModal from '../components/tracking/NearestAssetsModal'
import ShareLocationDialog from '../components/tracking/ShareLocationDialog'
import ConfirmDialog from '../components/tracking/ConfirmDialog'
import ToastStack from '../components/tracking/Toasts'
import { useToasts } from '../hooks/useToasts'
import { useFlespiMQTT } from '../hooks/useFlespiMQTT'
import { isUffizioVehicle } from '../utils/uffizioLive'
import {
  ALL, FILTERS, statusColor, statusLabel,
  filterLabel, filterColor, countByFilter, matchesFilter,
} from '../utils/vehicleStatus'
import { fetchDeviceTrack } from '../utils/replay'
import { tripPoints, localDay } from '../utils/replayTrips'
import { indexAtTime, replayStateOf } from '../utils/replayTimeline'
import { MAX_TRACES, nextTraceColor, appendPoint, createTrace, tracePanOrder, traceStamp, TRACE_PAN_DWELL_MS } from '../utils/traces'
import { ACTIONS, DELIVERED, sendDeviceAction, logCommand } from '../services/deviceCommands'
import { useGeofences, useAlerts, useDrivers, useVehicles, useCompanies, useBranches, useGroups, driverNameForDevice, driverDisplayForDevice, settingsProfileForImei, vehicleByImei } from '../data/settings'
import { useSession } from '../data/session'
import { IS_REAL } from '../data/mode'
import FleetTreeHeader, { GroupsToggle } from '../components/tracking/FleetTreeHeader'
import LiveHeatLayer from '../components/tracking/LiveHeatLayer'
import HeatMapControls from '../components/tracking/HeatMapControls'
import { useLiveHeat } from '../hooks/useLiveHeat'
import { markerVisible } from '../utils/liveMarkerVisibility'
import { buildFleetTree, levelsForRole, placesOf, vehicleIdsOf } from '../utils/fleetTree'
import { isOwned, sharedFromText } from '../utils/vehiclePlacement'
import SharedChip from '../components/SharedChip'
import { FilterToggle, FilterPanel } from '../components/tracking/LiveMapFilters'
import { EMPTY_FILTERS, vehicleAttributes, matchesAttributes, filterOptions } from '../utils/liveMapFilters'
import { loadSheetMode, saveSheetMode, SHEET_MIN_VH, SHEET_MAX_VH, SHEET_DEFAULT_VH, clampSheetVh } from '../utils/sheetMode'
import { popupDensity, popupPads, popupPanDelta, isSettling, POPUP_SETTLE_MS } from '../utils/popupFit'

// Client, 2026-11-02: hide the details card that opens under a selected vehicle
// in the list (Status, Speed, Fleet No, Driver, Heading, Last Update, Location,
// Center). Hidden, not deleted — set this back to true to bring it back.
const SHOW_VEHICLE_LIST_CARD = false

// Points per second at 1x. The playback effect derives its tick interval and
// its stride from this and the chosen speed multiplier.
const REPLAY_BASE_STEP_MS = 400
// Ceiling on how often state is allowed to change during playback. Without it,
// 10x would mean a 40ms tick — 25 re-renders a second of the whole page — so
// past this point the track advances several points per tick instead.
const MAX_TICKS_PER_SEC = 8

const DESKTOP_MIN = 1024
// v2 (2026-11-16): Driver and Mobile added, Heading off by default — a new key
// so the old default saved as "heading on" does not override that.
const FIELDS_KEY  = 'ft-replay-fields.v2'

// ── Detail sheet sizing ──
// Height is stored in vh rather than px so a saved size still means the same
// share of the screen on a different monitor.
const SHEET_KEY        = 'ft-sheet-vh'
// Minimised: the grip plus the tab strip and its borders, measured off the
// rendered panel. Mobile has no grip, hence the two numbers.
const SHEET_MIN_PX         = 49
const SHEET_MIN_PX_MOBILE  = 41
// Matches the previous fixed mobile sheet — that breakpoint keeps the plain
// bottom-sheet behaviour and only gains minimise.
const SHEET_MOBILE_H = '52vh'

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))

function loadSheetVh() {
  try {
    const n = Number(localStorage.getItem(SHEET_KEY))
    const c = clampSheetVh(n)
    if (c != null) return c
  } catch { /* private mode */ }
  return SHEET_DEFAULT_VH
}

// Fix Leaflet default icon broken by bundlers
delete L.Icon.Default.prototype._getIconUrl
L.Icon.Default.mergeOptions({
  iconRetinaUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png',
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
})

function loadFields() {
  try {
    const saved = JSON.parse(localStorage.getItem(FIELDS_KEY) || 'null')
    return saved ? { ...DEFAULT_REPLAY_FIELDS, ...saved } : DEFAULT_REPLAY_FIELDS
  } catch {
    return DEFAULT_REPLAY_FIELDS
  }
}

function fmt(ts) {
  if (!ts) return 'N/A'
  return new Date(ts * 1000).toLocaleString()
}

// "09/11 18:49" — the list row's short last update; the full one is its tooltip.
function fmtShort(ts) {
  if (!ts) return 'N/A'
  const d = new Date(ts * 1000)
  const p = n => String(n).padStart(2, '0')
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// Our register's plate (else fleet no.) first; the Flespi device name only for
// a tracker nobody has registered (utils/vehicleLabel.js).
const vehicleName = v => vehicleLabel(v)

function MapFlyTo({ target }) {
  const map = useMap()
  useEffect(() => {
    if (!target) return
    map.flyTo([target.lat, target.lng], 15, { animate: true, duration: 1 })
  }, [target]) // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

// The live view: the whole country rather than one vehicle. Used for the map's
// opening frame and again whenever the user leaves replay for live tracking.
const UAE_VIEW = { center: [24.2, 54.5], zoom: 7 }

// Separate from MapFlyTo because that one is a vehicle-level zoom driven by a
// coordinate, and this is a fixed fleet-wide frame driven by a click. `trigger`
// is a counter, so asking for the same view twice still moves the map; it
// starts falsy so this does nothing on mount — MapContainer already opens here.
function MapLiveView({ trigger }) {
  const map = useMap()
  useEffect(() => {
    if (!trigger) return
    map.setView(UAE_VIEW.center, UAE_VIEW.zoom, { animate: true, duration: 0.8 })
  }, [trigger]) // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

// Keeps the replay marker on screen and clear of the player bar as the track
// plays.
//
// The inset along the bottom is what stops the marker and its info card from
// ending up underneath the player bar. Only pans when the marker has actually
// left the safe rectangle, so it doesn't drag the map away from a user who
// panned somewhere deliberately, and never animates — at 10x a smooth pan is
// still running when the next point arrives.
const FOLLOW_INSET = { top: 70, right: 60, bottom: 175, left: 60 }

/** Height of the replay player bar over the map's bottom edge, with its margin. */
function replayBarInset(map, fallback) {
  const bar = map.getContainer().parentElement?.querySelector('.track-replay-bar')
  return bar ? bar.offsetHeight + 24 : fallback
}

function ReplayFollow({ point }) {
  const map = useMap()
  useEffect(() => {
    if (!point) return
    const size = map.getSize()
    const p    = map.latLngToContainerPoint([point.lat, point.lng])
    const bottom = Math.min(replayBarInset(map, FOLLOW_INSET.bottom) + 20, size.y * 0.6)

    // Positive dy pans the view down, which moves the marker up the screen.
    let dx = 0
    let dy = 0
    if (p.x < FOLLOW_INSET.left)               dx = p.x - FOLLOW_INSET.left
    else if (p.x > size.x - FOLLOW_INSET.right) dx = p.x - (size.x - FOLLOW_INSET.right)
    if (p.y < FOLLOW_INSET.top)                dy = p.y - FOLLOW_INSET.top
    else if (p.y > size.y - bottom)            dy = p.y - (size.y - bottom)

    if (dx || dy) map.panBy([dx, dy], { animate: false })
  }, [point]) // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

// Frames a replay trip when one is picked in the panel (and the whole range
// when going back to it). `fit.n` is a counter, so picking the same trip again
// re-frames it. The bottom padding is the player bar's live height, capped so
// a short map can still show the route.
function ReplayFitBounds({ fit }) {
  const map = useMap()
  useEffect(() => {
    if (!fit?.points?.length) return
    const height = map.getSize().y
    const bottom = Math.min(replayBarInset(map, 150) + 10, height * 0.55)
    map.fitBounds(
      L.latLngBounds(fit.points.map(p => [p.lat, p.lng])),
      { paddingTopLeft: [50, 60], paddingBottomRight: [50, bottom], maxZoom: 16, animate: true }
    )
  }, [fit]) // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

// Follow: re-centre on the followed vehicle every time its position changes,
// and drop the follow the moment the user takes the map back.
//
// `dragstart` is the signal for "manually pans" because Leaflet only fires it
// for a real pointer drag — map.setView() below never triggers it, so the
// follow cannot cancel itself. Keyboard panning fires it too. Programmatic
// zoom would muddy `zoomstart`, which is why that one is left alone.
function FollowVehicle({ target, onManualPan }) {
  const map = useMap()

  useEffect(() => {
    if (!target) return
    map.setView([target.lat, target.lng], map.getZoom(), { animate: true, duration: 0.6 })
  }, [target?.lat, target?.lng]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!target) return
    map.on('dragstart', onManualPan)
    return () => { map.off('dragstart', onManualPan) }
  }, [map, target, onManualPan])

  return null
}

// Trace: take the map to a traced vehicle on its next update, wherever the map is now (client,
// 2026-12-24). With several vehicles traced the map visits them one by one, TRACE_PAN_DWELL_MS
// apart, so each update gets a look. A trace that has just been switched on does not pan (its
// first fix is already the current one); Follow and Replay keep the map when they hold it.
function TracePan({ traces, paused }) {
  const map = useMap()
  const tracesRef = useRef(traces)
  tracesRef.current = traces
  const seen = useRef({})
  const queue = useRef([])
  const timer = useRef(null)
  const lastId = useRef(null)

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

  useEffect(() => {
    const ids = Object.keys(traces)
    for (const id of Object.keys(seen.current)) if (!(id in traces)) delete seen.current[id]
    queue.current = queue.current.filter(id => id in traces)
    for (const id of ids) if (!(id in seen.current)) seen.current[id] = traceStamp(traces[id])
    if (paused) {
      // The map is elsewhere: what updated meanwhile is not a reason to jump when it is released.
      for (const id of ids) seen.current[id] = traceStamp(traces[id])
      queue.current = []
      return
    }
    for (const o of tracePanOrder(traces, seen.current, lastId.current)) {
      seen.current[o.id] = o.stamp
      if (!queue.current.includes(o.id)) queue.current.push(o.id)
    }
    const step = () => {
      timer.current = null
      const id = queue.current.shift()
      if (id == null) return
      const t = tracesRef.current[id]
      const last = t?.points[t.points.length - 1]
      if (last) {
        map.setView([last[0], last[1]], map.getZoom(), { animate: true, duration: 0.6 })
        lastId.current = id
      }
      if (queue.current.length) timer.current = setTimeout(step, TRACE_PAN_DWELL_MS)
    }
    if (!timer.current && queue.current.length) step()
  }, [traces, paused, map])

  return null
}

// Keeps an open marker popup fully inside the map box.
//
// Leaflet's own autoPan is switched off on the popup (see VehiclePopup),
// because it only measures once, at open, against the popup's *initial* size.
// Our card then grows — the reverse-geocoded address lands a second later and
// can add a line — and the grown card silently overhangs the edge it was
// already flush against. This measures the real rect instead, and re-measures
// on every size change until the popup closes.
const POPUP_FIT_PAD = { top: 14, right: 14, bottom: 14, left: 14 }
// The popup's own furniture around its content box: the tip below it plus the
// wrapper's rounding. Subtracted when capping the content height.
const POPUP_CHROME_PX = 22
// Below this the card has no room for even the name and status, so it is
// allowed to overhang rather than shrink into a sliver.
const POPUP_MIN_PX    = 96
// Bottom edge of the floating list toggle (12px inset + its own height).
const POPUP_TOGGLE_PX = 50

function PopupFit() {
  const map = useMap()

  useEffect(() => {
    const container = map.getContainer()
    let ro      = null
    let settle  = null
    let openEl  = null
    let source  = null
    // Re-fits are only allowed while the popup is settling: just after it
    // opened (the address lands, the fly-to ends) or the box was resized (the
    // sheet moved). After that a live update must never pan the map by itself
    // (client, 2026-12: "the popup slides at any time").
    let armedUntil = 0
    // Set by a real pointer drag and cleared by the next programmatic trigger.
    // A user who drags an open popup off the edge meant to; a fly-to or a
    // sheet resize that does the same thing did not.
    let userPanned = false

    const arm = () => { armedUntil = Date.now() + POPUP_SETTLE_MS }

    // The card is shown at the density that fits the visible map: the map box
    // IS the visible area (the detail sheet is its flex sibling).
    const applyDensity = () => {
      const h = container.clientHeight
      const d = popupDensity(h)
      if (container.dataset.popupDensity !== d) container.dataset.popupDensity = d
      return { h, d }
    }

    const fit = () => {
      const el = openEl
      if (!el) return
      const { h, d } = applyDensity()
      const box = container.getBoundingClientRect()

      // The replay player bar covers the map's bottom edge while a replay plays.
      const pads = popupPads(box.height, {
        base: POPUP_FIT_PAD.top, togglePx: POPUP_TOGGLE_PX, mini: d === 'mini',
        bottomInset: replayBarInset(map, POPUP_FIT_PAD.bottom),
      })

      // Last resort for a box too short even for the mini card: cap the card
      // and let it scroll rather than cut it off.
      const content = el.querySelector('.leaflet-popup-content')
      if (content) {
        const avail = h - pads.top - pads.bottom - POPUP_CHROME_PX
        content.style.maxHeight = `${Math.max(POPUP_MIN_PX, avail)}px`
        content.style.overflowY = 'auto'
      }

      const r = el.getBoundingClientRect()
      if (!r.width || !r.height) return

      let markerBottom = null
      try {
        const ll = source?.getLatLng?.()
        if (ll) markerBottom = map.latLngToContainerPoint(ll).y + VEHICLE_ICON_PX / 2
      } catch { /* marker removed */ }

      const { dx, dy } = popupPanDelta(r, box, pads, { side: POPUP_FIT_PAD.left, markerBottom })
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return
      map.panBy([dx, dy], { animate: true, duration: 0.3 })
    }

    const schedule = () => {
      if (!isSettling(armedUntil, Date.now())) return
      clearTimeout(settle)
      settle = setTimeout(fit, 70)
    }

    const onOpen = e => {
      const el = e.popup.getElement()
      if (!el) return
      openEl = el
      source = e.popup._source ?? null
      userPanned = false
      arm()
      applyDensity()
      ro?.disconnect()
      ro = new ResizeObserver(schedule)
      ro.observe(el)
      schedule()
    }

    const onClose = () => {
      ro?.disconnect()
      ro = null
      openEl = null
      source = null
      clearTimeout(settle)
    }

    // Fitting on moveend rather than once at open is what makes this hold.
    // Selecting a vehicle opens the popup *and* starts a one-second fly-to;
    // anything we pan mid-flight is simply overwritten when the fly lands on
    // its own target. Waiting for the move to finish is the only reliable
    // moment to measure. Our own panBy lands here too, but by then the popup
    // is inside the box and fit() returns without moving anything, so this
    // settles in one extra pass instead of looping.
    const onDragStart = () => { userPanned = true }
    const onMoveEnd   = () => { if (!userPanned) schedule() }
    // Dragging the detail sheet or opening it shrinks the map under an already
    // open popup, which is the other way a card ends up half behind the sheet.
    // MapAutoSize's invalidateSize() is what fires this. The density is
    // updated at once (the card shrinks before it is measured).
    const onResize    = () => { applyDensity(); userPanned = false; arm(); schedule() }

    applyDensity()
    map.on('popupopen',  onOpen)
    map.on('popupclose', onClose)
    map.on('dragstart',  onDragStart)
    map.on('moveend',    onMoveEnd)
    map.on('resize',     onResize)
    return () => {
      map.off('popupopen',  onOpen)
      map.off('popupclose', onClose)
      map.off('dragstart',  onDragStart)
      map.off('moveend',    onMoveEnd)
      map.off('resize',     onResize)
      ro?.disconnect()
      clearTimeout(settle)
      delete container.dataset.popupDensity
    }
  }, [map])

  return null
}

// Menu glyphs. Inline rather than lucide-react imports to match the rest of
// this page, which draws its own icons.
const MenuIcon = {
  info: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5M12 7.6v.2" />
    </svg>
  ),
  follow: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 1.5v2.5M12 20v2.5M1.5 12h2.5M20 12h2.5" />
    </svg>
  ),
  trace: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 18c4 0 3-9 7-9s3 6 7 6 4-4 4-4" />
    </svg>
  ),
  replay: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <polygon points="6 4 20 12 6 20" />
    </svg>
  ),
  poll: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12.5a9 9 0 0114 0" />
      <path d="M8.5 16a4.5 4.5 0 017 0" />
      <circle cx="12" cy="19.5" r="1.2" fill="currentColor" />
    </svg>
  ),
  nearest: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 21s7-5.7 7-11a7 7 0 10-14 0c0 5.3 7 11 7 11z" />
      <circle cx="12" cy="10" r="2.5" />
    </svg>
  ),
  share: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="18" cy="5" r="2.6" />
      <circle cx="6" cy="12" r="2.6" />
      <circle cx="18" cy="19" r="2.6" />
      <path d="M8.3 10.8l7.4-4.4M8.3 13.2l7.4 4.4" />
    </svg>
  ),
}

// Leaflet caches its container size, so any layout change that resizes the map
// box leaves grey gutters — and a stale getSize() — until invalidateSize()
// runs.
//
// Observing the container beats firing a timer after each layout change: a
// timer has to guess when the sheet and list transitions have settled, and
// when it guesses short Leaflet keeps reporting the pre-transition height.
// ReplayFollow's safe-rect maths reads getSize(), so that staleness silently
// stopped the map following the replay marker at all.
function MapAutoSize() {
  const map = useMap()
  useEffect(() => {
    let raf = null
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => map.invalidateSize({ animate: false }))
    })
    ro.observe(map.getContainer())
    return () => { ro.disconnect(); cancelAnimationFrame(raf) }
  }, [map])
  return null
}

export default function Tracking({ isDark, toggleTheme, themeMode, setTheme }) {
  const [isDesktop, setIsDesktop] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= DESKTOP_MIN
  )
  // Sidebar: closed on mobile, open on desktop
  const [sidebarOpen, setSidebarOpen] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= DESKTOP_MIN
  )
  // Vehicle list: one piece of state for both breakpoints now. Open by default
  // on desktop, closed on mobile where it covers the map.
  const [listOpen, setListOpen] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= DESKTOP_MIN
  )

  // Backed by the same scoped store Settings > Address - Geofence reads (see
  // data/settings.js): a BG user sees its own BG's shapes, Super Admin sees
  // every tenant's (consistent with how it sees every device — see
  // data/fleetScope.js), mock mode sees the seeded demo shapes. Which of them
  // the map draws is useGeozoneView's (off by default, remembered per user).
  const geofences = useGeofences()
  // "Vehicle rules" in the geofence options reads the alert rules already loaded.
  const alertRules = useAlerts()
  // Subscribed so the list's Driver line and the driver search follow edits on
  // Settings > Driver; the names themselves come from driverNameForDevice.
  useDrivers()
  // Also what the attribute filters read (Company, Branch, Asset Group…).
  const settingsVehicles = useVehicles()
  const companies = useCompanies()
  const branches = useBranches()
  // The list tree (Group → BG → Branch) reads these too.
  const groupsList = useGroups()
  const { user: me } = useSession()
  // The replay's vehicle card: shown, pinned, compact (utils/replayCard.js).
  const [cardPrefs, setCardPrefsState] = useState(() => loadCardPrefs(me?.id))
  const cardPrefsFor = useRef(me?.id)
  useEffect(() => {
    if (cardPrefsFor.current === me?.id) return
    cardPrefsFor.current = me?.id
    setCardPrefsState(loadCardPrefs(me?.id))
  }, [me?.id])
  const setCardPrefs = useCallback(next => {
    const p = normalizeCardPrefs(next)
    setCardPrefsState(p)
    saveCardPrefs(me?.id, p)
  }, [me?.id])
  // Marker clustering (15.2): on unless this user turned it off in this browser.
  const clusterKey = `fm.liveMap.cluster.${me?.id ?? 'demo'}`
  const [clusterOn, setClusterOn] = useState(() => {
    try { return localStorage.getItem(clusterKey) !== '0' } catch { return true }
  })
  const toggleCluster = () => setClusterOn(on => {
    try { localStorage.setItem(clusterKey, on ? '0' : '1') } catch { /* private window */ }
    return !on
  })
  // Two per-viewer view options (this browser only): "Hide vehicles" while the
  // heat map is on, and "Only this vehicle" for the selected one.
  const viewKey = k => `fm.liveMap.${k}.${me?.id ?? 'demo'}`
  const readFlag = k => { try { return localStorage.getItem(viewKey(k)) === '1' } catch { return false } }
  const writeFlag = (k, on) => { try { localStorage.setItem(viewKey(k), on ? '1' : '0') } catch { /* private window */ } }
  const [hideVehicles, setHideVehiclesState] = useState(() => readFlag('hideVehicles'))
  const [onlyFocus, setOnlyFocusState] = useState(() => readFlag('onlyFocus'))
  const setHideVehicles = on => { writeFlag('hideVehicles', on); setHideVehiclesState(on) }
  const setOnlyFocus = on => { writeFlag('onlyFocus', on); setOnlyFocusState(on) }
  // Live vehicle data, shared MQTT session, no REST polling. The map and shell
  // render immediately — nothing here gates the UI. Vehicles appear as MQTT
  // messages arrive; the hook's background REST bootstrap only fills in names
  // and last-known positions if and when it returns.
  // With the Uffizio vehicles (client, 2026-11-25): first-class on the map,
  // the list, the counts and the filters; data every ~2 min (utils/uffizioLive.js).
  const { vehicles: liveVehicles, isConnected, connecting, error, noVehicles, tokenError } = useFlespiMQTT({ withUffizio: true })
  // Account Settings › Live refresh: the list, markers and counts redraw from
  // the feed at most this often (0 = every message). Traces still take every
  // fix from liveVehicles, so a traced path loses no points between ticks.
  const refreshSec = useLiveRefreshSec()
  const shownVehicles = useThrottledValue(liveVehicles, refreshSec * 1000, vehiclesGained)

  // The Console writes to Flespi and gets the saved record back, but the MQTT
  // store is module-level and only reads device metadata once at startup.
  // Rather than reach into the live-data hook, the saved master is layered on
  // top here — the list updates immediately, and a reload picks the same values
  // up from Flespi anyway.
  const [masterOverrides, setMasterOverrides] = useState({})
  const vehicles = useMemo(() => (
    Object.keys(masterOverrides).length === 0
      ? shownVehicles
      : shownVehicles.map(v => (masterOverrides[v.id] ? { ...v, master: masterOverrides[v.id] } : v))
  ), [shownVehicles, masterOverrides])

  const { toasts, push: pushToast, dismiss: dismissToast } = useToasts()

  // ── Menu-driven state ──
  // Follow is single-slot by design: two vehicles cannot both hold the centre.
  const [followId, setFollowId] = useState(null)
  // { [vehicleId]: { color, points: [[lat,lng]…], lastTs } }
  const [traces, setTraces]     = useState({})
  // The Console is opened from the detail panel's own toolbar, so it is only
  // ever about the selected vehicle — but it still holds an id rather than a
  // boolean, so the open dialog cannot be re-pointed by a change of selection.
  const [consoleVehicleId, setConsoleVehicleId] = useState(null)
  // "Vehicle information" (custom fields) from the ⋮ menu.
  const [infoVehicleId, setInfoVehicleId] = useState(null)
  // An unregistered Driver ID tapped in the list: { code, vehicleId }.
  const [unregDriver, setUnregDriver] = useState(null)
  const [nearestVehicleId, setNearestVehicleId] = useState(null)
  // Client, 2026-11-10: share a vehicle's live location for a set time.
  const [shareVehicleId, setShareVehicleId] = useState(null)
  const [pendingCommand, setPendingCommand]     = useState(null) // { vehicleId, actionKey }
  const [commandBusy, setCommandBusy]           = useState(false)

  // ── Detail sheet size ──
  // 'normal' is the draggable height; 'min' is the bare tab strip; 'max' takes
  // the whole column and squeezes the map to nothing.
  const [sheetVh, setSheetVh]     = useState(loadSheetVh)
  const [sheetMode, setSheetMode] = useState(loadSheetMode)
  const [sheetDragging, setSheetDragging] = useState(false)
  const sheetRef = useRef(null)
  // Where each toggle came from, so a second click puts the sheet back exactly
  // where it was rather than always dropping to 'normal'.
  const minFromRef = useRef('normal')
  const maxFromRef = useRef('normal')

  const [activeTab, setActiveTab]   = useState(ALL)
  const [search, setSearch]         = useState('')
  const [attrFilters, setAttrFilters] = useState(EMPTY_FILTERS)
  // List tree: which groups are folded (kept per browser) and which top-level
  // bars the user has unticked off the map (this visit only). Bars, not
  // vehicles: a vehicle shared to two places (client, 2026-11-13) leaves the
  // map only when every bar it sits under is unticked.
  const [collapsedKeys, setCollapsedKeys] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem('fm.liveTree.collapsed') || '[]')) } catch { return new Set() }
  })
  const [hiddenTops, setHiddenTops] = useState(() => new Set())
  // The Groups button: the list grouped (default) or plain. Kept per browser.
  const [groupsOn, setGroupsOn] = useState(() => {
    try { return localStorage.getItem('fm.liveTree.on') !== '0' } catch { return true }
  })
  const toggleGroups = () => setGroupsOn(on => {
    try { localStorage.setItem('fm.liveTree.on', on ? '0' : '1') } catch { /* private window */ }
    return !on
  })
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [focusId, setFocusId]       = useState(null)
  const [flyTarget, setFlyTarget]   = useState(null)
  const [openPopupId, setOpenPopupId] = useState(null)
  const flyCount                    = useRef(0)
  const rowRefs                     = useRef(new Map())

  // Replay/History: scoped to one vehicle at a time.
  const [replayVehicleId, setReplayVehicleId] = useState(null)
  const [replayPoints, setReplayPoints]       = useState([])
  const [replayIndex, setReplayIndex]         = useState(0)
  const [replayPlaying, setReplayPlaying]     = useState(false)
  const [replayLoading, setReplayLoading]     = useState(false)
  const [replayError, setReplayError]         = useState(null)
  const [replayTruncated, setReplayTruncated] = useState(false)
  // The period now on screen, for the Share link.
  const [replayRange, setReplayRange] = useState(null)
  const [replayStatus, setReplayStatus]       = useState(null)
  const [replaySpeed, setReplaySpeed]         = useState(1)
  const [replayFields, setReplayFields]       = useState(loadFields)
  // replayPoints is what plays. Picking a trip in the dock narrows it to that
  // trip's slice of replayAllPoints — the whole loaded range, kept so going
  // back (or to another trip) never re-fetches. The dock lists the trips
  // (utils/replayTrips.js); replayTrip is the one playing, null = whole range.
  const [replayAllPoints, setReplayAllPoints] = useState([])
  const [replayTrip, setReplayTrip]           = useState(null)
  const [replayFit, setReplayFit]             = useState(null)
  // Events (approved replay "Option C"): the one whose card is open, and a
  // request — from the panel or the timeline — to zoom to one and open it.
  const [replayActiveEvent, setReplayActiveEvent] = useState(null)
  const [replayFocus, setReplayFocus]             = useState(null)

  const setFields = useCallback(next => {
    setReplayFields(next)
    try { localStorage.setItem(FIELDS_KEY, JSON.stringify(next)) } catch { /* private mode */ }
  }, [])

  // ── Sheet resize ──
  // Measures the live rect rather than deriving from sheetVh, so a drag that
  // starts from 'min' or 'max' picks up exactly where the sheet is on screen
  // instead of jumping to the last stored height first.
  const startSheetDrag = useCallback(e => {
    if (e.button != null && e.button !== 0) return
    const box = sheetRef.current?.getBoundingClientRect()
    if (!box) return
    e.preventDefault()

    const startY = e.clientY
    const startH = box.height
    const minPx  = window.innerHeight * SHEET_MIN_VH / 100
    const maxPx  = window.innerHeight * SHEET_MAX_VH / 100
    let latest   = startH

    setSheetMode('normal')
    saveSheetMode('normal')
    setSheetDragging(true)

    // Dragging up (negative dy) has to make the sheet taller.
    const onMove = ev => {
      latest = clamp(startH - (ev.clientY - startY), minPx, maxPx)
      setSheetVh(latest / window.innerHeight * 100)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      setSheetDragging(false)
      try {
        localStorage.setItem(SHEET_KEY, String(latest / window.innerHeight * 100))
      } catch { /* private mode */ }
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }, [])

  const toggleSheetMin = useCallback(() => {
    setSheetMode(m => {
      if (m === 'min') { saveSheetMode(minFromRef.current); return minFromRef.current }
      minFromRef.current = m
      saveSheetMode('min')
      return 'min'
    })
  }, [])

  const toggleSheetMax = useCallback(() => {
    setSheetMode(m => {
      if (m === 'max') { saveSheetMode(maxFromRef.current); return maxFromRef.current }
      maxFromRef.current = m
      return 'max'
    })
  }, [])

  const restoreSheet = useCallback(() => {
    setSheetMode(m => {
      if (m !== 'min') return m
      saveSheetMode(minFromRef.current)
      return minFromRef.current
    })
  }, [])

  const clearReplay = useCallback(() => {
    setReplayVehicleId(null)
    setReplayPoints([])
    setReplayAllPoints([])
    setReplayTrip(null)
    setReplayFit(null)
    setReplayIndex(0)
    setReplayPlaying(false)
    setReplayError(null)
    setReplayTruncated(false)
    setReplayStatus(null)
    setReplayRange(null)
    setReplayActiveEvent(null)
    setReplayFocus(null)
  }, [])

  // Leaving replay is this page's "go live" action, and going live re-frames
  // the map on the country.
  //
  // Deliberately a wrapper rather than part of clearReplay: that also runs when
  // you merely pick a different vehicle (see selectVehicle), and zooming out to
  // the whole of the UAE on every row click would be unusable.
  const [liveViewTick, setLiveViewTick] = useState(0)
  // "‹ Live Map" (client, 2026-11-16): back to live with THAT vehicle still
  // selected and centred — not the whole country.
  const exitReplayToLive = useCallback(() => {
    const v = vehicles.find(x => x.id === replayVehicleId)
    clearReplay()
    if (v && v.lat != null && v.lng != null) {
      setFocusId(v.id)
      setOnlyFocus(true) // "Live" shows only that vehicle (client, 2026-11-04); Show all brings the rest back
      setFlyTarget({ lat: v.lat, lng: v.lng, n: ++flyCount.current })
    } else {
      setLiveViewTick(n => n + 1)
    }
  }, [clearReplay, vehicles, replayVehicleId])

  // Playback starts: fold the detail sheet down to its tab strip so the map has
  // the column to itself.
  //
  // Edge-triggered on purpose. Running on every render while playing would
  // fight the sheet's own minimise control — the user could never reopen the
  // panel mid-replay, which is the one thing the control is for. Pausing
  // deliberately does not restore it; where the sheet sits afterwards is the
  // user's call.
  const wasPlayingRef = useRef(false)
  useEffect(() => {
    if (replayPlaying && !wasPlayingRef.current) {
      setSheetMode(m => {
        if (m === 'min') return m
        // The same bookkeeping toggleSheetMin does, so the restore control puts
        // the sheet back where it was rather than dropping it to 'normal'.
        minFromRef.current = m
        return 'min'
      })
    }
    wasPlayingRef.current = replayPlaying
  }, [replayPlaying])

  // Fixed-pace playback. Above MAX_TICKS_PER_SEC the stride grows instead of
  // the tick shrinking, so 10x stays at ~6 renders/sec while still covering 25
  // points a second.
  useEffect(() => {
    if (!replayPlaying || replayPoints.length === 0) return
    if (replayIndex >= replayPoints.length - 1) { setReplayPlaying(false); return }

    const ptsPerSec = (1000 / REPLAY_BASE_STEP_MS) * replaySpeed
    const stride    = Math.max(1, Math.ceil(ptsPerSec / MAX_TICKS_PER_SEC))
    const tickMs    = Math.round(1000 * stride / ptsPerSec)

    const t = setTimeout(
      () => setReplayIndex(i => Math.min(i + stride, replayPoints.length - 1)),
      tickMs
    )
    return () => clearTimeout(t)
  }, [replayPlaying, replayIndex, replayPoints.length, replaySpeed])

  const handleReplayLoad = useCallback(async (fromTs, toTs) => {
    if (!replayVehicleId) return
    setReplayLoading(true)
    setReplayError(null)
    setReplayStatus(null)
    try {
      const { points, truncated } = await fetchDeviceTrack(replayVehicleId, fromTs, toTs, setReplayStatus)
      setReplayPoints(points)
      setReplayAllPoints(points)
      setReplayTrip(null)
      setReplayIndex(0)
      setReplayPlaying(false)
      setReplayActiveEvent(null)
      setReplayTruncated(truncated)
      setReplayRange(points.length ? { fromTs, toTs } : null)
      if (points.length === 0) {
        setReplayError('No GPS points in this range.')
      } else {
        // Frame the whole route, clear of the player bar.
        setReplayFit(f => ({ points, n: (f?.n ?? 0) + 1 }))
      }
    } catch (e) {
      setReplayError(e.message)
      setReplayPoints([])
      setReplayAllPoints([])
      setReplayTrip(null)
    } finally {
      setReplayLoading(false)
      setReplayStatus(null)
    }
  }, [replayVehicleId])

  // Play one trip (from the panel's list) or, with null, the whole range again —
  // a slice of what is loaded, then the map is framed on it. Back on the whole
  // range the playhead stays on the point it was on inside the trip. Paused
  // unless asked (client, 2026-11-16): only ▶ and "Play from here" play.
  //   opts.play  start playing ("Play from here")
  //   opts.atTs  put the playhead on this moment instead
  //   opts.fit   false: leave the map where it is
  const selectReplayTrip = useCallback((trip, opts = {}) => {
    const pts = trip ? tripPoints(replayAllPoints, trip) : replayAllPoints
    if (!pts.length) return
    setReplayPoints(pts)
    setReplayTrip(trip ?? null)
    setReplayIndex(
      opts.atTs != null ? indexAtTime(pts, opts.atTs)
        : trip ? 0
          : clamp((replayTrip?.fromIdx ?? 0) + replayIndex, 0, pts.length - 1)
    )
    setReplayPlaying(!!opts.play)
    if (opts.fit !== false) setReplayFit(f => ({ points: pts, n: (f?.n ?? 0) + 1 }))
  }, [replayAllPoints, replayTrip, replayIndex])

  // An event picked in the panel or on the timeline: pause, zoom to it and
  // open its card. One outside the trip playing goes back to the whole range
  // first, so its dot is on the map.
  const focusReplayEvent = useCallback((e) => {
    setReplayPlaying(false)
    const first = replayPoints[0]?.ts
    const last = replayPoints[replayPoints.length - 1]?.ts
    if (first == null || e.fromTs < first || e.fromTs > last) selectReplayTrip(null, { fit: false })
    setReplayActiveEvent(e.id)
    setReplayFocus(f => ({ id: e.id, n: (f?.n ?? 0) + 1 }))
  }, [replayPoints, selectReplayTrip])

  // "▶ Play from here" on an event's card.
  const playReplayFrom = useCallback((e) => {
    const first = replayPoints[0]?.ts
    const last = replayPoints[replayPoints.length - 1]?.ts
    if (first != null && e.fromTs >= first && e.fromTs <= last) {
      setReplayIndex(indexAtTime(replayPoints, e.fromTs))
      setReplayPlaying(true)
    } else {
      selectReplayTrip(null, { atTs: e.fromTs, play: true, fit: false })
    }
  }, [replayPoints, selectReplayTrip])

  // Track the viewport so the list toggle can behave differently per breakpoint
  // without a second piece of state to keep in sync.
  useEffect(() => {
    const onResize = () => {
      const desktop = window.innerWidth >= DESKTOP_MIN
      setIsDesktop(prev => {
        if (prev === desktop) return prev
        // Crossing the breakpoint resets both drawers to that layout's default,
        // otherwise a list left open on mobile reappears as an overlay.
        setSidebarOpen(desktop)
        setListOpen(desktop)
        return desktop
      })
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // ── Trace growth ──
  // Runs on every vehicles change; appendPoint() is what keeps that cheap,
  // rejecting both already-seen messages and fixes that did not move. The
  // identity check on the rebuilt object means a push carrying nothing new for
  // any traced vehicle leaves state untouched and costs no re-render.
  useEffect(() => {
    setTraces(prev => {
      const ids = Object.keys(prev)
      if (ids.length === 0) return prev

      let changed = false
      const next = {}
      for (const id of ids) {
        const v       = liveVehicles.find(x => String(x.id) === id)
        const updated = v ? appendPoint(prev[id], v.lat, v.lng, v.lastTs) : prev[id]
        if (updated !== prev[id]) changed = true
        next[id] = updated
      }
      return changed ? next : prev
    })
  }, [liveVehicles])

  const isFollowing = id => followId === id
  const isTracing   = id => Object.prototype.hasOwnProperty.call(traces, id)

  // Both toggles decide against current state and then set it, rather than
  // deciding inside the updater. Updaters have to stay pure — StrictMode
  // double-invokes them in development, which would fire every toast twice.
  const toggleFollow = useCallback((v) => {
    if (followId === v.id) {
      setFollowId(null)
      pushToast(`Stopped following ${vehicleName(v)}`, { tone: 'info' })
      return
    }
    if (v.lat == null || v.lng == null) {
      pushToast(`${vehicleName(v)} has no position to follow yet`, { tone: 'error' })
      return
    }
    setFollowId(v.id)
    pushToast(`Following ${vehicleName(v)}`, { tone: 'success' })
  }, [followId, pushToast])

  const toggleTrace = useCallback((v) => {
    const key = String(v.id)

    if (traces[key]) {
      setTraces(({ [key]: _removed, ...rest }) => rest)
      pushToast(`Trace off — ${vehicleName(v)}`, { tone: 'info' })
      return
    }
    if (Object.keys(traces).length >= MAX_TRACES) {
      pushToast(
        `Trace limit reached (${MAX_TRACES}). Turn one off before starting another.`,
        { tone: 'error' }
      )
      return
    }
    setTraces(prev => ({ ...prev, [key]: createTrace(nextTraceColor(prev), v) }))
    pushToast(`Tracing ${vehicleName(v)}`, { tone: 'success' })
  }, [traces, pushToast])

  // Deselecting a vehicle drops its trace — the spec ties the trace's life to
  // the selection, and a trace with no visible owner is just clutter.
  useEffect(() => {
    if (focusId != null) return
    setTraces(prev => (Object.keys(prev).length ? {} : prev))
  }, [focusId])

  const runCommand = useCallback(async () => {
    if (!pendingCommand) return
    const { vehicleId, actionKey } = pendingCommand
    const v      = vehicles.find(x => x.id === vehicleId)
    const action = ACTIONS[actionKey]
    const name   = vehicleName(v)

    setCommandBusy(true)
    try {
      const { status } = await sendDeviceAction(vehicleId, actionKey)
      const delivered  = status === DELIVERED

      logCommand({
        deviceId: vehicleId,
        vehicle:  name,
        action:   action.label,
        outcome:  status,
      })

      // Queued is amber, never green: Flespi accepted it, but the vehicle has
      // not seen it and will not until the unit next connects.
      if (delivered) {
        pushToast(`${action.label} delivered — ${name} responded`, { tone: 'success' })
      } else {
        pushToast(`${action.label} sent, device offline (queued) — ${name}`, { tone: 'pending', duration: 6500 })
      }
      setPendingCommand(null)
    } catch (err) {
      logCommand({
        deviceId: vehicleId,
        vehicle:  name,
        action:   action.label,
        outcome:  'failed',
        detail:   err.message,
      })
      pushToast(`${action.label} failed — ${err.message}`, { tone: 'error', duration: 7000 })
      setPendingCommand(null)
    } finally {
      setCommandBusy(false)
    }
  }, [pendingCommand, vehicles, pushToast])

  // `settingsNote` is set when the Console created a Settings vehicle for this
  // device's IMEI — worth saying out loud, because that write is what makes the
  // panel's BG/Group fields resolve and nothing else on screen reveals it.
  const handleSaved = useCallback((deviceId, master, settingsNote) => {
    setMasterOverrides(prev => ({ ...prev, [deviceId]: master }))
    setConsoleVehicleId(null)
    pushToast(settingsNote ? `Vehicle saved and ${settingsNote}` : 'Vehicle saved', { tone: 'success' })
  }, [pushToast])

  // The attribute filters narrow everything below them — the status counts,
  // the list and the map — the way choosing a company should.
  const attrsById = useMemo(
    () => new Map(vehicles.map(v => [v.id, vehicleAttributes(v, settingsProfileForImei(v.ident))])),
    // The Settings stores are listed so an edit there re-reads the profiles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [vehicles, settingsVehicles, companies, branches]
  )
  const filterChoices = useMemo(() => filterOptions([...attrsById.values()], attrFilters), [attrsById, attrFilters])
  const inFilters = vehicles.filter(v => matchesAttributes(attrsById.get(v.id), attrFilters))

  const counts = countByFilter(inFilters)

  const filtered = inFilters
    .filter(v => matchesFilter(v, activeTab))
    .filter(v => {
      const q = search.trim().toLowerCase()
      if (!q) return true
      // The company and the branch too (client, 2026-12-25: "Company is not in search on tracking page").
      const where = attrsById.get(v.id)
      return (
        (where?.companyName || '').toLowerCase().includes(q) ||
        (where?.branchName  || '').toLowerCase().includes(q) ||
        String(v.id).includes(q) ||
        (v.name             || '').toLowerCase().includes(q) ||
        (v.ident            || '').toLowerCase().includes(q) ||
        (v.label            || '').toLowerCase().includes(q) ||
        (v.master?.plateNo  || '').toLowerCase().includes(q) ||
        (v.master?.fleetNo  || '').toLowerCase().includes(q) ||
        (v.flespiName       || '').toLowerCase().includes(q) ||
        driverNameForDevice(v).toLowerCase().includes(q)
      )
    })

  // The list as Group → BG → Branch → vehicles (utils/fleetTree.js), or plain
  // when the Groups button is off.
  const treeLevels = groupsOn ? levelsForRole(IS_REAL ? me?.role ?? null : null) : []
  const placeCtx = useMemo(() => ({
    vehicleByImei,
    companies: new Map(companies.map(c => [c.id, c])),
    groups: new Map(groupsList.map(g => [g.id, g])),
    branches: new Map(branches.map(b => [b.id, b])),
  // settingsVehicles: vehicleByImei reads that store, so a registration edit re-places the vehicle.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [companies, groupsList, branches, settingsVehicles])
  const fleetTree = buildFleetTree(filtered, v => placesOf(v, placeCtx), treeLevels)

  // Off the map: the vehicles under an unticked bar that no ticked bar also
  // holds. A vehicle with no bar (the plain list) is always on it.
  const hiddenIds = new Set()
  if (hiddenTops.size) {
    const shown = new Set()
    for (const node of fleetTree.children) {
      for (const id of vehicleIdsOf(node)) (hiddenTops.has(node.key) ? hiddenIds : shown).add(id)
    }
    for (const id of shown) hiddenIds.delete(id)
  }
  // A vehicle shared INTO this account (utils/vehiclePlacement.js): seen, not changed.
  const isSharedIn = v => {
    const row = vehicleByImei(v.ident)
    return !!row && !isOwned(row)
  }

  const toggleCollapsed = key => setCollapsedKeys(prev => {
    const next = new Set(prev)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    try { localStorage.setItem('fm.liveTree.collapsed', JSON.stringify([...next])) } catch { /* private window */ }
    return next
  })
  const toggleOnMap = key => setHiddenTops(prev => {
    const next = new Set(prev)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })

  const selected = vehicles.find(v => v.id === focusId) ?? null

  // Geofences on the map and their options (client, 2026-11-16: the heat
  // map's button-with-options). "Vehicle rules" is the selected vehicle's.
  const geoVehicle = useMemo(() => {
    if (!selected) return null
    return {
      settingsId: vehicleByImei(selected.ident)?.id ?? null,
      bgId: settingsProfileForImei(selected.ident)?.bgId || null,
      name: vehicleName(selected),
    }
  }, [selected?.id, selected?.ident, settingsVehicles]) // eslint-disable-line react-hooks/exhaustive-deps
  const geo = useGeozoneView({ userId: me?.id ?? 'demo', geofences, alerts: alertRules, vehicle: geoVehicle })

  // Esc leaves the selected vehicle (with "Show all" and the ✕ on its chip,
  // the only ways to — clicking the map only closes an open popup). Not while
  // a replay is open, a dialog or menu has the key, or the user is typing.
  useEffect(() => {
    if (focusId == null || replayVehicleId != null) return
    const onKey = e => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      const t = e.target
      if (t?.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], .leaflet-popup')) return
      if (document.querySelector('[role="dialog"], [role="menu"], .leaflet-popup')) return
      setFocusId(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [focusId, replayVehicleId])

  // The sheet keeps rendering its vehicle for the length of the slide-down, so
  // deselecting animates away instead of vanishing mid-transition.
  const [sheetVehicleId, setSheetVehicleId] = useState(null)
  useEffect(() => {
    if (focusId != null) { setSheetVehicleId(focusId); return }
    const t = setTimeout(() => setSheetVehicleId(null), 400)
    return () => clearTimeout(t)
  }, [focusId])
  const sheetVehicle = vehicles.find(v => v.id === sheetVehicleId) ?? null

  // Pull the freshly expanded card into view.
  //
  // Scrolls the card, not the row that owns it: 'nearest' is a no-op while any
  // part of the target is visible, so targeting the row leaves the card itself
  // hanging off the bottom whenever the row header happens to be on screen.
  //
  // Watches the card's size rather than timing the animation. Nothing about
  // when the card reaches its final height is predictable: it grows through a
  // grid-template-rows transition, and then grows again a second later when
  // the reverse-geocoded address arrives and wraps onto another line. Both a
  // fixed delay and transitionend fire too early and scroll short.
  //
  // ResizeObserver fires on every frame of both, the debounce collapses them
  // into one scroll against final layout, and 'nearest' makes any later call a
  // no-op once the card is fully visible.
  useEffect(() => {
    if (focusId == null) return
    // A shared vehicle can have a row under each of its places: the first one.
    const row = [...rowRefs.current.entries()].find(([k]) => k.endsWith(`|${focusId}`))?.[1]
    const card = row?.querySelector('.vl-card')
    if (!card) return

    let settle = null
    const reveal   = () => card.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    const schedule = () => { clearTimeout(settle); settle = setTimeout(reveal, 90) }

    const ro = new ResizeObserver(schedule)
    ro.observe(card)
    return () => { ro.disconnect(); clearTimeout(settle) }
  }, [focusId])

  // Heat map (client, 2026-11-12/13; hooks/useLiveHeat.js): the listed
  // vehicles, a custom pick or the selected one. While it is narrowed to some
  // vehicles, the others leave the map.
  const heat = useLiveHeat({
    userId: me?.id ?? 'demo',
    fleet: vehicles,
    listed: filtered.filter(v => !hiddenIds.has(v.id)),
    focusId,
  })

  // While a vehicle's route is loaded, its live marker is replaced by the
  // replay marker below so there's only ever one car for that vehicle.
  const replayActive  = replayVehicleId != null
  const replayShowing = replayActive && replayPoints.length > 0
  // During a replay only the replayed vehicle is on the map (client,
  // 2026-11-16: "During replay other vehicles should hide"); its live marker
  // gives way to the replay car once a route is loaded.
  const mapped = inFilters
    .filter(v => v.lat != null && v.lng != null)
    .filter(v => !hiddenIds.has(v.id))
    .filter(v => !replayActive || (v.id === replayVehicleId && !replayShowing))
    .filter(v => replayActive || heat.showsMarker(v.id))
    .filter(v => replayActive || markerVisible({ id: v.id, heatOn: heat.on, hideVehicles, onlyFocus, focusId }))
  // Never inside a cluster bubble: the selected vehicle and the followed one.
  const pinnedIds = new Set([focusId, followId].filter(id => id != null))

  const renderMarker = v => (
    <VehicleMarker
      key={v.id}
      position={[v.lat, v.lng]}
      color={statusColor(v.status)}
      type={v.master?.vehicleType}
      heading={v.heading}
      autoOpenKey={focusId === v.id ? flyTarget?.n ?? null : null}
      eventHandlers={{
        click:       () => selectVehicle(v),
        popupopen:   () => setOpenPopupId(v.id),
        popupclose:  () => setOpenPopupId(id => (id === v.id ? null : id)),
      }}
    >
      <VehiclePopup
        v={v}
        name={vehicleName(v)}
        open={openPopupId === v.id}
        onReplay={vv => selectVehicle(vv, { startReplay: true })}
      />
    </VehicleMarker>
  )

  const replayPoint = replayShowing ? replayPoints[replayIndex] : null
  const replayVehicle = replayActive ? vehicles.find(v => v.id === replayVehicleId) ?? null : null
  // The track carries no vehicle type, so the replay marker borrows it from the
  // vehicle whose route is loaded — a bus replaying yesterday is still a bus.
  const replayVehicleType = replayVehicle?.master?.vehicleType
  // The vehicle's fuel for the player's fuel line; null (nothing drawn) when it has none.
  const replayFuel = useReplayFuel(replayVehicle?.ident ?? null, replayPoints)
  // Trips, events, filters, the red-route speed and drivers, shared by the
  // panel, the map and the player bar.
  const replayView = useReplayView({
    deviceId: replayVehicleId,
    vehicle: replayVehicle,
    range: replayRange,
    allPoints: replayAllPoints,
  })
  // Who was driving at the playhead, and their mobile number — the replay card.
  const replayDriver = replayPoint ? replayView.driverInfoAt(replayPoint.ts) : null
  const replayMultiDay = replayAllPoints.length > 0 &&
    localDay(replayAllPoints[0].ts) !== localDay(replayAllPoints[replayAllPoints.length - 1].ts)

  // Follow yields to Replay: while a track is loaded the map is already being
  // driven by ReplayFollow, and two things panning it would fight each other.
  const followed = followId != null ? vehicles.find(v => v.id === followId) : null
  const followTarget = (followed && followed.lat != null && followed.lng != null && !replayShowing)
    ? { lat: followed.lat, lng: followed.lng }
    : null

  // Only ever reached while FollowVehicle is mounted, i.e. while following.
  const handleManualPan = useCallback(() => {
    setFollowId(null)
    pushToast('Follow off — map moved manually', { tone: 'info' })
  }, [pushToast])

  const flyTo = (v) => {
    if (v.lat == null || v.lng == null) return
    setFlyTarget({ lat: v.lat, lng: v.lng, n: ++flyCount.current })
  }

  const selectVehicle = (v, { startReplay = false } = {}) => {
    // A route belonging to some other vehicle is meaningless here — drop it.
    if (replayVehicleId !== v.id) clearReplay()
    setFocusId(v.id)
    flyTo(v)
    // On mobile the list covers the map, so get out of the way of the thing
    // the user just asked to look at.
    if (!isDesktop) setListOpen(false)
    if (startReplay) {
      setReplayVehicleId(v.id)
      // The replay panel takes the list's column; on desktop make sure it is
      // open. On mobile it stays a drawer, so the map is what shows first.
      if (isDesktop) setListOpen(true)
    }
  }

  // Clicking the selected vehicle's row again re-centres on it. It no longer
  // drops the selection (client, 2026-11-16: "if I click in Live Map it shows
  // the all-vehicle page") — leaving the vehicle is "Show all", its ✕, or Esc.
  const handleRowClick = (v) => {
    if (focusId === v.id) {
      flyTo(v)
      if (!isDesktop) setListOpen(false)
      return
    }
    selectVehicle(v)
  }

  const showAllVehicles = useCallback(() => {
    setFocusId(null)
    clearReplay()
  }, [clearReplay])

  // Every entry here does something on click. Immobilise, Force Override,
  // Digital Output, High Update and Find Nearest > Operators are absent rather
  // than greyed out: the probe found either no hardware behind them or no data
  // to show, and a disabled row that never enables is still dead UI.
  //
  // Editing is not here either. It moved to the Console button on the detail
  // panel's toolbar, which is where the fields it changes are on screen.
  const menuItemsFor = (v) => [
    {
      key: 'info',
      label: 'Vehicle information',
      icon: MenuIcon.info,
      onSelect: () => setInfoVehicleId(v.id),
    },
    { type: 'separator' },
    {
      key: 'follow',
      label: 'Follow',
      icon: MenuIcon.follow,
      toggle: true,
      active: isFollowing(v.id),
      onSelect: () => toggleFollow(v),
    },
    {
      key: 'trace',
      label: 'Trace',
      icon: MenuIcon.trace,
      toggle: true,
      active: isTracing(v.id),
      onSelect: () => toggleTrace(v),
    },
    {
      key: 'replay',
      label: 'Replay',
      icon: MenuIcon.replay,
      onSelect: () => selectVehicle(v, { startReplay: true }),
    },
    { type: 'separator' },
    // A command writes to the tracker: its owner's only (a shared vehicle is read-only here).
    // An Uffizio vehicle has no Flespi device to command.
    ...(isSharedIn(v) || isUffizioVehicle(v) ? [] : [{
      key: 'poll',
      label: 'Poll',
      icon: MenuIcon.poll,
      onSelect: () => setPendingCommand({ vehicleId: v.id, actionKey: 'poll' }),
    }]),
    {
      key: 'nearest',
      label: 'Find Nearest Assets',
      icon: MenuIcon.nearest,
      onSelect: () => setNearestVehicleId(v.id),
    },
    // The public live-location page reads Flespi: not for an Uffizio vehicle yet.
    ...(isUffizioVehicle(v) ? [] : [{
      key: 'share-location',
      label: 'Share Live Location',
      icon: MenuIcon.share,
      onSelect: () => setShareVehicleId(v.id),
    }]),
  ]

  const replay = {
    points:    replayPoints,
    index:     replayIndex,
    playing:   replayPlaying,
    loading:   replayLoading,
    error:     replayError,
    truncated: replayTruncated,
    status:    replayStatus,
    speed:     replaySpeed,
    fields:    replayFields,
    range:     replayRange,
    vehicleId: replayVehicleId,
    onStop:    exitReplayToLive,
    onLoad:    handleReplayLoad,
    // Play at the end starts over rather than doing nothing.
    onPlayToggle:   () => {
      if (!replayPlaying && replayIndex >= replayPoints.length - 1) setReplayIndex(0)
      setReplayPlaying(p => !p)
    },
    onSeek:         (idx) => { setReplayPlaying(false); setReplayIndex(idx) },
    onSpeedChange:  setReplaySpeed,
    onFieldsChange: setFields,
    trip:         replayTrip,
    allPoints:    replayAllPoints,
    // On mobile the panel is a drawer over the map: get it out of the way of
    // the trip or event just picked.
    onSelectTrip: (trip, opts) => {
      selectReplayTrip(trip, opts)
      if (!isDesktop) setListOpen(false)
    },
    cardPrefs,
    onCardPrefs:    setCardPrefs,
    view:           replayView,
    activeEventId:  replayActiveEvent,
    onEventClick:   (e) => {
      focusReplayEvent(e)
      if (!isDesktop) setListOpen(false)
    },
  }

  // Resolved from the live list rather than captured at open time, so an
  // in-flight telemetry push cannot leave a modal showing a stale vehicle.
  const consoleVehicle = consoleVehicleId != null ? vehicles.find(v => v.id === consoleVehicleId) ?? null : null
  const infoVehicle    = infoVehicleId    != null ? vehicles.find(v => v.id === infoVehicleId) ?? null : null
  const nearestVehicle = nearestVehicleId != null ? vehicles.find(v => v.id === nearestVehicleId) ?? null : null
  const shareVehicle   = shareVehicleId   != null ? vehicles.find(v => v.id === shareVehicleId) ?? null : null
  const commandVehicle = pendingCommand   != null ? vehicles.find(v => v.id === pendingCommand.vehicleId) ?? null : null
  const commandAction  = pendingCommand   != null ? ACTIONS[pendingCommand.actionKey] : null

  // Only live-connection failures reach the UI. Background REST bootstrap
  // failures are swallowed by the hook by design.
  //
  // A failed Flespi grant counts: without it the live feed was never opened, so
  // saying nothing would leave an empty map with no explanation. `noVehicles` is
  // deliberately NOT here — it is not an error and gets its own empty state.
  const statusMessage = error || tokenError
  const sheetOpen = !!selected

  // Mobile keeps the fixed bottom sheet it always had and only gains minimise;
  // drag-to-resize and maximise are desktop affordances and the phone layout
  // has nowhere sensible to put either.
  const collapsedPx = isDesktop ? SHEET_MIN_PX : SHEET_MIN_PX_MOBILE
  const sheetHeight =
    sheetMode === 'min' ? `${collapsedPx}px`
      : !isDesktop      ? SHEET_MOBILE_H
      : sheetMode === 'max' ? '100%'
      : `${sheetVh}vh`
  // One vehicle row of the Live Map list; `depth` indents it under its group.
  // `rowKey` is unique per row — a shared vehicle has a row under each of its
  // places — and `shared` marks a row that is there through a share.
  const renderVehicleRow = (v, idx, depth, rowKey = `list|${v.id}`, shared = isSharedIn(v)) => {
    const sel = focusId === v.id
    // The owner's own row: one line only, with where else the vehicle is shared (utils/fleetTree.js).
    const shares = shared ? null : vehicleByImei(v.ident)?.shares
    const alsoIn = shares?.length ? shares.map(s => s.label).filter(Boolean).join(' · ') : ''

    return (
      <div
        key={rowKey}
        ref={el => {
          if (el) rowRefs.current.set(rowKey, el)
          else rowRefs.current.delete(rowKey)
        }}
        className="track-vrow"
        data-sel={sel ? 'true' : 'false'}
        style={{
          borderBottom: '1px solid var(--c-border)',
          backgroundColor: sel ? 'var(--c-hover)' : 'transparent',
          transition: 'background 0.15s, box-shadow 0.2s ease-out',
          animation: 'fadeInUp 0.35s ease both',
          animationDelay: `${Math.min(idx * 35, 400)}ms`,
        }}
      >
        <div
          onClick={() => handleRowClick(v)}
          style={{ padding: `11px 14px 11px ${14 + depth * 14}px`, cursor: 'pointer' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
            <div style={{
              width: 9, height: 9, borderRadius: '50%',
              backgroundColor: statusColor(v.status),
              flexShrink: 0,
              boxShadow: `0 0 0 2.5px ${statusColor(v.status)}30`,
            }} />
            <span style={{ fontWeight: 700, fontSize: 13, color: 'var(--c-text1)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {vehicleName(v)}
            </span>
            {shared
              ? <SharedChip title={sharedFromText(vehicleByImei(v.ident))} />
              : alsoIn && <SharedChip title={`Also shown in: ${alsoIn}`} />}
            <span style={{ fontSize: 10, color: statusColor(v.status), fontWeight: 700, flexShrink: 0 }}>
              {statusLabel(v.status)}
            </span>
            {/* The chevron opens the card below, so it hides with it. */}
            {SHOW_VEHICLE_LIST_CARD && (
              <svg
                width="12" height="12" viewBox="0 0 24 24" fill="none"
                stroke="var(--c-text3)" strokeWidth="2.6" strokeLinecap="round"
                style={{
                  flexShrink: 0,
                  transform: sel ? 'rotate(180deg)' : 'rotate(0deg)',
                  transition: 'transform 0.25s ease',
                }}
              >
                <polyline points="6 9 12 15 18 9" />
              </svg>
            )}

            <VehicleActionMenu
              items={menuItemsFor(v)}
              label={`Actions for ${vehicleName(v)}`}
            />
          </div>

          {/* Active-mode badges. These are the card's
              indicator that Follow/Trace are running, so they
              sit in the always-visible row rather than inside
              the collapsible card. */}
          {(isFollowing(v.id) || isTracing(v.id)) && (
            <div style={{ display: 'flex', gap: 5, paddingLeft: 17, marginBottom: 4 }}>
              {isFollowing(v.id) && (
                <span style={{
                  display: 'inline-flex', alignItems: 'center', gap: 3.5,
                  fontSize: 9, fontWeight: 800, letterSpacing: '0.03em',
                  padding: '2px 6px', borderRadius: 4,
                  background: 'color-mix(in srgb, var(--ft-accent) 14%, transparent)', color: 'var(--ft-accent)',
                }}>
                  <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
                    <circle cx="12" cy="12" r="4" />
                    <circle cx="12" cy="12" r="10" />
                  </svg>
                  FOLLOWING
                </span>
              )}
              {isTracing(v.id) && (
                <span style={{
                  display: 'inline-flex', alignItems: 'center', gap: 3.5,
                  fontSize: 9, fontWeight: 800, letterSpacing: '0.03em',
                  padding: '2px 6px', borderRadius: 4,
                  background: `${traces[String(v.id)].color}22`,
                  color: traces[String(v.id)].color,
                }}>
                  <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" aria-hidden="true">
                    <path d="M3 18c4 0 3-9 7-9s3 6 7 6 4-4 4-4" />
                  </svg>
                  TRACING
                </span>
              )}
            </div>
          )}
          {/* One line (client, option 3): speed · last update · fleet no · driver.
              The driver comes with its Driver ID, and an ID nobody holds shows
              as "Unregistered" and opens the register dialog (client,
              2026-11-09). No driver at all → nothing. */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, paddingLeft: 17, minWidth: 0, fontSize: 11, color: 'var(--c-text2)' }}>
            <span title={`Last update: ${fmt(v.lastTs)}`} style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>
              {[v.speed != null ? `${v.speed} km/h` : 'N/A', fmtShort(v.lastTs), v.master?.fleetNo].filter(Boolean).join(' · ')}
            </span>
            {(() => {
              const drv = driverDisplayForDevice(v)
              if (!drv) return null
              if (drv.registered) {
                return (
                  <span title={drv.code ? `${drv.name} · Driver ID ${drv.code}` : drv.name} style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    · {drv.name}{drv.code && <span style={{ color: 'var(--c-text3)' }}> · ID {drv.code}</span>}
                  </span>
                )
              }
              return (
                <button
                  type="button"
                  onClick={e => { e.stopPropagation(); setUnregDriver({ code: drv.code, vehicleId: v.id }) }}
                  title={`Unregistered Driver · ID ${drv.code} — register it`}
                  aria-label={`Unregistered Driver, ID ${drv.code}. Register it`}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0, maxWidth: '100%',
                    padding: '2px 7px', borderRadius: 999, cursor: 'pointer', fontSize: 10.5, fontWeight: 700,
                    color: '#b45309', background: 'color-mix(in srgb, #f59e0b 14%, transparent)',
                    border: '1px solid color-mix(in srgb, #f59e0b 45%, transparent)',
                  }}
                >
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
                    <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /><path d="M12 9v4M12 17h.01" />
                  </svg>
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>Unregistered · ID {drv.code}</span>
                </button>
              )
            })()}
          </div>
        </div>

        {SHOW_VEHICLE_LIST_CARD && (
          <VehicleListCard
            v={v}
            open={sel}
            onCenter={flyTo}
          />
        )}
      </div>
    )
  }

  // One GGB / Group / BG of the list tree with everything under it.
  const renderTreeNode = (node, depth) => {
    const collapsed = collapsedKeys.has(node.key)
    // Only the top-level bars carry a tick box. Unticked, it is still partly
    // on the map when another, ticked bar holds some of its vehicles.
    const unticked = depth === 0 && hiddenTops.has(node.key)
    const stillShown = unticked ? vehicleIdsOf(node).filter(id => !hiddenIds.has(id)).length : 0
    return (
      <div key={node.key}>
        <FleetTreeHeader
          node={node}
          depth={depth}
          collapsed={collapsed}
          onToggle={() => toggleCollapsed(node.key)}
          checked={!unticked}
          indeterminate={unticked && stillShown > 0}
          onCheck={() => toggleOnMap(node.key)}
        />
        {!collapsed && (
          <>
            {node.children.map(child => renderTreeNode(child, depth + 1))}
            {node.vehicles.map((v, idx) => renderVehicleRow(v, idx, depth + 1, `${node.key}|${v.id}`, node.sharedIds?.has(v.id) ?? false))}
          </>
        )}
      </div>
    )
  }

  // On mobile the list is a full-height overlay with its own close button, so
  // the floating toggle would just sit on top of it.
  const toggleHidden = !isDesktop && listOpen

  return (
    <>
      <style>{`
        ${VEHICLE_MARKER_CSS}
        ${VEHICLE_CLUSTER_CSS}
        ${VEHICLE_POPUP_CSS}
        ${LIST_CARD_CSS}
        ${REPLAY_INFO_CSS}
        ${GEOZONE_LAYER_CSS}
        ${REPLAY_LAYERS_CSS}

        /* ── Vehicle list ──
           Mobile: full-height overlay sliding in from the left, above the map.
           Desktop: an inline flex child whose width animates to zero. The inner
           wrapper keeps a fixed 320px so the contents don't reflow while the
           outer box is mid-animation. */
        .track-panel {
          position: fixed;
          top: 0;
          left: 0;
          height: 100vh;
          z-index: 1000;
          overflow: hidden;
          transform: translateX(-100%);
          transition: transform 0.3s ease;
        }
        .track-panel[data-open="true"] { transform: translateX(0); }

        .track-panel-inner {
          width: 320px;
          max-width: 100vw;
          height: 100%;
          flex-shrink: 0;
          display: flex;
          flex-direction: column;
          overflow: hidden;
          background-color: var(--c-card);
          border-right: 1px solid var(--c-border2);
        }

        /* ── Vehicle list ──
           The single scrolling box in this panel. Everything above it (tabs,
           search) is flex-shrink:0 and everything inside it — including the
           expanded cards — is clipped, so this is the only scrollbar the panel
           can produce. overflow-x is hard off: every row already truncates with
           an ellipsis, so a horizontal bar could only ever mean something has
           overflowed by a pixel or two, which is a bug, not navigation. */
        .track-list {
          flex: 1;
          min-height: 0;
          position: relative;
          overflow-y: auto;
          overflow-x: hidden;
          overscroll-behavior: contain;
        }
        .track-list::-webkit-scrollbar { width: 6px; height: 0; }
        .track-list::-webkit-scrollbar-track  { background: transparent; }
        .track-list::-webkit-scrollbar-corner { background: transparent; }
        .track-list::-webkit-scrollbar-thumb {
          background: color-mix(in srgb, var(--c-text3) 38%, transparent);
          border-radius: 999px;
        }
        .track-list::-webkit-scrollbar-thumb:hover { background: var(--ft-accent); }

        /* Firefox only. Chromium drops every ::-webkit-scrollbar rule above the
           moment scrollbar-width or scrollbar-color is set on an element, which
           would cost the teal hover — the standard properties have no hover
           state of their own. So they are gated to engines that have no
           ::-webkit-scrollbar to begin with. */
        @supports not selector(::-webkit-scrollbar) {
          .track-list {
            scrollbar-width: thin;
            scrollbar-color: color-mix(in srgb, var(--c-text3) 38%, transparent) transparent;
          }
        }

        @media (min-width: ${DESKTOP_MIN}px) {
          .track-panel {
            position: relative;
            top: auto;
            left: auto;
            height: 100%;
            z-index: 1;
            width: 0;
            min-width: 0;
            transform: none;
            transition: width 0.3s ease;
          }
          .track-panel[data-open="true"] { width: 320px; min-width: 320px; }
          /* The replay panel (approved "Option C") is a little wider than the list. */
          .track-panel[data-open="true"][data-replay="true"] { width: 340px; min-width: 340px; }
          .track-panel-inner {
            transform: translateX(-100%);
            transition: transform 0.3s ease;
          }
          .track-panel[data-open="true"] .track-panel-inner { transform: translateX(0); }
        }

        /* Right column: map on top, detail sheet beneath. min-height:0 on both
           the column and the map is what lets the flex children actually
           shrink instead of overflowing the viewport. */
        .track-split {
          flex: 1;
          display: flex;
          flex-direction: column;
          min-width: 0;
          min-height: 0;
          z-index: 1;
        }

        .track-map {
          position: relative;
          flex: 1 1 auto;
          min-height: 0;
          /* Maximising the detail sheet squeezes this box to zero height. The
             list toggle and the replay dock are absolutely positioned inside
             it and would otherwise keep floating over the sheet. */
          overflow: hidden;
          /* Its height is the flex layout's, never its content's, so the replay
             dock can size its trip list to it (cqh in ReplayTripsList.jsx). */
          container-type: size;
        }

        /* List toggle. Lives inside .track-map, so it can never land on top of
           the detail sheet the way the old fixed-position button did. Leaflet's
           own controls sit at z-index 800. */
        .track-toggle {
          position: absolute;
          top: 12px;
          left: 12px;
          z-index: 900;
          display: flex;
          align-items: center;
          gap: 7px;
          padding: 8px 13px;
          border-radius: 10px;
          border: 1px solid var(--c-border2);
          background-color: var(--c-card);
          color: var(--c-text1);
          font-size: 12px;
          font-weight: 700;
          cursor: pointer;
          box-shadow: 0 2px 12px rgba(0,0,0,0.18);
          transition: opacity 0.2s ease, transform 0.2s ease, background-color 0.15s;
        }
        .track-toggle[data-hidden="true"] {
          opacity: 0;
          pointer-events: none;
          transform: translateX(-8px);
        }

        /* Geofences layer toggle. Sits under Leaflet's own topright zoom
           control (two 26px buttons) rather than beside the list toggle,
           whose width changes with its label and would otherwise collide. */
        .track-geofence-toggle {
          position: absolute;
          top: 92px;
          right: 10px;
          z-index: 900;
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 7px 11px;
          border-radius: 10px;
          border: 1px solid var(--c-border2);
          background-color: var(--c-card);
          color: var(--c-text2);
          font-size: 11.5px;
          font-weight: 700;
          cursor: pointer;
          box-shadow: 0 2px 12px rgba(0,0,0,0.18);
          /* Geofences, Clusters and Heat map are one stack: same width and
             height, so their edges line up whatever the label or count says. */
          box-sizing: border-box;
          width: 138px;
          min-height: 34px;
        }
        .track-geofence-toggle.is-cluster { top: 128px; }
        .track-geofence-toggle.is-heat { top: 164px; }
        .track-geofence-toggle[data-on="true"] {
          background-color: var(--ft-accent);
          border-color: var(--ft-accent);
          color: #fff;
        }

        .track-panel[data-replay="true"] .track-panel-inner { width: 340px; }

        /* The selected vehicle, and the way back to all of them. */
        .track-focus-chip {
          position: absolute; top: 12px; left: 50%; transform: translateX(-50%); z-index: 895;
          display: flex; align-items: center; gap: 6px; max-width: calc(100% - 340px);
          padding: 5px 6px 5px 12px; border-radius: 999px;
          border: 1px solid var(--c-border2); background-color: var(--c-card); color: var(--c-text1);
          box-shadow: 0 2px 12px rgba(0,0,0,0.18); font-size: 12px; font-weight: 700;
        }
        .track-focus-chip[data-low="true"] { top: 60px; }
        .track-focus-chip > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .track-focus-chip button {
          display: flex; align-items: center; gap: 4px; border: 0; border-radius: 999px; padding: 4px 9px;
          background: var(--c-hover); color: var(--c-text2); font: inherit; font-size: 11.5px; cursor: pointer; flex-shrink: 0;
        }
        .track-focus-chip button:hover { background: color-mix(in srgb, var(--ft-accent) 14%, var(--c-hover)); color: var(--c-text1); }
        .track-focus-chip button:focus-visible { outline: 2px solid var(--ft-accent); outline-offset: 1px; }
        @media (max-width: ${DESKTOP_MIN - 1}px) {
          .track-focus-chip { top: 60px; max-width: calc(100% - 24px); }
        }

        /* Replay player — across the bottom of the map, above the sheet. */
        .track-replay-bar {
          position: absolute;
          left: 12px;
          right: 12px;
          bottom: 12px;
          z-index: 900;
        }

        /* ── Detail sheet ──
           Hidden outright with nothing selected; slides up when a vehicle is.
           display:none can't be transitioned, so the height of the outer box
           and the transform of the inner one are animated together.

           --sheet-h is written from JS (it carries the dragged/minimised/
           maximised size); the value here is only the pre-hydration fallback. */
        .track-detail {
          --sheet-h: ${SHEET_MOBILE_H};
          flex: 0 0 auto;
          height: 0;
          min-height: 0;
          overflow: hidden;
          transition: height 0.34s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .track-detail[data-open="true"] { height: var(--sheet-h); }
        .track-detail-inner {
          height: var(--sheet-h);
          display: flex;
          flex-direction: column;
          transform: translateY(100%);
          transition: transform 0.36s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .track-detail[data-open="true"] .track-detail-inner { transform: translateY(0); }

        /* A drag has to track the pointer exactly — an eased height would lag
           behind it and then overshoot on release. */
        .track-detail[data-dragging="true"],
        .track-detail[data-dragging="true"] .track-detail-inner { transition: none; }

        /* ── Resize grip ── */
        .track-grip {
          flex: 0 0 8px;
          position: relative;
          cursor: ns-resize;
          background-color: var(--c-card);
          touch-action: none;
        }
        .track-grip::after {
          content: '';
          position: absolute;
          top: 3px;
          left: 50%;
          transform: translateX(-50%);
          width: 46px;
          height: 3px;
          border-radius: 2px;
          background-color: var(--c-border2);
          transition: background-color 0.15s ease;
        }
        .track-grip:hover::after,
        .track-detail[data-dragging="true"] .track-grip::after {
          background-color: var(--ft-accent);
        }
        .track-detail-body { flex: 1; min-height: 0; }

        @keyframes markerDrop {
          0%   { opacity: 0; transform: scale(0) translateY(-10px); }
          60%  { opacity: 1; transform: scale(1.25) translateY(0); }
          100% { opacity: 1; transform: scale(1) translateY(0); }
        }
      `}</style>

      <div className="flex h-screen overflow-hidden" style={{ backgroundColor: 'var(--c-page)' }}>
        <Sidebar sidebarOpen={sidebarOpen} />

        <div className="relative flex flex-col flex-1 overflow-hidden min-w-0" style={{ backgroundColor: 'var(--c-page)' }}>
          {/* Sidebar backdrop */}
          {sidebarOpen && (
            <div
              className="fixed inset-0 z-40 lg:hidden"
              style={{ background: 'rgba(0,0,0,0.6)' }}
              onClick={() => setSidebarOpen(false)}
            />
          )}

          <Header
            isDark={isDark}
            toggleTheme={toggleTheme}
            themeMode={themeMode}
            setTheme={setTheme}
            onMenuClick={() => setSidebarOpen(s => !s)}
            isConnected={isConnected}
            connecting={connecting}
            noVehicles={noVehicles}
            refreshTag={liveRefreshTag(refreshSec)}
          />

          {/* Tracking body */}
          <div style={{ display: 'flex', flex: 1, overflow: 'hidden', minHeight: 0, position: 'relative' }}>

            {/* Vehicle list backdrop — mobile only */}
            {listOpen && !isDesktop && (
              <div
                className="fixed inset-0"
                style={{ background: 'rgba(0,0,0,0.5)', zIndex: 999 }}
                onClick={() => setListOpen(false)}
              />
            )}

            {/* ── Left list ── */}
            <div className="track-panel" data-open={listOpen ? 'true' : 'false'} data-replay={replayActive ? 'true' : 'false'}>
              <div className="track-panel-inner">
                {/* Mobile-only header with close button */}
                <div
                  className="flex lg:hidden items-center justify-between px-3 py-2"
                  style={{ borderBottom: '1px solid var(--c-border2)', backgroundColor: 'var(--c-card)', paddingTop: '52px' }}
                >
                  <span className="text-sm font-semibold" style={{ color: 'var(--c-text1)' }}>
                    {replayActive ? 'Replay' : `Vehicles (${filtered.length})`}
                  </span>
                  <button
                    type="button"
                    aria-label="Close the vehicle list"
                    onClick={() => setListOpen(false)}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--c-text3)', padding: 4, display: 'flex' }}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                </div>

                {/* While a replay is open its panel takes this column (approved
                    "Option C"); "‹ Live Map" in it brings the list back. */}
                {replayActive ? (
                  <div style={{ flex: 1, minHeight: 0 }}>
                    <ReplayPanel
                      key={replayVehicleId}
                      replay={replay}
                      vehicleName={vehicleName(replayVehicle)}
                    />
                  </div>
                ) : (<>
                {/* Status tabs */}
                <div style={{
                  display: 'flex',
                  borderBottom: '1px solid var(--c-border2)',
                  flexShrink: 0,
                  backgroundColor: 'var(--c-card)',
                }}>
                  {FILTERS.map(key => (
                    <button
                      key={key}
                      onClick={() => setActiveTab(key)}
                      style={{
                        flex: 1,
                        padding: '10px 2px 8px',
                        fontSize: 9,
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: 'none',
                        border: 'none',
                        borderBottom: activeTab === key ? '2px solid var(--ft-accent)' : '2px solid transparent',
                        color: activeTab === key ? 'var(--ft-accent)' : 'var(--c-text3)',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 3,
                        transition: 'color 0.15s',
                        letterSpacing: '0.01em',
                      }}
                    >
                      <span style={{ fontSize: 15, fontWeight: 700, color: filterColor(key), lineHeight: 1 }}>
                        {counts[key]}
                      </span>
                      {filterLabel(key)}
                    </button>
                  ))}
                </div>

                {/* Search bar */}
                <div style={{ padding: '10px 12px', borderBottom: '1px solid var(--c-border2)', flexShrink: 0 }}>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'stretch' }}>
                  <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
                    <svg
                      style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--c-text3)', pointerEvents: 'none' }}
                      width="13" height="13" viewBox="0 0 24 24" fill="none"
                      stroke="currentColor" strokeWidth="2.5"
                    >
                      <circle cx="11" cy="11" r="8" />
                      <line x1="21" y1="21" x2="16.65" y2="16.65" />
                    </svg>
                    <input
                      value={search}
                      onChange={e => setSearch(e.target.value)}
                      placeholder="Search plate, fleet no, driver, company, IMEI..."
                      style={{
                        width: '100%',
                        boxSizing: 'border-box',
                        padding: '8px 10px 8px 32px',
                        borderRadius: 8,
                        border: '1px solid var(--c-border)',
                        backgroundColor: 'var(--c-input)',
                        color: 'var(--c-text1)',
                        fontSize: 12,
                        outline: 'none',
                      }}
                    />
                  </div>
                  <FilterToggle filters={attrFilters} open={filtersOpen} onClick={() => setFiltersOpen(o => !o)} />
                  <GroupsToggle on={groupsOn} onClick={toggleGroups} />
                  </div>
                  {filtersOpen && (
                    <FilterPanel
                      filters={attrFilters}
                      onChange={setAttrFilters}
                      options={filterChoices}
                      shown={inFilters.length}
                      total={vehicles.length}
                    />
                  )}
                </div>

                {/* Vehicle list */}
                <div className="track-list">
                  {/* With vehicles to show (Uffizio ones while Flespi is down, or
                      the last Flespi read) the list stays; the banner says why. */}
                  {statusMessage && vehicles.length === 0 ? (
                    <div style={{ padding: '16px 14px', color: '#ef4444', fontSize: 12, lineHeight: 1.6 }}>
                      <strong>Error:</strong> {statusMessage}
                    </div>
                  ) : filtered.length === 0 ? (
                    <div style={{ padding: 32, color: 'var(--c-text3)', fontSize: 12, textAlign: 'center', lineHeight: 1.7 }}>
                      {/* "Waiting for live data…" is only true while something is
                          actually being waited for. With no vehicles assigned,
                          nothing is coming and the list says so. */}
                      {vehicles.length > 0
                        ? 'No vehicles found'
                        : noVehicles
                          ? <>
                              <strong style={{ color: 'var(--c-text2)', display: 'block', marginBottom: 6 }}>
                                No vehicles assigned to your account yet
                              </strong>
                              Ask your administrator to register a vehicle to your
                              business group under Settings → Vehicle.
                            </>
                          : 'Waiting for live data…'}
                    </div>
                  ) : (
                    <>
                      {fleetTree.children.map(node => renderTreeNode(node, 0))}
                      {fleetTree.vehicles.map((v, idx) => renderVehicleRow(v, idx, 0))}
                    </>
                  )}
                </div>
                </>)}
              </div>
            </div>

            {/* ── Right column: map on top, detail sheet beneath ── */}
            <div className="track-split">

              <div className="track-map">
                <button
                  className="track-toggle"
                  data-hidden={toggleHidden ? 'true' : 'false'}
                  onClick={() => setListOpen(o => !o)}
                  title={replayActive
                    ? (listOpen ? 'Hide the replay panel' : 'Show the replay panel — trips and events')
                    : (listOpen ? 'Hide vehicle list' : 'Show vehicle list')}
                >
                  {listOpen ? (
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="15 18 9 12 15 6" />
                    </svg>
                  ) : (
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round">
                      <line x1="3" y1="6" x2="21" y2="6" />
                      <line x1="3" y1="12" x2="21" y2="12" />
                      <line x1="3" y1="18" x2="21" y2="18" />
                    </svg>
                  )}
                  {listOpen
                    ? (replayActive ? 'Hide panel' : 'Hide list')
                    : (replayActive ? 'Replay' : `Vehicles (${filtered.length})`)}
                </button>

                {/* Geofences: the heat map's pattern — button, options, count. */}
                <GeozoneControls geo={geo} geofences={geofences} />

                <button
                  type="button"
                  className="track-geofence-toggle is-cluster"
                  data-on={clusterOn ? 'true' : 'false'}
                  onClick={toggleCluster}
                  title={clusterOn ? 'Show every vehicle on its own' : 'Group nearby vehicles when zoomed out'}
                  aria-pressed={clusterOn}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="8" cy="9" r="3.5" />
                    <circle cx="16" cy="8" r="2.5" />
                    <circle cx="14" cy="16" r="3" />
                  </svg>
                  Clusters
                </button>

                {/* The Heat map button, its options and its legend. */}
                <HeatMapControls
                  heat={heat}
                  fleet={vehicles}
                  onShowAll={showAllVehicles}
                  hideVehicles={hideVehicles}
                  onHideVehicles={setHideVehicles}
                  raised={replayShowing}
                  suspended={replayActive}
                />

                {/* The vehicle the map is about, and the way back to all of them. */}
                {selected && !replayActive && (
                  <div className="track-focus-chip" data-low={statusMessage || noVehicles ? 'true' : 'false'} role="status">
                    <span title={vehicleName(selected)}>{vehicleName(selected)}</span>
                    <button type="button" onClick={() => setOnlyFocus(!onlyFocus)} aria-pressed={onlyFocus}
                      title={onlyFocus ? 'Show the other vehicles again' : 'Hide the other vehicles on the map'}>
                      {onlyFocus ? 'Show others' : 'Only this vehicle'}
                    </button>
                    <button type="button" onClick={showAllVehicles} title="Show all vehicles (Esc)" aria-label="Show all vehicles">
                      Show all
                      <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
                        <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  </div>
                )}

                {/* Status banner — live connection errors only. Non-blocking:
                    the map stays interactive underneath. */}
                {statusMessage && (
                  <div style={{
                    position: 'absolute', top: 16, left: '50%', transform: 'translateX(-50%)',
                    zIndex: 890, backgroundColor: '#ef4444', color: '#fff',
                    padding: '8px 18px', borderRadius: 8, fontSize: 13, fontWeight: 600,
                    boxShadow: '0 4px 12px rgba(0,0,0,0.25)',
                    maxWidth: 'calc(100% - 32px)', textAlign: 'center',
                  }}>
                    {statusMessage}
                  </div>
                )}

                {/* Same position, neutral treatment: an account with no vehicles
                    is a normal state, so this must not look like the red banner
                    above. Non-blocking too — the map stays pannable. */}
                {noVehicles && !statusMessage && (
                  <div style={{
                    position: 'absolute', top: 16, left: '50%', transform: 'translateX(-50%)',
                    zIndex: 890, backgroundColor: 'var(--c-card)', color: 'var(--c-text2)',
                    border: '1px solid var(--c-border)',
                    padding: '8px 18px', borderRadius: 8, fontSize: 12.5, fontWeight: 600,
                    boxShadow: '0 4px 12px rgba(0,0,0,0.18)',
                    maxWidth: 'calc(100% - 32px)', textAlign: 'center',
                  }}>
                    No vehicles assigned to your account yet
                  </div>
                )}

                <MapContainer
                  center={UAE_VIEW.center}
                  zoom={UAE_VIEW.zoom}
                  style={{ height: '100%', width: '100%' }}
                  // Leaflet's zoom buttons default to the top-left corner,
                  // which is exactly where the list toggle sits. Moved rather
                  // than shuffling the toggle, since the toggle belongs beside
                  // the list it opens.
                  zoomControl={false}
                >
                  <ZoomControl position="topright" />
                  <TileLayer
                    attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                    url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                  />

                  <MapFlyTo target={flyTarget} />
                  {/* Re-frames on the UAE when the user returns to live. */}
                  <MapLiveView trigger={liveViewTick} />
                  {/* The sheet sliding up and the list collapsing both change
                      the map box; Leaflet renders grey tiles until told. */}
                  <MapAutoSize />
                  {/* Keeps whichever popup is open clear of every map edge. */}
                  <PopupFit />

                  <GeozoneLayer geo={geo} />

                  {heat.on && !replayActive && <LiveHeatLayer points={heat.result?.cells ?? []} fitTick={heat.fitTick} />}

                  {clusterOn ? (
                    <>
                      <VehicleClusterLayer version={vehicles}>
                        {mapped.filter(v => !pinnedIds.has(v.id)).map(renderMarker)}
                      </VehicleClusterLayer>
                      {mapped.filter(v => pinnedIds.has(v.id)).map(renderMarker)}
                    </>
                  ) : mapped.map(renderMarker)}

                  {/* Live traces. Drawn under the replay track, which is the
                      one the user is actively scrubbing. A single point is not
                      a line, so those are skipped until a second fix lands. */}
                  {!replayActive && Object.entries(traces).map(([id, t]) => (
                    t.points.length > 1 && (
                      <Polyline
                        key={`trace-${id}`}
                        positions={t.points}
                        pathOptions={{ color: t.color, weight: 3.5, opacity: 0.9 }}
                      />
                    )
                  ))}

                  {followTarget && (
                    <FollowVehicle target={followTarget} onManualPan={handleManualPan} />
                  )}

                  <TracePan traces={traces} paused={!!followTarget || replayActive} />

                  {replayShowing && (
                    <ReplayMapLayers
                      points={replayPoints}
                      index={replayIndex}
                      highlightKmh={replayView.highlightKmh}
                      events={replayView.shown}
                      activeEventId={replayActiveEvent}
                      focus={replayFocus}
                      multiDay={replayMultiDay}
                      onActiveEvent={setReplayActiveEvent}
                      onDotClick={id => { setReplayPlaying(false); setReplayActiveEvent(id) }}
                      onPlayFrom={playReplayFrom}
                      eventDriver={replayView.eventDriver}
                    />
                  )}

                  {replayPoint && <ReplayFollow point={replayPoint} />}
                  {/* After ReplayFollow: framing a picked trip is the last word on
                      the view. Always mounted, so it only acts when a trip is
                      picked — never on a stale pick when a new route loads. */}
                  <ReplayFitBounds fit={replayFit} />

                  {replayPoint && (
                    <VehicleMarker
                      position={[replayPoint.lat, replayPoint.lng]}
                      // The replay's own state (driving / idle / stopped), not the
                      // vehicle's live status — that kept the live "Off" red.
                      color={replayStateOf(replayPoint).color}
                      type={replayVehicleType}
                      heading={replayPoint.heading}
                      zIndexOffset={1000}
                      tint={false}
                    >
                      {/* Folded away while an event's card is open, so the two never overlap. */}
                      {!replayActiveEvent && cardPrefs.show && cardPrefs.dock === 'follow' && (
                        <ReplayInfoCard point={replayPoint} fields={replayFields} prefs={cardPrefs} onPrefs={setCardPrefs} driver={replayDriver} />
                      )}
                    </VehicleMarker>
                  )}
                </MapContainer>

                {/* Pinned to a corner it sits over the whole map (z 905), above even
                    an event's card — so, like the following card, it folds away
                    while one is open. */}
                {replayPoint && cardPrefs.show && !replayActiveEvent && (cardPrefs.dock === 'tl' || cardPrefs.dock === 'tr') && (
                  <ReplayDockedCard point={replayPoint} fields={replayFields} prefs={cardPrefs} onPrefs={setCardPrefs} driver={replayDriver} />
                )}

                {replayShowing && (
                  <div className="track-replay-bar">
                    {replayPoint && cardPrefs.show && !replayActiveEvent && cardPrefs.dock === 'bl' && (
                      <ReplayDockedCard point={replayPoint} fields={replayFields} prefs={cardPrefs} onPrefs={setCardPrefs} driver={replayDriver} />
                    )}
                    <ReplayPlayerBar
                      points={replayPoints}
                      index={replayIndex}
                      playing={replayPlaying}
                      speed={replaySpeed}
                      limitKmh={replayView.highlightKmh}
                      events={replayView.shown}
                      activeEventId={replayActiveEvent}
                      onPlayToggle={replay.onPlayToggle}
                      onSeek={replay.onSeek}
                      onSpeedChange={setReplaySpeed}
                      onEventClick={focusReplayEvent}
                      cardShown={cardPrefs.show}
                      onToggleCard={() => setCardPrefs({ ...cardPrefs, show: !cardPrefs.show })}
                      fuel={replayFuel}
                    />
                  </div>
                )}
              </div>

              {/* Detail sheet — hidden entirely until a vehicle is selected. */}
              <div
                ref={sheetRef}
                className="track-detail"
                data-open={sheetOpen ? 'true' : 'false'}
                data-dragging={sheetDragging ? 'true' : 'false'}
                style={{ '--sheet-h': sheetHeight }}
              >
                <div className="track-detail-inner">
                  {isDesktop && (
                    <div
                      className="track-grip"
                      onPointerDown={startSheetDrag}
                      role="separator"
                      aria-orientation="horizontal"
                      aria-label="Resize vehicle details panel"
                    />
                  )}
                  <div className="track-detail-body">
                    <VehicleDetailPanel
                      vehicle={sheetVehicle}
                      mode={sheetMode}
                      onToggleMin={toggleSheetMin}
                      onToggleMax={isDesktop ? toggleSheetMax : undefined}
                      onRestore={restoreSheet}
                      // The Console edits the Flespi device: none for an Uffizio vehicle, whose panel gets its own
                      // Edit button instead (opens Settings > Vehicle on that vehicle, same permissions).
                      onOpenConsole={sheetVehicle && !isUffizioVehicle(sheetVehicle) ? () => setConsoleVehicleId(sheetVehicle.id) : undefined}
                      onOpenInfo={sheetVehicle ? () => setInfoVehicleId(sheetVehicle.id) : undefined}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {unregDriver && (() => {
        const uv = vehicles.find(x => x.id === unregDriver.vehicleId)
        return (
          <UnregisteredDriverDialog
            code={unregDriver.code}
            vehicleName={uv ? vehicleName(uv) : ''}
            bgId={uv ? settingsProfileForImei(uv.ident).bgId || '' : ''}
            onClose={() => setUnregDriver(null)}
            onDone={msg => pushToast(msg, { tone: 'success' })}
          />
        )
      })()}

      {infoVehicle && (
        <VehicleInfoDialog
          vehicle={infoVehicle}
          title={vehicleName(infoVehicle)}
          onClose={() => setInfoVehicleId(null)}
          onSaved={msg => pushToast(msg, { tone: 'success' })}
          onRegister={() => { setInfoVehicleId(null); setConsoleVehicleId(infoVehicle.id) }}
        />
      )}

      {consoleVehicle && (
        <VehicleConsole
          vehicle={consoleVehicle}
          onClose={() => setConsoleVehicleId(null)}
          onSaved={handleSaved}
          onError={msg => pushToast(msg, { tone: 'error', duration: 7000 })}
        />
      )}

      {shareVehicle && (
        <ShareLocationDialog
          vehicleId={shareVehicle.id}
          vehicleName={vehicleName(shareVehicle)}
          onClose={() => setShareVehicleId(null)}
        />
      )}

      {nearestVehicle && (
        <NearestAssetsModal
          origin={nearestVehicle}
          vehicles={vehicles}
          onClose={() => setNearestVehicleId(null)}
          onSelect={selectVehicle}
        />
      )}

      {pendingCommand && commandAction && (
        <ConfirmDialog
          title={`${commandAction.label} ${vehicleName(commandVehicle)}?`}
          body={commandAction.detail}
          note="Sent to the device. If the unit is offline the command is queued until it next connects — you will be told which happened."
          confirmLabel={`Send ${commandAction.label}`}
          busy={commandBusy}
          onConfirm={runCommand}
          onClose={() => !commandBusy && setPendingCommand(null)}
        />
      )}

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </>
  )
}
