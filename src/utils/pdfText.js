/**
 * Text that jsPDF's built-in fonts can draw.
 *
 * The report PDFs use the standard Helvetica font, which only has the
 * WinAnsi characters (Latin-1 plus a few, like – — “ ” • € ™). jsPDF writes a
 * string holding ANY other character — the "ā" of a geocoded "Wishāh, Al Dhaid"
 * or an Arabic driver name — as UTF-16 bytes, and Helvetica draws every one of
 * them as junk, so the whole cell, not just that letter, comes out unreadable.
 *
 * pdfSafe keeps the text readable: accented Latin letters lose the accent
 * ("ā" → "a"), and a letter that still has no glyph (Arabic, Chinese…)
 * becomes "?". Drawing those scripts needs an embedded font.
 */

// The WinAnsi characters above Latin-1 that jsPDF maps for Helvetica.
const WIN_ANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ')

const drawable = ch => {
  const c = ch.codePointAt(0)
  return (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || ch === '\n' || ch === '\t' || WIN_ANSI_EXTRA.has(ch)
}

const COMBINING = /[̀-ͯ]/g

// Symbols the reports use that have a plain spelling.
const PLAIN = { '≥': '>=', '≤': '<=', '→': '->', '←': '<-', '−': '-', ' ': ' ', ' ': ' ', '​': '' }

/** `s` with every character Helvetica cannot draw replaced (see above). Non-strings pass through. */
export function pdfSafe(s) {
  if (typeof s !== 'string') return s
  let ok = true
  for (const ch of s) if (!drawable(ch)) { ok = false; break }
  if (ok) return s
  let out = ''
  for (const ch of s) {
    if (drawable(ch)) { out += ch; continue }
    if (ch in PLAIN) { out += PLAIN[ch]; continue }
    const base = ch.normalize('NFKD').replace(COMBINING, '')
    out += base && [...base].every(drawable) ? base : '?'
  }
  return out
}

const safeArg = t => (Array.isArray(t) ? t.map(pdfSafe) : pdfSafe(t))

/**
 * Makes a jsPDF document pass every string it draws or measures through
 * pdfSafe, so a builder needs no change at each doc.text call. Returns `doc`.
 */
export function withPdfSafeText(doc) {
  for (const name of ['text', 'splitTextToSize', 'getTextWidth', 'textWithLink']) {
    const fn = doc[name]
    if (typeof fn !== 'function') continue
    doc[name] = function (t, ...rest) { return fn.call(this, safeArg(t), ...rest) }
  }
  return doc
}
