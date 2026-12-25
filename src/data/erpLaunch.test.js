import { describe, expect, it } from 'vitest'
import { ApiError } from './http'
import {
  ERP_NO_ACCESS, ERP_TOO_MANY, ERP_UNAVAILABLE,
  erpLaunchErrorMessage, launchErp, safeErpAction, showErpEntry, submitErpTicket, openErpWindow, ERP_WINDOW,
} from './erpLaunch'

const OK_ACTION = 'https://erp.example.test/api/auth/fleetmax-sso'

describe('showErpEntry', () => {
  it('shows the entry only in real mode, to an account whose own session says erpAccess', () => {
    expect(showErpEntry({ isReal: true, user: { role: 'SUPER_ADMIN', erpAccess: true } })).toBe(true)
    expect(showErpEntry({ isReal: true, user: { role: 'GGB_ADMIN', erpAccess: true } })).toBe(true)
  })

  it('hides it from every role but Super Admin and GGB admin, whatever the flag says', () => {
    for (const role of ['GROUP_ADMIN', 'BG_USER', 'SUB_USER', undefined]) {
      expect(showErpEntry({ isReal: true, user: { role, erpAccess: true } }), String(role)).toBe(false)
    }
  })

  it('hides it from everyone else', () => {
    expect(showErpEntry({ isReal: true, user: { role: 'BG_USER', erpAccess: false } })).toBe(false)
    expect(showErpEntry({ isReal: true, user: { role: 'SUB_USER' } })).toBe(false)
    // A session stored by an older build has no flag: hidden until /me refreshes it.
    expect(showErpEntry({ isReal: true, user: { role: 'SUPER_ADMIN' } })).toBe(false)
    expect(showErpEntry({ isReal: true, user: { erpAccess: 'true' } })).toBe(false)
    expect(showErpEntry({ isReal: true, user: null })).toBe(false)
    expect(showErpEntry({ isReal: false, user: { erpAccess: true } })).toBe(false)
    expect(showErpEntry({})).toBe(false)
  })
})

describe('erpLaunchErrorMessage', () => {
  it('says no access for a 403, too many for a 429, not available for anything else', () => {
    expect(erpLaunchErrorMessage(new ApiError(403, 'x', null, 'NO_ERP_ACCESS'))).toBe(ERP_NO_ACCESS)
    expect(erpLaunchErrorMessage(new ApiError(429, 'x'))).toBe(ERP_TOO_MANY)
    for (const e of [new ApiError(503, 'x'), new ApiError(0, 'x', null, 'NETWORK'), new ApiError(500, 'x'), new Error('boom'), null]) {
      expect(erpLaunchErrorMessage(e)).toBe(ERP_UNAVAILABLE)
    }
    // A switched-off account is signed out by the http layer; it is not "no ERP access".
    expect(erpLaunchErrorMessage(new ApiError(403, 'x', null, 'ACCOUNT_INACTIVE'))).toBe(ERP_UNAVAILABLE)
  })

  it('never mentions where the data comes from', () => {
    for (const text of [ERP_NO_ACCESS, ERP_TOO_MANY, ERP_UNAVAILABLE]) {
      expect(text).not.toMatch(/flespi|uffizio|feed|source/i)
    }
  })
})

describe('safeErpAction', () => {
  it('takes http(s) addresses only', () => {
    expect(safeErpAction('https://erp.example.test/api/auth/fleetmax-sso')).toBe('https://erp.example.test/api/auth/fleetmax-sso')
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', '/relative', '', null, 42]) {
      expect(safeErpAction(bad)).toBeNull()
    }
  })
})

