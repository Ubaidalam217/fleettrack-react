/**
 * POST /api/journeys/route (lib/roadRoute.js): the road route through the
 * stops. The provider's fetch is always mocked here — no test touches the
 * network or a real key. No key set up is the estimate, never an error.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import prisma from '../src/prisma.js'
import { signToken } from '../src/lib/jwt.js'
import { __clearJourneySettingsCache, setJourneySettings } from '../src/lib/journeySettings.js'
import { __clearRoadRouteCache, decodePolyline, routeProvider } from '../src/lib/roadRoute.js'
import { auth, resetDb, seedFixture } from './factories.js'

const app = createApp()
let fx

const A = { lat: 24.35, lng: 54.5 }
const B = { lat: 24.35, lng: 54.95 }
const C = { lat: 24.35, lng: 55.4 }

const route = (token, points, extra = {}) => request(app).post('/api/journeys/route').set(auth(token)).send({ points, ...extra })

/** An OpenRouteService answer for the stops: a wiggly line and two legs. */
const orsAnswer = () => ({
  features: [{
    geometry: { coordinates: [[54.5, 24.35], [54.6, 24.4], [54.95, 24.36], [55.2, 24.3], [55.4, 24.35]] },
    properties: { segments: [{ distance: 52_300, duration: 2_700 }, { distance: 51_000, duration: 2_400 }] },
  }],
})

const jsonResponse = (body, ok = true, status = 200) => ({ ok, status, json: async () => body })

let fetchMock
const KEYS = ['OPENROUTESERVICE_API_KEY', 'GOOGLE_MAPS_API_KEY']
const saved = {}

beforeEach(async () => {
  await resetDb()
  __clearJourneySettingsCache()
  __clearRoadRouteCache()
  fx = await seedFixture()
  for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k] }
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
})

