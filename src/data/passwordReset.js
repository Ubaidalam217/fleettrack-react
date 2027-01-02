/**
 * "Forgot password" by e-mail (server/src/routes/passwordReset.js). Both calls are public: no token.
 */

import { request } from './http.js'

/** Ask for a reset link. The answer is the same for every address, so it says nothing about who has an account. */
export const requestPasswordReset = email =>
  request('/api/auth/forgot-password', { method: 'POST', body: { email: String(email ?? '').trim() }, auth: false })

/** Use the link from the mail: the token from its address and the password the person chose. */
export const resetPassword = (token, password) =>
  request('/api/auth/reset-password', { method: 'POST', body: { token, password }, auth: false })

/** The same floor the server applies. */
export const MIN_PASSWORD_LENGTH = 8
