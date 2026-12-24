/**
 * The company profile of a GGB (prisma GgbProfile, 2026-12-24): what that GGB's
 * accounts print on every ERP document instead of the ERP's own default
 * company. Read and written by a Super Admin only (routes/ggbProfile.js); the
 * ERP receives it in the /api/erp/verify and /api/erp/redeem answers
 * (erpProfileFor below).
 *
 * WHO GETS WHICH PROFILE IN THE ERP
 *
 *   GGB_ADMIN       its own GGB's profile. A GGB with no saved profile yet still
 *                   sends one, with the GGB's name as the legal name and every
 *                   other field blank, so its documents never carry the ERP
 *                   default company's TRN or bank details.
 *   SUPER_ADMIN     none (null): the ERP prints its own default company.
 *   any other role  none; these accounts cannot open the ERP (lib/erpAccess.js).
 *
 * BLANK, NEVER A PLACEHOLDER. The ERP's rule is "leave a field blank rather than
 * print something incorrect". A value such as "to be provided", "TBD" or "N/A"
 * is stored as blank (isPlaceholderText), so it can never reach a document.
 *
 * THE LOGO, THE STAMP AND THE SIGNATURE (owner, 2026-12-24: each GGB prints
 * its own stamp and its authorised signatory's signature) follow one rule: PNG or JPEG only (never SVG: it is script, and the ERP's PDF
 * library cannot draw it), recognised by its own first bytes AND by the type the
 * upload declared, at most MAX_LOGO_BYTES and MAX_LOGO_SIDE pixels a side. A GGB
 * without a stamp or signature prints none in the ERP; it never borrows the
 * default company's artwork.
 */

import { createHash } from 'node:crypto'
import { z } from 'zod'
import prisma from '../prisma.js'
import { normalizeEmail } from './text.js'
import { ROLES } from './scope.js'

export const MAX_LOGO_BYTES = 512 * 1024
export const MAX_LOGO_SIDE = 4096
export const LOGO_MIMES = Object.freeze(['image/png', 'image/jpeg'])
/** Base64 of MAX_LOGO_BYTES plus a data: prefix, with room to spare. */
export const MAX_LOGO_DATA_URL = Math.ceil((MAX_LOGO_BYTES * 4) / 3) + 64

// ── Placeholders ────────────────────────────────────────────────────────────

const PLACEHOLDERS = new Set([
  'to be provided', 'to be confirmed', 'to be advised', 'to be added', 'to follow',
  'tbp', 'tbd', 'tba', 'tbc', 'n/a', 'na', 'none', 'nil', 'null', 'undefined',
  'pending', 'unknown', 'not available', 'not applicable', 'xxx', 'xx', 'x',
])

