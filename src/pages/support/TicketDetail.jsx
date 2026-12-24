import { useCallback, useEffect, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import './support.css'
import PageShell from '../../components/PageShell'
import PageNotice from '../settings/PageNotice'
import { ImpactPill, Pill, StatusPill } from '../../components/support/TicketBits'
import { uaeDateTime } from '../../components/alerts/alertFormat'
import { PRIMARY_BTN, SECONDARY_BTN, inputStyle } from '../settings/formStyles'
import { ctl } from '../settings/alignedFormStyles'
import { ApiError } from '../../data/http'
import {
  IMPACTS, MAX_DESCRIPTION, STATUSES, TICKETS_AVAILABLE, TICKETS_PATH, addTicketComment, canClose, canReopen,
  getTicket, listTicketStaff, ticketErrorMessage, typeLabel, updateTicket,
} from '../../data/tickets'

/**
 * One ticket (client, 2026-12-24): what was asked, the conversation, and the
 * update log. The person who raised it can write, close and reopen; support staff
 * also set the status, the assignee and the impact, and can leave a note only
 * staff see.
 */
export default function TicketDetail(props) {
  const { id } = useParams()
  const location = useLocation()
  const [state, setState] = useState({ loading: TICKETS_AVAILABLE, error: null, ticket: null, missing: false })
  const [staffList, setStaffList] = useState([])
  const [reload, setReload] = useState(0)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [comment, setComment] = useState('')
  const [internal, setInternal] = useState(false)
  const [commentError, setCommentError] = useState('')

  useEffect(() => {
    if (!TICKETS_AVAILABLE) return undefined
    const ctl = new AbortController()
    getTicket(id, ctl.signal)
      .then(ticket => setState({ loading: false, error: null, ticket, missing: false }))
      .catch(err => {
        if (ctl.signal.aborted) return
        if (err instanceof ApiError && err.status === 404) setState({ loading: false, error: null, ticket: null, missing: true })
        else setState(s => ({ ...s, loading: false, error: new Error(ticketErrorMessage(err, 'Could not load this ticket.')) }))
      })
    return () => ctl.abort()
  }, [id, reload])

  const ticket = state.ticket
  const viewer = ticket?.viewer
  const staff = viewer?.staff === true

  // Who a ticket can be given to: asked once, and only by staff.
  useEffect(() => {
    if (!staff) return
    listTicketStaff().then(setStaffList).catch(() => setStaffList([]))
  }, [staff])

  const retry = useCallback(() => { setReload(n => n + 1); return Promise.resolve() }, [])
  const refresh = () => setReload(n => n + 1)

  const change = async patch => {
    setBusy(true)
    setMessage('')
    try {
      await updateTicket(ticket.id, patch)
      refresh()
    } catch (err) {
      setMessage(ticketErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const send = async e => {
    e.preventDefault()
    const body = comment.trim()
    if (!body) { setCommentError('Write a comment first'); return }
    if (body.length > MAX_DESCRIPTION) { setCommentError(`A comment can be at most ${MAX_DESCRIPTION} characters`); return }
    setCommentError('')
    setBusy(true)
    setMessage('')
    try {
      await addTicketComment(ticket.id, body, staff && internal)
      setComment('')
      setInternal(false)
      refresh()
    } catch (err) {
      setCommentError(ticketErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const title = ticket ? ticket.number : 'Support ticket'
  return (
    <PageShell title={title} {...props}>
      <Link to={TICKETS_PATH} className="tk-back"><ArrowLeft size={14} /> Support tickets</Link>

      {!TICKETS_AVAILABLE && <div className="tk-card tk-empty"><strong>Support tickets are not available here</strong>Sign in to the live site to see this ticket.</div>}
      {TICKETS_AVAILABLE && <PageNotice loading={state.loading} error={state.error} retry={retry} />}
      {state.missing && (
        <div className="tk-card tk-empty"><strong>This ticket was not found</strong>It may belong to another account, or the link is not right.</div>
      )}
      {location.state?.created && ticket && (
        <div className="tk-banner" data-tone="ok" role="status">Your ticket {location.state.created} was sent. We will reply here.</div>
      )}
      {message && <div className="tk-banner" data-tone="error" role="alert">{message}</div>}

      {ticket && (
        <div className="tk-card">
          <div className="tk-pad">
            <div className="tk-head">
              <h2 className="tk-title">{ticket.title}</h2>
              <div className="tk-pills"><StatusPill status={ticket.status} /><ImpactPill impact={ticket.impact} /><Pill>{typeLabel(ticket.type)}</Pill></div>
            </div>
            <div className="tk-meta">
              <Meta k="Created by" v={ticket.createdByName} />
              <Meta k="Created" v={uaeDateTime(ticket.createdAt)} />
              <Meta k="Assigned to" v={ticket.assignedToName ?? 'Not assigned yet'} />
              <Meta k="Vehicle" v={ticket.vehicle?.label} />
              <Meta k="Where it happened" v={ticket.area} />
              <Meta k="Resolved" v={ticket.resolvedAt && uaeDateTime(ticket.resolvedAt)} />
              <Meta k="Closed" v={ticket.closedAt && uaeDateTime(ticket.closedAt)} />
            </div>
            {(canClose(ticket, viewer) || canReopen(ticket, viewer)) && (
              <div style={{ display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
                {canClose(ticket, viewer) && <button type="button" style={SECONDARY_BTN} disabled={busy} onClick={() => change({ status: 'CLOSED' })}>Close ticket</button>}
                {canReopen(ticket, viewer) && <button type="button" style={SECONDARY_BTN} disabled={busy} onClick={() => change({ status: 'OPEN' })}>Reopen ticket</button>}
              </div>
            )}
          </div>

          {staff && (
            <section className="tk-sec" aria-label="Support controls">
              <h3 className="tk-h">Support controls</h3>
              <div className="tk-controls">
                <label className="tk-field">
                  <span className="tk-label">Status</span>
                  <select value={ticket.status} disabled={busy} style={ctl(false)} onChange={e => change({ status: e.target.value })}>
                    {STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                  </select>
                </label>
                <label className="tk-field">
                  <span className="tk-label">Assigned to</span>
                  <select value={ticket.assignedToId ?? ''} disabled={busy} style={ctl(false)} onChange={e => change({ assignedToId: e.target.value || null })}>
                    <option value="">Not assigned</option>
                    {staffList.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
                    {ticket.assignedToId && !staffList.some(u => u.id === ticket.assignedToId) && <option value={ticket.assignedToId}>{ticket.assignedToName}</option>}
                  </select>
                </label>
                <label className="tk-field">
                  <span className="tk-label">Impact</span>
                  <select value={ticket.impact} disabled={busy} style={ctl(false)} onChange={e => change({ impact: e.target.value })}>
                    {IMPACTS.map(i => <option key={i.value} value={i.value}>{i.label}</option>)}
                  </select>
                </label>
              </div>
            </section>
          )}

          <section className="tk-sec" aria-label="Description">
            <h3 className="tk-h">Description</h3>
            <div className="tk-text">{ticket.description}</div>
          </section>

          <section className="tk-sec" aria-label="Comments">
            <h3 className="tk-h">Comments</h3>
            {ticket.comments.length === 0 && <div className="tk-muted" style={{ fontSize: 12.5, marginBottom: 12 }}>No comments yet.</div>}
            {ticket.comments.map(c => (
              <div key={c.id} className="tk-comment" data-internal={c.internal ? 'true' : undefined}>
                <div className="tk-comment-head">
                  <strong>{c.authorName}</strong>
                  <span>{uaeDateTime(c.createdAt)}</span>
                  {c.internal && <Pill tone="amber">Internal note</Pill>}
                </div>
                <div className="tk-text">{c.body}</div>
              </div>
            ))}
            <form onSubmit={send} noValidate>
              <label htmlFor="tk-comment" className="tk-label">Add a comment</label>
              <textarea id="tk-comment" value={comment} rows={4} maxLength={MAX_DESCRIPTION} disabled={busy}
                onChange={e => { setComment(e.target.value); setCommentError('') }}
                aria-invalid={commentError ? 'true' : undefined}
                style={{ ...inputStyle(!!commentError), resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5 }} />
              {commentError && <span className="tk-err" role="alert">{commentError}</span>}
              {(ticket.status === 'RESOLVED' || ticket.status === 'CLOSED') && viewer.creator && (
                <span className="tk-hint">Writing here opens this ticket again.</span>
              )}
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginTop: 10 }}>
                <button type="submit" style={{ ...PRIMARY_BTN, opacity: busy ? 0.7 : 1 }} disabled={busy}>Add comment</button>
                {staff && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12.5, color: 'var(--c-text2)' }}>
                    <input type="checkbox" checked={internal} onChange={e => setInternal(e.target.checked)} />
                    Internal note (only support staff can see it)
                  </label>
                )}
              </div>
            </form>
          </section>

          <section className="tk-sec" aria-label="Update log">
            <h3 className="tk-h">Update log</h3>
            <ul className="tk-log">
              {ticket.events.map(e => (
                <li key={e.id}><time dateTime={e.createdAt}>{uaeDateTime(e.createdAt)}</time><span>{e.text}</span></li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </PageShell>
  )
}

function Meta({ k, v }) {
  if (!v) return null
  return <div><div className="tk-k">{k}</div><div className="tk-v">{v}</div></div>
}
