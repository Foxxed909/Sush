import { emitKeypressEvents } from 'node:readline'
import { focusPane } from './pane.mjs'
import { relative, isAbsolute, sep, resolve } from 'node:path'
import { homedir } from 'node:os'
import { ACCENT, MUTED, logoLines } from './logo.mjs'
import { bold, center, padEnd, paint, reset, screen, truncate } from './ansi.mjs'
import { AGENTS, agentById, modelLabel } from './agents.mjs'
import { listTerminal, readDesktop } from './crew.mjs'
import { sessionInsight } from './transcripts.mjs'
import { notify } from './notify.mjs'
import { usageRunway, runwayLabel } from '../../src/renderer/src/lib/usageRunway.mjs'

// The live board: every agent in this folder (or everywhere, with --all),
// from the terminal registry and the desktop app, with a pilot light each.

const TONE = {
  working: { colour: ACCENT, label: 'Working' },
  waiting: { colour: '#ffcb6b', label: 'Needs you' },
  idle: { colour: '#8f8396', label: 'Idle' },
  running: { colour: '#c9b3c2', label: 'Running' },
  done: { colour: '#5fd3a8', label: 'Done' },
  error: { colour: '#ff6b81', label: 'Stopped' },
  limit: { colour: '#ff9f43', label: 'Limit' }
}
const DESKTOP_STATE = { waiting: 'waiting', working: 'working', booting: 'working', idle: 'idle', done: 'done', error: 'error' }