/** True for a value that only stands in for a missing one. */
export function isPlaceholderText(value) {
  const s = String(value ?? '')
    .trim()
    .replace(/^[<[({"']+|[>\])}"']+$/g, '')
    .trim()
    .toLowerCase()
  if (s === '') return true
  if (/^[-_.*?\s]+$/.test(s)) return true
  return PLACEHOLDERS.has(s)
}

// ── Fields ──────────────────────────────────────────────────────────────────

/**
 * One optional text field: trimmed, inner runs of spaces collapsed, blank and
 * placeholders → null, then length and shape checks on what is left.
 */
function profileText(label, max, { pattern, patternMessage, normalize } = {}) {
  return z
    .union([z.string(), z.null()])
    .default(null)
    .transform(v => {
      const s = String(v ?? '').replace(/\s+/g, ' ').trim()
      if (isPlaceholderText(s)) return null
      return normalize ? normalize(s) : s
    })
    .refine(v => v === null || v.length <= max, `${label} must be ${max} characters or fewer`)
    .refine(v => v === null || !pattern || pattern.test(v), patternMessage ?? `${label} is not valid`)
}

/** A web address without a scheme is accepted ("www.example.ae") and kept as typed. */
export function isWebsite(value) {
  if (/\s/.test(value)) return false
  try {
    const u = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
    if (u.username || u.password) return false
    return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(u.hostname)
  } catch {
    return false
  }
}

const upper = s => s.toUpperCase()
const compactUpper = s => s.replace(/\s+/g, '').toUpperCase()

/** Field name → its schema. Order is the form's order. */
const FIELD_SCHEMAS = {
  // The one required field: a document has to say who issued it.
  legalName: profileText('Legal Name', 200).refine(v => v !== null, 'Legal Name is required'),
  legalForm: profileText('Legal Form', 100),
  addressLine1: profileText('Address Line 1', 200),
  addressLine2: profileText('Address Line 2', 200),
  city: profileText('City', 100),
  country: profileText('Country', 100),
  trn: profileText('TRN', 40, { pattern: /^[A-Za-z0-9 -]+$/, patternMessage: 'TRN may contain letters, digits, spaces and dashes only' }),
  bankName: profileText('Bank Name', 120),
  bankAccountNumber: profileText('Account Number', 40, { pattern: /^[A-Za-z0-9 -]+$/, patternMessage: 'Account Number may contain letters, digits, spaces and dashes only' }),
  bankSwift: profileText('SWIFT', 11, { normalize: compactUpper, pattern: /^[A-Z0-9]{8}([A-Z0-9]{3})?$/, patternMessage: 'SWIFT must be 8 or 11 letters and digits' }),
  bankIban: profileText('IBAN', 42, { normalize: upper, pattern: /^[A-Z]{2}[0-9]{2}[A-Z0-9 ]{11,38}$/, patternMessage: 'IBAN must start with a country code and check digits, e.g. AE07 0331 2345 6789 0123 456' }),
  bankCurrency: profileText('Currency', 3, { normalize: upper, pattern: /^[A-Z]{3}$/, patternMessage: 'Currency must be a 3-letter code such as AED' }),
  tel: profileText('Telephone', 40, { pattern: /^[0-9+()./\s-]+$/, patternMessage: 'Telephone may contain digits, spaces and + ( ) - . / only' }),
  poBox: profileText('P.O. Box', 40),
  email: profileText('Email', 200, { normalize: normalizeEmail })
    .refine(v => v === null || z.string().email().safeParse(v).success, 'Email must be a valid email address'),
  website: profileText('Website', 200).refine(v => v === null || isWebsite(v), 'Website must be a web address such as www.example.ae'),
  // Printed under the signature image, when set.
  signatoryName: profileText('Authorised signatory name', 120),
  signatoryTitle: profileText('Signatory title', 120),
}

export const PROFILE_FIELDS = Object.freeze(Object.keys(FIELD_SCHEMAS))

/**
 * PUT body. Every text field replaces the stored one (omitted = blank). `logo`
 * and `stamp`, each: omitted = keep the stored image, null = remove it, a data:
 * URL = replace it. Unknown keys are refused, so a typo cannot look saved.
 */
const imageField = label =>
  z.union([z.string().max(MAX_LOGO_DATA_URL, `The ${label} is too large (max 512 KB)`), z.null()]).optional()

export const profileBodySchema = z
  .object({
    ...FIELD_SCHEMAS,
    logo: imageField('logo'),
    stamp: imageField('stamp'),
    signature: imageField('signature'),
  })
  .strict()

/**
 * The two images of a profile: the form/API key, the column prefix, the label
 * used in messages. Same rules for both.
 */
export const PROFILE_IMAGES = Object.freeze([
  { key: 'logo', prefix: 'logo', label: 'logo' },
  { key: 'stamp', prefix: 'stamp', label: 'stamp' },
  { key: 'signature', prefix: 'signature', label: 'signature' },
])

/** The five columns of one image, all null (a removal). */
export function clearedImageColumns(prefix) {
  return { [`${prefix}Mime`]: null, [`${prefix}Data`]: null, [`${prefix}Width`]: null, [`${prefix}Height`]: null, [`${prefix}Sha256`]: null }
}

/** A parsed image → its five columns. */
export function imageColumns(prefix, img) {
  return {
    [`${prefix}Mime`]: img.mime,
    [`${prefix}Data`]: img.data,
    [`${prefix}Width`]: img.width,
    [`${prefix}Height`]: img.height,
    [`${prefix}Sha256`]: img.sha256,
  }
}

// ── Logo ────────────────────────────────────────────────────────────────────

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** { width, height } of a PNG, from its IHDR chunk, or null. */
export function pngSize(buf) {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

/** SOF markers carry the frame size; C4 (DHT), C8 (JPG) and CC (DAC) do not. */
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf])

/** { width, height } of a JPEG, from its first SOF segment, or null. */
export function jpegSize(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null
  let i = 2
  // Bounded: at most one step per byte.
  while (i + 3 < buf.length) {
    if (buf[i] !== 0xff) return null
    let marker = buf[i + 1]
    // Fill bytes before a marker.
    while (marker === 0xff && i + 2 < buf.length) {
      i += 1
      marker = buf[i + 1]
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2
      continue
    }
    if (marker === 0xd9 || marker === 0xda) return null // end, or scan data before any frame
    if (i + 3 >= buf.length) return null
    const len = buf.readUInt16BE(i + 2)
    if (len < 2) return null
    if (SOF.has(marker)) {
      if (i + 8 >= buf.length) return null
      return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) }
    }
    i += 2 + len
  }
  return null
}

/** A failed logo check; `message` is safe to show. */
export class LogoError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.name = 'LogoError'
    this.status = status
  }
}

/**
 * A data: URL from the form → { mime, data, width, height, sha256 }.
 * Throws LogoError for anything that is not a sane PNG or JPEG. Used for the
 * logo and the stamp alike; `label` only names the image in the message.
 */
