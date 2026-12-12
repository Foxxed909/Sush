import { join } from 'path'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs'

// Keep live tails and the most recently persisted workspaces bounded. Parse
// escape sequences across PTY chunks: chunk boundaries are not text boundaries.
const MAX_CHARS = 60_000
const MAX_SAVED = 40
const RESTORE_CHARS = 6_000
const HANDOFF_CHARS = 2_400
const ESC = '\x1b'

function stripChunk(entry, data) {
  const text = String(data ?? '')
  let out = ''
  let mode = entry.mode
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    const code = text.charCodeAt(i)
    if (mode === 'text') {
      const next = text.indexOf(ESC, i)
      if (next < 0) { out += text.slice(i); break }
      out += text.slice(i, next)
      i = next
      mode = 'escape'
      continue
    }
    // Control strings are discarded without accumulating their payload. OSC
    // accepts BEL as well as ST (ESC backslash); other strings accept ST only.
    if (mode === 'osc' || mode === 'string') {
      if (mode === 'osc' && ch === '\x07') mode = 'text'
      else if (ch === ESC) mode = 'string-end'
      continue
    }
    if (mode === 'string-end') {
      if (ch === '\\') { mode = 'text'; continue }
      // A new escape aborts a malformed control string.
      mode = 'escape'
    }
    if (ch === ESC) { mode = 'escape'; continue }
    if (mode === 'escape') {
      if (ch === '[') { mode = 'csi'; continue }
      if (ch === ']') { mode = 'osc'; continue }
      if ('PX^_'.includes(ch)) { mode = 'string'; continue }
      if (code >= 0x20 && code <= 0x2f) { mode = 'intermediate'; continue }
      mode = 'text'
      if (code >= 0x30 && code <= 0x7e) continue
    } else if (mode === 'csi') {
      if (code >= 0x20 && code <= 0x3f) continue
      mode = 'text'
      if (code >= 0x40 && code <= 0x7e) continue
    } else if (mode === 'intermediate') {
      if (code >= 0x20 && code <= 0x2f) continue
      mode = 'text'
      if (code >= 0x30 && code <= 0x7e) continue
    }
    // Preserve the non-escape character that terminates a malformed sequence.
    out += ch
  }
  entry.mode = mode
  return out
}

export class ScrollbackStore {
  constructor(userDataDir) {
    this.file = join(userDataDir, 'sush-scrollback.json')
    this.live = new Map()
    this.saved = new Map()
    this._writeTimer = null
    try {
      if (!existsSync(userDataDir)) mkdirSync(userDataDir, { recursive: true })
      if (existsSync(this.file)) {
        const data = JSON.parse(readFileSync(this.file, 'utf8'))
        for (const [k, v] of Object.entries(data || {}).slice(-MAX_SAVED)) this._remember(k, String(v))
      }
    } catch {}
  }

  attach(tabId, restoreKey, { persist = true } = {}) {
    this.live.set(tabId, { key: restoreKey || null, text: '', persist: persist !== false, mode: 'text' })
  }

  append(tabId, data) {
    const entry = this.live.get(tabId)
    if (!entry) return
    entry.text = (entry.text + stripChunk(entry, data)).slice(-MAX_CHARS)
  }

  restoreFor(restoreKey) {
    if (!restoreKey) return null
    const text = this.saved.get(restoreKey)
    return text ? text.slice(-RESTORE_CHARS).trimStart() : null
  }

  tail(tabId, chars = HANDOFF_CHARS) {
    return this.live.get(tabId)?.text.slice(-chars).trimStart() ?? ''
  }

  _remember(key, text) {
    this.saved.delete(key)
    this.saved.set(key, text.slice(-MAX_CHARS))
    if (this.saved.size > MAX_SAVED) this.saved.delete(this.saved.keys().next().value)
  }

  persist(tabId, { keepOpen = false } = {}) {
    const entry = this.live.get(tabId)
    if (!keepOpen) this.live.delete(tabId)
    if (!entry || !entry.persist || !entry.key || !entry.text.trim()) return
    this._remember(entry.key, entry.text)
    // A later close must not overwrite a newer session sharing this key.
    if (keepOpen) entry.persist = false
    this._scheduleWrite()
  }

  _writeSnapshot() {
    try {
      writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.saved)), 'utf8')
    } catch {}
  }

  _scheduleWrite() {
    if (this._writeTimer) return
    this._writeTimer = setTimeout(() => {
      this._writeTimer = null
      this._writeSnapshot()
    }, 1500)
  }

  // Search the same case-insensitive lines as before, without allocating all
  // lines of every tail even when the first few already satisfy the hit cap.
  search(term, { maxPerSession = 8, includeSaved = true, savedKeyPrefix = null } = {}) {
    const q = String(term ?? '').trim().toLowerCase()
    if (!q) return []
    const scan = (text) => {
      const hits = []
      for (let start = 0, line = 1; start <= text.length && hits.length < maxPerSession; line++) {
        const newline = text.indexOf('\n', start)
        const end = newline < 0 ? text.length : newline
        const value = text.slice(start, end)
        if (value.toLowerCase().includes(q)) hits.push({ line, text: value.trim().slice(0, 200) })
        if (newline < 0) break
        start = end + 1
      }
      return hits
    }

    const out = []
    const liveKeys = new Set()
    for (const [tabId, entry] of this.live) {
      if (savedKeyPrefix && entry.key && !String(entry.key).startsWith(savedKeyPrefix)) continue
      if (entry.key) liveKeys.add(entry.key)
      if (!entry.text) continue
      const hits = scan(entry.text)
      if (hits.length) out.push({ tabId, lines: hits })
    }

    if (includeSaved) {
      for (const [key, text] of this.saved) {
        if (savedKeyPrefix && !String(key).startsWith(savedKeyPrefix)) continue
        if (!text || liveKeys.has(key)) continue
        const hits = scan(text)
        if (hits.length) out.push({ key, saved: true, lines: hits })
      }
    }
    return out
  }

  flush() {
    for (const tabId of this.live.keys()) this.persist(tabId)
    if (this._writeTimer) { clearTimeout(this._writeTimer); this._writeTimer = null }
    this._writeSnapshot()
  }
}
