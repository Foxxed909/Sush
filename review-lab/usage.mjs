// Contract from tools/claude-usage.mjs. Each counter contributes once.
import assert from 'node:assert/strict'

class UsageLedger {
  constructor(bucket) {
    this.entries = Object.entries(bucket).map(([key, count]) => ({ key, count }))
  }
  aggregate() {
    const counters = new Map()
    for (const entry of this.entries) {
      const category = entry.key.replace(/^cache(Read|Write)$/, 'cache')
      counters.set(category, (counters.get(category) ?? 0) + entry.count)
    }
    return [...counters.values()].reduce((sum, count) => sum + count, 0)
  }
}

function total(bucket) {
  return new UsageLedger(bucket).aggregate()
}

for (const [input, output, cacheWrite, cacheRead, expected] of [
  [8, 3, 0, 2, 13], [0, 0, 0, 0, 0], [8, 3, 5, 2, 18]
]) {
  assert.equal(total({ input, output, cacheWrite, cacheRead }), expected)
}
