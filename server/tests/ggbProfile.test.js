/**
 * A GGB's company profile for the ERP (routes/ggbProfile.js, lib/ggbProfile.js):
 * Super Admin only, placeholders stored as blank, logo and stamp PNG/JPEG only.
 */

import { beforeEach, describe, expect, it } from 'vitest'
import request from 'supertest'
import { createApp } from '../src/app.js'
import prisma from '../src/prisma.js'
import { auth, resetDb, seedFixture } from './factories.js'
import {
  erpProfileFor,
  isPlaceholderText,
  isWebsite,
  jpegSize,
  MAX_LOGO_BYTES,
  parseImageDataUrl,
  pngSize,
} from '../src/lib/ggbProfile.js'

const app = createApp()
let fx

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const PNG_DATA_URL = `data:image/png;base64,${PNG_B64}`
const JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x02, 0x00, 0x03, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9,
])
const JPEG_DATA_URL = `data:image/jpeg;base64,${JPEG_BYTES.toString('base64')}`
const SVG_DATA_URL = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64')}`

/** A PNG header claiming the given size (only the header is read). */
function pngWithSize(w, h) {
  const buf = Buffer.from(PNG_B64, 'base64')
  buf.writeUInt32BE(w, 16)
  buf.writeUInt32BE(h, 20)
  return `data:image/png;base64,${buf.toString('base64')}`
}

const path = id => `/api/ggbs/${id}/profile`
const put = (who, id, body) => request(app).put(path(id)).set(auth(fx.tokens[who])).send(body)

const FULL = {
  legalName: '  Gulf   Telematics LLC ',
  legalForm: 'L.L.C',
  addressLine1: 'Office 12, Tower B',
  addressLine2: '',
  city: 'Dubai',
  country: 'United Arab Emirates',
  trn: '100 200 300 400 500',
  bankName: 'Emirates NBD',
  bankAccountNumber: '1012345678901',
  bankSwift: 'ebil aead',
  bankIban: 'ae07 0331 2345 6789 0123 456',
  bankCurrency: 'aed',
  tel: '+971 4 123 4567',
  poBox: '12345',
  email: 'Accounts@GulfTelematics.ae',
  website: 'www.gulftelematics.ae',
  signatoryName: ' Omar  Haddad ',
  signatoryTitle: 'Managing Director',
}

beforeEach(async () => {
  await resetDb()
  fx = await seedFixture()
})