const shortPath = p => {
  const h = homedir()
  return p && p.startsWith(h) ? '~' + p.slice(h.length) : (p || '')
}
const ago = (t, now) => {
  const s = Math.max(0, Math.round((now - t) / 1000))
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`
}

// Gather rows (pure-ish: inputs injectable for tests).
export function gather({ cwd = process.cwd(), all = false, now = Date.now(), terminal = listTerminal(), desktop = readDesktop(), insight = sessionInsight } = {}) {
  const here = resolve(cwd)
  const inFolder = p => {
    if (all || !p) return all
    const rel = relative(here, p)
    return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
  }
  const rows = []
  for (const r of terminal) {
    if (!inFolder(r.cwd)) continue
    let state = r.endedAt ? (r.exitCode ? 'error' : 'done') : 'running'
    let last = ''
    if (!r.endedAt && (r.agent === 'claude' || r.agent === 'codex')) {
      const info = insight(r.agent, r.cwd, { since: (r.startedAt || 0) - 60e3, now })
      if (info) { state = info.state; last = info.lastText }
    }
    rows.push({ id: r.id, source: 'terminal', pane: r.pane, wrapperPid: r.wrapperPid, agent: r.agent, label: r.label || agentById(r.agent)?.label || r.agent, model: r.model, cwd: r.cwd, state, last, since: r.startedAt, ended: !!r.endedAt })
  }
  for (const s of desktop?.sessions || []) {
    if (!inFolder(s.cwd)) continue
    rows.push({ id: `d:${s.id}`, source: 'desktop', agent: s.agentId || 'shell', label: s.label || 'Session', model: s.model, cwd: s.cwd, state: s.limited ? 'limit' : (DESKTOP_STATE[s.state] || 'idle'), last: s.last || '', since: s.startedAt || now, ended: false })
  }
  const order = { waiting: 0, limit: 1, error: 2, working: 3, running: 4, idle: 5, done: 6 }
  rows.sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9) || (b.since || 0) - (a.since || 0))
  // Usage runway from the desktop app's samples.
  const usage = (desktop?.usage || []).map(u => {
    const runway = Number.isFinite(u.pct) && u.pct < (u.guardPct ?? 80) ? usageRunway(u.samples || [], u.guardPct ?? 80, { now }) : null
    return { ...u, runway }
  })
  return { rows, usage, desktopOn: !!desktop }
}

const needsAttention = row => ['waiting', 'limit', 'error'].includes(row.state)

export function boardSelection(rows, id, step = 0, attention = false) {
  const visible = attention ? rows.filter(needsAttention) : rows
  const current = Math.max(0, visible.findIndex(r => r.id === id))
  const index = Math.max(0, Math.min(visible.length - 1, current + step))
  return { rows: visible, selected: visible[index] }
}

export function renderBoard({ rows, usage, desktopOn }, {
  cols = 100, rows: height = 30, cwd = process.cwd(), all = false, frame = 0,
  now = Date.now(), selectedId, attention = false, message = '', snapshot = false
} = {}) {
  const out = []
  const scope = all ? 'every folder' : shortPath(cwd)
  const index = rows.findIndex(r => r.id === selectedId)
  const selected = rows[index]
  const position = selected ? (index + 1) + '/' + rows.length + '  ' : ''
  const heading = paint(ACCENT, bold(attention ? 'Needs attention' : 'Crew board')) + '  ' + paint(MUTED, position + scope)
  if (height >= 17 && cols >= 65) {
    const logo = logoLines()
    out.push('  ' + logo[0], '  ' + logo[1] + '   ' + heading, '  ' + logo[2], '')
  } else if (height >= 4) out.push('  ' + heading)
  const counts = ['waiting', 'limit', 'error', 'working', 'running', 'idle', 'done'].map(k => [k, rows.filter(r => r.state === k).length]).filter(([, n]) => n)
  if (height >= 7 && rows.length) {
    out.push('  ' + counts.map(([k, n]) => paint(TONE[k].colour, '● ' + n + ' ' + TONE[k].label.toLowerCase())).join('   ') + (desktopOn ? paint(MUTED, '   · desktop connected') : ''))
    if (height >= 12) out.push('')
  }
  if (!rows.length) {
    out.push(paint(MUTED, attention ? '  No sessions need attention. Press n to see all.' : '  No agents here. Try sush crew claude codex "…"'))
  }
  const footer = []
  if (!snapshot) {
    if (message && height >= 3) footer.push(paint('#ffcb6b', '  ' + message))
    const hints = cols < 44 ? '↑↓ ↵ jump  n  a  q quit' : cols < 72 ? '↑↓ move  ↵ jump  n filter  a scope  q quit'
      : '↑↓ move   Enter jump   n ' + (attention ? 'show all' : 'attention') + '   a ' + (all ? 'this folder' : 'all folders') + '   q quit   r refresh'
    footer.push(paint(MUTED, '  ' + hints))
  }
  // Reserve room for the selection, usage alerts and keys before paging rows.
  const details = []
  if (selected && height >= 8) {
    details.push('  ' + paint(ACCENT, selected.source === 'desktop' ? 'Desktop' : selected.pane ? 'tmux ' + selected.pane.id : 'Terminal') + paint(MUTED, '  ·  ' + shortPath(selected.cwd)))
    if (selected.last && height >= 10) details.push('  ' + paint('#c9b3c2', selected.last.replace(/\s+/g, ' ')))
  }
  const space = Math.max(1, height - out.length - footer.length - details.length)
  const soon = usage.filter(u => u.runway != null && u.runway <= 15)
  const reserve = Math.min(Math.floor(space / 2), usage.length + 1 + 2 * soon.length)
  const capacity = snapshot ? rows.length : Math.max(1, space - (usage.length ? reserve : 0))
  const start = Math.max(0, Math.min(index - Math.floor(capacity / 2), rows.length - capacity))
  const nameWidth = cols < 64 ? Math.max(5, Math.min(16, cols - 16)) : 18
  for (const r of rows.slice(start, start + capacity)) {
    const tone = TONE[r.state] || TONE.idle
    const pilotColour = r.state === 'working' ? (frame % 2 ? '#ffb3d0' : ACCENT) : tone.colour
    const a = agentById(r.agent)
    const active = r === selected
    const name = (a ? paint(a.colour, a.glyph) : ' ') + ' ' + paint(active ? ACCENT : '#f5eef3', truncate(r.label, nameWidth - 2))
    const model = r.model ? modelLabel(r.agent, r.model) : ''
    let line = (active ? paint(ACCENT, '› ') : '  ') + paint(pilotColour, '▌') + ' ' + padEnd(name, nameWidth) + ' ' + padEnd(paint(tone.colour, tone.label), 11)
    if (cols >= 64) line += padEnd(paint('#c9b3c2', truncate(model, 17)), 18)
    if (cols >= 44) line += padEnd(paint(MUTED, ago(r.since || now, now)), 6) + paint(MUTED, r.source === 'desktop' ? 'app' : 'term')
    if (all) line += '  ' + paint(MUTED, shortPath(r.cwd))
    out.push(line)
    if (snapshot && r.last) out.push('      ' + paint('#8f8396', r.last.replace(/\s+/g, ' ')))
  }
  out.push(...details)
  // Usage + hand-off before the limit.
  if (usage.length) {
    out.push('')
    for (const u of usage) {
      const bar = Math.max(0, Math.min(20, Math.round((u.pct || 0) / 5)))
      const guardAt = Math.round((u.guardPct ?? 80) / 5)
      const meter = Array.from({ length: 20 }, (_, i) => (i === guardAt ? paint('#ffcb6b', '┃') : i < bar ? paint(ACCENT, '█') : paint('#3a2433', '░'))).join('')
      out.push(`  ${paint('#c9b3c2', padEnd(`${u.providerLabel || u.provider} · ${u.label}`, 26))} ${meter} ${paint('#f5eef3', `${u.pct ?? '—'}%`)}  ${u.runway != null ? paint(u.runway <= 15 ? '#ffcb6b' : MUTED, `at this pace ${runwayLabel(u.runway, u.guardPct ?? 80)}`) : ''}`)
    }
  }
  for (const u of soon) {
    const other = AGENTS.find(a => a.id !== u.provider)?.id || 'codex'
    out.push('')
    out.push('  ' + paint('#ffcb6b', '◆ ') + paint('#f5eef3', `${u.label} reaches ${u.guardPct ?? 80}% in ~${u.runway} min.`) + paint(MUTED, ' Hand off before it does: ') + paint(ACCENT, `sush handoff ${other}`))
  }
  if (!snapshot) {
    out.length = Math.min(out.length, Math.max(0, height - footer.length))
    while (out.length < height - footer.length) out.push('')
    out.push(...footer)
  }
  return out.map(line => truncate(line, cols)).join('\n')
}

// Notification rules: tell the user once when something starts needing them.
export function transitions(prev, rows) {
  const alerts = []
  for (const r of rows) {
    const before = prev.get(r.id)
    if (before && before !== r.state && (r.state === 'waiting' || r.state === 'limit' || r.state === 'error')) alerts.push(r)
    if (before && before !== 'done' && r.state === 'done') alerts.push(r)
  }
  return alerts
}

export async function runBoard({ all = false, cwd = process.cwd(), once = false } = {}) {
  let showAll = all
  let frame = 0
  const prev = new Map()
  const notifiedUsage = new Set()
  let attention = false, selectedId = null, message = ''
  let view = boardSelection([], null)
  let data
  const draw = () => {
    view = boardSelection(data.rows, selectedId, 0, attention)
    selectedId = view.selected?.id
    const text = renderBoard({ ...data, rows: view.rows }, {
      selectedId, attention, message, cols: process.stdout.columns || 100,
      rows: process.stdout.rows || 30, cwd, all: showAll, frame: frame++
    })
    process.stdout.write(screen.home + screen.clear + text + reset)
  }
  // Navigation uses the last frame. Reading transcripts on every keypress
  // would block input and could move the selection before Enter lands.
  const refresh = () => {
    data = gather({ cwd, all: showAll })
    for (const r of transitions(prev, data.rows)) {
      const what = r.state === 'waiting' ? 'needs you' : r.state === 'done' ? 'finished' : r.state === 'limit' ? 'hit a limit' : 'stopped'
      notify('Sush', `${r.label} ${what}`)
    }
    for (const u of data.usage) {
      if (u.runway != null && u.runway <= 15 && !notifiedUsage.has(u.label)) { notifiedUsage.add(u.label); notify('Sush', `${u.label} reaches ${u.guardPct ?? 80}% in ~${u.runway} min`) }
    }
    prev.clear(); for (const r of data.rows) prev.set(r.id, r.state)
    draw()
  }
  if (once || !process.stdout.isTTY || !process.stdin.isTTY) {
    const data = gather({ cwd, all: showAll })
    process.stdout.write(renderBoard(data, { snapshot: true, cols: process.stdout.columns || 100, rows: Math.max(12, data.rows.length * 2 + 14), cwd, all: showAll }) + reset + '\n')
    return 0
  }
  return new Promise(res => {
    process.stdout.write(screen.alt + screen.hide)
    const stdin = process.stdin
    if (stdin.isTTY) stdin.setRawMode(true)
    stdin.resume()
    refresh()
    const timer = setInterval(refresh, 1200)
    const onResize = () => draw()
    process.stdout.on('resize', onResize)
    const quit = () => {
      clearInterval(timer)
      process.stdout.off('resize', onResize)
      stdin.off('keypress', onKey)
      if (stdin.isTTY) stdin.setRawMode(false)
      stdin.pause()
      process.stdout.write(reset + screen.show + screen.main)
      res(0)
    }
    const onKey = (text, key) => {
      if (text === 'q' || key.name === 'escape' || (key.ctrl && ['c', 'd'].includes(key.name))) return quit()
      message = ''
      if (key.name === 'return' || key.name === 'enter') message = focusPane(view.selected)
      else if (text === 'a') { showAll = !showAll; return refresh() }
      else if (text === 'n') attention = !attention
      else if (key.name === 'up' || text === 'k' || key.name === 'down' || text === 'j') {
        const step = key.name === 'up' || text === 'k' ? -1 : 1
        selectedId = boardSelection(view.rows, selectedId, step).selected?.id
      } else if (text === 'r') return refresh()
      else return
      draw()
    }
    emitKeypressEvents(stdin)
    stdin.on('keypress', onKey)
  })
}

export { center }
