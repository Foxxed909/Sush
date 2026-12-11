// Listening TCP ports, from whichever tool the system has: `ss` or `lsof` on
// Linux, `lsof` on macOS, `netstat` and `tasklist` on Windows. Each parser
// returns { port, address, pid, process, protocol } like the Electron
// build's systeminformation-based list.

// "127.0.0.1:8080", "[::1]:8080", "*:3000", "0.0.0.0:22" -> [address, port]
export function splitHostPort(value) {
  const text = String(value ?? '').trim()
  const at = text.lastIndexOf(':')
  if (at < 0) return null
  const port = text.slice(at + 1)
  if (!/^\d+$/.test(port)) return null
  const address = text.slice(0, at).replace(/^\[|\]$/g, '').replace(/%.*$/, '') || '*'
  return [address, port]
}

// `ss -ltnpH`: State Recv-Q Send-Q Local Peer Process
// LISTEN 0 4096 127.0.0.1:631 0.0.0.0:* users:(("cupsd",pid=812,fd=7))
export function parseSs(text) {
  const out = []
  for (const line of String(text ?? '').split('\n')) {
    const cols = line.trim().split(/\s+/)
    if (cols.length < 5 || cols[0] !== 'LISTEN') continue
    const hp = splitHostPort(cols[3])
    if (!hp) continue
    const proc = /\("([^"]*)",pid=(\d+)/.exec(line)
    out.push({ port: hp[1], address: hp[0], pid: proc ? Number(proc[2]) : null, process: proc ? proc[1] : '', protocol: 'tcp' })
  }
  return out
}

// `lsof -nP -iTCP -sTCP:LISTEN -F pcn`: one field per line, p (pid) and c
// (command) start a process, each n is one of its sockets.
export function parseLsof(text) {
  const out = []
  let pid = null
  let name = ''
  for (const line of String(text ?? '').split('\n')) {
    const tag = line[0]
    const value = line.slice(1).trim()
    if (tag === 'p') { pid = Number(value) || null; name = '' }
    else if (tag === 'c') name = value
    else if (tag === 'n') {
      const hp = splitHostPort(value)
      if (hp) out.push({ port: hp[1], address: hp[0], pid, process: name, protocol: 'tcp' })
    }
  }
  return out
}

// `netstat -ano -p TCP`:   TCP    0.0.0.0:135    0.0.0.0:0    LISTENING    1044
// Names come from `tasklist /FO CSV /NH`: "svchost.exe","1044","Services","0","12,345 K"
export function parseNetstat(text, tasklist = '') {
  const names = new Map()
  for (const line of String(tasklist ?? '').split('\n')) {
    const m = /^"([^"]*)","(\d+)"/.exec(line.trim())
    if (m) names.set(Number(m[2]), m[1])
  }
  const out = []
  for (const line of String(text ?? '').split('\n')) {
    const cols = line.trim().split(/\s+/)
    if (cols.length < 5 || cols[0].toUpperCase() !== 'TCP' || !/^LISTEN/i.test(cols[3])) continue
    const hp = splitHostPort(cols[1])
    if (!hp) continue
    const pid = Number(cols[4]) || null
    out.push({ port: hp[1], address: hp[0], pid, process: (pid && names.get(pid)) || '', protocol: 'tcp' })
  }
  return out
}

// One row per port, lowest first, as the Port Manager shows them.
export function uniquePorts(rows) {
  const seen = new Set()
  const out = []
  for (const row of rows) {
    if (!row.port || seen.has(row.port)) continue
    seen.add(row.port)
    out.push(row)
  }
  return out.sort((a, b) => Number(a.port) - Number(b.port))
}
