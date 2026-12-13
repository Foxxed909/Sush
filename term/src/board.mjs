import { emitKeypressEvents } from 'node:readline'
import { focusPane } from './pane.mjs'
import { relative, isAbsolute, sep, resolve } from 'node:path'
import { reset, screen } from './ansi.mjs'
import { agentById } from './agents.mjs'
import { boardKey, boardView, initialBoard } from './boardView.mjs'
import { renderBoard, layout } from './boardLayout.mjs'
import { listTerminal, readDesktop } from './crew.mjs'
import { sessionInsight } from './transcripts.mjs'
import { notify } from './notify.mjs'
import { usageRunway } from '../../src/renderer/src/lib/usageRunway.mjs'

export { renderBoard }
export { boardSelection } from './boardView.mjs'

// The live board: every agent in this folder (or everywhere, with --all),
// from the terminal registry and the desktop app, with a pilot light each.

const DESKTOP_STATE = { waiting: 'waiting', working: 'working', booting: 'working', idle: 'idle', done: 'done', error: 'error' }

// Gather rows (pure-ish: inputs injectable for tests).
export function gather({ cwd = process.cwd(), all = false, now = Date.now(), terminal = listTerminal(), desktop = readDesktop(), insight = sessionInsight } = {}) {
  const here = resolve(cwd)
  const inFolder = p => {
    if (all || !p) return all
    const rel = relative(here, p)
    return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
  }
  const rows = []
  const local = terminal.filter(r => inFolder(r.cwd))
  // The transcript lookup is provider + directory, not per pane. When two
  // agents share it, showing the same approval request on both is misleading.
  const counts = new Map()
  const logKey = r => r.agent + ':' + resolve(r.cwd || '.')
  for (const r of local) {
    if (!r.endedAt) counts.set(logKey(r), (counts.get(logKey(r)) || 0) + 1)
  }
  for (const r of local) {
    let state = r.endedAt ? (r.exitCode ? 'error' : 'done') : 'running'
    let last = ''
    if (!r.endedAt && (r.agent === 'claude' || r.agent === 'codex')) {
      const info = counts.get(logKey(r)) === 1 && insight(r.agent, r.cwd, { since: (r.startedAt || 0) - 60e3, now })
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
  const state = initialBoard()
  const prev = new Map()
  const notifiedUsage = new Set()
  let view, data, pageSize, previousFrame
  const draw = () => {
    view = boardView(data.rows, state)
    state.selectedId = view.selected?.id
    const opts = { cols: process.stdout.columns || 100, rows: process.stdout.rows || 30, cwd, all: showAll, state }
    pageSize = layout(opts, data.usage.length).capacity
    const text = renderBoard({ ...data, ...view }, opts)
    if (text !== previousFrame) process.stdout.write(screen.home + text + reset)
    previousFrame = text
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
    process.stdout.write(screen.alt + screen.hide + screen.clear)
    const stdin = process.stdin
    if (stdin.isTTY) stdin.setRawMode(true)
    stdin.resume()
    refresh()
    const timer = setInterval(refresh, 1200)
    const onResize = () => { previousFrame = null; draw() }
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
      const action = boardKey(state, view, text, key, pageSize)
      if (action === 'quit') return quit()
      if (action === 'focus') state.message = focusPane(view.selected)
      if (action === 'scope') showAll = !showAll
      if (action === 'scope' || action === 'refresh') return refresh()
      draw()
    }
    emitKeypressEvents(stdin)
    stdin.on('keypress', onKey)
  })
}
