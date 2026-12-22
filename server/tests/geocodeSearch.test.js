/**
 * GET /api/geocode/search (lib/geocoder.js searchPlaces): the address search
 * of New Journey's map. The geocoder is always stubbed: no test may call the
 * public Nominatim or a Photon.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import { __clearSearchCache, searchPlaces } from '../src/lib/geocoder.js'
import { auth, resetDb, seedFixture } from './factories.js'

const app = createApp()
let fx
let calls

/** A Nominatim /search answer (jsonv2). */
const nominatim = rows => rows.map(([name, lat, lon, display]) => ({ name, lat: String(lat), lon: String(lon), display_name: display, place_id: 1, importance: 0.5 }))
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let answer // (url) => Response
beforeEach(async () => {
  await resetDb()
  fx = await seedFixture()
  __clearSearchCache()
  calls = []
  answer = () => json([])
  const realFetch = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const u = String(url)
    if (!u.includes('/search?') && !u.includes('/api?')) return realFetch(url, init)
    calls.push({ url: u, headers: init?.headers ?? {} })
    return answer(u)
  })
})

afterEach(() => vi.restoreAllMocks())

const search = (token, q) => request(app).get('/api/geocode/search').query(q === undefined ? {} : { q }).set(auth(token))

describe('GET /api/geocode/search', () => {
  it('requires a signed-in user', async () => {
    expect((await request(app).get('/api/geocode/search?q=Mussafah')).status).toBe(401)
  })

  it('refuses an empty, one-letter or overlong search without asking anyone', async () => {
    expect((await search(fx.tokens.bgUserA1a)).status).toBe(400)
    expect((await search(fx.tokens.bgUserA1a, ' a ')).status).toBe(400)
    expect((await search(fx.tokens.bgUserA1a, 'x'.repeat(121))).status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it('asks the UAE first, trims each place to name + short address + lat/lng, identifies itself', async () => {
    answer = () => json(nominatim([
      ['Mussafah Industrial Area', 24.3511, 54.5022, 'Mussafah Industrial Area, Mussafah, Abu Dhabi, Abu Dhabi Emirate, United Arab Emirates'],
      ['ICAD 1', 24.33, 54.53, 'ICAD 1, Mussafah, Abu Dhabi, United Arab Emirates'],
    ]))
    const res = await search(fx.tokens.bgUserA1a, '  Mussafah   yard ')
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual([
      { name: 'Mussafah Industrial Area', address: 'Mussafah, Abu Dhabi, Abu Dhabi Emirate', lat: 24.3511, lng: 54.5022 },
      { name: 'ICAD 1', address: 'Mussafah, Abu Dhabi, United Arab Emirates', lat: 24.33, lng: 54.53 },
    ])
    expect(calls).toHaveLength(1)
    const u = new URL(calls[0].url)
    expect(u.pathname).toBe('/search')
    expect(u.searchParams.get('q')).toBe('Mussafah yard')
    expect(u.searchParams.get('countrycodes')).toBe('ae')
    expect(u.searchParams.get('accept-language')).toBe('en')
    expect(calls[0].headers['User-Agent']).toMatch(/FleetmaX/)
    // nothing about the geocoder in the answer
    expect(Object.keys(res.body.data[0]).sort()).toEqual(['address', 'lat', 'lng', 'name'])
  })

  it('nothing in the UAE: the whole map, once', async () => {
    answer = u => json(u.includes('countrycodes=ae') ? [] : nominatim([['Banjul', 13.4549, -16.579, 'Banjul, The Gambia']]))
    const res = await search(fx.tokens.bgUserA1a, 'Banjul')
    expect(res.body.data).toEqual([{ name: 'Banjul', address: 'The Gambia', lat: 13.4549, lng: -16.579 }])
    expect(calls).toHaveLength(2)
    expect(calls[1].url).not.toContain('countrycodes')
  })

  it('the same search again costs nothing (any case or spacing)', async () => {
    answer = () => json(nominatim([['Ruwais', 24.11, 52.73, 'Ruwais, Al Dhafra, Abu Dhabi, United Arab Emirates']]))
    await search(fx.tokens.bgUserA1a, 'Ruwais')
    const again = await search(fx.tokens.subUserA1a, ' ruwais ')
    expect(again.body.data).toHaveLength(1)
    expect(calls).toHaveLength(1)
  })

  it('a geocoder that fails is a 503 with a plain message, and is not cached', async () => {
    answer = () => json({ error: 'down' }, 503)
    const res = await search(fx.tokens.bgUserA1a, 'Ruwais')
    expect(res.status).toBe(503)
    expect(res.body.error.message).toMatch(/did not answer/)
    answer = () => json(nominatim([['Ruwais', 24.11, 52.73, 'Ruwais, United Arab Emirates']]))
    expect((await search(fx.tokens.bgUserA1a, 'Ruwais')).body.data).toHaveLength(1)
  })

  it('drops rows without usable coordinates or a name', async () => {
    answer = () => json([{ name: '', display_name: '', lat: '24', lon: '54' }, { name: 'Bad', lat: 'x', lon: '54', display_name: 'Bad' }, ...nominatim([['Ok', 24.1, 54.1, 'Ok, Abu Dhabi']])])
    expect((await search(fx.tokens.bgUserA1a, 'something')).body.data.map(p => p.name)).toEqual(['Ok'])
  })
})

describe('searchPlaces with a self-hosted Photon', () => {
  const config = { kind: 'photon', urls: ['http://photon-uae:2322', 'http://photon-gm:2322'], fallbackUrl: 'https://nominatim.example' }
  const photon = feats => json({ type: 'FeatureCollection', features: feats.map(([name, lat, lon, extra = {}]) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { name, ...extra } })) })

  it('asks each instance inside the UAE box, then formats like the reverse lookups', async () => {
    answer = u => (u.startsWith('http://photon-uae') ? photon([['Al Ain Mall', 24.2208, 55.7806, { city: 'Al Ain', state: 'Abu Dhabi', country: 'United Arab Emirates' }]]) : photon([]))
    const out = await searchPlaces('Al Ain Mall', { config })
    expect(out).toEqual([{ name: 'Al Ain Mall', address: 'Al Ain, Abu Dhabi, United Arab Emirates', lat: 24.2208, lng: 55.7806 }])
    expect(calls.map(c => new URL(c.url).host)).toEqual(['photon-uae:2322', 'photon-gm:2322'])
    expect(new URL(calls[0].url).searchParams.get('bbox')).toBe('51.4,22.5,56.5,26.3')
  })

  it('nothing from any Photon: the fallback Nominatim, UAE then global', async () => {
    answer = u => (u.includes('nominatim.example') && !u.includes('countrycodes') ? json(nominatim([['Serekunda', 13.43, -16.68, 'Serekunda, The Gambia']])) : u.includes('/api?') ? photon([]) : json([]))
    const out = await searchPlaces('Serekunda', { config })
    expect(out.map(p => p.name)).toEqual(['Serekunda'])
    expect(calls.filter(c => c.url.includes('nominatim.example'))).toHaveLength(2)
  })
})
