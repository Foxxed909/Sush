import { describe, expect, it } from 'vitest'
import { parseCodexRollout, parseGeminiChat } from '../src/main/thread-providers.js'
import { isAppChord } from '../src/renderer/src/lib/keymap.js'
import {
  SPEEDS, buildReplay, diffLines, fileTotals, folderOf, formatClock, locate, patchChanges, pickSpeed, reanchor, revealed, settledAt, waveform, withinProject
} from '../src/renderer/src/lib/replay.js'

const at = s => new Date(Date.UTC(2027, 0, 1, 9, 0, s)).toISOString()
const user = (id, text, s) => ({ id, type: 'user', text, timestamp: s == null ? undefined : at(s) })
const reply = (id, text, s) => ({ id, type: 'assistant', text, timestamp: at(s) })
const use = (id, name, input, s) => ({ id, type: 'tool_use', toolUseId: `call-${id}`, name, input, timestamp: at(s) })
const result = (id, s, text = 'ok', isError = false) => ({ id: `${id}-r`, type: 'tool_result', toolUseId: `call-${id}`, text, isError, timestamp: at(s) })
const kinds = rows => rows.map(row => row.kind)

const session = [
  user('u1', 'Fix the flaky test', 0),
  use('read', 'Read', { file_path: '/repo/src/a.js' }, 2), result('read', 3, 'one\ntwo'),
  use('edit', 'Edit', { file_path: '/repo/src/a.js', old_string: 'a\nb\nc', new_string: 'a\nB\nB2\nc' }, 5), result('edit', 6),
  use('bash', 'Bash', { command: 'npm test' }, 8), result('bash', 20, '1 failed', true),
  reply('a1', 'One left.', 22),
  user('u2', 'Keep going', 400),
  use('write', 'Write', { file_path: '/repo/notes.md', content: 'x\ny\n' }, 402), result('write', 403),
  reply('a2', 'Done.', 405)
]

describe('diffLines', () => {
  it('marks only the lines that changed', () => {
    expect(diffLines('a\nb\nc', 'a\nB\nB2\nc')).toEqual([
      { kind: 'ctx', text: 'a' }, { kind: 'del', text: 'b' }, { kind: 'add', text: 'B' }, { kind: 'add', text: 'B2' }, { kind: 'ctx', text: 'c' }
    ])
  })

  it('handles new, emptied, identical and CRLF text', () => {
    expect(kinds(diffLines('', 'x\ny\n'))).toEqual(['add', 'add'])
    expect(kinds(diffLines('x', ''))).toEqual(['del'])
    expect(diffLines('x\ny', 'x\ny')).toEqual([{ kind: 'gap', count: 2 }])
    expect(diffLines('x\r\ny', 'x\ny')).toEqual([{ kind: 'gap', count: 2 }])
  })

  it('folds long unchanged runs and keeps three lines either side', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `l${i}`)
    const rows = diffLines(lines.join('\n'), [...lines.slice(0, 15), 'new', ...lines.slice(15)].join('\n'))
    expect(kinds(rows)).toEqual(['gap', 'ctx', 'ctx', 'ctx', 'add', 'ctx', 'ctx', 'ctx', 'gap'])
    expect(rows[0].count).toBe(12)
    expect(rows[8].count).toBe(12)
  })

  it('always rebuilds both sides, including when it is too large for an LCS', () => {
    let seed = 7
    const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
    const text = n => Array.from({ length: n }, () => `w${random(4)}`)
    for (let round = 0; round < 200; round++) {
      const [a, b] = [text(random(9)), text(random(9))]
      const rows = diffLines(a.join('\n'), b.join('\n'))
      if (rows.some(row => row.kind === 'gap')) continue   // folded lines are not in the rows
      expect(rows.filter(r => r.kind !== 'add').map(r => r.text)).toEqual(a)
      expect(rows.filter(r => r.kind !== 'del').map(r => r.text)).toEqual(b)
    }
    const big = mark => Array.from({ length: 500 }, (_, i) => `${mark}${i}`).join('\n')
    expect(kinds(diffLines(big('a'), big('b')))).toEqual([...Array(500).fill('del'), ...Array(500).fill('add')])
  })
})