describe('no provider set up', () => {
  it('answers the estimate and never calls out', async () => {
    const res = await route(fx.tokens.bgUserA1a, [A, B, C])
    expect(res.status).toBe(200)
    const d = res.body.data
    expect(d.estimated).toBe(true)
    expect(d.provider).toBe('ESTIMATE')
    expect(d.note).toMatch(/not set up/i)
    expect(d.legs).toHaveLength(2)
    // 0.45° of longitude at 24.35° N ≈ 45.7 km, × 1.3 road factor ≈ 59 km a leg, at 70 km/h ≈ 51 min
    expect(d.legs[0].distanceKm).toBeGreaterThan(55)
    expect(d.legs[0].distanceKm).toBeLessThan(63)
    expect(d.legs[0].durationMin).toBeGreaterThan(45)
    expect(d.legs[0].durationMin).toBeLessThan(58)
    expect(d.geometry).toEqual([[A.lat, A.lng], [B.lat, B.lng], [C.lat, C.lng]])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('a picked provider without its key is the estimate too, naming it', async () => {
    await setJourneySettings(fx.bgA1a.id, { routing: { provider: 'GOOGLE' } })
    const res = await route(fx.tokens.bgUserA1a, [A, B])
    expect(res.status).toBe(200)
    expect(res.body.data.estimated).toBe(true)
    expect(res.body.data.note).toMatch(/GOOGLE is not set up/)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('with OpenRouteService', () => {
  beforeEach(() => { process.env.OPENROUTESERVICE_API_KEY = 'test-key-not-real' })

  it('returns the road line and each leg from the provider', async () => {
    await setJourneySettings(fx.bgA1a.id, { routing: { provider: 'ORS' } })
    fetchMock.mockResolvedValueOnce(jsonResponse(orsAnswer()))
    const res = await route(fx.tokens.bgUserA1a, [A, B, C])
    expect(res.status).toBe(200)
    const d = res.body.data
    expect(d).toMatchObject({ estimated: false, provider: 'ORS', note: null })
    expect(d.legs).toEqual([{ distanceKm: 52.3, durationMin: 45 }, { distanceKm: 51, durationMin: 40 }])
    expect(d.distanceKm).toBe(103.3)
    expect(d.durationMin).toBe(85)
    expect(d.geometry[0]).toEqual([24.35, 54.5]) // [lat, lng]
    expect(d.geometry.length).toBeGreaterThanOrEqual(2)
    // one request, the key in the header only, and one best route (no alternatives)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toContain('api.heigit.org/openrouteservice/v2/directions/driving-car')
    expect(init.headers.Authorization).toBe('test-key-not-real')
    expect(JSON.parse(init.body).coordinates).toEqual([[54.5, 24.35], [54.95, 24.35], [55.4, 24.35]])
    expect(JSON.parse(init.body).alternative_routes).toBeUndefined()
    expect(JSON.stringify(res.body)).not.toContain('test-key-not-real')
  })

  it('the "Estimate" setting still uses it, because the key was only set for road routes', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(orsAnswer()))
    const res = await route(fx.tokens.bgUserA1a, [A, B, C])
    expect(res.body.data.provider).toBe('ORS')
    expect(routeProvider({ provider: 'ESTIMATE' })).toBe('ORS')
  })

  it('caches by the rounded coordinates (a second call costs nothing)', async () => {
    fetchMock.mockResolvedValue(jsonResponse(orsAnswer()))
    const a = await route(fx.tokens.bgUserA1a, [A, B, C])
    const b = await route(fx.tokens.bgUserA1a, [{ lat: A.lat + 0.000001, lng: A.lng }, B, C])
    expect(a.body.data.estimated).toBe(false)
    expect(b.body.data.estimated).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('a provider that fails is the estimate with a note, not an error', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}, false, 503))
    const res = await route(fx.tokens.bgUserA1a, [A, B])
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ estimated: true, provider: 'ESTIMATE' })
    expect(res.body.data.note).toMatch(/ORS did not answer/)
    // a failure is not cached: the next call asks again
    fetchMock.mockResolvedValueOnce(jsonResponse(orsAnswer()))
    const again = await route(fx.tokens.bgUserA1a, [A, B, C])
    expect(again.body.data.estimated).toBe(false)
  })

  it('an answer that does not match the stops is the estimate', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(orsAnswer())) // two legs for a 2-point request
    const res = await route(fx.tokens.bgUserA1a, [A, B])
    expect(res.body.data.estimated).toBe(true)
  })

  it('more points than the provider takes are estimated without a call', async () => {
    const many = Array.from({ length: 55 }, (_, i) => ({ lat: 24.3 + i * 0.001, lng: 54.5 + i * 0.001 }))
    const res = await route(fx.tokens.bgUserA1a, many)
    expect(res.body.data.estimated).toBe(true)
    expect(res.body.data.note).toMatch(/More than 50 points/)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

/**
 * ORS's GeoJSON answer with `alternative_routes` for A → B: one feature per
 * route, its own best first (here NOT the quickest), each with its segment and
 * steps (they always come: `instructions` is left on for the segments).
 */
const orsAlternatives = () => ({
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[54.5, 24.35], [54.7, 24.42], [54.95, 24.35]] },
      properties: {
        segments: [{ distance: 50_000, duration: 2_700, steps: [{ name: 'Sheikh Zayed Road, E 11', distance: 41_000, duration: 2_000 }, { name: '-', distance: 9_000, duration: 700 }] }],
        summary: { distance: 50_000, duration: 2_700 }, way_points: [0, 2],
      },
    },
    {
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[54.5, 24.35], [54.7, 24.27], [54.95, 24.35]] },
      properties: {
        segments: [{ distance: 56_000, duration: 2_400, steps: [{ name: 'E 10', distance: 50_000, duration: 2_100 }] }],
        summary: { distance: 56_000, duration: 2_400 }, way_points: [0, 2],
      },
    },
    {
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[54.5, 24.35], [54.72, 24.5], [54.95, 24.35]] },
      properties: {
        segments: [{ distance: 53_000, duration: 3_000, steps: [{ name: 'شارع الخليج', distance: 45_000, duration: 2_500 }] }],
        summary: { distance: 53_000, duration: 3_000 }, way_points: [0, 2],
      },
    },
  ],
})

/** ORS's refusal of the alternatives (400 + its error body), as for a route too long for them. */
const orsRefusal = () => jsonResponse({ error: { code: 2004, message: 'Request parameters exceed the server configuration limits. The approximated route distance must not be greater than 100000.0 meters.' }, info: {} }, false, 400)

