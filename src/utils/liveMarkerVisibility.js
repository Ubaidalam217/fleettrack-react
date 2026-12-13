/**
 * Whether a vehicle's live marker stays on the Live Map (client, 2026-11-04:
 * "hide vehicles to see the heat map", "select one vehicle then the others
 * hide"). Replay has its own rule and is decided by the caller.
 *
 *   hideVehicles  the heat map is on and the viewer chose to hide every marker
 *   onlyFocus     a vehicle is selected and the viewer chose to see only it
 */
export function markerVisible({ id, heatOn = false, hideVehicles = false, onlyFocus = false, focusId = null }) {
  if (heatOn && hideVehicles) return false
  if (onlyFocus && focusId != null && id !== focusId) return false
  return true
}
