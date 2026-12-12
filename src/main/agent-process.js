const base = name => String(name || '').split(/[\\/]/).pop().replace(/\.(exe|cmd|ps1|bat)$/i, '').toLowerCase()

function matchesAgent(p, target) {
  const name = base(p.name)
  if (name === target) return true
  // npm shims commonly launch node.exe .../@vendor/<agent>/cli.js.
  if (!['node', 'bun', 'deno'].includes(name)) return false
  const command = (String(p.command || '') + ' ' + String(p.params || '')).toLowerCase().replace(/\\/g, '/')
  const script = command.split(/[\s"']+/).find(arg => /\.[cm]?js$/.test(arg))
  if (!script) return false
  const parts = script.split('/')
  const entry = parts.pop().replace(/\.[cm]?js$/, '')
  if (entry === target) return true
  // An ordinary node /projects/codex/setup.js must not count as the CLI.
  return ['cli', 'index', 'main'].includes(entry) &&
    parts.some(part => [target, target + '-cli', target + '-code', target + '-ai'].includes(part))
}

// A prompt, idle PTY, or echoed launch command alone does not prove the CLI
// is running. Require the requested executable beneath this session's shell.
export function hasAgentProcess(session, processes) {
  const executable = session.agentId?.startsWith('custom-')
    ? session.bootCommand?.match(/^(?:"([^"]+)"|'([^']+)'|(\S+))/)?.slice(1).find(Boolean)
    : session.agentId
  if (!executable || !session.pid) return false
  const target = base(executable)
  const parents = new Map(processes.map(p => [p.pid, p.parentPid]))
  return processes.some(p => {
    let parent = p.parentPid
    for (let depth = 0; parent && depth < 8; depth++) {
      if (parent === session.pid) return matchesAgent(p, target)
      parent = parents.get(parent)
    }
    return false
  })
}
