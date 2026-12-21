// Pure Seducia helpers — intent parsing, agent resolution, session summaries.
// Extracted so the orb, the docked panel, and the voice loop share one brain.
import { allAgents, agentById } from './agents'

export const GATHER_THOUGHTS_PROMPT = [
  'Gather thoughts with me before anyone writes code.',
  'Infer what I am probably trying to achieve, then ask the sharpest clarifying questions.',
  'Be direct and skeptical: call out weak assumptions, contradictions, missing success criteria, and hidden scope.',
  'Do not flatter me. Do not shame, manipulate, or gaslight. Challenge the plan with evidence and better options.',
  'End with a compact recommended next action.'
].join(' ')

export function pathLabel(cwd) {
  if (!cwd) return 'this directory'
  const trimmed = String(cwd).replace(/[\\/]+$/, '')
  return trimmed.split(/[\\/]/).filter(Boolean).pop() || trimmed
}

export const SYNONYMS = {
  shell: ['terminal', 'shell', 'pwsh', 'powershell', 'bash'],
  claude: ['claude'],
  codex: ['codex'],
  gemini: ['gemini'],
  opencode: ['opencode', 'open code']
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function wordsForAgent(agent) {
  const base = [
    agent.id,
    agent.label,
    agent.mono,
    agent.command,
    ...(SYNONYMS[agent.id] || [])
  ]
  return base
    .filter(Boolean)
    .flatMap(value => String(value).toLowerCase().split(/[|,&]+/))
    .map(value => value.replace(/^custom-/, '').trim())
    .filter(Boolean)
}

export function agentIdFromToken(token) {
  const t = String(token || '').toLowerCase().trim()
  if (!t) return null
  if (['all', 'everyone', 'everybody', 'them', 'agents', 'team'].includes(t)) return 'all'
  const agents = allAgents().map(agent => ({ id: agent.id, names: wordsForAgent(agent) }))
  // An exact name wins anywhere in the list, so "codex" is never caught by an
  // earlier agent's prefix.
  for (const { id, names } of agents) if (names.includes(t)) return id
  // Prefix matches ("claudes", "geminis") use real names only: one- and
  // two-letter monograms ("C", "G") would make every c- or g- word Claude or
  // Gemini. The longest matching name wins.
  let best = null
  for (const { id, names } of agents) {
    for (const n of names) {
      if (n.length >= 3 && t.startsWith(n) && (!best || n.length > best.len)) best = { id, len: n.length }
    }
  }
  return best?.id ?? null
}

// Target = 'all', an agent id (claude/codex/...), or a SESSION LABEL like
// "Claude Code 2" — so "tell Claude Code 2 to fix it" reaches exactly that
// session, not every claude. Label matching is case-insensitive, exact first
// then substring.
export function runningTargets(tabs, target) {
  const live = tabs.filter(t => t.status !== 'exited')
  if (target === 'all') return live
  const byAgent = live.filter(t => (t.agentId || 'shell') === target)
  if (byAgent.length) return byAgent
  const q = String(target || '').toLowerCase().trim()
  if (!q) return []
  const exact = live.filter(t => (t.label || '').toLowerCase() === q)
  if (exact.length) return exact
  return live.filter(t => (t.label || '').toLowerCase().includes(q))
}

export function targetName(id) {
  if (id === 'all') return 'agents'
  return agentById(id)?.label || id
}

export function describeSessions(tabs) {
  const running = tabs.filter(t => t.status !== 'exited')
  if (!running.length) return "Nothing is running yet. Tell me what to launch -- e.g. 'build team here' or '3 claude'."
  const byAgent = new Map()
  running.forEach(t => {
    const id = t.agentId || 'shell'
    if (!byAgent.has(id)) byAgent.set(id, [])
    byAgent.get(id).push(t)
  })
  const parts = [...byAgent.entries()].map(([id, list]) => `${list.length}x ${agentById(id)?.label || 'Terminal'}`)
  const groups = [...new Set(running.map(t => t.groupLabel).filter(Boolean))]
  const groupNote = groups.length ? ` across ${groups.length} workspace${groups.length === 1 ? '' : 's'} (${groups.slice(0, 3).join(', ')}${groups.length > 3 ? ', ...' : ''})` : ''
  return `${running.length} session${running.length === 1 ? '' : 's'} live${groupNote}: ${parts.join(', ')}. Say "tell claude ..." to prompt one, "review workspace" to read output, or "focus codex" to jump to it.`
}

export function buildTeam() {
  return [
    { ...agentById('claude'), command: 'claude', label: 'Builder', count: 1 },
    { ...agentById('codex'), command: 'codex', label: 'Reviewer', count: 1 },
    { ...agentById('gemini'), command: 'gemini', label: 'Scout', count: 1 }
  ].filter(a => a.id)
}

export function resolveDir(token, dirs, activeCwd) {
  const t = String(token || '').trim().replace(/^["']|["']$/g, '')
  if (!t) return activeCwd || null
  if (/[\\/:]/.test(t)) return t
  const lower = t.toLowerCase()
  const hit =
    dirs.find(d => pathLabel(d.cwd).toLowerCase() === lower) ||
    dirs.find(d => (d.label || '').toLowerCase() === lower)
  return hit ? hit.cwd : t
}

// Deterministic fallback intent parser (used when no AI provider is configured).
export function parseIntent(input, activeCwd, dirs = []) {
  const raw = input.trim()
  const text = raw.toLowerCase()

  const rename = raw.match(/^\s*(?:rename\s+(?:this\s+)?workspace|name\s+(?:this\s+)?workspace)\s+(?:to\s+)?(.+)$/i)
  if (rename?.[1]?.trim()) {
    return { type: 'rename-workspace', name: 'this', to: rename[1].trim().slice(0, 48) }
  }

  if (/\b(?:close|stop|shut down)\s+(?:this\s+)?(?:workspace|crew|team)\b/.test(text)) {
    return { type: 'close-workspace', name: 'this' }
  }

  if (/^(?:status|sitrep|report)\b/.test(text) ||
      /\b(?:what|who)(?:'s| is| are)?\s+(?:running|on|up|going|live|active|here)\b/.test(text) ||
      /\blist\s+(?:sessions|agents|swarm)\b/.test(text)) {
    return { type: 'status' }
  }

  if (/\b(?:review|read|check|inspect)\s+(?:the\s+)?(?:workspace|agents|sessions|crew|team|output)\b/.test(text) ||
      /\bwhat\s+did\s+(?:they|the agents)\s+(?:do|say|finish)\b/.test(text)) {
    return { type: 'read-output', target: 'all' }
  }

  if (/\b(gather thoughts|gather my thoughts|what am i trying|what am i actually trying|ask questions|clarify intent|challenge claude|hard questions)\b/.test(text)) {
    return { type: 'prompt', target: 'claude', text: GATHER_THOUGHTS_PROMPT }
  }

  const colon = raw.match(/^\s*([a-z][a-z ]*?)\s*:\s*(.+)$/i)
  if (colon) {
    const id = agentIdFromToken(colon[1])
    if (id) return { type: 'prompt', target: id, text: colon[2].trim() }
  }
  const verb = raw.match(/^\s*(?:tell|ask|prompt|send(?:\s+to)?|message|dm|have)\s+([a-z]+)\s+(.+)$/i)
  if (verb) {
    const id = agentIdFromToken(verb[1])
    if (id) {
      const text2 = verb[2].trim().replace(/^(?:to|that|:)\s+/i, '')
      if (text2) return { type: 'prompt', target: id, text: text2 }
    }
  }
  const bc = raw.match(/^\s*(?:broadcast|announce|tell everyone|tell all)\s+(.+)$/i)
  if (bc) return { type: 'prompt', target: 'all', text: bc[1].trim() }

  const focus = raw.match(/^\s*(?:focus(?:\s+on)?|switch to|switch|go to|jump to|show me)\s+([a-z]+)\s*$/i)
  if (focus) {
    const id = agentIdFromToken(focus[1])
    if (id) return { type: 'focus', target: id }
  }

  let cwd = activeCwd || null
  const inMatch = raw.match(/\b(?:in|into|at)\s+(.+)$/i)
  if (inMatch) cwd = resolveDir(inMatch[1], dirs, activeCwd)
  if (/\b(here|current|this dir|this directory|this folder)\b/.test(text)) cwd = activeCwd || cwd

  if (/\b(team|squad|crew)\b/.test(text)) {
    return { type: 'launch', cwd, groupLabel: `${pathLabel(cwd)} team`, agents: buildTeam() }
  }

  const agents = []
  for (const agent of allAgents()) {
    // Monograms ("C", "G") would turn `ls -c` or `cd C:\\foo` into a launch.
    const names = wordsForAgent(agent).filter(name => name.length >= 3)
    let count = 0
    for (const name of names) {
      const needle = escapeRegex(name)
      const before = raw.match(new RegExp(`(\\d+)\\s*(?:x|×)?\\s*${needle}\\b`, 'i'))
      const after = raw.match(new RegExp(`\\b${needle}\\s*(?:x|×)\\s*(\\d+)`, 'i'))
      if (before) count = Math.max(count, parseInt(before[1], 10) || 0)
      else if (after) count = Math.max(count, parseInt(after[1], 10) || 0)
      else if (new RegExp(`\\b${needle}\\b`, 'i').test(raw)) count = Math.max(count, 1)
    }
    if (count > 0) agents.push({ ...agent, count })
  }
  if (agents.length) return { type: 'launch', cwd, agents }

  if (/\b(launch|swarm|new session|session|sessions|open launcher|launcher)\b/.test(text)) {
    return { type: 'open-launcher' }
  }
  return { type: 'run', input: raw }
}

export function summarize(agents) {
  return agents.map(a => `${a.count}x ${a.label}`).join(', ')
}
