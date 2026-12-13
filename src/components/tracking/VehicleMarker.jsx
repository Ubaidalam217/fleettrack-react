import { useEffect, useRef } from 'react'
import { Marker } from 'react-leaflet'
import L from 'leaflet'
import { vehicleMarkerHtml } from './vehicleIcons'

// Outer box. The ring is drawn on it, so it has to clear the artwork.
export const VEHICLE_ICON_PX = 44
// The vehicle itself, inside the ring.
const ART_PX = 40

// Include once, wherever these markers are rendered. The rotation lives on
// `.veh-rot` and not on the icon root because Leaflet owns the root node's
// transform for positioning and overwrites anything we put there — and not on
// `.veh-ring` either, because the ring is a compass-independent status
// indicator and spinning it would drag its drop shadow around with it.
export const VEHICLE_MARKER_CSS = `
  .veh-marker { background: none; border: none; }

  /* Status ring. The artwork is a real photograph of a real (coloured)
     vehicle, so status cannot be carried by tinting it the way the drawn
     silhouettes were — the ring and its glow carry it instead. */
  .veh-ring {
    width: ${VEHICLE_ICON_PX}px;
    height: ${VEHICLE_ICON_PX}px;
    box-sizing: border-box;
    border-radius: 50%;
    border: 2px solid var(--veh-st);
    display: flex;
    align-items: center;
    justify-content: center;
    background: radial-gradient(circle at 50% 50%,
      color-mix(in srgb, var(--veh-st) 30%, transparent) 0%,
      color-mix(in srgb, var(--veh-st) 12%, transparent) 62%,
      transparent 100%);
    box-shadow:
      0 0 0 2px color-mix(in srgb, var(--veh-st) 20%, transparent),
      0 3px 8px rgba(0,0,0,0.38);
  }

  .veh-rot {
    width: ${ART_PX}px;
    height: ${ART_PX}px;
    transform-origin: 50% 50%;
    transition: transform 0.45s ease;
    filter: drop-shadow(0 2px 3px rgba(0,0,0,0.45));
    will-change: transform;
  }

  /* Status-coloured vehicle (client, 2026-11-27: "colour of the vehicle shape and
     the round around it should represent the status colour"). The photo keeps its
     light and shadow but loses its own colour (grayscale), and a flat layer in the
     status colour, cut to the photo's own outline by a mask, is blended onto it in
     'color' mode: hue and saturation from the status, brightness from the photo.
     A white keel round the shape keeps it readable on a light and a dark map. */
  .veh-tint { position: relative; isolation: isolate; }
  .veh-tint .veh-img { width: 100%; height: 100%; filter: grayscale(1) brightness(0.6) contrast(1.35); }
  .veh-fill {
    position: absolute; inset: 0;
    background: var(--veh-st);
    -webkit-mask: var(--veh-art) center / contain no-repeat;
    mask: var(--veh-art) center / contain no-repeat;
    mix-blend-mode: color;
  }
  .veh-tint-keel { filter: drop-shadow(0 0 1px rgba(255,255,255,0.95)) drop-shadow(0 0 1px rgba(255,255,255,0.9)) drop-shadow(0 2px 3px rgba(0,0,0,0.45)); }

  /* contain, not cover: the art is already trimmed and square, and cover would
     crop a long vehicle's nose off the moment the box is not exactly square. */
  .veh-img {
    display: block;
    object-fit: contain;
    -webkit-user-drag: none;
    user-select: none;
  }
`

// Keyed on type + colour — at most five shapes times five statuses for the
// whole fleet, forever. Heading is deliberately *not* part of the key: a new
// L.divIcon identity makes react-leaflet call setIcon(), which swaps the
// marker's DOM node out, and a node that was just replaced cannot transition
// anything. Mutating the surviving node's transform instead is what makes the
// rotation smooth.
const iconCache = new Map()

