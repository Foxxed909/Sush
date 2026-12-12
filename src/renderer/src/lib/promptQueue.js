// One FIFO per tab. Initial PTY readiness belongs to the shell, so agent
// submissions additionally wait for a live CLI. A late probe must never send
// to a closed or replaced tab. Unconfirmed prompts stay available for review.
export function createPromptQueue({ lookup, ready, send, hold }) {
  const queues = new Map()

  function cancel(id) {
    const q = queues.get(id)
    if (!q) return
    clearTimeout(q.timer)
    clearTimeout(q.deadline)
    queues.delete(id)
  }

  // A replacement CLI can use a different model or account. Carry text
  // only, never the old submission intent or its in-flight readiness check.
  function restartDrafts(tab) {
    const items = queues.get(tab.id)?.items || []
    cancel(tab.id)
    return [...(tab.unsent || []), ...items.map(item => item.text)]
  }

  function recover(id, q) {
    if (queues.get(id) !== q) return
    cancel(id)
    hold(id, q.items.map(item => item.text))
  }

  async function drain(id, q) {
    const tab = lookup(id)
    if (tab?.status === 'exited') return recover(id, q)
    let ok = tab?.status === 'running'
    if (ok && tab.agentId && tab.agentId !== 'shell') {
      try { ok = (await ready(tab)) === true } catch { ok = false }
    }
    if (queues.get(id) !== q) return
    if (ok && lookup(id)?.status === 'running') {
      try {
        if ((await send(id, q.items[0])) === false) return recover(id, q)
      } catch { return recover(id, q) }
      if (queues.get(id) !== q) return
      q.items.shift()
      if (!q.items.length) return cancel(id)
    }
    q.timer = setTimeout(() => drain(id, q), ok ? 100 : 750)
  }

  function enqueue(tab, text, submit = true) {
    if (!text) return
    const id = tab.id
    let q = queues.get(id)
    if (!q) {
      q = { items: [] }
      queues.set(id, q)
      q.deadline = setTimeout(() => recover(id, q), 20000)
      q.timer = setTimeout(() => drain(id, q), 0)
    }
    q.items.push({ text, submit })
  }

  return { enqueue, cancel, restartDrafts, clear: () => queues.forEach((q, id) => cancel(id)) }
}
