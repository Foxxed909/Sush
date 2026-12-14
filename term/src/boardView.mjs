import { agentById, modelLabel } from './agents.mjs'
import { stripAnsi } from './ansi.mjs'

export const filters = ['All', 'Attention', 'Active', 'Idle', 'Done']
const groups = { waiting: 'Attention', limit: 'Attention', error: 'Attention', working: 'Active', running: 'Active', idle: 'Idle', done: 'Done' }

// Registry fields and transcripts are content, never terminal control sequences.
export const clean = value => stripAnsi(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').trim()

export function initialBoard() {
  return { selectedId: null, filter: 'All', pins: new Set(), names: new Map(), query: '', edit: null, help: false, helpOffset: 0, message: '' }
}

// Names and pins belong only to this board. A refresh, re-sort or scope
// change must never transfer them to a different session at the same index.
export function boardView(rows, state) {
  const counts = Object.fromEntries(filters.map(name => [name, 0]))
  const terms = state.query.toLowerCase().split(/\s+/).filter(Boolean)
  const pinned = [], rest = []
  for (const row of rows) {
    const name = state.names.get(row.id) || row.label
    if (terms.length) {
      const fields = [name, row.label, row.agent, agentById(row.agent)?.label, row.model,
        modelLabel(row.agent, row.model), row.cwd, row.source, row.pane?.id].join(' ').toLowerCase()
      if (!terms.every(t => fields.includes(t))) continue
    }
    const group = groups[row.state] || 'Idle'
    counts.All++
    counts[group]++
    if (state.filter !== 'All' && state.filter !== group) continue
    const pin = state.pins.has(row.id)
    const target = pin ? pinned : rest
    target.push({ ...row, label: name, pinned: pin })
  }
  const visible = pinned.concat(rest)
  const index = Math.max(0, visible.findIndex(r => r.id === state.selectedId))
  return { rows: visible, selected: visible[index], index, counts }
}

export function boardSelection(rows, id, step = 0, attention = false) {
  const view = boardView(rows, { ...initialBoard(), selectedId: id, filter: attention ? 'Attention' : 'All' })
  return { rows: view.rows, selected: view.rows[Math.max(0, Math.min(view.rows.length - 1, view.index + step))] }
}

// Editing takes precedence over shortcuts. Enter accepts a search or name
// without also focusing a pane, even when Enter follows pasted text.
export function boardKey(state, view, text, key, pageSize) {
  const enter = key.name === 'return' || key.name === 'enter'
  const esc = key.name === 'escape'
  state.message = ''
  if (key.ctrl && ['c', 'd'].includes(key.name)) return 'quit'
  if (state.help) {
    if (esc || text === '?' || text === 'q' || enter) state.help = false
    if (key.name === 'up' || text === 'k') state.helpOffset = Math.max(0, state.helpOffset - 1)
    if (key.name === 'down' || text === 'j') state.helpOffset = Math.min(13, state.helpOffset + 1)
    return
  }
  const edit = state.edit
  if (edit) {
    if (esc || enter) {
      if (esc) {
        if (!edit.id) state.query = edit.original
        state.selectedId = edit.selectedId
      } else if (edit.id) {
        const name = clean(edit.value)
        if (name) state.names.set(edit.id, name)
        else state.names.delete(edit.id)
      }
      state.edit = null
      return
    }
    if (key.name === 'backspace') edit.value = [...edit.value].slice(0, -1).join('')
    else if (key.ctrl && key.name === 'u') edit.value = ''
    else if (text && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f-\x9f]/.test(text)) {
      edit.value = [...(edit.value + text)].slice(0, 80).join('')
    }
    if (!edit.id) state.query = edit.value
    return
  }
  const row = view.selected
  if (esc && state.query) { state.query = ''; return }
  if (esc || text === 'q') return 'quit'
  if (enter) return 'focus'
  if (text === 'a') return 'scope'
  if (text === 'r') return 'refresh'
  if (text === '?') { state.help = true; state.helpOffset = 0 }
  if (text === '/') state.edit = { value: state.query, original: state.query, selectedId: row?.id }
  if (text === 'e' && row) state.edit = { value: clean(row.label), id: row.id, selectedId: row.id }
  if (text === 'p' && row) {
    if (row.pinned) state.pins.delete(row.id)
    else state.pins.add(row.id)
  }
  if (text === 'n') state.filter = state.filter === 'Attention' ? 'All' : 'Attention'
  if (key.name === 'tab') {
    const next = filters.indexOf(state.filter) + (key.shift ? -1 : 1)
    state.filter = filters[(next + filters.length) % filters.length]
  }
  const moves = { up: -1, down: 1, j: 1, k: -1, pageup: -pageSize, pagedown: pageSize, home: -view.rows.length, end: view.rows.length }
  const step = moves[key.name]
  if (row && typeof step === 'number') state.selectedId = view.rows[Math.max(0, Math.min(view.rows.length - 1, view.index + step))].id
}
