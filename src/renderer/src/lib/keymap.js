// THE registry of app-owned keyboard chords. Two sides must agree on this
// list: App.jsx's window-level handlers (which perform the actions) and
// useTerminal's xterm key filter (which stops the same chords from reaching
// the PTY). They used to be two hand-maintained tables and drifted twice —
// Ctrl+Shift+H was blocked with no handler, Ctrl+Shift+E had a handler but
// leaked ^E into focused terminals. Change a chord? Change it HERE and in
// the matching App.jsx handler; the filter follows automatically.

// Ctrl(/Cmd) + key — no shift.
//   k Seducia · b panel · p palette · t new tab · w close tab · , settings
export const APP_CTRL = new Set(['k', 'b', 'p', 't', 'w', ','])

// Ctrl(/Cmd) + Shift + key.
//   n launcher · t reopen closed · z zen · b broadcast · m overview
//   s dictation · g grid · d duplicate · e power saver · f hunt overlay
//   y replay (not r: Electron's default menu binds Ctrl+Shift+R to Force Reload)
export const APP_CTRL_SHIFT = new Set(['n', 't', 'z', 'b', 'm', 's', 'g', 'd', 'e', 'f', 'y'])

// Does the app own this keydown? (Used by the terminal to decide what NOT to
// forward. Ctrl+Shift+C/V are deliberately absent — the terminal handles
// copy/paste itself before consulting this.)
// Nightly shell chords: Alt+1..5 switch mode, Ctrl+` toggles the terminal
// drawer. App-owned once the shell enables them; until then they go to the PTY.
let shellChords = false
export function setShellChords(enabled) { shellChords = !!enabled }

export function isAppChord(e) {
  if (e.key === 'F2') return true                                  // rename session
  const ctrl = e.ctrlKey || e.metaKey
  if (shellChords) {
    if (e.altKey && !ctrl && !e.shiftKey && /^[1-5]$/.test(e.key)) return true
    if (ctrl && !e.shiftKey && !e.altKey && e.key === '`') return true
  }
  if (!ctrl) return false
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  if (key === 'Tab') return true                                   // MRU switcher
  // AltGr reports as Ctrl+Alt, and is how many European layouts type a backslash.
  if (key === '\\') return !e.altKey                                    // split toggle (^\ is SIGQUIT — never forward)
  if (key === '?' || (e.shiftKey && key === '/')) return true      // shortcuts help
  if (e.shiftKey) return APP_CTRL_SHIFT.has(key) || key === 'Home' // Home = go home
  if (APP_CTRL.has(key)) return true
  if (!e.altKey && /^[1-9]$/.test(key)) return true                // jump to session
  if (key === 'PageDown' || key === 'PageUp') return true          // next/prev session
  if (key === '=' || key === '+' || key === '-' || key === '0') return true  // zoom
  return false
}