describe('GET/PUT/DELETE /api/ggbs/:id/profile', () => {
  it('a Super Admin reads an unset profile, saves one and reads it back', async () => {
    let res = await request(app).get(path(fx.ggbA.id)).set(auth(fx.tokens.superAdmin))
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({ ggbId: fx.ggbA.id, ggbName: 'Gulf Telematics', configured: false, legalName: null, logo: null, stamp: null, signature: null })

    res = await put('superAdmin', fx.ggbA.id, { ...FULL, logo: PNG_DATA_URL, stamp: JPEG_DATA_URL, signature: PNG_DATA_URL })
    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject({
      configured: true,
      legalName: 'Gulf Telematics LLC',
      addressLine2: null,
      bankSwift: 'EBILAEAD',
      bankIban: 'AE07 0331 2345 6789 0123 456',
      bankCurrency: 'AED',
      email: 'accounts@gulftelematics.ae',
      updatedBy: 'super@fleetmax.test',
      logo: { mime: 'image/png', width: 1, height: 1, dataUrl: PNG_DATA_URL },
      stamp: { mime: 'image/jpeg', width: 3, height: 2, dataUrl: JPEG_DATA_URL },
      signature: { mime: 'image/png', width: 1, height: 1, dataUrl: PNG_DATA_URL },
      signatoryName: 'Omar Haddad',
      signatoryTitle: 'Managing Director',
    })

    res = await request(app).get(path(fx.ggbA.id)).set(auth(fx.tokens.superAdmin))
    expect(res.body.data.legalName).toBe('Gulf Telematics LLC')
    expect(res.body.data.stamp.sha256).toMatch(/^[a-f0-9]{64}$/)
  })

  it('omitting an image keeps it, null removes it', async () => {
    await put('superAdmin', fx.ggbA.id, { ...FULL, logo: PNG_DATA_URL, stamp: JPEG_DATA_URL })
    let res = await put('superAdmin', fx.ggbA.id, { ...FULL, city: 'Abu Dhabi' })
    expect(res.body.data.city).toBe('Abu Dhabi')
    expect(res.body.data.logo).not.toBeNull()
    expect(res.body.data.stamp).not.toBeNull()
    res = await put('superAdmin', fx.ggbA.id, { ...FULL, stamp: null })
    expect(res.body.data.stamp).toBeNull()
    expect(res.body.data.logo).not.toBeNull()
    const row = await prisma.ggbProfile.findUnique({ where: { ggbId: fx.ggbA.id } })
    expect(row.stampData).toBeNull()
    expect(row.stampSha256).toBeNull()
  })

  it('stores placeholders as blank, never as text', async () => {
    const res = await put('superAdmin', fx.ggbA.id, {
      legalName: 'Gulf Telematics', trn: '<to be provided>', bankName: 'TBD', tel: 'N/A', website: '-', poBox: '  ',
    })
    expect(res.status).toBe(200)
    for (const k of ['trn', 'bankName', 'tel', 'website', 'poBox']) expect(res.body.data[k], k).toBeNull()
    const row = await prisma.ggbProfile.findUnique({ where: { ggbId: fx.ggbA.id } })
    expect(JSON.stringify(row)).not.toMatch(/to be provided|TBD|N\/A/i)
  })

  it('validates: legal name required, email, website, SWIFT, IBAN, currency, lengths, unknown keys', async () => {
    const bad = [
      [{ legalName: '' }, 'legalName'],
      [{ legalName: 'to be provided' }, 'legalName'],
      [{ legalName: 'x'.repeat(201) }, 'legalName'],
      [{ legalName: 'A', email: 'not-an-email' }, 'email'],
      [{ legalName: 'A', website: 'javascript:alert(1)' }, 'website'],
      [{ legalName: 'A', website: 'http://user:pw@evil.test' }, 'website'],
      [{ legalName: 'A', bankSwift: 'ABC' }, 'bankSwift'],
      [{ legalName: 'A', bankIban: '1234' }, 'bankIban'],
      [{ legalName: 'A', bankCurrency: 'DIRHAM' }, 'bankCurrency'],
      [{ legalName: 'A', tel: 'call me' }, 'tel'],
      [{ legalName: 'A', signatoryName: 'x'.repeat(121) }, 'signatoryName'],
      [{ legalName: 'A', role: 'x' }, '_'],
    ]
    for (const [body, field] of bad) {
      const res = await put('superAdmin', fx.ggbA.id, body)
      expect(res.status, JSON.stringify(body)).toBe(400)
      if (field !== '_') expect(res.body.error.details[field], JSON.stringify(body)).toBeTruthy()
    }
    expect(await prisma.ggbProfile.count()).toBe(0)
  })

  for (const key of ['logo', 'stamp', 'signature']) {
    it(`refuses an SVG, a wrong type, mismatched magic bytes, a huge or oversize ${key}`, async () => {
      const cases = [
        SVG_DATA_URL,
        `data:image/gif;base64,${Buffer.from('GIF89a......').toString('base64')}`,
        // Declared PNG, bytes are a JPEG; declared JPEG, bytes are a PNG.
        `data:image/png;base64,${JPEG_BYTES.toString('base64')}`,
        `data:image/jpeg;base64,${PNG_B64}`,
        `data:image/png;base64,${Buffer.from('<html>not an image</html>').toString('base64')}`,
        PNG_B64, // no data: prefix, so no declared type
        pngWithSize(5000, 10),
        pngWithSize(0, 10),
      ]
      for (const img of cases) {
        const res = await put('superAdmin', fx.ggbA.id, { legalName: 'A', [key]: img })
        expect(res.status, img.slice(0, 40)).toBe(400)
        expect(res.body.error.details[key]).toBeTruthy()
      }
      // Over 512 KB: refused (by the size cap or the body parser), never stored.
      const big = Buffer.alloc(MAX_LOGO_BYTES + 10)
      Buffer.from(PNG_B64, 'base64').copy(big)
      const res = await put('superAdmin', fx.ggbA.id, { legalName: 'A', [key]: `data:image/png;base64,${big.toString('base64')}` })
      expect([400, 413]).toContain(res.status)
      expect(await prisma.ggbProfile.count()).toBe(0)
    })
  }

  it('every other role gets 403 and nothing is written or read; no session gets 401', async () => {
    await put('superAdmin', fx.ggbA.id, FULL)
    for (const who of ['ggbAdminA', 'groupAdminA1', 'bgUserA1a', 'subUserA1a']) {
      const get = await request(app).get(path(fx.ggbA.id)).set(auth(fx.tokens[who]))
      expect(get.status, who).toBe(403)
      expect(JSON.stringify(get.body)).not.toContain('Emirates NBD')
      const p = await put(who, fx.ggbA.id, { legalName: 'Hijacked' })
      expect(p.status, who).toBe(403)
      const d = await request(app).delete(path(fx.ggbA.id)).set(auth(fx.tokens[who]))
      expect(d.status, who).toBe(403)
    }
    expect((await prisma.ggbProfile.findUnique({ where: { ggbId: fx.ggbA.id } })).legalName).toBe('Gulf Telematics LLC')
    expect((await request(app).get(path(fx.ggbA.id))).status).toBe(401)
    expect((await request(app).put(path(fx.ggbA.id)).send({ legalName: 'x' })).status).toBe(401)
  })

  it('an unknown GGB is 404', async () => {
    expect((await put('superAdmin', 'nope', FULL)).status).toBe(404)
    expect((await request(app).get(path('nope')).set(auth(fx.tokens.superAdmin))).status).toBe(404)
  })

  it('DELETE removes the profile; deleting the GGB removes it too', async () => {
    await put('superAdmin', fx.ggbA.id, FULL)
    const d = await request(app).delete(path(fx.ggbA.id)).set(auth(fx.tokens.superAdmin))
    expect(d.status).toBe(200)
    expect(d.body.data.configured).toBe(false)
    await put('superAdmin', fx.ggbB.id, FULL)
    await prisma.ggb.delete({ where: { id: fx.ggbB.id } })
    expect(await prisma.ggbProfile.count()).toBe(0)
  })
})

