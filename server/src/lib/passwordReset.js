/**
 * "Forgot password" by e-mail: the link, the mail, the checks.
 *
 * NO TABLE. The link carries a signed token (HMAC, its own secret derived from JWT_SECRET, so a login
 * token can never be used as a reset token or the other way round). It holds the user id, an expiry of
 * 30 minutes and a fingerprint of the password hash the account has NOW. The moment the password changes
 * (by this link, by Change password, or by an administrator) the fingerprint no longer matches and the link
 * is dead: a reset link works once, without a table to keep.
 *
 * The same password is the one the ERP checks at its sign-in (FleetmaxX is the source of it), so a reset
 * here is a reset there.
 */

import { createHash, createHmac } from 'node:crypto'
import jwt from 'jsonwebtoken'
import env from '../env.js'
import { renderEmail, section, facts } from './emailTemplate.js'
import { uaeTime } from './mailer.js'

export const RESET_MINUTES = 30
const PURPOSE = 'pwreset'

const secret = () => createHmac('sha256', env.JWT_SECRET).update('password-reset-v1').digest('hex')

/** Changes whenever the password hash changes; never reveals it. */
const fingerprint = passwordHash => createHash('sha256').update(`pw:${passwordHash ?? ''}`).digest('hex').slice(0, 24)

export function signResetToken(user) {
  return jwt.sign({ sub: user.id, pur: PURPOSE, fp: fingerprint(user.passwordHash) }, secret(), { expiresIn: `${RESET_MINUTES}m` })
}

/** The payload, or null for anything that is not a live reset token. */
export function readResetToken(token) {
  try {
    const p = jwt.verify(String(token), secret())
    return p?.pur === PURPOSE && p.sub && p.fp ? p : null
  } catch {
    return null
  }
}

/** Is this (already decoded) token still the one for the account's present password? */
export const tokenMatches = (payload, user) => !!user && payload.sub === user.id && payload.fp === fingerprint(user.passwordHash)

const clean = s => String(s ?? '').trim()

/** https://app.example.com/reset-password?token=…, or null when the server has no public address. */
export function resetLink(token) {
  const base = clean(env.APP_URL || env.FRONTEND_ORIGINS?.[0]).replace(/\/+$/, '')
  return base ? `${base}/reset-password?token=${encodeURIComponent(token)}` : null
}

export function buildResetMail({ user, link, at = new Date() }) {
  const name = user.shortName || user.email
  const subject = 'Reset your FleetmaXx password'
  const text = [
    `Hello ${name},`,
    '',
    `We received a request to reset the password of your FleetmaXx account (${user.email}).`,
    `Open this link within ${RESET_MINUTES} minutes to choose a new password:`,
    link,
    '',
    'If you did not ask for this, ignore this e-mail: your password stays the same.',
    '',
    'FleetmaXx · support@ltfms.com',
  ].join('\n')
  const html = renderEmail({
    tag: 'Account',
    title: 'Reset your password',
    intro: `Hello ${name}, we received a request to reset the password of your FleetmaXx account. The link works for ${RESET_MINUTES} minutes and only once.`,
    preheader: 'Use this link to choose a new password',
    bodyHtml: section('Account', facts([['Login', user.email], ['Requested', `${uaeTime(at)} (UAE)`]])),
    button: { label: 'Choose a new password', url: link },
    note: 'If you did not ask for this, ignore this e-mail: your password stays the same.',
    appUrl: clean(env.APP_URL || env.FRONTEND_ORIGINS?.[0]) || undefined,
  })
  return { subject, text, html }
}

export function buildChangedMail({ user, at = new Date() }) {
  const name = user.shortName || user.email
  const subject = 'Your FleetmaXx password was changed'
  const text = [
    `Hello ${name},`,
    '',
    `The password of your FleetmaXx account (${user.email}) was changed on ${uaeTime(at)} (UAE).`,
    'If this was you, nothing more to do.',
    'If it was not you, write to support@ltfms.com at once.',
  ].join('\n')
  const html = renderEmail({
    tag: 'Account',
    title: 'Your password was changed',
    intro: `Hello ${name}, the password of your FleetmaXx account was changed. If this was you, there is nothing more to do.`,
    preheader: 'Your FleetmaXx password was changed',
    bodyHtml: section('Details', facts([['Login', user.email], ['Changed', `${uaeTime(at)} (UAE)`]])),
    note: 'If it was not you, write to support@ltfms.com at once.',
    appUrl: clean(env.APP_URL || env.FRONTEND_ORIGINS?.[0]) || undefined,
  })
  return { subject, text, html }
}
