// Thread sidebar model for the Nightly shell, after T3 Code's Sidebar
// (MIT, (c) 2026 T3 Tools Inc.): one flat list of threads across projects,
// pinned on top, finished work receding into a collapsible "Settled" shelf.
import { workspaceKey, workspaceLabel } from './workspaces'
import { isSnoozed } from './threadMarks'

// "now", "42s", "5m", "14h", "13d", "8w" — T3's compact sidebar label.
export function compactTimeLabel(at, now = Date.now()) {
  const t = Number(at)
  if (!Number.isFinite(t) || t <= 0) return ''
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 10) return 'now'
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h`
  const d = Math.floor(h / 24)
  return d < 14 ? `${d}d` : `${Math.floor(d / 7)}w`
}

// The status slot at the top-right of a card. Quiet rows show their time
// instead; only states that change what you should do get a label.
export function rowStatus(stateId, { limited = false } = {}) {
  if (limited) return { id: 'limit', label: 'Limit', tone: 'warning' }
  switch (stateId) {
    case 'waiting': return { id: 'input', label: 'Needs input', tone: 'warning' }
    case 'working': return { id: 'working', label: 'Working', tone: 'info' }
    case 'booting': return { id: 'working', label: 'Starting', tone: 'info' }
    case 'error': return { id: 'failed', label: 'Failed', tone: 'destructive' }
    default: return null
  }
}

export function threadKey(tab) {
  return String(tab?.tag || tab?.id || '')
}

function tabState(tab, activity) {
  return tab.status === 'exited' ? 'error' : (activity[tab.id] || 'idle')
}

// Split tabs into the three shelves. Settled = exited processes or threads
// the user settled by hand; they keep their place in time, newest first.
export function sidebarSections(tabs = [], {
  activity = {},
  pinned = new Set(),
  settled = new Set(),
  snoozed = {},
  now = Date.now(),
  project = 'all',
  query = ''
} = {}) {
  const q = String(query || '').trim().toLowerCase()
  const visible = tabs.filter(tab => {
    if (project !== 'all' && workspaceKey(tab) !== project) return false
    if (!q) return true
    return [tab.label, workspaceLabel(tab), tab.agentId, tab.model].some(v => String(v || '').toLowerCase().includes(q))
  })
  // Order by when a thread started, not by its last output byte: working
  // agents print constantly, and rows that reshuffle under the pointer are
  // unusable. Rows that need a human still float up (below).
  const byRecency = (a, b) => (Number(b.startedAt) || 0) - (Number(a.startedAt) || 0)
  const out = { pinned: [], active: [], snoozed: [], settled: [] }
  const needsYou = tab => ['waiting', 'error'].includes(tabState(tab, activity))
  for (const tab of visible) {
    const key = threadKey(tab)
    const done = settled.has(key) || tab.status === 'exited'
    // A snoozed thread wakes on its own once it needs you.
    if (!done && isSnoozed(snoozed, key, now) && !needsYou(tab)) out.snoozed.push(tab)
    else if (pinned.has(key) && !done) out.pinned.push(tab)
    else if (done) out.settled.push(tab)
    else out.active.push(tab)
  }
  // Rows that need a human float above background work, then recency.
  out.active.sort((a, b) => Number(needsYou(b)) - Number(needsYou(a)) || byRecency(a, b))
  out.pinned.sort(byRecency)
  out.snoozed.sort(byRecency)
  out.settled.sort(byRecency)
  return out
}

// Directory → sessions tree for the sidebar. Pinned threads stay on a flat
// shelf above the tree, settled ones below it; everything else is grouped by
// project root. Projects keep first-seen order so headers never move under
// the pointer; a project needing a human shows a dot on its header instead.
export function sidebarTree(tabs = [], options = {}) {
  const sections = sidebarSections(tabs, { ...options, project: 'all' })
  const groups = new Map()
  const order = []
  for (const tab of tabs) {
    const key = workspaceKey(tab)
    if (!groups.has(key)) {
      groups.set(key, { key, label: workspaceLabel(tab), cwd: tab.workspaceCwd || tab.sessionRootCwd || tab.cwd || '', tabs: [], attention: null, working: 0 })
      order.push(key)
    }
  }
  const activity = options.activity || {}
  for (const tab of sections.active) {
    const group = groups.get(workspaceKey(tab))
    group.tabs.push(tab)
    const state = tabState(tab, activity)
    if (state === 'waiting' || state === 'error') group.attention = group.attention === 'error' ? 'error' : state
    if (state === 'working' || state === 'booting') group.working += 1
  }
  const projects = order
    .map(key => groups.get(key))
    .filter(group => group.tabs.length)
  return { pinned: sections.pinned, projects, snoozed: sections.snoozed, settled: sections.settled }
}

// The thread to jump to after sending: the next one (in tab order, wrapping)
// that is waiting on you or errored. Null when nothing else needs you.
export function nextNeedingTab(tabs = [], activity = {}, fromId = null, skip = new Set()) {
  const start = Math.max(0, tabs.findIndex(t => t.id === fromId))
  for (let i = 1; i <= tabs.length; i++) {
    const tab = tabs[(start + i) % tabs.length]
    if (tab.id === fromId || skip.has(threadKey(tab))) continue
    if (['waiting', 'error'].includes(activity[tab.id]) && tab.status !== 'exited') return tab
  }
  return null
}
