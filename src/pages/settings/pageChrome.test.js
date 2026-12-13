import { describe, it, expect } from 'vitest'
import { handleApiError, fieldLabel } from './pageChrome'
import { ApiError } from '../../data/http'

describe('handleApiError', () => {
  const toasts = () => {
    const seen = []
    return { seen, push: msg => seen.push(msg) }
  }

  it('names the field when there is no form to show a bare "Validation failed" on', () => {
    const t = toasts()
    handleApiError(new ApiError(400, 'Validation failed', { cost: 'Enter 0 or more' }), { push: t.push })
    expect(t.seen).toEqual(['Cost: Enter 0 or more'])
  })

  it('keeps the server message when a form shows the field errors itself', () => {
    const t = toasts()
    let errors = {}
    handleApiError(new ApiError(400, 'Validation failed', { name: 'Required' }), { push: t.push, setErrors: f => { errors = f({}) } })
    expect(t.seen).toEqual(['Validation failed'])
    expect(errors).toEqual({ name: 'Required' })
  })

  it('leaves a specific message alone', () => {
    const t = toasts()
    handleApiError(new ApiError(409, 'That iButton code is already assigned to another driver', { ibuttonCode: 'Already in use' }), { push: t.push })
    expect(t.seen).toEqual(['That iButton code is already assigned to another driver'])
  })

  it('turns server field names into words', () => {
    expect(fieldLabel('validTo')).toBe('Valid to')
    expect(fieldLabel('vehicleIds.0')).toBe('Vehicle ids')
    expect(fieldLabel('_')).toBe('Value')
  })
})
