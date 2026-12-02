import { Popup } from 'react-leaflet'
import { statusColor, statusLabel } from '../../utils/vehicleStatus'
import { useAddress } from '../../hooks/useAddress'
import { shortenAddress } from '../../utils/geocode'
import { headingLabel } from '../../utils/heading'
import { isUffizioVehicle, fuelText } from '../../utils/uffizioLive'

// The popup is styled here rather than through inline styles because the
// surface it sits on — the wrapper, the tip and the close button — belongs to
// Leaflet, and Leaflet paints all three white. Include once per map.
//
// autoPan is switched off on the Popup itself; Tracking's PopupFit does the
// panning, because Leaflet only guards the popup's own box and still lets the
// card overhang once the reverse-geocoded address grows it.
export const VEHICLE_POPUP_CSS = `
  /* The gradient, the arrow and the close ✕ are the shared map card's
     (index.css .ft-mapcard); only this card's own layout is here. */
  .veh-popup .leaflet-popup-content-wrapper { border-radius: 10px; padding: 0; }
  .veh-popup .leaflet-popup-content {
    margin: 0;
    padding: 9px 11px 10px;
    font-size: 11.5px;
    line-height: 1.5;
  }
  .leaflet-container .veh-popup a.leaflet-popup-close-button {
    top: 3px; right: 3px;
    width: 18px; height: 18px;
    font-size: 15px; line-height: 16px;
  }

  /* The address is the only field that can run long. Two lines places the
     vehicle; without the clamp a full Nominatim display_name turns the card
     into a column tall enough to cover the map. */
  .veh-popup-addr {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    font-weight: 600;
  }
  /* A frosted-glass button (.ft-mapcard-btn), full width. */
  .veh-popup-replay { margin-top: 8px; width: 100%; font-size: 11px; padding: 5px 8px; }

  .veh-popup-body { display: flex; flex-direction: column; gap: 2px; max-width: 238px; }
  .veh-popup-mini-speed { display: none; }

  /* The card follows the visible map height (Tracking's PopupFit sets
     data-popup-density on the map): with the detail sheet open at its normal
     height only a strip of map is left, and a full card taller than the strip
     was cut off behind the sheet. Medium drops the rarely needed lines; mini is
     the name, the status with the speed, and the replay button on one row. */
  .leaflet-container[data-popup-density="medium"] .veh-popup .vp-full,
  .leaflet-container[data-popup-density="mini"] .veh-popup .vp-full,
  .leaflet-container[data-popup-density="mini"] .veh-popup .vp-medium { display: none; }
  .leaflet-container[data-popup-density="mini"] .veh-popup .veh-popup-body {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; column-gap: 8px; row-gap: 1px;
  }
  .leaflet-container[data-popup-density="mini"] .veh-popup .vp-name { grid-column: 1 / -1; }
  .leaflet-container[data-popup-density="mini"] .veh-popup .vp-status { grid-column: 1; margin-bottom: 0; white-space: nowrap; }
  .leaflet-container[data-popup-density="mini"] .veh-popup .veh-popup-mini-speed { display: inline; }
  .leaflet-container[data-popup-density="mini"] .veh-popup .veh-popup-replay { grid-column: 2; margin-top: 0; width: auto; padding: 3px 8px; }
  .leaflet-container[data-popup-density="mini"] .veh-popup .leaflet-popup-content { padding: 7px 10px 8px; }
`

function fmtClock(ts) {
  if (!ts) return '—'
  return new Date(ts * 1000).toLocaleString()
}

function Line({ label, children }) {
  return (
    <div style={{ display: 'flex', gap: 7, alignItems: 'baseline' }}>
      <span style={{ color: 'var(--ft-card-label)', flexShrink: 0, minWidth: 46, fontSize: 10.5 }}>
        {label}
      </span>
      <span style={{ fontWeight: 600, minWidth: 0, whiteSpace: 'nowrap' }}>{children}</span>
    </div>
  )
}

/**
 * Marker popup contents — deliberately the same compact card as the replay
 * info tooltip, so a vehicle reads identically whether it is live or being
 * replayed.
 *
 * `open` gates the reverse-geocode. react-leaflet mounts popup children whether
 * or not the popup is showing, so without the gate every marker on the map
 * would fire a Nominatim lookup on page load.
 */
export default function VehiclePopup({ v, name, open, onReplay }) {
  const address = useAddress(v.lat, v.lng, open)
  const hasCoords = v.lat != null && v.lng != null
  const uff = isUffizioVehicle(v) ? v.uffizio ?? {} : null
  const fuel = uff ? fuelText(uff.fuel) : null

  return (
    <Popup className="veh-popup ft-mapcard" maxWidth={260} minWidth={196} autoPan={false}>
      <div className="veh-popup-body">
        <div className="vp-name" style={{
          fontWeight: 700, fontSize: 12.5, color: '#fff',
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          paddingRight: 14,
        }}>
          {name}
        </div>
        {/* The coloured dot carries the status; the word stays white so it
            reads on every part of the gradient. */}
        <div className="vp-status" style={{ fontWeight: 700, marginBottom: 2, fontSize: 11 }}>
          <span style={{ color: statusColor(v.status), textShadow: 'none' }}>●</span> {statusLabel(v.status)}
          <span className="veh-popup-mini-speed" style={{ fontWeight: 600 }}> · {v.speed != null ? `${v.speed} km/h` : '—'}</span>
        </div>

        <div className="vp-medium"><Line label="Speed">{v.speed != null ? `${v.speed} km/h` : '—'}</Line></div>
        <div className="vp-medium"><Line label="Time">{fmtClock(v.lastTs)}</Line></div>
        <div className="vp-full"><Line label="Heading">{headingLabel(v.heading)}</Line></div>
        {uff && <div className="vp-full"><Line label="IGN">{v.ignition === true ? 'On' : v.ignition === false ? 'Off' : '—'}{uff.status ? ` · ${uff.status}` : ''}</Line></div>}
        {fuel && <div className="vp-full"><Line label="Fuel">{fuel}</Line></div>}
        {uff?.driverName && <div className="vp-full"><Line label="Driver">{uff.driverName}</Line></div>}

        {/* Full width rather than a label/value row: an address squeezed into
            the value column wraps to one word per line. */}
        <div className="vp-full" style={{ marginTop: 2 }}>
          <span style={{ color: 'var(--ft-card-label)', fontSize: 10.5 }}>Address</span>
          <div className="veh-popup-addr" title={address ?? undefined}>
            {!hasCoords
              ? 'No position'
              : address
                ? shortenAddress(address)
                : uff?.location || `${v.lat.toFixed(5)}, ${v.lng.toFixed(5)}`}
          </div>
        </div>
        {/* Nobody should expect second-level data from it. */}

        {onReplay && (
          <button className="veh-popup-replay ft-mapcard-btn" onClick={() => onReplay(v)}>
            <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <polygon points="6 4 20 12 6 20" />
            </svg>
            Replay Route
          </button>
        )}
      </div>
    </Popup>
  )
}
