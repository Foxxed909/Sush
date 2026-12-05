import { test } from 'vitest'
import assert from 'node:assert/strict'
import { parseArgs } from '../term/src/args.mjs'

function* permutations(items) {
  if (!items.length) { yield []; return }
  for (let i = 0; i < items.length; i++) {
    for (const rest of permutations(items.filter((_, j) => j !== i))) yield [items[i], ...rest]
  }
}

test('CLI: distinct flags commute and preserve positional arguments (120 permutations)', () => {
  const groups = [['--model', 'example/model'], ['--effort', 'high'], ['--permission', 'plan'], ['--resume'], ['--dry-run']]
  for (const order of permutations(groups)) {
    const result = parseArgs(['run', 'codex', ...order.flat(), 'a prompt', 'with spaces'])
    assert.deepEqual(result, {
      cmd: 'run', rest: ['codex', 'a prompt', 'with spaces'], model: 'example/model', effort: 'high', permission: 'plan', resume: true,
      help: false, version: false, crew: null, from: null, all: false, once: false, dryRun: true
    })
  }
})

test('CLI: documented aliases are equivalent and crew keeps per-agent effort tokens', () => {
  for (const [a, b, value] of [['--model', '-m', 'm'], ['--effort', '-e', 'high'], ['--permission', '--mode', 'plan']]) {
    assert.deepEqual(parseArgs(['run', 'claude', a, value]), parseArgs(['run', 'claude', b, value]))
  }
  assert.deepEqual(parseArgs(['run', 'claude', '--resume']), parseArgs(['run', 'claude', '-c']))
  assert.deepEqual(parseArgs(['--version']), parseArgs(['-v']))
  assert.deepEqual(parseArgs(['--help']), parseArgs(['-h']))
  assert.deepEqual(parseArgs(['crew', 'codex', '--effort', 'codex=high']).rest, ['codex', '--effort', 'codex=high'])
})
