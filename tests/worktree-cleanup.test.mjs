import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createWorktreeCleanup } from '../src/renderer/src/lib/worktreeCleanup.js'

const path = '/repo/.sush-worktrees/crew'
const closed = () => ({ worktree: { path }, sessionRootCwd: path, cwd: path + '/src', workspaceCwd: '/repo' })

function setup() {
  const history = [closed(), closed()]
  const tabs = []
  const remove = vi.fn(async () => ({ ok: true }))
  const cleanup = createWorktreeCleanup({ tabs: () => tabs, history: () => history, remove })
  cleanup.schedule(path)
  return { history, tabs, remove, cleanup }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('cancels deletion when the session is reopened during the grace period', async () => {
  const { history, cleanup, remove } = setup()
  const entry = history.pop()
  await cleanup.reopen(entry)
  await vi.advanceTimersByTimeAsync(1500)
  expect(remove).not.toHaveBeenCalled()
  expect(entry).toEqual(closed())
})

it('rechecks live tabs after the delay, including terminals in child folders', async () => {
  const { tabs, remove } = setup()
  tabs.push({ cwd: path + '/src' })
  await vi.advanceTimersByTimeAsync(1500)
  expect(remove).not.toHaveBeenCalled()
})

it.each([true, false])('waits for in-flight removal and updates all closed sessions on success (%s)', async ok => {
  const { history, cleanup, remove } = setup()
  const pending = Promise.withResolvers()
  remove.mockReturnValue(pending.promise)
  await vi.advanceTimersByTimeAsync(1500)
  const entry = history.pop()
  const resumed = cleanup.reopen(entry)
  pending.resolve({ ok })
  await resumed
  for (const tab of [entry, ...history]) {
    expect(tab.sessionRootCwd).toBe(ok ? '/repo' : path)
    expect(tab.worktree).toEqual(ok ? null : { path })
    expect(tab.cwd).toBe(ok ? '/repo' : path + '/src')
  }
})
