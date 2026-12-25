import { IS_REAL } from './mode.js'
import { getUser } from './session.js'

/**
 * Whose last-known answers (utils/persistedCache.js) the app may read and write
 * right now: the signed-in user's id in real mode, null before sign-in (nothing
 * is kept or shown), and one fixed id in demo mode, which has a single shared
 * "account" and no sign-in.
 */
export const cacheUserId = () => (IS_REAL ? getUser()?.id ?? null : 'demo')