export function parseImageDataUrl(dataUrl, label = 'logo') {
  const The = label.charAt(0).toUpperCase() + label.slice(1)
  const m = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/\s]+={0,2})$/i.exec(String(dataUrl ?? '').trim())
  if (!m) throw new LogoError(`The ${label} must be a PNG or JPEG image`)
  const declared = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase()
  if (!LOGO_MIMES.includes(declared)) throw new LogoError(`The ${label} must be a PNG or JPEG image (SVG and other types are not accepted)`)
  const data = Buffer.from(m[2].replace(/\s+/g, ''), 'base64')
  if (data.length === 0) throw new LogoError(`The ${label} must be a PNG or JPEG image`)
  if (data.length > MAX_LOGO_BYTES) throw new LogoError(`The ${label} is too large (max 512 KB)`, 413)
  const size = declared === 'image/png' ? pngSize(data) : jpegSize(data)
  // The declared type must be what the bytes are: a PNG named .jpg, or anything
  // that merely starts like an image, is refused rather than guessed at.
  if (!size) throw new LogoError(`${The}: the file is not a valid PNG or JPEG image`)
  if (size.width < 1 || size.height < 1 || size.width > MAX_LOGO_SIDE || size.height > MAX_LOGO_SIDE) {
    throw new LogoError(`The ${label} must be at most ${MAX_LOGO_SIDE} x ${MAX_LOGO_SIDE} pixels`)
  }
  return {
    mime: declared,
    data,
    width: size.width,
    height: size.height,
    sha256: createHash('sha256').update(data).digest('hex'),
  }
}

/** The logo's parser, kept under its first name. */
export const parseLogoDataUrl = dataUrl => parseImageDataUrl(dataUrl, 'logo')

// ── Reading ─────────────────────────────────────────────────────────────────

const TEXT_SELECT = Object.fromEntries(PROFILE_FIELDS.map(k => [k, true]))

/** A stored image is usable only with bytes, an allowed type and its hash. */
const hasImage = (row, prefix) =>
  !!(row?.[`${prefix}Data`] && LOGO_MIMES.includes(row[`${prefix}Mime`]) && row[`${prefix}Sha256`])

/** The profile for the Super Admin form. A GGB without one answers configured: false. */
export function profileToApi(ggb, row) {
  const out = {
    ggbId: ggb.id,
    ggbName: ggb.name,
    configured: !!row,
    updatedAt: row?.updatedAt ?? null,
    updatedBy: row?.updatedBy ?? null,
  }
  for (const k of PROFILE_FIELDS) out[k] = row?.[k] ?? null
  for (const { key, prefix } of PROFILE_IMAGES) {
    out[key] = hasImage(row, prefix)
      ? {
          mime: row[`${prefix}Mime`],
          width: row[`${prefix}Width`],
          height: row[`${prefix}Height`],
          sha256: row[`${prefix}Sha256`],
          dataUrl: `data:${row[`${prefix}Mime`]};base64,${Buffer.from(row[`${prefix}Data`]).toString('base64')}`,
        }
      : null
  }
  return out
}

/** The GGB whose profile this account prints in the ERP, or null (see the top of this file). */
export function erpProfileGgbId(user) {
  if (!user || user.role !== ROLES.GGB_ADMIN) return null
  return user.ggbId || null
}

/**
 * The `profile` of a /verify or /redeem answer: what the ERP stores and prints.
 * Only the fields the ERP prints; the logo and the stamp as base64 with their
 * hashes, so the ERP can skip rewriting an unchanged one. A missing stamp is
 * null, and the ERP then prints NO stamp for this GGB (never the default
 * company's). Null for an account that prints the ERP's default company.
 */
export async function erpProfileFor(user, db = prisma) {
  const ggbId = erpProfileGgbId(user)
  if (!ggbId) return null
  const imageSelect = Object.fromEntries(
    PROFILE_IMAGES.flatMap(({ prefix }) => [[`${prefix}Mime`, true], [`${prefix}Data`, true], [`${prefix}Sha256`, true]])
  )
  const ggb = await db.ggb.findUnique({
    where: { id: ggbId },
    select: {
      id: true,
      name: true,
      profile: { select: { ...TEXT_SELECT, ...imageSelect, updatedAt: true } },
    },
  })
  if (!ggb) return null
  const p = ggb.profile
  const out = { key: ggb.id, configured: !!p }
  for (const k of PROFILE_FIELDS) out[k] = p?.[k] ?? null
  // A GGB without a saved profile still prints its own name, never the default company's.
  out.legalName = p?.legalName || ggb.name
  for (const { key, prefix } of PROFILE_IMAGES) {
    out[key] = hasImage(p, prefix)
      ? { mime: p[`${prefix}Mime`], sha256: p[`${prefix}Sha256`], base64: Buffer.from(p[`${prefix}Data`]).toString('base64') }
      : null
  }
  out.updatedAt = p?.updatedAt ? new Date(p.updatedAt).toISOString() : null
  return out
}
