import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { width, stripAnsi } from '../term/src/ansi.mjs'
import { boardSelection, gather, renderBoard, transitions } from '../term/src/board.mjs'
import { focusPane, paneRef } from '../term/src/pane.mjs'
import { prepareHandoff } from '../term/src/handoff.mjs'
import { keyName } from '../term/src/app.mjs'

describe('live crew board', () => {
  const rows = ['waiting', 'limit', 'error', 'running', 'working', 'idle', 'done']
    .map((state, i) => ({ state, id: String(i), label: 'Agent ' + i, cwd: '/project' }))

  it('keeps the same session through reordering and clamps movement after removal', () => {
    expect(keyName('\x07')).toBe('ctrl+g')
    expect(boardSelection(rows, '2', 1).selected.id).toBe('3')
    expect(boardSelection([...rows].reverse(), '3').selected.id).toBe('3')
    expect(boardSelection(rows, 'gone', -1).selected.id).toBe('0')
    expect(boardSelection(rows, '6', 1).selected.id).toBe('6')
    expect(boardSelection(rows, '6', 0, true).rows.map(r => r.id)).toEqual(['0', '1', '2'])
    expect(boardSelection(rows.slice(3), '6', 0, true).selected).toBeUndefined()
  })

  it('distinguishes failed processes from successful exits and keeps pane identity', () => {
    const cwd = process.cwd()
    const rec = { cwd, agent: 'gemini', endedAt: 10, pane: { id: '%2' }, wrapperPid: 12 }
    const data = gather({ cwd, terminal: [{ ...rec, id: 'ok', exitCode: 0 }, { ...rec, id: 'failed', exitCode: 1 }], desktop: null })
    expect(data.rows.map(r => r.state)).toEqual(['error', 'done'])
    const prev = new Map([['ok', 'running'], ['failed', 'running']])
    expect(transitions(prev, data.rows).map(r => r.state)).toEqual(['error', 'done'])
    expect(data.rows[0]).toMatchObject({ id: 'failed', pane: rec.pane, wrapperPid: 12 })
  })

  it('pages to the last row and keeps keys in view across terminal sizes', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ ...rows[0], label: 'Task ' + i, id: String(i), last: '界'.repeat(120) }))
    const data = { rows: many, usage: [{ label: 'Team', pct: 71, runway: 8 }] }
    for (const [cols, height] of [[32, 6], [44, 10], [72, 17], [100, 30]]) {
      const text = stripAnsi(renderBoard(data, { cols, rows: height, selectedId: '39' }))
      const lines = text.split('\n')
      expect(lines).toHaveLength(height)
      expect(lines.every(line => width(line) <= cols)).toBe(true)
      expect(lines.at(-1)).toContain('q quit')
      expect(text).toMatch(/› .*Task 39/)
    }
    const once = stripAnsi(renderBoard(data, { snapshot: true, rows: 6 }))
    expect(once).toContain('Task 0')
    expect(once).toContain('Task 39')
    expect(once).not.toContain('q quit')
  })
})

describe('tmux navigation', () => {
  const env = { TMUX: '/tmp/with,comma,123,0', TMUX_PANE: '%4' }
  const row = { source: 'terminal', pane: paneRef({ ...env, TMUX_PANE: '%12' }), wrapperPid: 27 }
  it('selects the live pane in the board session without sending text', () => {
    const run = vi.fn(() => '%120 @1 0\n%12 @9 0\n')
    expect(focusPane(row, { env, run, alive: () => true })).toBe('')
    expect(run.mock.calls.map(([cmd, args]) => [cmd, ...args])).toEqual([
      ['tmux', 'list-panes', '-s', '-t', '$0', '-F', '#{pane_id} #{window_id} #{pane_dead}'],
      ['tmux', 'select-window', '-t', '$0:@9', ';', 'select-pane', '-t', '%12']
    ])
  })
  it('never jumps to an unavailable, ended, unlinked or foreign pane', () => {
    const run = vi.fn(() => '%12 @9 1\n%120 @1 0\n')
    const opts = { env, run, alive: () => true }
    for (const patch of [{ ended: true }, { source: 'desktop' }, { pane: null }, { pane: { id: '%12', server: '456' } }]) {
      expect(focusPane({ ...row, ...patch }, opts)).toBeTruthy()
    }
    expect(focusPane(row, { ...opts, env: {} })).toContain('tmux')
    expect(focusPane(row, { ...opts, alive: () => false })).toBeTruthy()
    expect(run).not.toHaveBeenCalled()
    expect(focusPane(row, opts)).toContain('closed')
    expect(run).toHaveBeenCalledTimes(1)
    expect(focusPane(row, { ...opts, run: () => { throw new Error() } })).toContain('try again')
  })
})

describe('terminal handoffs', () => {
  it('keeps separate briefs for two transfers in the exact same millisecond', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'sush-overlap-'))
    try {
      const spec = { cwd, env: { HOME: cwd }, now: new Date(), git: null, from: 'gemini', to: 'codex' }
      const a = prepareHandoff({ ...spec, tail: 'first task' })
      const b = prepareHandoff({ ...spec, tail: 'second task' })
      expect(a.pointer).not.toBe(b.pointer)
      expect(readFileSync(a.file, 'utf8')).toContain('first task')
      expect(readFileSync(b.file, 'utf8')).toContain('second task')
    } finally { rmSync(cwd, { recursive: true, force: true }) }
  })

  it('fails cleanly if a handoff has no destination', () => {
    const cli = fileURLToPath(new URL('../term/bin/sush.mjs', import.meta.url))
    const res = spawnSync(process.execPath, [cli, 'handoff'], { encoding: 'utf8' })
    expect(res.status).toBe(1)
    expect(res.stdout).toContain('Usage: sush handoff')
    expect(res.stderr).not.toContain('TypeError')
  })
})
