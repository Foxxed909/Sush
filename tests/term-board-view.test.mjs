import { expect, it, vi } from 'vitest'
import { boardKey, boardView, initialBoard } from '../term/src/boardView.mjs'
import { gather, renderBoard } from '../term/src/board.mjs'
import { stripAnsi, width } from '../term/src/ansi.mjs'

const rows = Array.from({ length: 48 }, (_, i) => ({
  id: 't-' + i, label: 'Session ' + String(i + 1).padStart(2, '0'), agent: i % 2 ? 'claude' : 'codex',
  state: ['waiting', 'limit', 'error', 'working', 'running', 'idle', 'done'][i % 7],
  cwd: i < 8 ? '/repo/client' : '/repo/server', source: 'terminal', pane: { id: '%' + i },
  model: i % 2 ? 'claude-opus-5-5' : 'gpt-6.1-sol', last: 'Review this change?'
}))
const usage = [{ provider: 'claude', label: 'Work', pct: 72, runway: 8 }]

function board() {
  const state = initialBoard()
  const read = (source = rows) => {
    const view = boardView(source, state)
    state.selectedId = view.selected?.id
    return view
  }
  const press = (text, name = text, opts = {}) => boardKey(state, read(), text, { name, ...opts }, 16)
  return { state, read, press }
}

it('pins and renames an agent by ID across reordering without changing the registry', () => {
  const { read, press, state } = board()
  press('', 'pagedown')
  expect(read().selected.id).toBe('t-16')
  press('p')
  expect(read().rows[0].id).toBe('t-16')
  press('e')
  press('', 'u', { ctrl: true })
  for (const ch of 'qa review') expect(press(ch)).toBeUndefined()
  expect(press('', 'return')).toBeUndefined()
  const view = read([...rows].reverse())
  expect(view.selected).toMatchObject({ id: 't-16', pinned: true, label: 'qa review' })
  expect(rows[16].label).toBe('Session 17')
  press('p')
  expect(read().index).toBe(16)
  press('e')
  press('', 'u', { ctrl: true })
  press('', 'return')
  expect(state.names.size).toBe(0)
  press('', 'end')
  expect(read().index).toBe(47)
  press('', 'home')
  expect(read().index).toBe(0)
})

it('combines live search with tab counts, accepts a query without jumping and restores cancelled edits', () => {
  const { press, read, state } = board()
  press('/')
  for (const ch of 'CoDeX client') press(ch)
  expect(read().counts).toEqual({ All: 4, Attention: 2, Active: 1, Idle: 0, Done: 1 })
  expect(press('', 'return')).toBeUndefined()
  press('', 'tab')
  expect(read().rows.map(r => r.id)).toEqual(['t-0', 't-2'])
  press('j')
  press('/')
  press('q')
  expect(read().rows).toHaveLength(0)
  press('', 'escape')
  expect(read().selected.id).toBe('t-2')
  expect(press('', 'return')).toBe('focus')
  press('', 'tab', { shift: true })
  expect(state.filter).toBe('All')
  press('', 'escape')
  expect(read().rows).toHaveLength(48)
  press('?')
  expect(press('', 'return')).toBeUndefined()
  expect(state.help).toBe(false)
})

it('fits sixteen agents at 80×24 and keeps the full sidebar on wider screens', () => {
  const data = { rows: rows.slice(0, 16), usage }
  for (const [cols, height] of [[80, 24], [116, 26]]) {
    const text = stripAnsi(renderBoard(data, { cols, rows: height }))
    expect(text.match(/Session \d\d/g)?.length).toBeGreaterThanOrEqual(16)
    for (const row of data.rows) expect(text).toContain(row.label)
    expect(text.includes('SESSION DETAILS')).toBe(cols === 116)
    expect(text).toContain('sush handoff codex')
  }
})

it('keeps the selected session visible across widths, tallies, long names and short views', () => {
  const state = { ...initialBoard(), selectedId: 't-47' }
  const data = { rows: rows.map(r => ({ ...r, label: r.label + '界'.repeat(40), last: 'a\nb\x1b[2J' })), usage }
  for (let cols = 32; cols <= 144; cols++) {
    const height = 6 + (cols % 25)
    const text = stripAnsi(renderBoard(data, { state, cols, rows: height }))
    const lines = text.split('\n')
    expect(lines).toHaveLength(height)
    expect(lines.every(l => width(l) <= cols)).toBe(true)
    expect(text).toMatch(/› .*Session/)
    expect(lines.at(-1)).toContain('q quit')
  }
})

it('does not reuse a single provider transcript across live sibling panes', () => {
  const insight = vi.fn(() => ({ state: 'waiting', lastText: 'Confirm?' }))
  const terminal = [rows[0], rows[2]]
  const data = gather({ all: true, terminal, desktop: null, insight })
  expect(insight).not.toHaveBeenCalled()
  expect(data.rows.map(r => r.state)).toEqual(['running', 'running'])
  const single = gather({ all: true, terminal: [rows[0], { ...rows[2], endedAt: 1 }], desktop: null, insight })
  expect(single.rows[0].last).toBe('Confirm?')
})
