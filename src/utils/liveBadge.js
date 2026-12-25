/**
 * What the header's connection badge says, as one pure rule (components/Header.jsx
 * draws it).
 *
 *   LIVE                    a real read of the live positions has answered.
 *   Updating…               the screen is showing the last-known positions kept
 *                           on this device and the first real read is on its way.
 *                           A calm, neutral badge: it is not a fault.
 *   Offline · No vehicles   the account reaches no device.
 *   Connecting...           no answer yet and nothing to show.
 *   Reconnecting...         a real read failed (or was refused): the one fault state.
 *
 * "LIVE" is never claimed for kept data, and "Reconnecting..." is never shown
 * for a normal load: `cached` wins over the fault states, and the store clears
 * it the moment a read answers or fails.
 */
export function liveBadgeState({ isConnected = false, noVehicles = false, connecting = false, cached = false } = {}) {
  if (isConnected) return { label: 'LIVE', tone: 'live', blink: true }
  if (cached) return { label: 'Updating…', tone: 'neutral', blink: false }
  if (noVehicles) return { label: 'Offline · No vehicles', tone: 'neutral', blink: false }
  return { label: connecting ? 'Connecting...' : 'Reconnecting...', tone: 'warn', blink: true }
}
