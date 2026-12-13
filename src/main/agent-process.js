const base = name => String(name || '').split(/[\\/]/).pop().replace(/\.(exe|cmd|ps1|bat)$/i, '').toLowerCase()

// Match package entry points, never just a folder or script named after
// a provider. Unknown wrappers fall back to manual draft recovery.
const entryPoints = new Map([
  ['codex', '/@openai/codex/bin/codex.js'],
  ['claude', '/@anthropic-ai/claude-code/cli.js'],
  ['gemini', '/@google/gemini-cli/dist/index.js'],
  ['opencode', '/node_modules/opencode-ai/bin/opencode']
])

// Node, Bun and Deno options that take their value as the next argument.
const VALUE_OPTIONS = new Set([
  '-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions',
  '--env-file', '--env-file-if-exists', '--inspect-port', '--title', '--input-type', '--watch-path',
  '--preload', '--config', '--cwd'
])

function matchesAgent(p, target) {
  const name = base(p.name)
  if (name === target) return true
  const entry = entryPoints.get(target)
  if (!entry || !['node', 'bun', 'deno'].includes(name)) return false
  // systeminformation can supply the command line together or split at
  // the executable. Only consider the script, never later user arguments.
  const command = [p.command, p.params].filter(Boolean).join(' ').trim().toLowerCase().replace(/\\/g, '/')
  const args = command.replace(/^(?:"[^"]*"|'[^']*'|\S+)\s+/, '')
  // Skip runtime options before the script: --no-warnings, --flag=value,
  // and options whose value is the next argument (-r dotenv/config).
  const tokens = args.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) || []
  let i = 0
  while (i < tokens.length && tokens[i].startsWith('-')) {
    if (tokens[i] === '--') { i++; break }
    i += VALUE_OPTIONS.has(tokens[i]) ? 2 : 1
  }
  const script = tokens[i]?.replace(/["']/g, '')
  return !!script && script.endsWith(entry)
}

// A prompt, idle PTY, or echoed launch command alone does not prove the CLI
// is running. Require the requested executable beneath this session's shell.
// Returns the matching process ID, or null.
export function findAgentProcess(session, processes) {
  const executable = session.agentId?.startsWith('custom-')
    ? session.bootCommand?.match(/^(?:"([^"]+)"|'([^']+)'|(\S+))/)?.slice(1).find(Boolean)
    : session.agentId
  if (!executable || !session.pid) return null
  const target = base(executable)
  const parents = new Map(processes.map(p => [p.pid, p.parentPid]))
  const match = processes.find(p => {
    let parent = p.parentPid
    for (let depth = 0; parent && depth < 8; depth++) {
      if (parent === session.pid) return matchesAgent(p, target)
      parent = parents.get(parent)
    }
    return false
  })
  return match?.pid ?? null
}

export function hasAgentProcess(session, processes) {
  return findAgentProcess(session, processes) !== null
}

// Signal 0 checks existence without touching the process. EPERM means it
// exists but belongs to someone else, which still counts as alive.
export function processAlive(pid, kill = process.kill) {
  if (!pid) return false
  try { kill(pid, 0); return true } catch (err) { return err?.code === 'EPERM' }
}