describe('launchErp', () => {
  const OK = { action: 'https://erp.example.test/api/auth/fleetmax-sso', ticket: 'T'.repeat(43) }

  it('posts the ticket to the ERP address', async () => {
    const sent = []
    await launchErp({ post: async path => { sent.push(path); return OK }, submit: (a, t) => sent.push([a, t]) })
    expect(sent).toEqual(['/api/erp-launch', [OK.action, OK.ticket]])
  })

  // Client, 2026-12-24: the ERP opens in its own named tab.
  it('opens the "erp" tab on the click, before the ticket call, and posts into it', async () => {
    const order = []
    const tab = { location: { href: 'about:blank' }, close: () => order.push('close') }
    await launchErp({
      open: () => { order.push('open'); return tab },
      post: async () => { order.push('post'); return OK },
      submit: (a, t, d, into) => order.push(['submit', into]),
    })
    expect(order).toEqual(['open', 'post', ['submit', true]])
  })

  it('falls back to this tab when the browser refuses the new one', async () => {
    const calls = []
    await launchErp({ open: () => null, post: async () => OK, submit: (a, t, d, into) => calls.push(into) })
    expect(calls).toEqual([false])
  })

  it('closes the empty tab it opened when the launch fails, but leaves an existing ERP tab alone', async () => {
    const blank = { location: { href: 'about:blank' }, closed: false, close() { this.closed = true } }
    await expect(launchErp({ open: () => blank, post: async () => { throw new ApiError(503, 'x') }, submit: () => {} })).rejects.toThrow(ERP_UNAVAILABLE)
    expect(blank.closed).toBe(true)
    const existing = { get location() { throw new Error('cross-origin') }, close: () => { throw new Error('must not close') } }
    await expect(launchErp({ open: () => existing, post: async () => { throw new ApiError(503, 'x') }, submit: () => {} })).rejects.toThrow(ERP_UNAVAILABLE)
  })

  it('throws a message fit to show, and submits nothing, when the launch fails', async () => {
    const submitted = []
    const submit = (...a) => submitted.push(a)
    await expect(launchErp({ post: async () => { throw new ApiError(403, 'x') }, submit })).rejects.toThrow(ERP_NO_ACCESS)
    await expect(launchErp({ post: async () => { throw new ApiError(503, 'x') }, submit })).rejects.toThrow(ERP_UNAVAILABLE)
    await expect(launchErp({ post: async () => ({ ...OK, action: 'javascript:alert(1)' }), submit })).rejects.toThrow(ERP_UNAVAILABLE)
    await expect(launchErp({ post: async () => ({ action: OK.action }), submit })).rejects.toThrow(ERP_UNAVAILABLE)
    expect(submitted).toEqual([])
  })
})

describe('submitErpTicket', () => {
  it('builds a hidden POST form with the ticket in its body, never in the address', () => {
    const made = []
    const el = tag => {
      const node = { tag, style: {}, children: [], appendChild(c) { this.children.push(c) }, submit() { this.submitted = true } }
      made.push(node)
      return node
    }
    const doc = { createElement: el, body: { children: [], appendChild(c) { this.children.push(c) } } }
    submitErpTicket(OK_ACTION, 'secret-ticket', doc)
    const form = doc.body.children[0]
    expect(form.tag).toBe('form')
    expect(form.method).toBe('POST')
    expect(form.action).toBe(OK_ACTION)
    expect(form.action).not.toContain('secret-ticket')
    expect(form.children[0]).toMatchObject({ tag: 'input', type: 'hidden', name: 'ticket', value: 'secret-ticket' })
    expect(form.submitted).toBe(true)
  })

  it('posts into the named ERP tab, or this tab', () => {
    const mk = () => {
      const doc = { createElement: tag => ({ tag, style: {}, children: [], appendChild(c) { this.children.push(c) }, submit() {}, remove() {} }), body: { children: [], appendChild(c) { this.children.push(c) } } }
      return doc
    }
    const a = mk(); submitErpTicket(OK_ACTION, 't', a, true)
    expect(a.body.children[0].target).toBe(ERP_WINDOW)
    const b = mk(); submitErpTicket(OK_ACTION, 't', b)
    expect(b.body.children[0].target).toBe('_self')
  })

  it('openErpWindow asks for the empty address of the named tab and brings it forward', () => {
    const seen = []
    const w = { focus: () => seen.push('focus') }
    expect(openErpWindow({ open: (url, name) => { seen.push([url, name]); return w } })).toBe(w)
    expect(seen).toEqual([['', 'erp'], 'focus'])
    expect(openErpWindow({ open: () => null })).toBeNull()
    expect(openErpWindow({ open: () => { throw new Error('blocked') } })).toBeNull()
    expect(openErpWindow(null)).toBeNull()
  })
})
