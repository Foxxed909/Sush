import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { DiffNotice, readUntracked } from '../src/renderer/src/components/shell/ShellDiffPanel.jsx'
import ThreadView from '../src/renderer/src/components/shell/ThreadView.jsx'

function notice(state, scope = 'all') {
  return renderToStaticMarkup(createElement(DiffNotice, { state: { repo: true, ...state }, empty: true, scope }))
}

it('reports omitted, failed and clipped untracked previews while retaining successful diffs', async () => {
  const files = Array.from({ length: 22 }, (_, i) => ({ rawStatus: '??', path: String(i) }))
  const read = vi.fn(async ({ path }) => {
    if (path === '0') throw new Error('IPC rejected')
    if (path === '1') return { ok: false, error: 'Unreadable' }
    return { ok: true, truncated: path === '2', diff: 'preview ' + path }
  })
  const { text, warnings } = await readUntracked(files, '/repo', read)
  expect(read).toHaveBeenCalledTimes(20)
  expect(text).toContain('preview 2')
  expect(text).not.toContain('preview 20')
  const html = notice({ warnings })
  expect(html).toContain('2 omitted')
  expect(html).toContain('2 failed')
  expect(html).toContain('1 truncated')
  expect(html).not.toContain('No changes')
})

it('only reports a clean view after a complete successful read', () => {
  expect(notice({})).toContain('No changes against HEAD')
  const tooLarge = notice({ tooLarge: true, truncated: true })
  expect(tooLarge).toContain('too large')
  expect(tooLarge).not.toContain('No changes')
  expect(notice({ truncated: true }, 'turn-1')).not.toContain('None of this turn')
  const failed = notice({ repo: false, error: 'Git timed out' })
  expect(failed).toContain('Git timed out')
  expect(failed).not.toContain('not a git repository')
})

it('keeps provider-specific waiting hints and never attributes unknown sessions to Claude', () => {
  const render = agentId => renderToStaticMarkup(createElement(ThreadView, { activeTab: { id: 't', agentId, threadBridge: true } }))
  expect(render('codex')).toContain('Codex reports')
  expect(render('claude')).toContain('Claude reports')
  expect(render('gemini')).toContain('Gemini starts')
  for (const id of ['opencode', 'grok', 'custom']) {
    expect(render(id)).not.toContain('Claude')
    expect(render(id)).toContain('terminal')
  }
})