describe('alternatives and route options (ORS)', () => {
  beforeEach(() => { process.env.OPENROUTESERVICE_API_KEY = 'test-key-not-real' })

  it('a start and a destination get up to three routes, fastest first, the ORS pick selected', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(orsAlternatives()))
    const res = await route(fx.tokens.bgUserA1a, [A, B])
    expect(res.status).toBe(200)
    const d = res.body.data
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sent.alternative_routes).toEqual({ target_count: 3, share_factor: 0.6, weight_factor: 1.6 })
    expect(sent.preference).toBe('recommended')
    expect(sent.options).toBeUndefined()

    expect(d.alternatives.map(a => [a.label, a.durationMin, a.distanceKm])).toEqual([
      ['Fastest', 40, 56], ['Recommended', 45, 50], ['Alternative 1', 50, 53],
    ])
    expect(d.alternatives.map(a => a.via)).toEqual(['E 10', 'Sheikh Zayed Road, E 11', null]) // Arabic-only name: no "via"
    expect(new Set(d.alternatives.map(a => a.id)).size).toBe(3)
    expect(d.selected).toBe(1)
    // The top-level fields are the selected route, exactly as the single-route answer was.
    const sel = d.alternatives[1]
    expect(d).toMatchObject({ provider: 'ORS', estimated: false, distanceKm: 50, durationMin: 45, legs: sel.legs, geometry: sel.geometry })
    expect(d.alternativesNote).toBeNull()
    expect(d.options).toEqual({ preference: 'recommended', avoid: [] })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('sends the preference and the avoided roads in ORS terms, and caches per option', async () => {
    fetchMock.mockResolvedValue(jsonResponse(orsAlternatives()))
    const res = await route(fx.tokens.bgUserA1a, [A, B], { preference: 'shortest', avoid: ['tolls', 'ferries', 'highways'] })
    expect(res.status).toBe(200)
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sent.preference).toBe('shortest')
    expect(sent.options).toEqual({ avoid_features: ['ferries', 'highways', 'tollways'] })
    expect(res.body.data.options).toEqual({ preference: 'shortest', avoid: ['ferries', 'highways', 'tolls'] })
    expect(res.body.data.alternatives[res.body.data.selected].label).toBe('Shortest')

    // the same options in another order: cached; other options: a new call
    await route(fx.tokens.bgUserA1a, [A, B], { preference: 'shortest', avoid: ['highways', 'tolls', 'ferries'] })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await route(fx.tokens.bgUserA1a, [A, B], { preference: 'fastest' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).preference).toBe('fastest')
  })

  it('alternatives refused (too long, not supported): silently the one route, no error', async () => {
    fetchMock.mockResolvedValueOnce(orsRefusal()).mockResolvedValueOnce(jsonResponse({ features: [orsAlternatives().features[0]] }))
    const res = await route(fx.tokens.bgUserA1a, [A, B])
    expect(res.status).toBe(200)
    const d = res.body.data
    expect(d).toMatchObject({ estimated: false, provider: 'ORS', note: null, distanceKm: 50, durationMin: 45, selected: 0 })
    expect(d.alternatives).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).alternative_routes).toBeDefined()
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).alternative_routes).toBeUndefined()
  })

  it('a refused key or a spent quota is not asked twice: the estimate', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'Quota exceeded' }, false, 429))
    const res = await route(fx.tokens.bgUserA1a, [A, B])
    expect(res.body.data).toMatchObject({ estimated: true, alternatives: [], selected: 0 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('past 100 km in a straight line the public ORS is not asked for alternatives (it refuses)', async () => {
    const far = { lat: 24.1, lng: 52.75 } // Ruwais-ish, ~185 km from A
    const one = orsAlternatives().features[0]
    fetchMock.mockResolvedValueOnce(jsonResponse({ features: [one] }))
    const res = await route(fx.tokens.bgUserA1a, [A, far])
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).alternative_routes).toBeUndefined()
    expect(res.body.data.alternativesNote).toMatch(/up to about 100 km/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('via stops keep one route and say why', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(orsAnswer()))
    const res = await route(fx.tokens.bgUserA1a, [A, B, C])
    const d = res.body.data
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).alternative_routes).toBeUndefined()
    expect(d.alternatives).toHaveLength(1)
    expect(d.alternatives[0]).toMatchObject({ label: 'Fastest', distanceKm: 103.3, durationMin: 85 })
    expect(d.alternativesNote).toBe('Alternatives are shown for a start and destination only.')
  })

  it('an alternative that does not match the stops is dropped; a bad best route is the estimate', async () => {
    const ans = orsAlternatives()
    ans.features[2].properties.segments.push({ distance: 1, duration: 1 })
    fetchMock.mockResolvedValueOnce(jsonResponse(ans))
    const res = await route(fx.tokens.bgUserA1a, [A, B])
    expect(res.body.data.alternatives).toHaveLength(2)

    __clearRoadRouteCache()
    const bad = orsAlternatives()
    bad.features[0].geometry.coordinates = [[54.5, 24.35]]
    fetchMock.mockResolvedValueOnce(jsonResponse(bad))
    expect((await route(fx.tokens.bgUserA1a, [A, B])).body.data.estimated).toBe(true)
  })

  it('refuses unknown options and oversized lists', async () => {
    expect((await route(fx.tokens.bgUserA1a, [A, B], { preference: 'scenic' })).status).toBe(400)
    expect((await route(fx.tokens.bgUserA1a, [A, B], { avoid: ['tolls', 'unpaved'] })).status).toBe(400)
    expect((await route(fx.tokens.bgUserA1a, [A, B], { avoid: ['tolls', 'tolls', 'tolls', 'tolls'] })).status).toBe(400)
    expect((await route(fx.tokens.bgUserA1a, [A, B], { avoid: 'tolls' })).status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('the estimate carries the new fields empty', async () => {
    delete process.env.OPENROUTESERVICE_API_KEY
    const d = (await route(fx.tokens.bgUserA1a, [A, B], { preference: 'shortest' })).body.data
    expect(d).toMatchObject({ estimated: true, alternatives: [], selected: 0, alternativesNote: null, options: null })
  })
})

describe('with OSRM and Google (stubs on mocked answers)', () => {
  it('OSRM: the route service of the client\'s own server', async () => {
    await setJourneySettings(fx.bgA1a.id, { routing: { provider: 'OSRM', osrmUrl: 'http://10.0.0.5:5000' } })
    fetchMock.mockResolvedValueOnce(jsonResponse({
      code: 'Ok',
      routes: [{ geometry: { coordinates: [[54.5, 24.35], [54.95, 24.36]] }, legs: [{ distance: 50_000, duration: 2_400 }] }],
    }))
    const res = await route(fx.tokens.bgUserA1a, [A, B])
    expect(res.body.data).toMatchObject({ provider: 'OSRM', estimated: false, distanceKm: 50, durationMin: 40 })
    expect(fetchMock.mock.calls[0][0]).toContain('http://10.0.0.5:5000/route/v1/driving/54.5,24.35;54.95,24.35')
  })

  it('OSRM: alternatives for two points; the route options are not sent (and not echoed)', async () => {
    await setJourneySettings(fx.bgA1a.id, { routing: { provider: 'OSRM', osrmUrl: 'http://10.0.0.5:5000' } })
    fetchMock.mockResolvedValueOnce(jsonResponse({
      code: 'Ok',
      routes: [
        { geometry: { coordinates: [[54.5, 24.35], [54.95, 24.36]] }, legs: [{ distance: 50_000, duration: 2_400 }] },
        { geometry: { coordinates: [[54.5, 24.35], [54.7, 24.2], [54.95, 24.36]] }, legs: [{ distance: 58_000, duration: 2_700 }] },
      ],
    }))
    const res = await route(fx.tokens.bgUserA1a, [A, B], { preference: 'shortest', avoid: ['tolls'] })
    const d = res.body.data
    expect(fetchMock.mock.calls[0][0]).toContain('alternatives=2')
    expect(fetchMock.mock.calls[0][0]).not.toMatch(/exclude|toll/)
    expect(d.alternatives.map(a => a.label)).toEqual(['Fastest', 'Alternative 1'])
    expect(d).toMatchObject({ selected: 0, options: null, distanceKm: 50 })
  })

  it('Google: only when picked and keyed; decodes its polyline', async () => {
    process.env.GOOGLE_MAPS_API_KEY = 'google-test-key'
    await setJourneySettings(fx.bgA1a.id, { routing: { provider: 'GOOGLE' } })
    fetchMock.mockResolvedValueOnce(jsonResponse({
      status: 'OK',
      routes: [{ legs: [{ distance: { value: 50_000 }, duration: { value: 2_400 }, steps: [{ polyline: { points: '_p~iF~ps|U_ulLnnqC_mqNvxq`@' } }] }] }],
    }))
    const res = await route(fx.tokens.bgUserA1a, [A, B])
    expect(res.body.data).toMatchObject({ provider: 'GOOGLE', estimated: false, distanceKm: 50, durationMin: 40 })
    expect(res.body.data.geometry[0]).toEqual([38.5, -120.2])
    expect(fetchMock.mock.calls[0][0]).toContain('directions/json')
  })

  it('decodes the polyline of Google\'s documentation example', () => {
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]])
  })
})

