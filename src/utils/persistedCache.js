/**
 * The last good answers, kept on this device so a page can paint real figures
 * at once and refresh them quietly (the Dashboard's first paint).
 *
 * ── Rules ───────────────────────────────────────────────────────────────────
 *
 *  - One entry per (signed-in user id, name): `fleetmax.cache.v1:<userId>:<name>`.
 *    The user id is ALSO inside the stored payload and checked on every read, so
 *    a key copied or renamed by hand cannot show one account's data to another.
 *  - Every entry carries the time it was saved; a read takes a `maxAgeMs` and
 *    treats an older (or future-dated) entry as absent and removes it.
 *  - Capped: a value whose JSON is over `maxBytes` (2 MB) is not stored.
 *  - Never throws: private windows, a full quota and corrupt JSON all read as
 *    "nothing kept" and write as "not kept".
 *  - Nothing in here is a secret. Callers store only the figures a screen shows,
 *    never a token or a password. Signing out removes everything
 *    (clearPersisted), and signing in as another user removes the others'.
 *  - A copy is also held in memory (decoded), so a second page in the same visit
 *    does not parse the JSON again.
 */

const PREFIX = 'fleetmax.cache.v1:'
export const MAX_PERSIST_BYTES = 2 * 1024 * 1024

const memory = new Map() // `${userId}:${name}` -> { at, value }

function store() {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

const idOf = userId => (userId === null || userId === undefined || userId === '' ? null : String(userId))
const keyOf = (userId, name) => `${PREFIX}${userId}:${name}`

/**
 * Keep `value` (any JSON-able value) as `name`'s last result for `userId`.
 * `memoryValue` is what a read in this visit returns (the decoded form; defaults to `value`).
 * @returns {boolean} whether it reached storage
 */
export function writePersisted(userId, name, value, { memoryValue = value, maxBytes = MAX_PERSIST_BYTES, now = Date.now() } = {}) {
  const id = idOf(userId)
  if (id === null) return false
  memory.set(`${id}:${name}`, { at: now, value: memoryValue })
  const s = store()
  if (!s) return false
  try {
    const text = JSON.stringify({ v: 1, userId: id, at: now, value })
    if (text.length > maxBytes) {
      s.removeItem(keyOf(id, name))
      return false
    }
    s.setItem(keyOf(id, name), text)
    return true
  } catch {
    // Quota full or storage blocked: the screen works without it.
    return false
  }
}

/**
 * The last result of `name` for `userId`, or null when there is none, it is older
 * than `maxAgeMs`, it belongs to someone else or it cannot be read.
 * @param {(stored: any) => any} [decode]  turns the stored JSON back into the live shape
 * @returns {{ value: any, at: number } | null}
 */
export function readPersisted(userId, name, { maxAgeMs, decode = v => v, now = Date.now() } = {}) {
  const id = idOf(userId)
  if (id === null) return null
  const fresh = at => Number.isFinite(at) && at <= now + 60_000 && now - at <= maxAgeMs
  const held = memory.get(`${id}:${name}`)
  if (held) {
    if (fresh(held.at)) return { value: held.value, at: held.at }
    memory.delete(`${id}:${name}`)
  }
  const s = store()
  if (!s) return null
  const key = keyOf(id, name)
  try {
    const raw = s.getItem(key)
    if (!raw) return null
    const entry = JSON.parse(raw)
    if (!entry || entry.v !== 1 || String(entry.userId) !== id || !fresh(entry.at) || entry.value === undefined) {
      if (!entry || String(entry.userId) === id) s.removeItem(key)
      return null
    }
    const value = decode(entry.value)
    if (value === undefined) return null
    memory.set(`${id}:${name}`, { at: entry.at, value })
    return { value, at: entry.at }
  } catch {
    try { s.removeItem(key) } catch { /* nothing to remove */ }
    return null
  }
}

/** Remove one entry. */
export function removePersisted(userId, name) {
  const id = idOf(userId)
  if (id === null) return
  memory.delete(`${id}:${name}`)
  try { store()?.removeItem(keyOf(id, name)) } catch { /* nothing to remove */ }
}

/**
 * Remove every kept answer, except those of `exceptUserId` when given: on sign-out
 * (all), on sign-in and on a restored session (everyone else's).
 */
export function clearPersisted(exceptUserId = null) {
  const keep = idOf(exceptUserId)
  for (const k of [...memory.keys()]) if (keep === null || !k.startsWith(`${keep}:`)) memory.delete(k)
  const s = store()
  if (!s) return
  try {
    const stale = []
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i)
      if (k && k.startsWith(PREFIX) && (keep === null || !k.startsWith(`${PREFIX}${keep}:`))) stale.push(k)
    }
    for (const k of stale) s.removeItem(k)
  } catch {
    /* storage blocked: nothing was kept */
  }
}
