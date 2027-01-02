/**
 * Mail through Microsoft Graph (HTTPS, OAuth) instead of SMTP.
 *
 * Why: the company mailbox (Microsoft 365 from GoDaddy) has MFA on, and the tenant
 * does not allow app passwords, so a plain SMTP login is refused. Graph works with
 * MFA: the mailbox owner signs in ONCE (device code, scripts/graph-mail-login.js or
 * the ops script), Microsoft hands back a refresh token, and this module trades it
 * for short-lived access tokens. Permission: delegated Mail.Send only.
 *
 * The refresh token lives in a file (GRAPH_TOKEN_FILE) that the API and the ERP
 * share, because Microsoft returns a fresh refresh token on every use and the
 * newest one keeps the sign-in alive. It is never logged.
 *
 * `createGraphTransport()` returns `{ sendMail(mail) }` taking the nodemailer message
 * shape (from, to, cc, bcc, replyTo, subject, text, html, attachments with
 * filename/content/contentType/cid), so callers do not change.
 */

import fs from 'node:fs/promises'
import path from 'node:path'

const GRAPH = 'https://graph.microsoft.com/v1.0'
const SCOPE = 'https://graph.microsoft.com/Mail.Send offline_access'
/** Above this many raw bytes of attachments the message goes as a draft with upload sessions. */
const INLINE_LIMIT = 2_500_000
/** One attachment above this is uploaded in chunks (Graph: a chunk must be a multiple of 320 KiB). */
const SINGLE_ATTACHMENT_LIMIT = 2_500_000
const CHUNK = 327_680 * 8

const toList = v => {
  if (!v) return []
  const items = Array.isArray(v) ? v : String(v).split(/[,;]/)
  return items.map(i => parseAddress(i)).filter(a => a.address)
}

/** "Name <a@b.c>", "a@b.c" or {name, address} -> {name, address}. */
export function parseAddress(v) {
  if (!v) return { name: '', address: '' }
  if (typeof v === 'object') return { name: v.name ?? '', address: String(v.address ?? '').trim() }
  const s = String(v).trim()
  const m = s.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/)
  return m ? { name: m[1].trim(), address: m[2].trim() } : { name: '', address: s }
}

const recipient = a => ({ emailAddress: a.name ? { address: a.address, name: a.name } : { address: a.address } })

function contentBytes(att) {
  const c = att.content
  if (Buffer.isBuffer(c)) return c
  if (c instanceof Uint8Array) return Buffer.from(c)
  if (typeof c === 'string') return Buffer.from(c, att.encoding === 'base64' ? 'base64' : 'utf8')
  throw new Error(`Attachment "${att.filename ?? '?'}" has no content (path/href attachments are not supported)`)
}

/** The Graph message for a nodemailer-style mail; attachments are handled separately. */
export function buildMessage(mail, { allowedFrom, defaultFrom }) {
  const wanted = parseAddress(mail.from)
  const fallback = parseAddress(defaultFrom)
  const allowed = allowedFrom.map(a => a.toLowerCase())
  const from = wanted.address && allowed.includes(wanted.address.toLowerCase()) ? wanted : fallback
  const message = {
    subject: mail.subject ?? '',
    body: mail.html ? { contentType: 'HTML', content: String(mail.html) } : { contentType: 'Text', content: String(mail.text ?? '') },
    toRecipients: toList(mail.to).map(recipient),
  }
  if (from.address) message.from = recipient(from)
  const cc = toList(mail.cc).map(recipient)
  const bcc = toList(mail.bcc).map(recipient)
  const reply = toList(mail.replyTo).map(recipient)
  if (cc.length) message.ccRecipients = cc
  if (bcc.length) message.bccRecipients = bcc
  // Microsoft may rewrite an alias From to the mailbox's own address (tenant setting "send from alias" is
  // off), so replies are pointed at the address the mail was meant to come from.
  if (reply.length) message.replyTo = reply
  else if (from.address) message.replyTo = [recipient({ address: from.address })]
  return message
}

export function buildAttachments(mail) {
  return (mail.attachments ?? []).map(att => {
    const bytes = contentBytes(att)
    const out = {
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: att.filename ?? (att.cid ? `${att.cid}` : 'attachment'),
      contentType: att.contentType ?? 'application/octet-stream',
      contentBytes: bytes.toString('base64'),
      size: bytes.length,
    }
    if (att.cid) { out.isInline = true; out.contentId = att.cid }
    return out
  })
}

class TokenStore {
  constructor({ tenantId, clientId, tokenFile, fetchImpl }) {
    this.tenantId = tenantId
    this.clientId = clientId
    this.tokenFile = tokenFile
    this.fetch = fetchImpl
    this.access = null
    this.expiresAt = 0
    this.inflight = null
  }

  async accessToken() {
    if (this.access && Date.now() < this.expiresAt - 120_000) return this.access
    // One refresh at a time inside this process.
    this.inflight ??= this.refresh().finally(() => { this.inflight = null })
    return this.inflight
  }

