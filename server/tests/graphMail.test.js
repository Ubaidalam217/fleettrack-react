/**
 * Mail through Microsoft Graph (lib/graphMail.js): the message shape, the From rule, attachments
 * (inline logo, small PDF, big PDF through a draft + upload session) and the refresh-token handling.
 * No network and no database: fetch is a fake.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buildAttachments, buildMessage, createGraphTransport, graphConfigFrom, parseAddress } from '../src/lib/graphMail.js'

const ALLOWED = ['support@ltfms.com', 'info@ltfms.com']
const DEFAULT_FROM = '"FleetmaXx Support <support@ltfms.com>"'.replace(/^"|"$/g, '')

let dir
let tokenFile
let calls

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'graphmail-'))
  tokenFile = path.join(dir, 'graph-token.json')
  await fs.writeFile(tokenFile, JSON.stringify({ refresh_token: 'RT-OLD', scope: 'Mail.Send' }))
  calls = []
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

/** A fake fetch: token endpoint, Graph and upload URLs. `over` can change single answers. */
function fakeFetch(over = {}) {
  return async (url, init = {}) => {
    const u = String(url)
    calls.push({ url: u, method: init.method, headers: init.headers, body: init.body })
    const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) })
    if (over[u] || over[u.split('?')[0]]) return (over[u] ?? over[u.split('?')[0]])(init)
    if (u.includes('/oauth2/v2.0/token')) return json(200, { access_token: 'AT-1', refresh_token: 'RT-NEW', expires_in: 3600, scope: 'Mail.Send' })
    if (u.endsWith('/me/sendMail')) return json(202, null)
    if (u.endsWith('/me/messages')) return json(201, { id: 'DRAFT1' })
    if (u.endsWith('/createUploadSession')) return json(200, { uploadUrl: 'https://upload.example/session1' })
    if (u.startsWith('https://upload.example/')) return json(200, {})
    if (u.endsWith('/attachments')) return json(201, { id: 'ATT' })
    if (u.endsWith('/send')) return json(202, null)
    return json(404, { error: { code: 'NotFound' } })
  }
}

const transport = (fetchImpl = fakeFetch()) =>
  createGraphTransport({ tenantId: 'T', clientId: 'C', tokenFile, allowedFrom: ALLOWED, defaultFrom: DEFAULT_FROM, fetchImpl })

