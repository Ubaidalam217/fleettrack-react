import { useState } from 'react'
import { IS_REAL } from '../data/mode'
import { errorMessage } from '../data/http'
import { requestPasswordReset } from '../data/passwordReset'

/**
 * The "Forgot Password?" panel under the password label on the sign-in page.
 *
 * Real mode: the person types (or has already typed) the e-mail of the account and gets a link by mail. The
 * server answers the same for every address, so this panel never says whether the address has an account.
 * Mock mode keeps the old note, since the demo has no mail.
 *
 * It sits inside the sign-in <form>, so it uses buttons with onClick and catches Enter itself.
 */
export default function ForgotPasswordBox({ initialEmail = '' }) {
  const [email, setEmail] = useState(initialEmail)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState('')
  const [error, setError] = useState('')

  const box = {
    fontSize: 12.5, color: 'var(--c-text2)', lineHeight: 1.5, marginBottom: 10, padding: '10px 12px', borderRadius: 10,
    background: 'color-mix(in srgb, var(--ft-accent) 8%, transparent)',
    border: '1px solid color-mix(in srgb, var(--ft-accent) 22%, transparent)',
  }

  if (!IS_REAL) {
    return (
      <div id="login-forgot" role="status" style={box}>
        Ask your company administrator to reset your password. You will be asked to choose a new one when you next sign in.
      </div>
    )
  }

  const send = async () => {
    if (busy) return
    setError('')
    if (!email.trim()) { setError('Type the e-mail address of your account.'); return }
    setBusy(true)
    try {
      const data = await requestPasswordReset(email)
      setDone(data?.message || 'If this e-mail belongs to an account, we have sent a link to choose a new password.')
    } catch (err) {
      setError(errorMessage(err, 'Could not send the link. Try again, or ask your administrator.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div id="login-forgot" role="status" style={box}>
      {done ? (
        <div>
          <strong style={{ color: 'var(--c-text1)' }}>Check your e-mail.</strong> {done} Look in the spam folder too.
        </div>
      ) : (
        <>
          <div style={{ marginBottom: 8 }}>Enter the e-mail of your account. We will send you a link to choose a new password.</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              type="email"
              aria-label="E-mail of your account"
              value={email}
              onChange={e => setEmail(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); send() } }}
              placeholder="you@company.com"
              autoComplete="email"
              style={{ flex: 1, minWidth: 0, padding: '8px 10px', borderRadius: 8, border: '1px solid var(--c-border2)', background: 'var(--c-bg1, transparent)', color: 'var(--c-text1)', fontSize: 13 }}
            />
            <button
              type="button"
              onClick={send}
              disabled={busy}
              style={{ padding: '8px 14px', borderRadius: 8, border: 'none', background: 'var(--ft-accent)', color: '#fff', fontWeight: 700, fontSize: 13, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.7 : 1, whiteSpace: 'nowrap' }}
            >
              {busy ? 'Sending…' : 'Send link'}
            </button>
          </div>
          {error && <div role="alert" style={{ color: 'var(--c-danger, #dc2626)', marginTop: 8, fontWeight: 600 }}>{error}</div>}
        </>
      )}
    </div>
  )
}
