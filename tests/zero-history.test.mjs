import { test } from 'vitest'
import assert from 'node:assert/strict'
import { parseGitPorcelainZ } from '../src/main/git-porcelain.js'
import { isGitFileStaged } from '../src/renderer/src/lib/gitStatus.js'
import { registerTerminal, unregisterTerminal, pasteAndSubmit } from '../src/renderer/src/lib/terminalRegistry.js'
import { isSensitiveCommand, redactSensitiveCommand } from '../src/renderer/src/lib/commandPrivacy.js'

function random(seed) {
  return max => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % max }
}

test('composer: all 64 three-action lifecycle traces submit only to the original mounted terminal', () => {
  const actions = ['keep', 'close', 'replace', 'stale-cleanup']
  for (const a of actions) for (const b of actions) for (const c of actions) {
    const id = 'test-tab'
    const pasted = [], scheduled = [], submitted = []
    const original = { paste: text => pasted.push(text) }
    const replacement = { paste: () => assert.fail('wrong paste target') }
    let current = original
    registerTerminal(id, original)
    try {
      assert.equal(pasteAndSubmit(id, 'first\nsecond', () => submitted.push(current), { schedule: fn => scheduled.push(fn) }), true)
      assert.deepEqual(pasted, ['first\nsecond'])
      assert.equal(scheduled.length, 1)
      assert.equal(submitted.length, 0)
      for (const action of [a, b, c]) {
        if (action === 'close') { if (current) unregisterTerminal(id, current); current = null }
        if (action === 'replace') { registerTerminal(id, replacement); current = replacement }
        if (action === 'stale-cleanup') { unregisterTerminal(id, original); if (current === original) current = null }
      }
      scheduled[0]()
      assert.deepEqual(submitted, current === original ? [original] : [], [a, b, c].join('/'))
    } finally { unregisterTerminal(id, original); unregisterTerminal(id, replacement) }
  }
})

test('Git porcelain: 4,000 generated records preserve exact names, rename/copy destinations and staged column', () => {
  const next = random(0x47517)
  const names = ['leading space', '  spaces  ', 'line\nbreak', 'tab\tname', 'a -> b', 'Unicode-\u03a9', '--option', '?? phantom', 'nested/file']
  const statuses = [' M', 'M ', 'MM', 'A ', 'D ', ' D', 'R ', 'C ', 'RM', '??', '!!']
  for (let trial = 0; trial < 200; trial++) {
    const encoded = [], expected = [], staged = []
    for (let i = 0; i < 20; i++) {
      const rawStatus = statuses[next(statuses.length)]
      const path = names[next(names.length)] + '-' + i
      encoded.push(rawStatus + ' ' + path)
      if (rawStatus.includes('R') || rawStatus.includes('C')) encoded.push('?? phantom-source-' + i)
      expected.push({ rawStatus, path, status: rawStatus.trim() })
      if (rawStatus[0] === 'R') expected.at(-1).renameFrom = '?? phantom-source-' + i
      staged.push(['M', 'A', 'D', 'R', 'C'].includes(rawStatus[0]))
    }
    const parsed = parseGitPorcelainZ(encoded.join('\0') + '\0')
    assert.deepEqual(parsed, expected, String(trial))
    assert.deepEqual(parsed.map(isGitFileStaged), staged, String(trial))
  }
})

test('command privacy: sensitive syntax remains redacted under generated case and whitespace variants', () => {
  const next = random(0x8128)
  const spaces = [' ', '  ', '\t', ' \t ', '\n']
  const casing = text => [...text].map(c => next(2) ? c.toUpperCase() : c.toLowerCase()).join('')
  for (let i = 0; i < 512; i++) {
    const space = () => spaces[next(spaces.length)]
    const value = 'synthetic-private-value-' + i
    const secret = space() + casing('secrets') + space() + casing('set') + space() + 'KEY' + space() + value + space()
    const jwt = space() + casing('jwt') + space() + value + space()
    assert.equal(isSensitiveCommand(secret), true)
    assert.equal(isSensitiveCommand(jwt), true)
    assert.equal(redactSensitiveCommand(secret), 'secrets set KEY <redacted>')
    assert.equal(redactSensitiveCommand(jwt), 'jwt <redacted>')
    const ordinary = 'git status --short ' + i
    assert.equal(isSensitiveCommand(ordinary), false)
    assert.equal(redactSensitiveCommand(ordinary), ordinary)
  }
})
