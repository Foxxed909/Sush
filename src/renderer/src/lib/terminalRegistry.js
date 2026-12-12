// Live xterm instances by tab id, so app-level UI (the Nightly composer) can
// hand a message to a terminal the way a real paste would.
//
// Why this exists: writing `line1\nline2\r` straight to the PTY makes an
// agent TUI read the raw newline as Enter, so a multi-line message is sent as
// separate prompts. xterm's own paste() wraps the text in bracketed-paste
// markers when (and only when) the running program asked for them, and
// converts newlines the way a terminal should.
const terminals = new Map()
const composerPastes = new WeakSet()

// xterm emits onData synchronously during paste. Composer submissions are
// addressed to one agent, unlike interactive keyboard and clipboard input.
export function isComposerPaste(term) {
  return composerPastes.has(term)
}

export function registerTerminal(tabId, term) {
  if (tabId && term) terminals.set(tabId, term)
}

export function unregisterTerminal(tabId, term) {
  // Only drop our own entry: a remount may already have registered a new one.
  if (terminals.get(tabId) === term) terminals.delete(tabId)
}

// Paste `text` as one block, then press Enter shortly after so the TUI has
// consumed the paste first. Returns false when the terminal isn't mounted
// (caller falls back to raw input).
export function pasteAndSubmit(tabId, text, sendEnter, { delayMs = 40, schedule = setTimeout } = {}) {
  const term = terminals.get(tabId)
  if (!term || typeof term.paste !== 'function') return false
  composerPastes.add(term)
  try { term.paste(String(text)) } finally { composerPastes.delete(term) }
  // The original terminal may have closed or been replaced before the timer.
  schedule(() => { if (terminals.get(tabId) === term) sendEnter?.() }, delayMs)
  return true
}

export function isMultiline(text) {
  return /\r|\n/.test(String(text ?? '').replace(/[\r\n]+$/, ''))
}

// Last `lines` rows of a live terminal's buffer as plain text ('' if unmounted).
export function terminalTail(tabId, lines = 20) {
  const term = terminals.get(tabId)
  const buffer = term?.buffer?.active
  if (!buffer) return ''
  const end = buffer.baseY + buffer.cursorY
  const out = []
  for (let y = Math.max(0, end - lines + 1); y <= end; y++) {
    out.push(buffer.getLine(y)?.translateToString(true) ?? '')
  }
  return out.join('\n')
}

// The shell, not the agent, is in front: the CLI was missing or exited at
// launch. Typing a brief now would run prose as shell commands.
export function agentFailedToStart(tail) {
  return /command not found|is not recognized as (an internal|the name of)|No such file or directory|not found in PATH|cannot find|CommandNotFoundException|exited with code [1-9]/i.test(String(tail || ''))
}
