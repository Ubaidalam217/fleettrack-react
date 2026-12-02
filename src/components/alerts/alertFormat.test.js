import { describe, expect, it } from 'vitest'
import { mapsLink, endMapsLink, eventSpanText } from './alertFormat'

describe('alert span text and end link (client, 2026-12-02)', () => {
  const ended = { type: 'overspeed', occurredAt: '2026-12-01T08:00:00Z', endedAt: '2026-12-01T08:12:00Z', durationSec: 720, distanceKm: 3.44, lat: 24.4, lng: 54.4, endLat: 24.45, endLng: 54.41 }
  it('an ended lasting event: "for 12 min · 3.4 km" and a link to where it ended', () => {
    expect(eventSpanText(ended)).toBe('for 12 min · 3.4 km')
    expect(mapsLink(ended)).toBe('https://www.google.com/maps/search/?api=1&query=24.4,54.4')
    expect(endMapsLink(ended)).toBe('https://www.google.com/maps/search/?api=1&query=24.45,54.41')
  })
  it('the duration alone when the distance is not known', () => {
    expect(eventSpanText({ ...ended, distanceKm: null })).toBe('for 12 min')
  })
  it('nothing for one still going on, an SOS or a single-point event', () => {
    expect(eventSpanText({ ...ended, endedAt: null })).toBe('')
    expect(endMapsLink({ ...ended, endedAt: null })).toBeNull()
    expect(eventSpanText({ ...ended, type: 'panic' })).toBe('')
    expect(endMapsLink({ ...ended, type: 'harsh_braking' })).toBeNull()
    expect(endMapsLink({ ...ended, endLat: null })).toBeNull()
  })
})
