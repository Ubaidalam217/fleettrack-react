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
