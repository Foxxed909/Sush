import { describe, expect, it } from 'vitest'
import { broadcastTargetIds, terminalInputTargets } from '../src/renderer/src/lib/terminalInput.js'
import { groupByWorkspace, workspaceLabel } from '../src/renderer/src/lib/workspaces.js'
import { sessionJumpMode, terminalPlacement } from '../src/renderer/src/lib/shellModes.js'

const tabs = [
  { id: 'shell', workspaceCwd: '/work/a\\b' },
  { id: 'claude', workspaceCwd: '/work/a\\b/' },
  { id: 'other', workspaceCwd: '/work/a/b' }
]

describe('session routing', () => {
  it('keeps POSIX backslash names separate in the rail and meeting recipients', () => {
    expect(groupByWorkspace(tabs).map(g => g.tabs.length)).toEqual([2, 1])
    expect(workspaceLabel(tabs[0])).toBe('a\\b')
    expect(broadcastTargetIds(tabs, tabs[0], { mode: true, scope: 'workspace' })).toEqual(['shell', 'claude'])
  })

  it('checks the guard at both ends of typed and pasted broadcasts but still allows Ctrl+C', () => {
    const targets = broadcastTargetIds(tabs, tabs[0], { mode: true })
    const locked = new Set(['claude'])
    for (const data of ['a', 'pasted text\r']) {
      expect(terminalInputTargets('shell', targets, locked, data)).toEqual(['shell', 'other'])
      expect(terminalInputTargets('claude', targets, locked, data)).toEqual([])
      expect(terminalInputTargets('claude', null, locked, data)).toEqual([])
    }
    expect(terminalInputTargets('shell', targets, locked, '\x03')).toEqual(targets)
    expect(terminalInputTargets('claude', null, locked, '\x03')).toEqual(['claude'])
  })

  it.each(['chat', 'office'])('reveals a session selected from %s while preserving a thread layout', mode => {
    const base = { channel: 'nightly', view: 'terminal', activeTab: tabs[0] }
    expect(terminalPlacement({ ...base, mode })).toBe('hidden')
    expect(terminalPlacement({ ...base, mode: sessionJumpMode(mode) })).toBe('full')
    expect(sessionJumpMode('thread')).toBe('thread')
  })
})
