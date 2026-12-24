/**
 * How an alert looks wherever it appears: the severity colours and one icon per
 * alert type, shared by Settings > Alerts, the header bell and the Notifications
 * page so a Critical rule reads the same red in all three.
 *
 * Plain .js beside SeverityChip.jsx for the reason formStyles.js sits beside
 * FormKit.jsx — a module exporting anything but components drops out of Fast
 * Refresh.
 *
 * The colours are mid-tone with a translucent fill so one value works on both
 * the light and the dark card surfaces.
 */

import {
  Gauge, Hourglass, LogIn, LogOut, MapPin, Power, PowerOff, WifiOff,
  Thermometer, Moon, IdCard, Bell, SlidersHorizontal, UserX, CircleGauge, Wrench, ChevronsDown, ChevronsUp,
  ShieldAlert, BatteryWarning, Siren, Activity, ServerCrash,
  Route, Clock, Signal, Coffee, Truck, CircleStop, ShieldCheck, Ban, Fuel, TrendingUp, TriangleAlert, MessageCircle,
} from 'lucide-react'
import { journeyAlertKind } from '../../utils/journeyAlertTypes'

export const SEVERITY_TONE = {
  Low:      { color: '#64748b', bg: 'rgba(100,116,139,0.12)', border: 'rgba(100,116,139,0.28)' },
  Medium:   { color: '#d97706', bg: 'rgba(245,158,11,0.12)',  border: 'rgba(245,158,11,0.3)' },
  High:     { color: '#ea580c', bg: 'rgba(234,88,12,0.12)',   border: 'rgba(234,88,12,0.3)' },
  Critical: { color: '#dc2626', bg: 'rgba(239,68,68,0.12)',   border: 'rgba(239,68,68,0.32)' },
}

export const severityTone = s => SEVERITY_TONE[s] ?? SEVERITY_TONE.Medium

/** Keyed by the ALERT_TYPES values (pages/settings/mockData.js). */
export const ALERT_TYPE_ICON = {
  overspeed:      Gauge,
  idle:           Hourglass,
  geofence:       MapPin,
  geofence_enter: LogIn,
  geofence_exit:  LogOut,
  geofence_speed: CircleGauge,
  reminder:       Wrench,
  ignition_on:    Power,
  ignition_off:   PowerOff,
  offline:        WifiOff,
  temperature:    Thermometer,
  night_driving:  Moon,
  license_expiry: IdCard,
  custom:         SlidersHorizontal,
  suspended_driver: UserX,
  harsh_braking:      ChevronsDown,
  harsh_acceleration: ChevronsUp,
  tamper:         ShieldAlert,
  battery_tamper: BatteryWarning,
  panic:          Siren,
  // Fuel (2026-11-24 … 11-30, server lib/fuelAlerts.js, lib/fuelAbnormal.js).
  fuel_theft:     Fuel,
  fuel_fill:      Fuel,
  low_fuel:       Fuel,
  fuel_fault:     TriangleAlert,
  fuel_abnormal:  TrendingUp,
  // Not rules: raised by the Device Data Monitor (server lib/dataMonitor.js), Super Admin only.
  data_overload:    Activity,
  request_overload: ServerCrash,
  // A support ticket's notice, for the one account it concerns (server lib/tickets.js).
  ticket_new:       MessageCircle,
  ticket_update:    MessageCircle,
}

/** Journey alerts (type journey_<event>, server lib/journeys.js): one icon per kind. */
const JOURNEY_ICON = {
  approval: ShieldCheck, route: Route, signal: Signal, hse: Coffee, convoy: Truck,
  temperature: Thermometer, stop: CircleStop, closed: Ban, time: Clock, journey: Route,
}

export const alertTypeIcon = type => ALERT_TYPE_ICON[type] ?? JOURNEY_ICON[journeyAlertKind(type)] ?? Bell
