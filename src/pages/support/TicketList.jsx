import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Plus, Search } from 'lucide-react'
import './support.css'
import PageShell from '../../components/PageShell'
import PageNotice from '../settings/PageNotice'
import NewTicketDialog from '../../components/support/NewTicketDialog'
import { ImpactPill, StatusPill } from '../../components/support/TicketBits'
import { relativeTime, uaeDateTime } from '../../components/alerts/alertFormat'
import { PRIMARY_BTN, SECONDARY_BTN, inputStyle } from '../settings/formStyles'
import {
  STAFF_SCOPES, TICKETS_AVAILABLE, listQuery, listTickets, pageCount, ticketChips, ticketPath, ticketErrorMessage, typeLabel,
} from '../../data/tickets'

const PAGE_SIZE = 25

/**
 * Support tickets (client, 2026-12-24): the list, newest activity first. An
 * account sees the tickets it raised; support staff see all of them and can
 * narrow to the ones assigned to them. Everything is the server's: this page
 * only asks and shows (data/tickets.js).
 */
export default function TicketList(props) {
  const navigate = useNavigate()
  const [chip, setChip] = useState('all')
  const [scope, setScope] = useState('all')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [creating, setCreating] = useState(false)
  const [state, setState] = useState({ loading: TICKETS_AVAILABLE, error: null, rows: [], total: 0, staff: false })

  // The search runs a moment after typing stops.
  useEffect(() => {
    const t = setTimeout(() => { setQ(search.trim()); setPage(1) }, 300)
    return () => clearTimeout(t)
  }, [search])

  useEffect(() => {
    if (!TICKETS_AVAILABLE) return undefined
    const ctl = new AbortController()
    listTickets(listQuery({ chip, scope, q, page, pageSize: PAGE_SIZE, staff: state.staff }), ctl.signal)
      .then(res => setState({ loading: false, error: null, rows: res?.data ?? [], total: res?.total ?? 0, staff: res?.staff === true }))
      .catch(err => {
        if (ctl.signal.aborted) return
        setState(s => ({ ...s, loading: false, error: new Error(ticketErrorMessage(err, 'Could not load your tickets.')) }))
      })
    return () => ctl.abort()
    // `staff` only decides what "Mine" means; the answer carries it, so it is not a reason to ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chip, scope, q, page, reload])

  const retry = useCallback(() => { setReload(n => n + 1); return Promise.resolve() }, [])
  const pick = (setter, value) => { setter(value); setPage(1) }
  const { staff, rows, total } = state
  const pages = pageCount(total, PAGE_SIZE)
  const filtering = chip !== 'all' || scope !== 'all' || q !== ''

  return (
    <PageShell title="Support tickets" subtitle={staff ? 'Every ticket from every account.' : 'Ask us for help, and follow what happens to your request.'} {...props}>
      {!TICKETS_AVAILABLE ? (
        <div className="tk-card tk-empty"><strong>Support tickets are not available here</strong>Sign in to the live site to raise and follow tickets.</div>
      ) : (
        <>
          <div className="tk-bar">
            <div className="tk-bar-main">
              <div className="tk-chips" role="group" aria-label="Filter by status">
                {ticketChips(staff).map(c => (
                  <button key={c.key} type="button" className="tk-chip" aria-pressed={chip === c.key} onClick={() => pick(setChip, c.key)}>{c.label}</button>
                ))}
              </div>
              {staff && (
                <div className="tk-chips" role="group" aria-label="Whose tickets">
                  {STAFF_SCOPES.map(s => (
                    <button key={s.key} type="button" className="tk-chip" aria-pressed={scope === s.key} onClick={() => pick(setScope, s.key)}>{s.label}</button>
                  ))}
                </div>
              )}
            </div>
            <button type="button" style={PRIMARY_BTN} onClick={() => setCreating(true)}><Plus size={15} /> New ticket</button>
          </div>

          <div className="tk-bar" style={{ marginTop: 10 }}>
            <label className="tk-search" style={{ position: 'relative', display: 'block' }}>
              <span className="sr-only" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Search tickets</span>
              <Search size={14} aria-hidden="true" style={{ position: 'absolute', left: 11, top: 12, color: 'var(--c-text3)' }} />
              <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by number or subject"
                style={{ ...inputStyle(false), height: 38, paddingLeft: 32 }} />
            </label>
          </div>

          <PageNotice loading={state.loading} error={state.error} retry={retry} />

          {!state.loading && !(state.error && rows.length === 0) && (
            <div className="tk-card">
              {rows.length === 0 ? (
                <div className="tk-empty">
                  <strong>{filtering ? 'No tickets match' : staff ? 'No tickets yet' : 'You have not raised a ticket yet'}</strong>
                  {filtering ? 'Try another filter or search.' : 'Use New ticket to ask for help.'}
                </div>
              ) : (
                <table className="tk-table">
                  <thead>
                    <tr>
                      <th scope="col">Ticket</th><th scope="col">Subject</th><th scope="col">Type</th><th scope="col">Impact</th>
                      <th scope="col">Status</th><th scope="col">Assigned to</th><th scope="col">Last activity</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(t => (
                      <tr key={t.id} onClick={() => navigate(ticketPath(t.id))}>
                        <td className="tk-cell-main"><Link to={ticketPath(t.id)} className="tk-num" onClick={e => e.stopPropagation()}>{t.number}</Link></td>
                        <td className="tk-cell-main tk-subject">{t.title}</td>
                        <td data-label="Type">{typeLabel(t.type)}</td>
                        <td data-label="Impact"><ImpactPill impact={t.impact} /></td>
                        <td data-label="Status"><StatusPill status={t.status} /></td>
                        <td data-label="Assigned to" className={t.assignedToName ? '' : 'tk-muted'}>{t.assignedToName ?? 'Not assigned yet'}</td>
                        <td data-label="Last activity" className="tk-when" title={uaeDateTime(t.lastActivityAt)}>{relativeTime(t.lastActivityAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {total > PAGE_SIZE && (
                <div className="tk-pager">
                  <span>Page {page} of {pages} · {total} tickets</span>
                  <span className="tk-pager-btns">
                    <button type="button" style={SECONDARY_BTN} disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</button>
                    <button type="button" style={SECONDARY_BTN} disabled={page >= pages} onClick={() => setPage(p => p + 1)}>Next</button>
                  </span>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {creating && (
        <NewTicketDialog
          onClose={() => setCreating(false)}
          onCreated={t => { setCreating(false); navigate(ticketPath(t.id), { state: { created: t.number } }) }}
        />
      )}
    </PageShell>
  )
}
