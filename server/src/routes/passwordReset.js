/**
 * POST /api/auth/forgot-password   { email }            always the same answer (no account oracle)
 * POST /api/auth/reset-password    { token, password }  sets the new password, ends the first-login flag
 *
 * Public, like login; both are rate limited where they are mounted (app.js). See lib/passwordReset.js for
 * how the link works (signed, 30 minutes, dead once the password changes).
 */

import { Router } from 'express'
import { z } from 'zod'
import prisma from '../prisma.js'
import { asyncHandler, badRequest, HttpError } from '../lib/http.js'
import { hashPassword, PASSWORD_MIN_LENGTH } from '../lib/password.js'
import { normalizeEmail } from '../lib/text.js'
import { validate } from '../middleware/validate.js'
import { isMailConfigured, sendNotice } from '../lib/mailer.js'
import { buildChangedMail, buildResetMail, readResetToken, resetLink, signResetToken, tokenMatches } from '../lib/passwordReset.js'

const router = Router()

export const FORGOT_ANSWER = 'If this e-mail belongs to an account, we have sent a link to choose a new password. It works for 30 minutes.'
const BAD_LINK = 'This link is not valid any more. Ask for a new one on the sign-in page.'

const forgotSchema = z.object({
  email: z.string().min(1, 'Email is required').max(320).transform(normalizeEmail),
})

router.post(
  '/forgot-password',
  validate(forgotSchema),
  asyncHandler(async (req, res) => {
    // Without a working mailbox the honest answer is "not set up", which says nothing about any account.
    if (!isMailConfigured()) {
      throw new HttpError(503, 'E-mail is not set up on this server. Ask your administrator to reset your password.')
    }
    const { email } = req.body
    const user = await prisma.user.findUnique({ where: { email } })
    if (user && user.status === 'Active') {
      const link = resetLink(signResetToken(user))
      if (link) {
        // Not awaited: the answer must not be slower for a real account than for an unknown one.
        sendNotice([user.email], buildResetMail({ user, link })).catch(() => {})
      } else {
        console.warn('[fleetmax] password reset: no APP_URL / FRONTEND_ORIGINS, cannot build the link')
      }
    }
    res.json({ data: { message: FORGOT_ANSWER } })
  })
)

const resetSchema = z.object({
  token: z.string().min(20, 'The link is incomplete').max(2000),
  password: z.string().min(PASSWORD_MIN_LENGTH, `The password must be at least ${PASSWORD_MIN_LENGTH} characters`).max(200),
})

router.post(
  '/reset-password',
  validate(resetSchema),
  asyncHandler(async (req, res) => {
    const { token, password } = req.body
    const payload = readResetToken(token)
    if (!payload) throw badRequest(BAD_LINK)
    const user = await prisma.user.findUnique({ where: { id: payload.sub } })
    if (!user || user.status !== 'Active' || !tokenMatches(payload, user)) throw badRequest(BAD_LINK)

    await prisma.user.update({
      where: { id: user.id },
      data: { passwordHash: await hashPassword(password), mustChangePassword: false },
    })
    // The confirmation goes to the address on file, so the real owner learns of a change made by someone else.
    sendNotice([user.email], buildChangedMail({ user })).catch(() => {})
    res.json({ data: { ok: true } })
  })
)

export default router