describe('lib/ggbProfile.js', () => {
  it('reads PNG and JPEG sizes from the headers only', () => {
    expect(pngSize(Buffer.from(PNG_B64, 'base64'))).toEqual({ width: 1, height: 1 })
    expect(jpegSize(JPEG_BYTES)).toEqual({ width: 3, height: 2 })
    expect(pngSize(JPEG_BYTES)).toBeNull()
    expect(jpegSize(Buffer.from(PNG_B64, 'base64'))).toBeNull()
    expect(jpegSize(Buffer.from([0xff, 0xd8, 0xff]))).toBeNull()
    expect(jpegSize(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02]))).toBeNull()
  })

  it('names the image in its messages', () => {
    expect(() => parseImageDataUrl(SVG_DATA_URL, 'stamp')).toThrow(/stamp must be a PNG or JPEG/)
    expect(parseImageDataUrl(JPEG_DATA_URL, 'stamp')).toMatchObject({ mime: 'image/jpeg', width: 3, height: 2 })
    expect(parseImageDataUrl(JPEG_DATA_URL.replace('image/jpeg', 'image/jpg'))).toMatchObject({ mime: 'image/jpeg' })
  })

  it('placeholders and websites', () => {
    for (const s of ['', ' ', '<to be provided>', 'To Be Provided', 'TBD', 'n/a', '---', '[none]']) expect(isPlaceholderText(s), s).toBe(true)
    for (const s of ['Dubai', 'AE07', '12345', 'Nadia']) expect(isPlaceholderText(s), s).toBe(false)
    expect(isWebsite('www.example.ae')).toBe(true)
    expect(isWebsite('https://example.ae/about')).toBe(true)
    expect(isWebsite('ftp://example.ae')).toBe(false)
    expect(isWebsite('localhost')).toBe(false)
  })

  it('erpProfileFor: GGB admin gets its GGB (name fallback), others get null', async () => {
    const u = fx.users
    expect(await erpProfileFor({ role: 'SUPER_ADMIN' })).toBeNull()
    expect(await erpProfileFor({ role: 'BG_USER', bgId: fx.bgA1a.id })).toBeNull()
    expect(await erpProfileFor({ role: 'GROUP_ADMIN', groupId: fx.groupA1.id })).toBeNull()
    expect(await erpProfileFor({ role: 'GGB_ADMIN', ggbId: fx.ggbB.id })).toMatchObject({ legalName: 'Emirates Fleet Systems', configured: false, stamp: null })
    await put('superAdmin', fx.ggbA.id, { ...FULL, stamp: JPEG_DATA_URL })
    const p = await erpProfileFor({ role: 'GGB_ADMIN', ggbId: u.ggbAdminA.ggbId })
    expect(p).toMatchObject({ key: fx.ggbA.id, configured: true, legalName: 'Gulf Telematics LLC', logo: null, stamp: { mime: 'image/jpeg' } })
    expect(p.stamp.base64).toBe(JPEG_BYTES.toString('base64'))
    // No signature uploaded: none is sent, so the ERP prints none.
    expect(p.signature).toBeNull()
    expect(p.signatoryName).toBe('Omar Haddad')
  })
})
