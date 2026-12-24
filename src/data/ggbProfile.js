/**
 * The company profile a Group Global Admin prints on its ERP documents: form
 * fields, pure helpers and the two API calls (server/src/routes/ggbProfile.js).
 *
 * Super Admin only, real mode only. The server is the authority on every rule
 * here (lengths, shapes, placeholders, image type and size); these checks only
 * let the form point at a mistake before the round trip.
 */

import { request } from './http.js'

/** Same limits as server/src/lib/ggbProfile.js. */
export const MAX_IMAGE_BYTES = 512 * 1024
export const MAX_IMAGE_SIDE = 4096
export const IMAGE_TYPES = Object.freeze(['image/png', 'image/jpeg'])

/** The three images, in the order the dialog shows them. */
export const PROFILE_IMAGES = Object.freeze([
  { key: 'logo', label: 'Logo', hint: 'Printed at the top of every document.' },
  { key: 'stamp', label: 'Stamp', hint: 'The company stamp, printed beside the signature block. None uploaded: no stamp is printed.' },
  { key: 'signature', label: 'Signature', hint: 'The authorised signatory’s signature, printed above the "For <company>" line. None uploaded: none is printed.' },
])

/** The text fields, grouped as the dialog shows them. */
export const PROFILE_SECTIONS = Object.freeze([
  {
    title: 'Identity',
    fields: [
      { key: 'legalName', label: 'Legal Name', required: true, max: 200, placeholder: 'Company name as registered' },
      { key: 'legalForm', label: 'Legal Form', max: 100, placeholder: 'e.g. L.L.C', hint: 'Printed after the name: "Name - Legal Form".' },
    ],
  },
  {
    title: 'Address',
    fields: [
      { key: 'addressLine1', label: 'Address Line 1', max: 200 },
      { key: 'addressLine2', label: 'Address Line 2', max: 200 },
      { key: 'city', label: 'City', max: 100 },
      { key: 'country', label: 'Country', max: 100 },
      { key: 'poBox', label: 'P.O. Box', max: 40 },
    ],
  },
  {
    title: 'Tax and bank',
    fields: [
      { key: 'trn', label: 'TRN', max: 40, hint: 'Tax Registration Number, printed on the tax invoice.' },
      { key: 'bankName', label: 'Bank Name', max: 120 },
      { key: 'bankAccountNumber', label: 'Account Number', max: 40 },
      { key: 'bankSwift', label: 'SWIFT', max: 11 },
      { key: 'bankIban', label: 'IBAN', max: 42 },
      { key: 'bankCurrency', label: 'Currency', max: 3, placeholder: 'AED' },
    ],
  },
  {
    title: 'Contact',
    fields: [
      { key: 'tel', label: 'Telephone', max: 40, type: 'tel' },
      { key: 'email', label: 'Email', max: 200, type: 'email' },
      { key: 'website', label: 'Website', max: 200, placeholder: 'www.example.ae' },
    ],
  },
  {
    title: 'Authorised signatory',
    fields: [
      { key: 'signatoryName', label: 'Authorised signatory name', max: 120, hint: 'Printed under the signature, when set.' },
      { key: 'signatoryTitle', label: 'Signatory title', max: 120, placeholder: 'e.g. Managing Director' },
    ],
  },
])

export const PROFILE_FIELD_KEYS = Object.freeze(PROFILE_SECTIONS.flatMap(s => s.fields.map(f => f.key)))
const FIELD_BY_KEY = Object.fromEntries(PROFILE_SECTIONS.flatMap(s => s.fields).map(f => [f.key, f]))

const PLACEHOLDERS = new Set([
  'to be provided', 'to be confirmed', 'to be advised', 'to be added', 'to follow',
  'tbp', 'tbd', 'tba', 'tbc', 'n/a', 'na', 'none', 'nil', 'null', 'undefined',
  'pending', 'unknown', 'not available', 'not applicable', 'xxx', 'xx', 'x',
])

