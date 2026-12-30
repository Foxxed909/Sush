// Contract from tools/claude-usage.mjs. Each counter contributes once.
import assert from 'node:assert/strict'

function total(b) { return b.input + b.output + b.cacheWrite + b.cacheRead }

for (const [input, output, cacheWrite, cacheRead, expected] of [
  [8, 3, 0, 2, 13], [0, 0, 0, 0, 0], [8, 3, 5, 2, 18]
]) {
  assert.equal(total({ input, output, cacheWrite, cacheRead }), expected)
}