describe('addresses and the message', () => {
  it('parses "Name <a@b>", bare and object addresses', () => {
    expect(parseAddress('"Location Tracker Support" <support@ltfms.com>')).toEqual({ name: 'Location Tracker Support', address: 'support@ltfms.com' })
    expect(parseAddress('a@b.com')).toEqual({ name: '', address: 'a@b.com' })
    expect(parseAddress({ name: 'X', address: 'x@y.z' })).toEqual({ name: 'X', address: 'x@y.z' })
  })

  it('keeps an allowed From (the alias) and replaces any other From by the default', () => {
    const ok = buildMessage({ from: 'Location Tracker Support <support@ltfms.com>', to: 'a@x.com', subject: 's', text: 't' }, { allowedFrom: ALLOWED, defaultFrom: DEFAULT_FROM })
    expect(ok.from.emailAddress).toEqual({ address: 'support@ltfms.com', name: 'Location Tracker Support' })
    const other = buildMessage({ from: 'accounts@airevofleet.ae', to: 'a@x.com', subject: 's', text: 't' }, { allowedFrom: ALLOWED, defaultFrom: DEFAULT_FROM })
    expect(other.from.emailAddress).toEqual({ address: 'support@ltfms.com', name: 'FleetmaXx Support' })
  })

  it('points replies at the wanted From when no Reply-To is given', () => {
    const m = buildMessage({ from: 'Location Tracker Support <support@ltfms.com>', to: 'a@x.com', text: 't' }, { allowedFrom: ALLOWED, defaultFrom: DEFAULT_FROM })
    expect(m.replyTo.map(r => r.emailAddress.address)).toEqual(['support@ltfms.com'])
  })

  it('maps to/cc/bcc/replyTo lists and html vs text', () => {
    const m = buildMessage({ to: 'a@x.com, b@x.com', cc: ['c@x.com'], bcc: 'd@x.com', replyTo: 'r@x.com', subject: 'S', html: '<b>hi</b>', text: 'hi' }, { allowedFrom: ALLOWED, defaultFrom: DEFAULT_FROM })
    expect(m.toRecipients.map(r => r.emailAddress.address)).toEqual(['a@x.com', 'b@x.com'])
    expect(m.ccRecipients).toHaveLength(1)
    expect(m.bccRecipients).toHaveLength(1)
    expect(m.replyTo[0].emailAddress.address).toBe('r@x.com')
    expect(m.body).toEqual({ contentType: 'HTML', content: '<b>hi</b>' })
    expect(buildMessage({ to: 'a@x.com', text: 'plain' }, { allowedFrom: ALLOWED, defaultFrom: DEFAULT_FROM }).body.contentType).toBe('Text')
  })

  it('turns attachments into Graph file attachments, a cid image becoming inline', () => {
    const [pdf, logo] = buildAttachments({ attachments: [
      { filename: 'Invoice-1.pdf', content: Buffer.from('PDFDATA'), contentType: 'application/pdf' },
      { filename: 'logo.png', content: Buffer.from('PNG'), cid: 'logo@x', contentType: 'image/png' },
    ] })
    expect(pdf).toMatchObject({ '@odata.type': '#microsoft.graph.fileAttachment', name: 'Invoice-1.pdf', contentType: 'application/pdf', contentBytes: Buffer.from('PDFDATA').toString('base64') })
    expect(pdf.isInline).toBeUndefined()
    expect(logo).toMatchObject({ isInline: true, contentId: 'logo@x' })
  })

  it('refuses a path/href attachment instead of sending a broken mail', () => {
    expect(() => buildAttachments({ attachments: [{ filename: 'a.pdf', path: '/tmp/a.pdf' }] })).toThrow(/no content/)
  })
})