describe('buildReplay', () => {
  const replay = buildReplay(session)

  it('turns items into ordered steps grouped by prompt', () => {
    expect(replay.events.map(e => e.kind)).toEqual(['prompt', 'look', 'edit', 'command', 'reply', 'prompt', 'edit', 'reply'])
    expect(replay.chapters.map(c => [c.title, c.first, c.steps, c.files, c.errors])).toEqual([
      ['Fix the flaky test', 0, 4, 1, 1], ['Keep going', 5, 2, 1, 0]
    ])
    expect(replay.errors).toEqual([3])
    expect(replay.events.at(-1).start + replay.events.at(-1).dur).toBe(replay.total)
  })

  it('keeps the real wait as a label without replaying it', () => {
    expect(replay.events[5].gap).toBe(378_000)
    expect(replay.total).toBeLessThan(40_000)
  })

  it('counts an edit only once its result succeeded', () => {
    const input = { file_path: 'a.js', old_string: 'x', new_string: 'y' }
    const failed = buildReplay([use('e', 'Edit', input, 1), result('e', 2, 'String not found', true)])
    const pending = buildReplay([use('e', 'Edit', input, 1)])
    for (const r of [failed, pending]) {
      expect(r.files).toEqual([])
      expect(fileTotals(r, 0).size).toBe(0)
      expect(r.events[0].changes[0].added).toBe(1)   // still shown on stage
    }
    expect([failed.events[0].status, pending.events[0].status]).toEqual(['failed', 'pending'])
  })

  it('diffs a rewrite against the content written earlier, through edits', () => {
    const write = (id, content, s) => [use(id, 'Write', { file_path: 'a', content }, s), result(id, s)]
    const r = buildReplay([
      ...write('w1', 'one\ntwo\n', 1),
      use('e', 'Edit', { file_path: 'a', old_string: 'two', new_string: '$& deux' }, 2), result('e', 2),
      ...write('w2', 'one\n$& deux\nthree\n', 3)
    ])
    expect([r.events[2].changes[0].added, r.events[2].changes[0].removed]).toEqual([1, 0])
    expect(fileTotals(r, 2).get('a')).toEqual({ added: 4, removed: 1, deleted: false })
  })

  it('reads Codex patches, including deletes', () => {
    const patch = '*** Begin Patch\n*** Update File: a.js\n@@\n keep\n-old\n+new\n+more\n*** Delete File: b.js\n*** End Patch'
    expect(patchChanges(patch).map(c => [c.path, c.added, c.removed, c.deleted === true])).toEqual([['a.js', 2, 1, false], ['b.js', 0, 0, true]])
    const r = buildReplay([use('p', 'Patch', { patch }, 1), result('p', 2)])
    expect(r.files.map(f => f.path)).toEqual(['a.js', 'b.js'])
    expect(fileTotals(r, 0).get('b.js').deleted).toBe(true)
  })

  it('replays real Codex and Gemini logs, not just Claude', () => {
    const lines = rows => rows.map(row => JSON.stringify(row)).join('\n')
    const item = (payload, s) => ({ type: 'response_item', timestamp: at(s), payload })
    const codex = parseCodexRollout(lines([
      item({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Rename it' }] }, 0),
      item({ type: 'function_call', name: 'shell', call_id: 'c1', arguments: JSON.stringify({ command: ['ls', 'src'] }) }, 1),
      item({ type: 'function_call_output', call_id: 'c1', output: 'a.js' }, 2),
      item({ type: 'custom_tool_call', name: 'apply_patch', call_id: 'c2', input: '*** Begin Patch\n*** Update File: src/a.js\n@@\n-old\n+new\n*** End Patch' }, 3),
      item({ type: 'custom_tool_call_output', call_id: 'c2', output: 'Done!' }, 4)
    ]))
    const gemini = parseGeminiChat(lines([
      { id: 'm1', type: 'user', timestamp: at(0), content: 'Rename it' },
      { id: 'm2', type: 'gemini', timestamp: at(1), content: 'On it.', toolCalls: [
        { id: 'g1', name: 'run_shell_command', args: { command: 'ls src' }, status: 'success', result: 'a.js' },
        { id: 'g2', name: 'replace', args: { file_path: 'src/a.js', old_string: 'old', new_string: 'new' }, status: 'success', result: 'ok' }
      ] }
    ]))
    const shape = ({ items }) => {
      const r = buildReplay(items)
      const edit = r.events.find(e => e.kind === 'edit').changes[0]
      return [r.events.map(e => e.kind), r.events.find(e => e.kind === 'command').command, r.files.map(f => f.path), edit.added, edit.removed]
    }
    expect(shape(codex)).toEqual([['prompt', 'command', 'edit'], 'ls src', ['src/a.js'], 1, 1])
    expect(shape(gemini)).toEqual([['prompt', 'reply', 'command', 'edit'], 'ls src', ['src/a.js'], 1, 1])
  })

  it('survives missing and backwards timestamps, cut-off calls and empty input', () => {
    const r = buildReplay([user('u', 'hi'), result('gone', 9, 'tail of a call'), reply('a', 'back in time', 3), null, { type: 'mystery' }])
    expect(r.events.map(e => [e.kind, e.at == null])).toEqual([['prompt', true], ['tool', false], ['reply', false]])
    expect(r.events[2].at).toBe(r.events[1].at)
    const empty = buildReplay([])
    expect([empty.total, locate(empty, 0).index, waveform(empty)]).toEqual([0, -1, []])
  })

  it('says what a search looked for, not just where', () => {
    const r = buildReplay([use('g', 'Grep', { pattern: 'restore', path: '/repo/src' }, 1), use('m', 'mcp__x__y', null, 2), use('b', 'Bash', null, 3)])
    expect(r.events.map(e => e.title)).toEqual(['restore', 'mcp__x__y', 'Command'])
  })

  it('names work that came before the first prompt it can see', () => {
    expect(buildReplay([reply('a', 'x', 1), user('u', 'hi', 2)]).chapters.map(c => c.title)).toEqual(['Earlier work', 'hi'])
  })
})

describe('position on the timeline', () => {
  const replay = buildReplay(session)

  it('finds the step at any position', () => {
    for (const event of replay.events) {
      expect(locate(replay, event.start)).toEqual({ index: event.index, progress: 0 })
      const settled = locate(replay, settledAt(event))
      expect(settled.index).toBe(event.index)
      expect(revealed(50, settled.progress)).toBe(50)
    }
    expect(locate(replay, -5).index).toBe(0)
    expect(locate(replay, replay.total + 5)).toEqual({ index: 7, progress: 1 })
  })

  it('holds the same step while a live session grows or loses its oldest records', () => {
    const position = replay.events[5].start + 100
    const grown = buildReplay([...session, user('u3', 'more', 500)])
    expect(reanchor(replay, position, grown)).toBe(position)
    const trimmed = buildReplay(session.slice(3))
    expect(locate(trimmed, reanchor(replay, position, trimmed)).index).toBe(trimmed.events.findIndex(e => e.id === 'u2'))
    expect(reanchor(replay, 0, trimmed)).toBe(null)
  })

  it('accumulates file changes up to the playhead only', () => {
    expect([...fileTotals(replay, 1)]).toEqual([])
    expect([...fileTotals(replay, 2).keys()]).toEqual(['/repo/src/a.js'])
    expect([...fileTotals(replay, 7).keys()]).toEqual(['/repo/src/a.js', '/repo/notes.md'])
  })

  it('draws bars inside the track and flags failures', () => {
    const bars = waveform(replay, 120)
    expect(bars).toHaveLength(120)
    expect(bars.every(b => b.height > 0 && b.height <= 1)).toBe(true)
    expect(bars.some(b => b.error)).toBe(true)
  })

  it('shows a short failure even in a very long session', () => {
    const long = Array.from({ length: 2000 }, (_, i) => [use(`s${i}`, 'Read', { file_path: 'a' }, i), result(`s${i}`, i, 'x', i === 777)]).flat()
    expect(waveform(buildReplay(long)).filter(b => b.error)).toHaveLength(1)
  })
})

describe('replay helpers', () => {
  it('picks a speed that plays in about two minutes', () => {
    expect([pickSpeed(60_000), pickSpeed(200_000), pickSpeed(9e9)]).toEqual([1, 2, SPEEDS.at(-1)])
  })

  it('shows folders relative to the project', () => {
    expect(folderOf('/repo/src/lib/a.js', '/repo/')).toBe('src/lib')
    expect(folderOf('/repo/a.js', '/repo')).toBe('')
    expect(folderOf('/repository/a.js', '/repo')).toBe('/repository')
    expect(folderOf('C:\\repo\\src\\a.js', 'C:\\repo')).toBe('src')
  })

  it('drops the project from a path, on either kind of slash', () => {
    expect(withinProject('/repo/src/a.js', '/repo/')).toBe('src/a.js')
    expect(withinProject('C:\\repo\\src\\a.js', 'C:\\repo')).toBe('src\\a.js')
    expect(withinProject('/repository/a.js', '/repo')).toBe('/repository/a.js')
    expect(withinProject('restore\\(', undefined)).toBe('restore\\(')
  })

  it('formats the time left', () => {
    expect([formatClock(0), formatClock(84_000), formatClock(3_600_000)]).toEqual(['0:00', '1:24', '60:00'])
  })

  it('owns Ctrl+Shift+Y and leaves Ctrl+Y to the terminal', () => {
    expect(isAppChord({ key: 'Y', ctrlKey: true, shiftKey: true })).toBe(true)
    expect(isAppChord({ key: 'y', ctrlKey: true })).toBe(false)
  })
})
