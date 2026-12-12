import { normalizePathKey } from './workspaces'

// A close can be undone while the PTY releases its checkout. Once Git has
// started, wait for its decision before choosing the directory to reopen.
export function createWorktreeCleanup({ tabs, history, remove }) {
  const pending = new Map()

  function schedule(path) {
    const key = normalizePathKey(path)
    if (pending.has(key)) return
    const job = {}
    pending.set(key, job)
    job.timer = setTimeout(() => {
      const busy = tabs().some(tab =>
        [tab.worktree?.path, tab.sessionRootCwd, tab.cwd].some(dir => {
          const current = normalizePathKey(dir)
          return current === key || current.startsWith(key + '/')
        }))
      if (busy) { pending.delete(key); return }
      job.result = Promise.resolve().then(() => remove(path)).then(result => {
        if (!result?.ok) return false
        for (const entry of history()) restoreRoot(entry, key)
        return true
      }).catch(() => false).finally(() => pending.delete(key))
    }, 1500)
  }

  function restoreRoot(entry, key) {
    if (normalizePathKey(entry.worktree?.path) !== key) return
    entry.cwd = entry.sessionRootCwd = entry.workspaceCwd
    entry.worktree = null
  }

  async function reopen(entry) {
    const key = normalizePathKey(entry.worktree?.path)
    const job = pending.get(key)
    if (!job) return
    if (!job.result) {
      clearTimeout(job.timer)
      pending.delete(key)
    } else if (await job.result) {
      restoreRoot(entry, key)
    }
  }

  function dispose() {
    for (const job of pending.values()) clearTimeout(job.timer)
    pending.clear()
  }

  return { schedule, reopen, dispose }
}