describe('sending', () => {
  it('sends with a bearer token, POSTs /me/sendMail and keeps the newest refresh token', async () => {
    const r = await transport().sendMail({ from: 'Location Tracker Support <support@ltfms.com>', to: 'a@x.com', subject: 'Hello', text: 'Body' })
    expect(r.accepted).toEqual(['a@x.com'])
    const send = calls.find(c => c.url.endsWith('/me/sendMail'))
    expect(send.headers.authorization).toBe('Bearer AT-1')
    const payload = JSON.parse(send.body)
    expect(payload.saveToSentItems).toBe(true)
    expect(payload.message.subject).toBe('Hello')
    expect(payload.message.from.emailAddress.address).toBe('support@ltfms.com')
    const refresh = calls.find(c => c.url.includes('/oauth2/v2.0/token'))
    expect(refresh.body).toContain('refresh_token=RT-OLD')
    expect(JSON.parse(await fs.readFile(tokenFile, 'utf8')).refresh_token).toBe('RT-NEW')
  })

  it('reuses the access token for a second mail (one refresh only)', async () => {
    const t = transport()
    await t.sendMail({ to: 'a@x.com', subject: '1', text: 'a' })
    await t.sendMail({ to: 'a@x.com', subject: '2', text: 'b' })
    expect(calls.filter(c => c.url.includes('/oauth2/v2.0/token'))).toHaveLength(1)
    expect(calls.filter(c => c.url.endsWith('/me/sendMail'))).toHaveLength(2)
  })

  it('puts small attachments in the same request', async () => {
    await transport().sendMail({ to: 'a@x.com', subject: 'S', html: '<p>x</p>', attachments: [{ filename: 'a.pdf', content: Buffer.alloc(1000, 1), contentType: 'application/pdf' }] })
    const payload = JSON.parse(calls.find(c => c.url.endsWith('/me/sendMail')).body)
    expect(payload.message.attachments).toHaveLength(1)
    expect(payload.message.attachments[0].size).toBeUndefined()
  })

  it('sends a big PDF as draft + upload session + send, in 320 KiB-multiple chunks', async () => {
    const big = Buffer.alloc(6_000_000, 7)
    await transport().sendMail({ to: 'a@x.com', subject: 'Statement', text: 'x', attachments: [{ filename: 'big.pdf', content: big, contentType: 'application/pdf' }] })
    const urls = calls.map(c => c.url.replace('https://graph.microsoft.com/v1.0', ''))
    expect(urls).toContain('/me/messages')
    expect(urls).toContain('/me/messages/DRAFT1/attachments/createUploadSession')
    expect(urls.at(-1)).toBe('/me/messages/DRAFT1/send')
    const puts = calls.filter(c => c.url.startsWith('https://upload.example/'))
    expect(puts.length).toBeGreaterThan(1)
    expect(puts[0].headers['content-range']).toBe(`bytes 0-${327_680 * 8 - 1}/6000000`)
    expect(puts.at(-1).headers['content-range']).toMatch(/\/6000000$/)
    expect(calls.some(c => c.url.endsWith('/me/sendMail'))).toBe(false)
  })

  it('throws a clear error (no secrets) when Graph refuses, and when the sign-in is gone', async () => {
    const t = transport(fakeFetch({ 'https://graph.microsoft.com/v1.0/me/sendMail': () => ({ ok: false, status: 403, text: async () => '{"error":{"code":"ErrorAccessDenied"}}', json: async () => ({}) }) }))
    await expect(t.sendMail({ to: 'a@x.com', subject: 'S', text: 't' })).rejects.toThrow(/\/me\/sendMail failed: 403 ErrorAccessDenied/)
    calls.length = 0
    const expired = transport(fakeFetch({ 'https://login.microsoftonline.com/T/oauth2/v2.0/token': () => ({ ok: false, status: 400, json: async () => ({ error: 'invalid_grant', error_description: 'AADSTS70000 expired\r\nTrace' }), text: async () => '' }) }))
    const err = await expired.sendMail({ to: 'a@x.com', subject: 'S', text: 't' }).catch(e => e)
    expect(err.message).toMatch(/invalid_grant/)
    expect(err.message).not.toMatch(/RT-OLD/)
  })

  it('still sends when the renewed token cannot be stored', async () => {
    await fs.chmod(dir, 0o500).catch(() => {})
    const t = createGraphTransport({ tenantId: 'T', clientId: 'C', tokenFile, allowedFrom: ALLOWED, defaultFrom: DEFAULT_FROM, fetchImpl: fakeFetch() })
    await expect(t.sendMail({ to: 'a@x.com', subject: 'S', text: 't' })).resolves.toBeTruthy()
    await fs.chmod(dir, 0o700).catch(() => {})
  })

  it('refuses a mail with no recipient', async () => {
    await expect(transport().sendMail({ subject: 'S', text: 't' })).rejects.toThrow(/no recipients/)
  })
})

describe('environment switch', () => {
  it('is off unless MAIL_TRANSPORT=graph', () => {
    expect(graphConfigFrom({ MAIL_TRANSPORT: 'smtp' })).toBeNull()
    const c = graphConfigFrom({ MAIL_TRANSPORT: 'graph', GRAPH_TENANT_ID: 'T', GRAPH_CLIENT_ID: 'C', MAIL_FROM: 'X <x@y.z>', GRAPH_ALLOWED_FROM: 'a@b.c, d@e.f' })
    expect(c).toMatchObject({ tenantId: 'T', clientId: 'C', defaultFrom: 'X <x@y.z>', allowedFrom: ['a@b.c', 'd@e.f'] })
    expect(c.tokenFile).toMatch(/graph-token\.json$/)
  })
  it('needs both ids', () => {
    expect(() => createGraphTransport({ tokenFile, allowedFrom: [], defaultFrom: 'x@y.z' })).toThrow(/GRAPH_TENANT_ID/)
  })
})
