// MCP servers as each agent CLI stores them. Sush reads these files and
// changes them only through the CLI's own `mcp add` / `mcp remove`, so the
// CLI stays the one owner of its config.
import { existsSync, readFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

export const MCP_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/

export function mcpConfigPath(provider, env = process.env) {
  if (provider === 'claude') return env.CLAUDE_CONFIG_DIR ? join(env.CLAUDE_CONFIG_DIR, '.claude.json') : join(homedir(), '.claude.json')
  if (provider === 'codex') return join(env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml')
  return null
}

function server(name, raw = {}) {
  const url = typeof raw.url === 'string' ? raw.url : null
  return {
    name,
    transport: url ? (raw.type === 'sse' ? 'sse' : 'http') : 'stdio',
    command: typeof raw.command === 'string' ? raw.command : null,
    args: Array.isArray(raw.args) ? raw.args.map(String) : [],
    url,
    envKeys: raw.env && typeof raw.env === 'object' ? Object.keys(raw.env) : []
  }
}

// Claude: user-scope servers in .claude.json `mcpServers`.
export function parseClaudeMcp(text) {
  try {
    const servers = JSON.parse(text)?.mcpServers
    if (!servers || typeof servers !== 'object') return []
    return Object.entries(servers).map(([name, raw]) => server(name, raw))
  } catch { return [] }
}

// Codex: `[mcp_servers.<name>]` tables in config.toml. Only the keys Sush
// shows are read (strings and string arrays); env sub-tables give names only.
export function parseCodexMcp(text) {
  const out = new Map()
  let current = null
  let envOf = null
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.replace(/\s+#.*$/, '').trim()
    if (!line || line.startsWith('#')) continue
    const table = line.match(/^\[\s*mcp_servers\.(?:"([^"]+)"|([^".\]\s]+))(\.env)?\s*\]$/)
    if (table) {
      const name = table[1] ?? table[2]
      if (!out.has(name)) out.set(name, { env: {} })
      current = table[3] ? null : out.get(name)
      envOf = table[3] ? out.get(name) : null
      continue
    }
    if (line.startsWith('[')) { current = null; envOf = null; continue }
    const kv = line.match(/^([A-Za-z0-9_]+)\s*=\s*(.+)$/)
    if (!kv) continue
    if (envOf) { envOf.env[kv[1]] = true; continue }
    if (!current) continue
    const value = kv[2]
    if (value.startsWith('"')) current[kv[1]] = value.replace(/^"((?:[^"\\]|\\.)*)".*$/, '$1').replace(/\\(.)/g, '$1')
    else if (value.startsWith('[')) current[kv[1]] = [...value.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => m[1].replace(/\\(.)/g, '$1'))
    else if (kv[1] === 'env' && value.startsWith('{')) for (const m of value.matchAll(/([A-Za-z0-9_]+)\s*=/g)) current.env[m[1]] = true
  }
  return [...out].map(([name, raw]) => server(name, raw))
}

export function readMcpServers(provider, env = process.env) {
  const file = mcpConfigPath(provider, env)
  if (!file || !existsSync(file)) return []
  try {
    const text = readFileSync(file, 'utf8')
    return provider === 'claude' ? parseClaudeMcp(text) : parseCodexMcp(text)
  } catch { return [] }
}

// argv for the CLI's own add/remove. A stdio server is a command line; an
// http server is a URL (Claude only: Codex adds http servers by URL too).
export function mcpAddArgs(provider, { name, command = '', args = [], url = '' } = {}) {
  if (!MCP_NAME.test(String(name || ''))) return null
  const cleanArgs = (Array.isArray(args) ? args : []).map(String).filter(Boolean)
  if (url) {
    if (!/^https?:\/\//i.test(url)) return null
    return provider === 'claude' ? ['mcp', 'add', '-s', 'user', '--transport', 'http', name, url] : ['mcp', 'add', name, '--url', url]
  }
  if (!String(command).trim()) return null
  return provider === 'claude'
    ? ['mcp', 'add', '-s', 'user', name, '--', command, ...cleanArgs]
    : ['mcp', 'add', name, '--', command, ...cleanArgs]
}

export function mcpRemoveArgs(provider, name) {
  if (!MCP_NAME.test(String(name || ''))) return null
  return provider === 'claude' ? ['mcp', 'remove', '-s', 'user', name] : ['mcp', 'remove', name]
}

// The first argument cmd.exe would read as its own syntax, or null. Windows
// runs .cmd/.bat shims through cmd.exe /c, and %VAR% expands even inside
// quotes, so these cannot be escaped reliably.
export function cmdShimUnsafeArg(argv = []) {
  return argv.find(arg => /[&|<>^%!()"\r\n]/.test(String(arg))) ?? null
}
