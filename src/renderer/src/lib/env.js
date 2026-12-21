export function unquoteEnvValue(value) {
  const trimmed = String(value ?? '').trim()
  if (trimmed.length >= 2) {
    const first = trimmed[0]
    const last = trimmed[trimmed.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1)
    }
  }
  return trimmed
}

// Quote only when the bare value would be read back differently. A value the
// user typed with its own quotes is left alone.
function quoteEnvValue(value, preferred = '') {
  const v = String(value ?? '')
  if (/^(["']).*\1$/.test(v)) return v
  if (!preferred && !/[\s#"'`]/.test(v)) return v
  const quote = [preferred, '"', "'"].find(q => q && !v.includes(q))
  return quote ? `${quote}${v}${quote}` : v
}

// Rebuild a .env file from its original lines and the edited pairs. Comments,
// blank lines and order survive, and a line whose value was not changed is
// kept exactly as written, quotes included. Keys removed in the editor go.
export function serializeEnv(rawLines, pairs) {
  const live = pairs.filter(p => p.key.trim())
  const byKey = new Map(live.map(p => [p.key.trim(), p]))
  const used = new Set()
  const out = []
  for (const line of rawLines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) { out.push(line); continue }
    const eq = line.indexOf('=')
    const key = eq < 0 ? trimmed : line.slice(0, eq).trim()
    if (!byKey.has(key)) continue
    used.add(key)
    const { value } = byKey.get(key)
    const written = eq < 0 ? '' : line.slice(eq + 1).trim()
    if (unquoteEnvValue(written) === value) { out.push(line); continue }
    const quote = unquoteEnvValue(written) !== written ? written[0] : ''
    out.push(`${key}=${quoteEnvValue(value, quote)}${line.endsWith('\r') ? '\r' : ''}`)
  }
  while (out.length && !out[out.length - 1].trim()) out.pop()
  for (const p of live) {
    if (!used.has(p.key.trim())) out.push(`${p.key.trim()}=${quoteEnvValue(p.value)}`)
  }
  return out.join('\n') + '\n'
}
