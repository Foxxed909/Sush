// Deterministic dispatch-count workload, not an Electron wall-clock benchmark.
// Run: node tools/zero-pty-output-bench.mjs
import assert from 'node:assert/strict'
import { createPtyOutputBatcher } from '../src/main/pty-output-batcher.js'

function simulate(sessions, spacingMs, chunksPerSession = 1000) {
  let now = 0
  let seq = 0
  const tasks = new Map()
  const clock = {
    now: () => now,
    schedule(fn, delay) { const id = ++seq; tasks.set(id, { fn, at: now + delay }); return id },
    cancel(id) { tasks.delete(id) }
  }
  function advance(to) {
    while (tasks.size) {
      const [id, task] = [...tasks].sort((a, b) => a[1].at - b[1].at)[0]
      if (task.at > to) break
      tasks.delete(id); now = task.at; task.fn()
    }
    now = to
  }
  const received = Array.from({ length: sessions }, () => '')
  const issued = Array.from({ length: sessions }, () => '')
  const enqueuedAt = Array.from({ length: sessions }, () => [])
  const offsets = Array.from({ length: sessions }, () => 0)
  let messages = 0
  let maxDelayMs = 0
  const batchers = received.map((_, session) => createPtyOutputBatcher(data => {
    received[session] += data
    const end = offsets[session] + data.length / 80
    for (let i = offsets[session]; i < end; i++) maxDelayMs = Math.max(maxDelayMs, now - enqueuedAt[session][i])
    offsets[session] = end
    messages++
  }, clock))
  for (let i = 0; i < chunksPerSession; i++) {
    advance(i * spacingMs)
    for (let session = 0; session < sessions; session++) {
      const chunk = `${session}:${i}:`.padEnd(80, 'x')
      issued[session] += chunk
      enqueuedAt[session].push(now)
      batchers[session].push(chunk)
    }
  }
  advance(now + 8)
  for (const batch of batchers) batch.flush()
  assert.deepEqual(received, issued)
  assert.equal(tasks.size, 0)
  const baseline = sessions * chunksPerSession
  return { sessions, spacingMs, chunksPerSession, baseline, messages, reductionPct: +(100 * (1 - messages / baseline)).toFixed(2), dispatchRatio: +(baseline / messages).toFixed(2), maxDelayMs }
}
console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, chunkChars: 80, intervalMs: 8, maxQueuedChars: 32768, results: [0, 1, 16].flatMap(spacing => [1, 5, 10, 20].map(n => simulate(n, spacing))) }, null, 2))
