// Live Map detail panel: which size it opens at.
//
// Client (2026-12): "the default console of tracking should stay down". So a
// first visit opens collapsed ('min', the tab strip stays visible). A user who
// opens it keeps it open: their last manual choice is remembered per browser.
// Only 'min' and 'normal' are remembered — 'max' is a temporary view, and the
// automatic fold-down on replay is never saved.

export const SHEET_MODE_KEY = 'ft-sheet-mode'
export const DEFAULT_SHEET_MODE = 'min'

export function loadSheetMode(storage) {
  try {
    const s = storage ?? localStorage
    const v = s.getItem(SHEET_MODE_KEY)
    if (v === 'min' || v === 'normal') return v
  } catch { /* private mode */ }
  return DEFAULT_SHEET_MODE
}

export function saveSheetMode(mode, storage) {
  if (mode !== 'min' && mode !== 'normal') return
  try {
    const s = storage ?? localStorage
    s.setItem(SHEET_MODE_KEY, mode)
  } catch { /* private mode */ }
}

// Height of the Live Map detail sheet, in vh. The upper bound is 60: at 80 the
// sheet left only ~97 px of the map. Heights saved above 60 come back as 60.
export const SHEET_MIN_VH = 20
export const SHEET_MAX_VH = 60
export const SHEET_DEFAULT_VH = 42

export function clampSheetVh(n, min = SHEET_MIN_VH, max = SHEET_MAX_VH) {
  const v = Number(n)
  if (!Number.isFinite(v) || v <= 0) return null
  return Math.min(max, Math.max(min, v))
}
