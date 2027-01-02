/**
 * The shared FleetmaXx e-mail look (lib/emailTemplate.js) and its use by the alert / reminder mail (lib/mailer.js).
 * MAIL_TRANSPORT=file writes each mail to a folder, so nothing is sent.
 */

import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'

import os from 'node:os'
import { renderEmail, section, facts, quote, logLine } from '../src/lib/emailTemplate.js'

const box = { dir: path.join(os.tmpdir(), `fmx-outbox-${process.pid}`) }
const saved = {}
let sendAlertEmail, sendNotice, isMailConfigured

const sent = async () => {
  const files = (await fs.readdir(box.dir)).filter(f => f.endsWith('.json')).sort()
  return Promise.all(files.map(async f => ({
    meta: JSON.parse(await fs.readFile(path.join(box.dir, f), 'utf8')),
    html: await fs.readFile(path.join(box.dir, f.replace(/\.json$/, '.html')), 'utf8'),
  })))
}

// The setup file has already read the environment once, so the mailer is imported afresh after the settings change.
beforeAll(async () => {
  await fs.rm(box.dir, { recursive: true, force: true })
  const want = {
    MAIL_TRANSPORT: 'file', MAIL_FROM: 'FleetmaXx Support <support@ltfms.com>', MAIL_OUTBOX_DIR: box.dir, APP_URL: 'https://fleetmaxx.example.test',
  }
  for (const [k, v] of Object.entries(want)) { saved[k] = process.env[k]; process.env[k] = v }
  vi.resetModules()
  ;({ sendAlertEmail, sendNotice, isMailConfigured } = await import('../src/lib/mailer.js'))
})

afterAll(async () => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  await fs.rm(box.dir, { recursive: true, force: true })
})

describe('renderEmail', () => {
  it('escapes everything it is given and shows the logo, tag, button and footer', () => {
    const html = renderEmail({
      tag: 'Critical', tagLabel: 'Critical alert', title: 'Speed <b>128</b> & "bad"', intro: "It's <i>fast</i>",
      preheader: 'pre <x>', bodyHtml: section('Details', facts([['Vehicle', 'A<B'], ['Empty', ''], ['Driver', null]])),
      button: { label: 'Open <it>', url: 'https://x.test/a?b=1&c="2"' }, note: 'n <n>',
    })
    expect(html).not.toMatch(/<b>128|<i>fast|<it>|<x>|<n>/)
    expect(html).toContain('Speed &lt;b&gt;128&lt;/b&gt; &amp; &quot;bad&quot;')
    expect(html).toContain('A&lt;B')
    expect(html).not.toContain('Empty')
    expect(html).toContain('Critical alert')
    expect(html).toContain('/mail/fleetmaxx-logo.png')
    expect(html).toContain('support@ltfms.com')
    expect(html).toContain('https://x.test/a?b=1&amp;c=&quot;2&quot;')
  })

  it('has no button when none is given, and uses the given logo address', () => {
    const html = renderEmail({ title: 'T', logoUrl: 'https://cdn.test/l.png' })
    expect(html).not.toMatch(/border-radius:12px">/)
    expect(html).toContain('https://cdn.test/l.png')
  })

  it('draws a comment and a log line, escaped', () => {
    expect(quote('Sara, now', '<script>x</script>')).toContain('&lt;script&gt;')
    expect(logLine('02 Jan', 'a <b>')).toContain('a &lt;b&gt;')
  })
})

describe('alert and reminder mail', () => {
  it('is configured through the file transport', () => {
    expect(isMailConfigured()).toBe(true)
  })

  it('sends an alert in the template, with a map button when it has a position', async () => {
    const ok = await sendAlertEmail(['boss@example.test'], {
      severity: 'Critical', type: 'overspeed', title: 'Overspeeding', message: 'DXB 12345: 128 km/h in an 80 zone',
      occurredAt: new Date('2027-01-02T11:42:00Z'), lat: 25.2, lng: 55.3,
    })
    expect(ok).toBe(true)
    const [m] = await sent()
    expect(m.meta.to).toBe('boss@example.test')
    expect(m.meta.subject).toBe('[Critical] Overspeeding — DXB 12345')
    expect(m.html).toContain('Critical alert')
    expect(m.html).toContain('Open location on the map')
    expect(m.html).toContain('https://www.google.com/maps?q=25.2,55.3')
    expect(m.html).toContain('15:42 (UAE)')
    expect(m.html).toContain('https://fleetmaxx.example.test/mail/fleetmaxx-logo.png')
  })

  it('sends a reminder with its own tag and an Open Reminders button', async () => {
    await sendAlertEmail(['boss@example.test'], {
      severity: 'Medium', type: 'reminder', title: 'Oil service', message: 'DXB 12345: service is due, in 7 days',
      occurredAt: new Date('2027-01-02T11:42:00Z'),
    })
    const all = await sent()
    const html = all.at(-1).html
    expect(html).toContain('>Reminder<')
    expect(html).toContain('Open Reminders')
    expect(html).toContain('https://fleetmaxx.example.test/reminders')
  })

  it('sendNotice writes the given message as it is', async () => {
    expect(await sendNotice(['a@example.test'], { subject: 'Hello', text: 't', html: '<p>hi</p>' })).toBe(true)
    const all = await sent()
    expect(all.at(-1).meta.subject).toBe('Hello')
    expect(all.at(-1).html).toBe('<p>hi</p>')
  })
})