describe('permissions and input', () => {
  it('needs the Journeys screen at Edit; a viewer may not plan', async () => {
    const viewer = await prisma.user.create({ data: { email: 'view-route@alhabtoorlog.ae', passwordHash: 'x', role: 'BG_USER', bgId: fx.bgA1a.id, mustChangePassword: false, screenAccess: { journeys: 'view' } } })
    expect((await route(signToken(viewer), [A, B])).status).toBe(403)
    const editor = await prisma.user.create({ data: { email: 'edit-route@alhabtoorlog.ae', passwordHash: 'x', role: 'BG_USER', bgId: fx.bgA1a.id, mustChangePassword: false, screenAccess: { journeys: 'modify' } } })
    expect((await route(signToken(editor), [A, B])).status).toBe(200)
  })

  it('refuses fewer than two points and out-of-range coordinates', async () => {
    expect((await route(fx.tokens.bgUserA1a, [A])).status).toBe(400)
    expect((await route(fx.tokens.bgUserA1a, [A, { lat: 95, lng: 10 }])).status).toBe(400)
  })

  it('needs a login', async () => {
    const res = await request(app).post('/api/journeys/route').send({ points: [A, B] })
    expect(res.status).toBe(401)
  })
})

describe('saving a journey planned on the road route', () => {
  const tomorrow = () => { const d = new Date(Date.now() + 86_400_000); d.setUTCHours(6, 0, 0, 0); return d.toISOString() }
  const roadBody = vehicleId => ({
    title: 'Road route run', vehicleId, plannedStart: tomorrow(), routeSource: 'ROAD',
    plannedPath: [[24.35, 54.5], [24.4, 54.6], [24.36, 54.95], [24.3, 55.2], [24.35, 55.4]],
    // what the web form sends: blank options are null
    startBufferMin: null, routeToleranceM: null, forceCloseMin: null, tempMin: null, tempMax: null, loadState: null, convoy: [],
    stops: [
      { name: 'Depot', ...A },
      { name: 'Fuel stop', ...B, stayMin: 30, legDriveMin: 45, legSource: 'ROUTING' },
      { name: 'Site B', ...C, legDriveMin: 40, legSource: 'ROUTING' },
    ],
  })

  it('keeps the road line, its source and the routed leg times', async () => {
    const res = await request(app).post('/api/journeys').set(auth(fx.tokens.bgUserA1a)).send(roadBody(fx.vehicles.v1.id))
    expect(res.status).toBe(201)
    const j = res.body.data
    expect(j.routeSource).toBe('ROAD')
    expect(j.hasPath).toBe(true)
    expect(j.stops.map(s => s.legSource)).toEqual([null, 'ROUTING', 'ROUTING'])
    expect(j.stops[1].legDriveMin).toBe(45)
    expect(j.plannedDriveMin).toBe(85)
    const detail = await request(app).get(`/api/journeys/${j.id}`).set(auth(fx.tokens.bgUserA1a))
    expect(detail.body.data.plannedPath.length).toBeGreaterThanOrEqual(2)
  })

  it('the engine measures against that line (routeSource ROAD counts as a line)', async () => {
    const { lineOf } = await import('../src/lib/journeys.js')
    const row = { routeSource: 'ROAD', plannedPath: [[24.35, 54.5], [24.4, 54.6], [24.35, 55.4]] }
    expect(lineOf(row, [])).toEqual(row.plannedPath)
  })

  it('route templates and journey templates accept the new source', async () => {
    const t = await request(app).post('/api/route-templates').set(auth(fx.tokens.bgUserA1a)).send({
      name: 'Depot to Site B', source: 'ROAD', path: roadBody(fx.vehicles.v1.id).plannedPath, stops: roadBody(fx.vehicles.v1.id).stops,
    })
    expect(t.status).toBe(201)
    expect(t.body.data.source).toBe('ROAD')
  })
})
