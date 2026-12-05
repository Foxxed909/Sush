import { performance } from 'node:perf_hooks'

// Send the first chunk immediately. Coalesce subsequent chunks in a short
// window, without allowing an unbounded queue or postponing output forever.
export function createPtyOutputBatcher(send, {
  intervalMs = 8,
  maxChars = 32_768,
  now = () => performance.now(),
  schedule = setTimeout,
  cancel = clearTimeout
} = {}) {
  let queued = ''
  let timer = null
  let nextSend = -Infinity

  function clearTimer() {
    if (timer !== null) cancel(timer)
    timer = null
  }

  function deliver(data) {
    nextSend = now() + intervalMs
    send(data)
  }

  function flush() {
    clearTimer()
    if (!queued) return
    const data = queued
    queued = ''
    deliver(data)
  }

  function push(data) {
    if (!data) return
    if (queued.length + data.length > maxChars) flush()
    if (data.length >= maxChars || (!queued && now() >= nextSend)) {
      deliver(data)
      return
    }
    queued += data
    if (queued.length >= maxChars || now() >= nextSend) flush()
    else if (timer === null) timer = schedule(flush, Math.max(0, nextSend - now()))
  }

  // Explicit teardown/window replacement must never deliver buffered bytes
  // to a different session or renderer. The scrollback store is independent.
  function discard() {
    clearTimer()
    queued = ''
    nextSend = -Infinity
  }

  return { push, flush, discard }
}
