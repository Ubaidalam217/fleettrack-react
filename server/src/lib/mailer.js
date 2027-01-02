/**
 * Alert emails over SMTP (any provider — Brevo, Mailgun, Google Workspace).
 *
 * Off until SMTP_HOST is set: an unconfigured server simply records alerts in
 * the app and sends nothing, rather than failing the alert pass. The SMTP
 * password lives only in server/.env on the VPS.
 */

import dns from 'node:dns'
import fs from 'node:fs/promises'
import path from 'node:path'
import nodemailer from 'nodemailer'
import env from '../env.js'
import { createGraphTransport, graphConfigFrom } from './graphMail.js'
import { renderEmail, section, facts } from './emailTemplate.js'

let warned = false

export const isMailConfigured = () => !!((env.MAIL_TRANSPORT === 'graph' || env.MAIL_TRANSPORT === 'file' || env.SMTP_HOST) && env.MAIL_FROM)

let graphTransport = null

/**
 * Always connect over IPv4. nodemailer picks one of the host's IPv4 AND IPv6 addresses at random and the VPS has
 * no IPv6 route ("connect ENETUNREACH 2603:..."), so about half of the sends failed. The host name is resolved
 * to IPv4 here; TLS still checks the certificate against the real host name (servername). If the lookup fails
 * the plain host name is used.
 */
/**
 * MAIL_TRANSPORT=file (development and tests only): nothing is sent, every mail is written to MAIL_OUTBOX_DIR
 * (default server/outbox) as <time>-<subject>.html plus a .json with from, to, subject and text. It lets a person
 * click through "Forgot password" on a laptop and open the mail that would have gone out.
 */
function fileTransport() {
  const dir = path.resolve(env.MAIL_OUTBOX_DIR || 'outbox')
  return {
    async sendMail(mail) {
      await fs.mkdir(dir, { recursive: true })
      const slug = String(mail.subject ?? 'mail').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)
      const base = path.join(dir, `${Date.now()}-${slug}`)
      await fs.writeFile(`${base}.html`, String(mail.html ?? `<pre>${escape(mail.text)}</pre>`))
      await fs.writeFile(`${base}.json`, JSON.stringify({ from: mail.from, to: mail.to, subject: mail.subject, text: mail.text }, null, 2))
      return { accepted: [].concat(mail.to ?? []), rejected: [], messageId: base }
    },
  }
}

function getTransport() {
  if (env.MAIL_TRANSPORT === 'file') return fileTransport()
  const graph = graphConfigFrom(env)
  if (graph) return (graphTransport ??= createGraphTransport(graph))
  const options = {
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  }
  return {
    async sendMail(mail) {
      let opts = options
      try {
        const found = await dns.promises.resolve4(options.host)
        if (found.length > 0) {
          opts = { ...options, host: found[Math.floor(Math.random() * found.length)], tls: { servername: options.host } }
        }
      } catch { /* keep the host name */ }
      return nodemailer.createTransport(opts).sendMail(mail)
    },
  }
}

const clean = v => String(v ?? '').trim()

const escape = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

/** Uae local "30 Oct 2026, 21:46". */
export function uaeTime(date) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dubai', day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date)
}

/**
 * Send one alert to its recipients. Returns true when the SMTP server accepted
 * it; false when mail is not configured or the send failed (logged, not thrown).
 */
export async function sendAlertEmail(recipients, event) {
  if (!isMailConfigured()) {
    if (!warned) console.warn('[fleetmax] alert emails are off: set SMTP_HOST and MAIL_FROM in server/.env')
    warned = true
    return false
  }
  const when = uaeTime(event.occurredAt)
  const isReminder = event.type === 'reminder'
  const base = clean(env.APP_URL || env.FRONTEND_ORIGINS?.[0]).replace(/\/+$/, '')
  const mapUrl = event.lat != null && event.lng != null ? `https://www.google.com/maps?q=${event.lat},${event.lng}` : null
  const button = isReminder && base
    ? { label: 'Open Reminders', url: `${base}/reminders` }
    : mapUrl ? { label: 'Open location on the map', url: mapUrl } : base ? { label: 'Open FleetmaXx', url: `${base}/notifications` } : null
  try {
    await getTransport().sendMail({
      from: env.MAIL_FROM,
      to: recipients.join(', '),
      subject: `[${event.severity}] ${event.title} — ${event.message.split(':')[0]}`,
      text: `${event.title}
${event.message}
${when} (UAE)
Severity: ${event.severity}`,
      html: renderEmail({
        tag: isReminder ? 'Reminder' : event.severity,
        tagLabel: isReminder ? 'Reminder' : `${event.severity} alert`,
        title: event.title,
        intro: event.message,
        preheader: event.message,
        bodyHtml: section('Details', facts([['Severity', event.severity], ['Time', `${when} (UAE)`]])),
        button,
        note: isReminder ? 'Change who receives this in Settings › Reminders.' : 'Change who receives this in Settings › Alerts.',
        appUrl: base || undefined,
      }),
    })
    return true
  } catch (err) {
    console.error(`[fleetmax] alert email to ${recipients.length} recipient(s) failed: ${err.message}`)
    return false
  }
}

/**
 * Send one ready-made message (a support ticket update, lib/tickets.js). Same
 * rules as the alert e-mail: a no-op returning false while SMTP is not set up,
 * and a failed send is logged, never thrown — a mail problem must not fail the
 * request that caused it.
 */
export async function sendNotice(recipients, { subject, text, html }) {
  if (!recipients.length) return false
  if (!isMailConfigured()) {
    if (!warned) console.warn('[fleetmax] emails are off: set SMTP_HOST and MAIL_FROM in server/.env')
    warned = true
    return false
  }
  try {
    await getTransport().sendMail({ from: env.MAIL_FROM, to: recipients.join(', '), subject, text, html })
    return true
  } catch (err) {
    console.error(`[fleetmax] email to ${recipients.length} recipient(s) failed: ${err.message}`)
    return false
  }
}
