import { describe, expect, it } from 'vitest'
import { expiryStatus, statusText, daysText, buildDriverExpiryRows, driverExpirySummary, groupDriverExpiryRows } from './driverExpiry'

const NOW = new Date(2026, 11, 1, 10, 0) // 1 Dec 2026, local
const D = (id, o = {}) => ({ id, name: `Driver ${id}`, companyId: 'bg1', status: 'Active', ...o })
const drivers = [
  D('a', { licenseExpiry: '2026-11-20' }),                                  // expired 11 days ago
  D('b', { licenseExpiry: '2026-12-11', emiratesId: '784-1' }),             // 10 days
  D('c', { licenseExpiry: '2027-06-01', emiratesIdExpiry: '2026-12-01' }),  // ID expires today
  D('d', { licenseExpiry: '2027-06-01', visaExpiry: '2027-07-01' }),        // valid
  D('e', {}),                                                               // no dates
  D('f', { licenseExpiry: '2026-12-20', companyId: 'bg2', vehicleId: 'v1', status: 'Suspended' }),
  D('g', { licenseExpiry: '2026-11-01', deletedAt: '2026-11-02' }),
]

describe('expiryStatus', () => {
  it('uses the injected clock, today counts as expiring', () => {
    expect(expiryStatus('2026-11-30', NOW)).toEqual({ state: 'expired', days: -1 })
    expect(expiryStatus('2026-12-01', NOW)).toEqual({ state: 'expiring', days: 0 })
    expect(expiryStatus('2026-12-31', NOW)).toEqual({ state: 'expiring', days: 30 })
    expect(expiryStatus('2027-01-01', NOW)).toEqual({ state: 'valid', days: 31 })
    expect(expiryStatus('', NOW)).toEqual({ state: 'none', days: null })
  })
  it('the window is adjustable', () => {
    expect(expiryStatus('2027-01-01', NOW, 60).state).toBe('expiring')
    expect(expiryStatus('2026-12-08', NOW, 7).state).toBe('expiring')
    expect(expiryStatus('2026-12-09', NOW, 7).state).toBe('valid')
  })
  it('texts', () => {
    expect(statusText('expired', -3)).toBe('Expired')
    expect(statusText('expiring', 5)).toBe('Expiring in 5 days')
    expect(statusText('expiring', 1)).toBe('Expiring in 1 day')
    expect(statusText('expiring', 0)).toBe('Expiring today')
    expect(statusText('valid', 90)).toBe('Valid')
    expect(daysText(0)).toBe('Today')
    expect(daysText(null)).toBe('—')
    expect(daysText(-4)).toBe('-4')
  })
})

describe('buildDriverExpiryRows', () => {
  const ids = (o = {}) => buildDriverExpiryRows(drivers, { now: NOW, ...o }).map(r => r.key)

  it('default: active drivers expired or expiring in 30 days, soonest first', () => {
    expect(ids()).toEqual(['a', 'c', 'b'])
  })
  it('status filters', () => {
    expect(ids({ status: 'expired' })).toEqual(['a'])
    expect(ids({ status: 'expiring' })).toEqual(['c', 'b'])
    expect(ids({ status: 'valid' })).toEqual(['d'])
    expect(ids({ status: 'all' })).toEqual(['a', 'c', 'b', 'd', 'e'])
  })
  it('a driver takes the worst status of their documents', () => {
    const r = buildDriverExpiryRows(drivers, { now: NOW, status: 'all' }).find(x => x.key === 'c')
    expect(r.state).toBe('expiring')
    expect(r.days).toBe(0)
    expect(r.status).toBe('Expiring today')
    expect(r.docState).toMatchObject({ licence: 'valid', emiratesId: 'expiring' })
  })
  it('expiring-within window', () => {
    expect(ids({ within: 5 })).toEqual(['a', 'c'])
    expect(ids({ within: 10, status: 'expiring' })).toEqual(['c', 'b'])
    expect(ids({ within: 60, status: 'expiring', driverStatus: 'all' })).toEqual(['c', 'b', 'f'])
  })
  it('driver status, company, vehicle, driver ids, query', () => {
    expect(ids({ driverStatus: 'Suspended', status: 'all' })).toEqual(['f'])
    expect(ids({ driverStatus: 'all', companyId: 'bg2', status: 'all' })).toEqual(['f'])
    expect(ids({ driverStatus: 'all', vehicleId: 'v1', status: 'all' })).toEqual(['f'])
    expect(ids({ driverIds: ['b', 'c'] })).toEqual(['c', 'b'])
    expect(ids({ query: 'driver a', status: 'all' })).toEqual(['a'])
    expect(ids({ query: '784-1', status: 'all' })).toEqual(['b'])
  })
  it('skips deleted drivers', () => {
    expect(ids({ driverStatus: 'all', status: 'all' })).not.toContain('g')
  })
  it('drivers with no dates sort last', () => {
    expect(ids({ status: 'all' }).at(-1)).toBe('e')
  })
  it('formats dates and names the vehicle', () => {
    const r = buildDriverExpiryRows(drivers, { now: NOW, status: 'all', driverStatus: 'all', vehicleName: id => `Plate ${id}` }).find(x => x.key === 'f')
    expect(r.licenceExpiry).toBe('20 Dec 2026')
    expect(r.visaExpiry).toBe('—')
    expect(r.vehicle).toBe('Plate v1')
  })
})

describe('summary and grouping', () => {
  it('counts per state', () => {
    const rows = buildDriverExpiryRows(drivers, { now: NOW, status: 'all' })
    expect(Object.fromEntries(driverExpirySummary(rows).map(x => [x.label, x.value]))).toEqual({
      Expired: '1', Expiring: '2', Valid: '1', 'No expiry date': '1', 'Total Drivers': '5',
    })
  })
  it('groups per Business Group and numbers from 1', () => {
    const rows = buildDriverExpiryRows(drivers, { now: NOW, status: 'all', driverStatus: 'all' })
    const g = groupDriverExpiryRows(rows, id => id.toUpperCase())
    expect(g.map(x => x.label)).toEqual(['BG1', 'BG2'])
    expect(g[0].rows.map(r => r.sno)).toEqual(['1', '2', '3', '4', '5'])
    expect(g[1].total).toBe('Total Drivers : 1')
  })
})
