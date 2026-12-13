/**
 * Where to go after signing in: the page the user was sent to the login
 * screen from (a deep link opened while signed out, see AuthGate), else the
 * dashboard. Only an in-app path is accepted, never another site.
 */
export function afterLoginPath(from) {
  const p = typeof from === 'string' ? from : ''
  if (!p.startsWith('/') || p.startsWith('//') || p.startsWith('/\\') || p === '/' || p.startsWith('/login')) return '/dashboard'
  return p
}