/** Same test as the server: a value that only stands in for a missing one. */
export function isPlaceholderValue(value) {
  const s = String(value ?? '')
    .trim()
    .replace(/^[<[({"']+|[>\])}"']+$/g, '')
    .trim()
    .toLowerCase()
  if (s === '') return true
  if (/^[-_.*?\s]+$/.test(s)) return true
  return PLACEHOLDERS.has(s)
}

/** A blank form: every text field '', no image change. */
export function emptyProfileForm() {
  const form = Object.fromEntries(PROFILE_FIELD_KEYS.map(k => [k, '']))
  for (const { key } of PROFILE_IMAGES) form[key] = { dataUrl: null, changed: false }
  return form
}

/** The API's profile → form state. */
export function profileFormFromApi(api) {
  const form = emptyProfileForm()
  if (!api) return form
  for (const k of PROFILE_FIELD_KEYS) form[k] = api[k] ?? ''
  for (const { key } of PROFILE_IMAGES) form[key] = { dataUrl: api[key]?.dataUrl ?? null, changed: false }
  return form
}

/**
 * Form state → the PUT body. Placeholders go as blank, so "to be provided" can
 * never be stored. An image is sent only when it changed: its new data URL, or
 * null to remove it.
 */
export function profileFormToApi(form) {
  const body = {}
  for (const k of PROFILE_FIELD_KEYS) {
    const s = String(form[k] ?? '').replace(/\s+/g, ' ').trim()
    body[k] = isPlaceholderValue(s) ? null : s
  }
  for (const { key } of PROFILE_IMAGES) {
    if (form[key]?.changed) body[key] = form[key].dataUrl ?? null
  }
  return body
}

/** Field errors before the round trip; {} when fine. The server checks everything again. */
export function validateProfileForm(form) {
  const errors = {}
  const value = k => String(form[k] ?? '').trim()
  if (isPlaceholderValue(value('legalName'))) errors.legalName = 'Legal Name is required'
  for (const k of PROFILE_FIELD_KEYS) {
    const f = FIELD_BY_KEY[k]
    if (!errors[k] && value(k).length > f.max) errors[k] = `${f.label} must be ${f.max} characters or fewer`
  }
  const email = value('email')
  if (!errors.email && email && !isPlaceholderValue(email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = 'Enter a valid email address'
  }
  const cur = value('bankCurrency')
  if (!errors.bankCurrency && cur && !isPlaceholderValue(cur) && !/^[A-Za-z]{3}$/.test(cur)) {
    errors.bankCurrency = 'Use a 3-letter code such as AED'
  }
  return errors
}

/** The first bytes of a data: URL → 'image/png' | 'image/jpeg' | null. */
export function sniffImageDataUrl(dataUrl) {
  const m = /^data:([^;,]+);base64,(.+)$/.exec(String(dataUrl ?? ''))
  if (!m) return null
  let head
  try {
    head = atob(m[2].slice(0, 16))
  } catch {
    return null
  }
  const b = i => head.charCodeAt(i)
  if (head.length >= 8 && b(0) === 0x89 && head.slice(1, 4) === 'PNG' && b(4) === 0x0d && b(5) === 0x0a && b(6) === 0x1a && b(7) === 0x0a) {
    return m[1] === 'image/png' ? 'image/png' : null
  }
  if (head.length >= 3 && b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) {
    return m[1] === 'image/jpeg' ? 'image/jpeg' : null
  }
  return null
}

/** A picked file's problem before reading it, or null. SVG and other types are refused. */
export function imageFileProblem(file, label = 'image') {
  if (!file) return `Choose a ${label}`
  if (!IMAGE_TYPES.includes(file.type)) return `The ${label} must be a PNG or JPEG image (SVG is not accepted)`
  if (file.size > MAX_IMAGE_BYTES) return `The ${label} is too large (max 512 KB)`
  return null
}

/** The profile of one GGB (Super Admin only). */
export const getGgbProfile = ggbId => request(`/api/ggbs/${encodeURIComponent(ggbId)}/profile`)

/** Save it; resolves with the stored profile. */
export const saveGgbProfile = (ggbId, body) =>
  request(`/api/ggbs/${encodeURIComponent(ggbId)}/profile`, { method: 'PUT', body })
