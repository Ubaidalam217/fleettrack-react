import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { errorMessage } from '../data/http'
import { resetPassword, MIN_PASSWORD_LENGTH } from '../data/passwordReset'

/**
 * Public page /reset-password?token=… : the link in the "Reset your password" e-mail lands here.
 * The person chooses a new password; the server checks the link (30 minutes, once) and then they sign in.
 */
export default function ResetPassword() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const token = params.get('token') || ''
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  useEffect(() => { document.title = 'Choose a new password · FleetmaXx' }, [])

  const submit = async e => {
    e.preventDefault()
    setError('')
    if (password.length < MIN_PASSWORD_LENGTH) { setError(`The password must be at least ${MIN_PASSWORD_LENGTH} characters.`); return }
    if (password !== again) { setError('The two passwords are not the same.'); return }
    setBusy(true)
    try {
      await resetPassword(token, password)
      setDone(true)
    } catch (err) {
      setError(errorMessage(err, 'This link is not valid any more. Ask for a new one on the sign-in page.'))
    } finally {
      setBusy(false)
    }
  }

  const field = {
    width: '100%', boxSizing: 'border-box', padding: '12px 14px', borderRadius: 11, fontSize: 14,
    border: '1.5px solid var(--c-border2)', background: 'transparent', color: 'var(--c-text1)',
  }
  const label = { display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--c-text1)', margin: '14px 0 6px' }

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, background: 'var(--c-bg0, #f1f5f9)' }}>
      <div style={{ width: '100%', maxWidth: 420, padding: '28px 26px', borderRadius: 18, background: 'var(--c-card, #fff)', border: '1px solid var(--c-border2)', boxShadow: '0 12px 40px rgba(15,23,42,.08)' }}>
        <img src="/logo/fleetmax-logo-sea.png" alt="FleetmaXx" style={{ height: 34, marginBottom: 18 }} />
        {!token ? (
          <>
            <h1 style={{ fontSize: 20, margin: '0 0 8px', color: 'var(--c-text1)' }}>This link is incomplete</h1>
            <p style={{ fontSize: 14, color: 'var(--c-text2)', lineHeight: 1.5 }}>Open the link from the e-mail again, or ask for a new one on the sign-in page.</p>
            <Link to="/login" style={{ color: 'var(--ft-accent)', fontWeight: 700 }}>Go to sign in</Link>
          </>
        ) : done ? (
          <>
            <h1 style={{ fontSize: 20, margin: '0 0 8px', color: 'var(--c-text1)' }}>Your password was changed</h1>
            <p style={{ fontSize: 14, color: 'var(--c-text2)', lineHeight: 1.5 }}>You can sign in with the new password now. It works for the ERP too.</p>
            <button type="button" onClick={() => navigate('/login', { replace: true })} style={{ marginTop: 10, width: '100%', padding: '13px 0', borderRadius: 11, border: 'none', background: 'var(--ft-accent)', color: '#fff', fontWeight: 700, fontSize: 15, cursor: 'pointer' }}>
              Go to sign in
            </button>
          </>
        ) : (
          <form onSubmit={submit} noValidate>
            <h1 style={{ fontSize: 20, margin: '0 0 6px', color: 'var(--c-text1)' }}>Choose a new password</h1>
            <p style={{ fontSize: 13.5, color: 'var(--c-text2)', margin: 0, lineHeight: 1.5 }}>At least {MIN_PASSWORD_LENGTH} characters. Use one you do not use anywhere else.</p>
            <label htmlFor="rp-pw" style={label}>New password</label>
            <input id="rp-pw" type={show ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" style={field} />
            <label htmlFor="rp-pw2" style={label}>Type it again</label>
            <input id="rp-pw2" type={show ? 'text' : 'password'} value={again} onChange={e => setAgain(e.target.value)} autoComplete="new-password" style={field} />
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--c-text2)', marginTop: 12, cursor: 'pointer' }}>
              <input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} /> Show the password
            </label>
            {error && <div role="alert" style={{ color: 'var(--c-danger, #dc2626)', fontSize: 13.5, fontWeight: 600, marginTop: 12 }}>{error}</div>}
            <button type="submit" disabled={busy} style={{ marginTop: 16, width: '100%', padding: '13px 0', borderRadius: 11, border: 'none', background: 'var(--ft-accent)', color: '#fff', fontWeight: 700, fontSize: 15, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.7 : 1 }}>
              {busy ? 'Saving…' : 'Save the new password'}
            </button>
            <div style={{ textAlign: 'center', marginTop: 14 }}><Link to="/login" style={{ fontSize: 13, color: 'var(--c-text2)' }}>Back to sign in</Link></div>
          </form>
        )}
      </div>
    </div>
  )
}