  async refresh() {
    let stored
    try {
      stored = JSON.parse(await fs.readFile(this.tokenFile, 'utf8'))
    } catch {
      throw new Error(`Graph mail is not signed in (no readable token file at ${this.tokenFile})`)
    }
    const res = await this.fetch(`https://login.microsoftonline.com/${this.tenantId}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.clientId, grant_type: 'refresh_token', refresh_token: stored.refresh_token, scope: SCOPE }).toString(),
      signal: AbortSignal.timeout(20_000),
    })
    const json = await res.json().catch(() => ({}))
    if (!json.access_token) {
      const why = `${json.error ?? res.status}${json.error_description ? `: ${String(json.error_description).split('\r\n')[0]}` : ''}`
      throw new Error(`Graph mail sign-in failed (${why}). If this says invalid_grant, sign in again with the device-code script.`)
    }
    this.access = json.access_token
    this.expiresAt = Date.now() + (Number(json.expires_in) || 3600) * 1000
    if (json.refresh_token && json.refresh_token !== stored.refresh_token) await this.save(json.refresh_token, json.scope)
    return this.access
  }

  /** Write the newest refresh token in place of the old one (temp file + rename, group-writable). */
  async save(refreshToken, scope) {
    const tmp = `${this.tokenFile}.${process.pid}.tmp`
    try {
      await fs.writeFile(tmp, JSON.stringify({ refresh_token: refreshToken, scope }), { mode: 0o660 })
      await fs.chmod(tmp, 0o660)
      await fs.rename(tmp, this.tokenFile)
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {})
      // Not fatal: the old refresh token still works for a long while.
      console.warn(`[mail] could not store the renewed Graph token (${err.code ?? err.message}); keeping the previous one`)
    }
  }
}

export function createGraphTransport({ tenantId, clientId, tokenFile, allowedFrom, defaultFrom, fetchImpl = fetch }) {
  if (!tenantId || !clientId) throw new Error('Graph mail needs GRAPH_TENANT_ID and GRAPH_CLIENT_ID')
  const tokens = new TokenStore({ tenantId, clientId, tokenFile, fetchImpl })
  const opts = { allowedFrom, defaultFrom }

  async function call(token, method, url, body, extraHeaders = {}) {
    const res = await fetchImpl(url, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extraHeaders },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
    if (res.ok) return res.status === 204 || res.status === 202 ? null : res.json().catch(() => null)
    const text = await res.text().catch(() => '')
    const code = (text.match(/"code"\s*:\s*"([^"]+)"/) ?? [])[1] ?? ''
    throw new Error(`Graph ${method} ${new URL(url).pathname.replace(/\/messages\/[^/]+/, '/messages/<id>')} failed: ${res.status} ${code}`.trim())
  }

  async function sendWithDraft(token, message, attachments) {
    const draft = await call(token, 'POST', `${GRAPH}/me/messages`, message)
    const id = draft.id
    for (const att of attachments) {
      if (att.size <= SINGLE_ATTACHMENT_LIMIT) {
        const { size, ...small } = att
        await call(token, 'POST', `${GRAPH}/me/messages/${id}/attachments`, small)
        continue
      }
      const session = await call(token, 'POST', `${GRAPH}/me/messages/${id}/attachments/createUploadSession`, {
        AttachmentItem: { attachmentType: 'file', name: att.name, size: att.size, contentType: att.contentType, ...(att.isInline ? { isInline: true, contentId: att.contentId } : {}) },
      })
      const bytes = Buffer.from(att.contentBytes, 'base64')
      for (let start = 0; start < bytes.length; start += CHUNK) {
        const end = Math.min(start + CHUNK, bytes.length)
        const res = await fetchImpl(session.uploadUrl, {
          method: 'PUT',
          headers: { 'content-length': String(end - start), 'content-range': `bytes ${start}-${end - 1}/${bytes.length}` },
          body: bytes.subarray(start, end),
          signal: AbortSignal.timeout(60_000),
        })
        if (!res.ok) throw new Error(`Graph attachment upload failed: ${res.status}`)
      }
    }
    await call(token, 'POST', `${GRAPH}/me/messages/${id}/send`)
  }

  return {
    async sendMail(mail) {
      const message = buildMessage(mail, opts)
      if (!message.toRecipients.length && !message.ccRecipients?.length && !message.bccRecipients?.length) {
        throw new Error('Mail has no recipients')
      }
      const attachments = buildAttachments(mail)
      const total = attachments.reduce((n, a) => n + a.size, 0)
      const token = await tokens.accessToken()
      if (total <= INLINE_LIMIT) {
        if (attachments.length) message.attachments = attachments.map(({ size, ...a }) => a)
        await call(token, 'POST', `${GRAPH}/me/sendMail`, { message, saveToSentItems: true })
      } else {
        await sendWithDraft(token, message, attachments)
      }
      const accepted = [...message.toRecipients, ...(message.ccRecipients ?? []), ...(message.bccRecipients ?? [])].map(r => r.emailAddress.address)
      return { accepted, rejected: [], messageId: undefined, response: '202 Accepted (Microsoft Graph)' }
    },
  }
}

/** Settings from the environment; null while Graph mail is not switched on. */
export function graphConfigFrom(env) {
  if (env.MAIL_TRANSPORT !== 'graph') return null
  return {
    tenantId: env.GRAPH_TENANT_ID,
    clientId: env.GRAPH_CLIENT_ID,
    tokenFile: env.GRAPH_TOKEN_FILE || path.join('/etc/ltfms-mail', 'graph-token.json'),
    allowedFrom: String(env.GRAPH_ALLOWED_FROM ?? '').split(',').map(s => s.trim()).filter(Boolean),
    defaultFrom: env.MAIL_FROM,
  }
}