function vehicleIcon(type, color, tint = true) {
  const key    = `${type || ''}|${color}|${tint ? 't' : 'p'}`
  const cached = iconCache.get(key)
  if (cached) return cached

  const icon = L.divIcon({
    className: 'veh-marker',
    html: vehicleMarkerHtml(type, color, tint),
    iconSize:    [VEHICLE_ICON_PX, VEHICLE_ICON_PX],
    iconAnchor:  [VEHICLE_ICON_PX / 2, VEHICLE_ICON_PX / 2],
    popupAnchor: [0, -VEHICLE_ICON_PX / 2],
    // Zero, deliberately: ReplayInfoCard computes the tooltip's offset itself
    // so it can flip and clamp against the map edges, and a non-zero anchor
    // here would be a second, invisible term in that arithmetic.
    tooltipAnchor: [0, 0],
    // Read by the Live Map's cluster bubbles (VehicleClusterLayer) for their
    // status ring; Leaflet itself ignores it.
    vehColor: color,
  })
  iconCache.set(key, icon)
  return icon
}

/**
 * A vehicle marker that points where the vehicle is pointing.
 *
 * `type` is the Console vehicle type (car/truck/bus/bike/machine); anything
 * else draws the car.
 *
 * `heading` is a compass course in degrees (Flespi's position.direction);
 * null/undefined/NaN all fall back to 0.
 *
 * `autoOpenKey` opens this marker's popup whenever the value changes to
 * something non-null — Tracking passes the fly-to counter, so selecting a
 * vehicle in the list pops its marker open, and re-selecting it pops it again.
 */
/**
 * Turns the rotation transition back on once the snapped angle has been
 * painted. Two frames instead of reading offsetWidth: that read forced a
 * layout per marker, and with ~400 markers added at once (first paint, a
 * cluster opening) the page froze for a good part of a second.
 */
function restoreTransition(el) {
  requestAnimationFrame(() => requestAnimationFrame(() => { el.style.transition = '' }))
}

export default function VehicleMarker({
  position, color, type, heading, autoOpenKey = null, eventHandlers, zIndexOffset, children,
  // false: the photo keeps its own colours and only the ring carries the status (the replay marker).
  tint = true,
}) {
  const markerRef = useRef(null)
  // The *displayed* angle, which is allowed to run outside 0-360 so the vehicle
  // can keep turning the short way round instead of unwinding.
  const angleRef  = useRef(null)
  // Which node that angle was last written to. A status change swaps the icon,
  // and the replacement node starts at 0deg with no memory of the rotation.
  const nodeRef   = useRef(null)

  useEffect(() => {
    const el = markerRef.current?.getElement()?.querySelector('.veh-rot')
    const target = Number.isFinite(heading) ? heading : 0
    const prev   = angleRef.current
    // A node we have never written to has to be snapped, not animated:
    // transitioning it would spin the vehicle up from north on first paint and
    // again every time its status colour changes.
    const fresh  = prev == null || nodeRef.current !== el

    let next
    if (prev == null) {
      next = target
    } else {
      // Shortest way round: normalise the difference into (-180, 180] and add
      // it, so 350deg -> 10deg turns 20deg right instead of 340deg left.
      const delta = ((target - (prev % 360)) + 540) % 360 - 180
      next = prev + delta
    }
    angleRef.current = next
    // Off the map (inside a cluster bubble): keep the angle; the 'add' handler
    // below puts it on the node Leaflet builds when the marker comes back.
    if (!el) { nodeRef.current = null; return }
    nodeRef.current  = el

    if (fresh) {
      el.style.transition = 'none'
      el.style.transform  = `rotate(${next}deg)`
      restoreTransition(el)
    } else {
      el.style.transform = `rotate(${next}deg)`
    }
  // `type` and `color` are in here because swapping either replaces the icon's
  // DOM node, and the replacement is born without the rotation we applied.
  }, [heading, type, color, tint])

  // A clustered marker is taken off the map and put back, with a brand-new node
  // that starts at 0deg, whenever its bubble opens or closes or it moves.
  useEffect(() => {
    const marker = markerRef.current
    if (!marker) return
    const snap = () => {
      const el = marker.getElement()?.querySelector('.veh-rot')
      if (!el || angleRef.current == null) return
      nodeRef.current = el
      el.style.transition = 'none'
      el.style.transform  = `rotate(${angleRef.current}deg)`
      restoreTransition(el)
    }
    marker.on('add', snap)
    return () => { marker.off('add', snap) }
  }, [])

  useEffect(() => {
    if (autoOpenKey == null) return
    markerRef.current?.openPopup()
  }, [autoOpenKey])

  return (
    <Marker
      ref={markerRef}
      position={position}
      icon={vehicleIcon(type, color, tint)}
      eventHandlers={eventHandlers}
      zIndexOffset={zIndexOffset}
    >
      {children}
    </Marker>
  )
}
