import { describe, expect, it } from 'vitest'
import {
  MAX_IMAGE_BYTES, PROFILE_FIELD_KEYS, PROFILE_IMAGES, emptyProfileForm, imageFileProblem,
  isPlaceholderValue, profileFormFromApi, profileFormToApi, sniffImageDataUrl, validateProfileForm,
} from './ggbProfile'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const JPEG = `data:image/jpeg;base64,${btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01))}`
const SVG = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg"></svg>')}`

describe('GGB company profile form', () => {
  it('has every field the ERP prints, plus the signatory, and three images', () => {
    expect(PROFILE_FIELD_KEYS).toEqual([
      'legalName', 'legalForm', 'addressLine1', 'addressLine2', 'city', 'country', 'poBox',
      'trn', 'bankName', 'bankAccountNumber', 'bankSwift', 'bankIban', 'bankCurrency',
      'tel', 'email', 'website', 'signatoryName', 'signatoryTitle',
    ])
    expect(PROFILE_IMAGES.map(i => i.key)).toEqual(['logo', 'stamp', 'signature'])
  })

  it('round-trips the API shape and sends an image only when it changed', () => {
    const api = { legalName: 'Gulf Telematics', trn: '100', logo: { dataUrl: PNG }, stamp: null, signature: null }
    const form = profileFormFromApi(api)
    expect(form.legalName).toBe('Gulf Telematics')
    expect(form.city).toBe('')
    expect(form.logo).toEqual({ dataUrl: PNG, changed: false })
    let body = profileFormToApi(form)
    expect(body).not.toHaveProperty('logo')
    expect(body).not.toHaveProperty('stamp')
    expect(body.city).toBeNull()

    body = profileFormToApi({ ...form, logo: { dataUrl: null, changed: true }, signature: { dataUrl: JPEG, changed: true } })
    expect(body.logo).toBeNull()
    expect(body.signature).toBe(JPEG)
  })

  it('sends placeholders as blank and trims', () => {
    const body = profileFormToApi({ ...emptyProfileForm(), legalName: '  Gulf   Telematics ', trn: '<to be provided>', tel: 'TBD', website: 'N/A' })
    expect(body.legalName).toBe('Gulf Telematics')
    expect(body.trn).toBeNull()
    expect(body.tel).toBeNull()
    expect(body.website).toBeNull()
    expect(isPlaceholderValue('Dubai')).toBe(false)
    expect(isPlaceholderValue('---')).toBe(true)
  })

  it('validates the legal name, lengths, email and currency', () => {
    expect(validateProfileForm({ ...emptyProfileForm(), legalName: 'to be provided' })).toHaveProperty('legalName')
    expect(validateProfileForm({ ...emptyProfileForm(), legalName: 'A' })).toEqual({})
    const bad = validateProfileForm({ ...emptyProfileForm(), legalName: 'A', email: 'x@', bankCurrency: 'DIRHAM', signatoryName: 'x'.repeat(121) })
    expect(Object.keys(bad).sort()).toEqual(['bankCurrency', 'email', 'signatoryName'])
  })

  it('accepts PNG and JPEG by their bytes, refuses SVG and mismatches', () => {
    expect(sniffImageDataUrl(PNG)).toBe('image/png')
    expect(sniffImageDataUrl(JPEG)).toBe('image/jpeg')
    expect(sniffImageDataUrl(SVG)).toBeNull()
    expect(sniffImageDataUrl(PNG.replace('image/png', 'image/jpeg'))).toBeNull()
    expect(sniffImageDataUrl('not a data url')).toBeNull()
    expect(imageFileProblem({ type: 'image/svg+xml', size: 10 }, 'stamp')).toMatch(/SVG is not accepted/)
    expect(imageFileProblem({ type: 'image/png', size: MAX_IMAGE_BYTES + 1 }, 'signature')).toMatch(/too large/)
    expect(imageFileProblem({ type: 'image/jpeg', size: 1000 }, 'logo')).toBeNull()
  })
})
