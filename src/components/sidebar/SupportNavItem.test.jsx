import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { StaticRouter } from 'react-router-dom'
import SupportNavItem from './SupportNavItem'

// The sidebar's Support entry (client, 2026-12-24) opens the ticket list.
const at = path => renderToStaticMarkup(<StaticRouter location={path}><SupportNavItem /></StaticRouter>)

describe('the sidebar Support item', () => {
  it('is a link to the ticket list, in the sidebar item style', () => {
    const out = at('/dashboard')
    expect(out).toMatch(/^<a /)
    expect(out).toContain('href="/support/tickets"')
    expect(out).toContain('class="ft-sb-item"')
    expect(out).toContain('>Support</span>')
    expect(out).toContain('data-active="false"')
    expect(out).not.toContain('aria-current')
  })

  it('carries no font of its own: the 13px comes from the sidebar item class', () => {
    const out = at('/dashboard')
    expect(out).not.toMatch(/font/i)
    // Only the icon keeps its inline size.
    expect(out.match(/style="/g)).toHaveLength(1)
  })

  it('lights up on the list and on a ticket, not on other pages', () => {
    expect(at('/support/tickets')).toContain('data-active="true"')
    expect(at('/support/tickets/abc123')).toContain('data-active="true"')
    expect(at('/support/tickets/abc123')).toContain('aria-current="page"')
    expect(at('/journeys')).toContain('data-active="false"')
  })
})

describe('the sidebar', () => {
  const source = readFileSync(new URL('../Sidebar.jsx', import.meta.url), 'utf8')

  it('no longer has the form that sent nothing', () => {
    expect(source).not.toContain('SupportModal')
    expect(source).not.toContain('supportOpen')
    expect(source).not.toContain('Support request sent')
    expect(source).toContain('<SupportNavItem />')
  })
})
