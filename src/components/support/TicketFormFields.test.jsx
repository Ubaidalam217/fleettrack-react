import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import TicketFormFields from './TicketFormFields'
import { checkTicketForm, emptyTicketForm } from '../../data/tickets'

// The new-ticket form (client, 2026-12-24): the fields as the person sees them.
const html = (form, errors = {}) => renderToStaticMarkup(
  <TicketFormFields form={form} errors={errors} onChange={() => {}} vehicleSlot={<select id="tk-vehicle"><option>— None —</option></select>} />,
)

describe('the new-ticket form fields', () => {
  it('offers the three kinds as cards, each with one line of help', () => {
    const out = html(emptyTicketForm())
    for (const [name, help] of [
      ['Issue report', 'Something is not working or looks wrong.'],
      ['Service request', 'You need something done or changed.'],
      ['Technical question', 'You want to know how something works.'],
    ]) {
      expect(out).toContain(`<b>${name}</b>`)
      expect(out).toContain(help)
    }
    expect(out.match(/role="radio"/g)).toHaveLength(3)
    expect(out).not.toMatch(/aria-checked="true"/)
  })

  it('marks the chosen kind', () => {
    const out = html({ ...emptyTicketForm(), type: 'QUESTION' })
    expect(out.match(/aria-checked="true"/g)).toHaveLength(1)
    expect(out).toMatch(/aria-checked="true"[^>]*class="tk-type"[^>]*><b>Technical question/)
  })

  it('has the impact, vehicle, place, title and description fields, and a live "n / 100" counter', () => {
    const out = html({ ...emptyTicketForm(), title: 'Map is blank' })
    for (const id of ['tk-impact', 'tk-vehicle', 'tk-area', 'tk-title', 'tk-description']) expect(out).toContain(`id="${id}"`)
    expect(out).toContain('12 / 100')
    expect(out).toMatch(/id="tk-title"[^>]*maxLength="100"|id="tk-title"[^>]*maxlength="100"/)
    expect(html(emptyTicketForm())).toContain('0 / 100')
    for (const word of ['Low', 'Medium', 'High', 'Critical']) expect(out).toContain(`>${word}</option>`)
  })

  it('shows each message from the check next to its own field', () => {
    const { errors } = checkTicketForm(emptyTicketForm())
    const out = html(emptyTicketForm(), errors)
    expect(out).toContain('Choose what kind of ticket this is')
    expect(out).toContain('Enter a title')
    expect(out).toContain('Describe what happened or what you need')
    // The message sits in the field it belongs to.
    const title = out.slice(out.indexOf('id="tk-title"'))
    expect(title.indexOf('Enter a title')).toBeGreaterThan(0)
    expect(title.indexOf('Enter a title')).toBeLessThan(title.indexOf('id="tk-description"'))
    expect(out).toContain('aria-invalid="true"')
    expect(out.match(/role="alert"/g)).toHaveLength(3)
  })

  it('shows no message while the form is untouched, and names no vendor', () => {
    const out = html(emptyTicketForm())
    expect(out).not.toContain('role="alert"')
    expect(out).not.toMatch(/flespi|uffizio|revofleet|prisma|teltonika/i)
  })
})
