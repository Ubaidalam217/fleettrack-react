import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Marker, Polyline, useMap, useMapEvents } from 'react-leaflet'
import L from 'leaflet'
import { labelPoint, pickLabels } from '../../utils/roadRoute'
import { duration } from '../../data/journeys'

/**
 * The road routes on the New Journey map, as Google Maps draws them (owner
 * 2026-12-22): the selected route thick in the accent colour, the alternatives
 * thinner and grey under it, every line clickable (a click selects it, it does
 * not add a stop), a "42 min · 31 km" bubble on each, and the selected line
 * draggable: pick it up anywhere and drop it on a place to add a via stop there.
 *
 * Colours come from jms.css (.j-route-*), so both app themes read.
 */

const esc = s => String(s ?? '').replace(/[<>&"]/g, '')
export const routeTagText = r => `${duration(r.durationMin)} · ${Math.round(r.distanceKm)} km`
const tagIcon = (text, selected) => L.divIcon({
  className: '',
  html: `<div class="j-route-tag" data-sel="${selected}">${esc(text)}</div>`,
  iconSize: [0, 0],
})
// Room a label needs (11.5 px bold text in a pill), close enough for the overlap test.
const tagWidth = text => Math.round(text.length * 6.8 + 22)
const TAG_H = 24

function RouteLabels({ routes, selected, onSelect }) {
  const map = useMap()
  const points = useMemo(
    () => routes.map((r, i) => labelPoint(r.geometry, routes.filter((_, k) => k !== i).map(o => o.geometry))),
    [routes]
  )
  const [shown, setShown] = useState([])
  const recompute = useCallback(() => {
    const size = map.getSize()
    const order = [selected, ...routes.map((_, i) => i).filter(i => i !== selected)]
    const items = order.map(i => {
      const r = routes[i], p = points[i]
      if (!r || !p || !Number.isFinite(r.durationMin) || !Number.isFinite(r.distanceKm)) return null
      const c = map.latLngToContainerPoint(p)
      const b = L.latLngBounds(r.geometry)
      const ne = map.latLngToContainerPoint(b.getNorthEast()), sw = map.latLngToContainerPoint(b.getSouthWest())
      return { x: c.x, y: c.y, w: tagWidth(routeTagText(r)), h: TAG_H, spanPx: Math.hypot(ne.x - sw.x, ne.y - sw.y) }
    })
    // Keep clear of the zoom buttons, the hint over the map (where it is, else the top band) and the attribution.
    const el = map.getContainer()
    const hint = el.closest('.j-card')?.querySelector('.j-map-hint')?.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    const hintBox = hint && hint.width ? { x: hint.left - box.left - 4, y: hint.top - box.top - 4, w: hint.width + 8, h: hint.height + 8 } : { x: 0, y: 0, w: size.x, h: 56 }
    const reserved = [{ x: 0, y: 0, w: 58, h: 96 }, hintBox, { x: size.x - 250, y: size.y - 22, w: 250, h: 22 }]
    const vis = pickLabels(items, { width: size.x, height: size.y, reserved })
    setShown(vis.map(k => order[k]))
  }, [map, routes, points, selected])
  useMapEvents({ zoomend: recompute, moveend: recompute, resize: recompute })
  useEffect(() => { recompute() }, [recompute])

  return shown.map(i => (
    <Marker
      key={`tag-${routes[i].id}-${i === selected}`}
      position={points[i]}
      icon={tagIcon(routeTagText(routes[i]), i === selected)}
      zIndexOffset={i === selected ? 900 : 800}
      keyboard={false}
      eventHandlers={{ click: () => onSelect?.(i) }}
    />
  ))
}

/**
 * The handle that appears where the pointer is on the selected line (or where
 * it was tapped on a touch screen); dragging it and letting go adds a via stop.
 * One Leaflet marker, moved imperatively: no React render per mouse move.
 */
function useViaHandle(onDragVia) {
  const map = useMap()
  const cb = useRef(onDragVia)
  cb.current = onDragVia
  const api = useRef(null)
  const enabled = Boolean(onDragVia)
  useEffect(() => {
    if (!enabled) { api.current = null; return undefined }
    const icon = L.divIcon({ className: '', html: '<div class="j-route-handle" title="Drag to add a via stop"></div>', iconSize: [18, 18], iconAnchor: [9, 9] })
    const m = L.marker([0, 0], { icon, draggable: true, keyboard: false, zIndexOffset: 2000, autoPan: true })
    let grab = null, timer = null, dragging = false
    const hide = () => { if (!dragging && map.hasLayer(m)) m.remove() }
    const later = () => { clearTimeout(timer); timer = setTimeout(hide, 600) }
    m.on('mouseover', () => clearTimeout(timer))
    m.on('mouseout', later)
    m.on('dragstart', () => { clearTimeout(timer); dragging = true; grab = m.getLatLng() })
    m.on('dragend', () => {
      dragging = false
      const drop = m.getLatLng()
      m.remove()
      if (!grab) return
      // Barely moved: a slip of the mouse, not a new stop.
      const a = map.latLngToContainerPoint(grab), b = map.latLngToContainerPoint(drop)
      if (Math.hypot(a.x - b.x, a.y - b.y) < 8) return
      cb.current?.({ grab: [grab.lat, grab.lng], drop: [drop.lat, drop.lng] })
    })
    api.current = {
      show(latlng) {
        if (dragging) return
        clearTimeout(timer)
        m.setLatLng(latlng)
        if (!map.hasLayer(m)) m.addTo(map)
      },
      later,
    }
    return () => { clearTimeout(timer); m.remove(); api.current = null }
  }, [map, enabled])
  return api
}

export default function JourneyRoutes({ routes, selected = 0, onSelect, onDragVia }) {
  const sel = Math.min(Math.max(0, selected), routes.length - 1)
  const handle = useViaHandle(onDragVia)
  const others = routes.map((r, i) => [r, i]).filter(([, i]) => i !== sel)
  const main = routes[sel]
  if (!main) return null
  return (
    <>
      {others.map(([r, i]) => (
        <Polyline key={`alt-${r.id}-${i}`} positions={r.geometry} interactive={false} className="j-route-alt" pathOptions={{ weight: 5, opacity: 0.9, lineCap: 'round', lineJoin: 'round' }} />
      ))}
      {others.map(([r, i]) => (
        <Polyline
          key={`althit-${r.id}-${i}`} positions={r.geometry} className="j-route-hit" bubblingMouseEvents={false}
          pathOptions={{ weight: 18, opacity: 0 }}
          eventHandlers={{ click: () => onSelect?.(i) }}
        />
      ))}
      <Polyline key={`case-${main.id}`} positions={main.geometry} interactive={false} className="j-route-casing" pathOptions={{ weight: 10, opacity: 0.85, lineCap: 'round', lineJoin: 'round' }} />
      <Polyline key={`main-${main.id}`} positions={main.geometry} interactive={false} className="j-route-main" pathOptions={{ weight: 6, opacity: 1, lineCap: 'round', lineJoin: 'round' }} />
      <Polyline
        key={`mainhit-${main.id}`} positions={main.geometry} className={`j-route-hit${onDragVia ? ' j-route-hit--sel' : ''}`} bubblingMouseEvents={false}
        pathOptions={{ weight: 20, opacity: 0 }}
        eventHandlers={{
          mousemove: e => handle.current?.show(e.latlng),
          mouseout: () => handle.current?.later(),
          // A tap (touch) shows the handle to drag; it never adds a stop on the line.
          click: e => handle.current?.show(e.latlng),
        }}
      />
      <RouteLabels routes={routes} selected={sel} onSelect={onSelect} />
    </>
  )
}
