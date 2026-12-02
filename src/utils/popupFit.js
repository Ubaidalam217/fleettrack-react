// Live Map: keeping a vehicle's popup fully inside the part of the map that is
// actually visible. The detail sheet shrinks the map box itself (the map is a
// flex sibling of the sheet), so "visible map" = the map container.
//
// Client (2026-12): at the normal sheet height only ~115 px of map is left at
// 1366x768; the full card (name, status, speed, time, heading, address, replay
// button) is taller than that, so its lower part was cut off, and it slid
// around on live updates. The card now gets a density that fits the box, and a
// pan is only made while the popup is settling after it opened or the box was
// resized, never on a live tick.

/** Box heights (px) at which the card shows everything / most / only the essentials. */
export const POPUP_FULL_MIN_PX = 330
export const POPUP_MEDIUM_MIN_PX = 200

/** 'full' | 'medium' | 'mini' for a visible map height. */
export function popupDensity(boxH) {
  if (!(boxH > 0)) return 'full'
  if (boxH >= POPUP_FULL_MIN_PX) return 'full'
  if (boxH >= POPUP_MEDIUM_MIN_PX) return 'medium'
  return 'mini'
}

/**
 * Space to keep clear at the top and bottom of the box. The top scales with the
 * box (a fixed 50 px would cost a third of a 150 px map); the bottom is the
 * replay bar's inset, never more than half the box.
 */
export function popupPads(boxH, { base = 14, togglePx = 50, bottomInset = 14, mini = false } = {}) {
  const top = Math.min(togglePx, Math.max(mini ? 8 : base, boxH * 0.14))
  const bottom = Math.min(Math.max(bottomInset, mini ? 8 : base), boxH * 0.5)
  return { top, bottom }
}

/**
 * The pan (dx, dy, in view pixels; positive dx moves the popup left, positive dy
 * moves it up) that brings the popup rect inside the box. `rect`/`box` are
 * viewport rects. `markerBottom`, when given, is the marker icon's bottom edge
 * relative to the box top: the pan will not push the marker out of the box while
 * the popup still stays inside it.
 */
export function popupPanDelta(rect, box, pads, { side = 14, markerBottom = null } = {}) {
  let dx = 0
  let dy = 0
  if (rect.left < box.left + side) dx = rect.left - (box.left + side)
  else if (rect.right > box.right - side) dx = rect.right - (box.right - side)
  if (rect.top < box.top + pads.top) dy = rect.top - (box.top + pads.top)
  else if (rect.bottom > box.bottom - pads.bottom) dy = rect.bottom - (box.bottom - pads.bottom)

  if (dy < 0 && markerBottom != null) {
    const boxH = box.bottom - box.top
    const popupTop = rect.top - box.top
    const lo = markerBottom - (boxH - 2) // marker bottom stays in the box
    const hi = popupTop - 2              // popup top stays in the box
    if (lo <= hi) dy = Math.min(hi, Math.max(lo, dy))
  }
  return { dx, dy }
}

/** How long (ms) after a popup opened or the box resized a re-fit is still allowed. */
export const POPUP_SETTLE_MS = 2500

/** A re-fit is wanted only while settling: never on a plain live update. */
export function isSettling(armedUntil, now) {
  return now <= armedUntil
}
