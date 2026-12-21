import { hostname } from 'node:os'
import { fileURLToPath } from 'node:url'

const ESC = '\x1b'
const BEL = '\x07'
const MAX_OSC7_CHARS = 16_384

const shortHost = host => String(host || '').toLowerCase().split('.')[0]

// Most shells report file://HOSTNAME/path, which fileURLToPath rejects outside
// Windows. This machine's name means a local path; another machine's (an ssh
// session) says nothing about our filesystem. undefined: not a hosted URL.
function decodeHostedCwd(value) {
  if (process.platform === 'win32') return undefined
  let url
  try { url = new URL(value) } catch { return undefined }
  if (url.protocol !== 'file:' || !url.hostname) return undefined
  if (shortHost(url.hostname) !== shortHost(hostname())) return null
  try { return decodeURIComponent(url.pathname) } catch { return null }
}

function decodeCwd(value) {
  try { return fileURLToPath(value) }
  catch {
    const hosted = decodeHostedCwd(value)
    if (hosted !== undefined) return hosted
    try { return decodeURIComponent(value.replace(/^file:\/+/, '')) }
    catch { return null }
  }
}

// One parser per PTY, so an escape split across callbacks (including its
// terminator) is equivalent to the same complete escape in one callback.
// Plain terminal output is skipped in runs; only OSC 7 payload is retained.
export function createOsc7Parser({ maxChars = MAX_OSC7_CHARS } = {}) {
  let mode = 'text'
  let value = ''
  const boundary = /[\x07\x1b]/g
  return function parse(data) {
    const text = String(data ?? '')
    let cwd = null
    const finish = () => {
      if (value !== null) {
        const decoded = decodeCwd(value)
        if (decoded !== null) cwd = decoded
      }
      value = ''
      mode = 'text'
    }
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (mode === 'text') {
        const next = text.indexOf(ESC, i)
        if (next < 0) break
        i = next
        mode = 'escape'
        continue
      }
      if (mode === 'payload') {
        boundary.lastIndex = i
        const match = boundary.exec(text)
        const end = match ? match.index : text.length
        if (value !== null) value = end - i > maxChars - value.length ? null : value + text.slice(i, end)
        if (!match) break
        i = end
        if (match[0] === BEL) finish()
        else mode = 'end'
        continue
      }
      if (mode === 'end') {
        if (ch === '\\') { finish(); continue }
        // A non-ST escape aborts this malformed OSC and may begin a new one.
        value = ''
        mode = 'escape'
      }
      if (ch === ESC) mode = 'escape'
      else if (mode === 'escape' && ch === ']') mode = 'osc'
      else if (mode === 'osc' && ch === '7') mode = 'seven'
      else if (mode === 'seven' && ch === ';') { value = ''; mode = 'payload' }
      else mode = 'text'
    }
    return cwd
  }
}
