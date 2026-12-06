import { test } from 'vitest'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createOsc7Parser } from '../src/main/osc7.js'

const paths = ['plain', 'with spaces', 'Unicode-\u03a9', 'hash#percent%'].map(p => join(tmpdir(), p))
const urls = paths.map(p => pathToFileURL(p).href)
const osc = (url, end = '\x07') => '\x1b]7;' + url + end

// Original complete-chunk policy, copied from ipc.js. It deliberately cannot
// reconstruct sequences spanning callbacks.
function original(data) {
  let cwd = null
  for (const match of String(data ?? '').matchAll(/\x1b\]7;([^\x07\x1b]*)(?:\x07|\x1b\\)/g)) {
    const value = match[1]
    try { cwd = fileURLToPath(value) }
    catch { try { cwd = decodeURIComponent(value.replace(/^file:\/+/, '')) } catch { /* invalid */ } }
  }
  return cwd
}

function parseParts(parts, options) {
  const parse = createOsc7Parser(options)
  let last = null
  for (const part of parts) {
    const found = parse(part)
    if (found !== null) last = found
  }
  return last
}

test('OSC7: every two-way partition, both terminators and one-code-unit chunks', () => {
  for (let n = 0; n < urls.length; n++) for (const end of ['\x07', '\x1b\\']) {
    const stream = 'noise\x1b[31m' + osc(urls[n], end) + '\r\nPS> '
    assert.equal(original(stream), paths[n])
    for (let split = 0; split <= stream.length; split++) {
      assert.equal(parseParts([stream.slice(0, split), stream.slice(split)]), paths[n], String(split))
    }
    assert.equal(parseParts(stream.split('')), paths[n])
  }
})

test('OSC7: generated stream partitions retain the same last valid cwd', () => {
  let seed = 0x705
  const next = max => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % max }
  for (let trial = 0; trial < 512; trial++) {
    const chosen = next(urls.length)
    const stream = 'out\x1b]0;title\x07' + osc(urls[next(urls.length)]) + '\x1b[0m' + osc(urls[chosen], '\x1b\\') + 'tail'
    const parts = []
    for (let i = 0; i < stream.length;) { const size = 1 + next(13); parts.push(stream.slice(i, i + size)); i += size }
    assert.equal(parseParts(parts), original(stream), String(trial))
    assert.equal(parseParts(parts), paths[chosen])
  }
})

test('OSC7: oversized/incomplete payloads and malformed escapes recover at the next valid sequence', () => {
  const valid = osc(urls[0], '\x1b\\')
  const limit = urls[0].length + 4
  const huge = '\x1b]7;' + 'x'.repeat(limit * 100)
  const parse = createOsc7Parser({ maxChars: limit })
  assert.equal(parse(huge), null)
  assert.equal(parse('\x07'), null)
  assert.equal(parse(huge + '\x07'), null)
  assert.equal(parse('\x1b]7;unterminated' + valid), paths[0])
  assert.equal(parse('\x1b]7;file:///bad%ZZ\x07'), null)
  assert.equal(parse(valid), paths[0])
  assert.equal(parse('\x1b]7;ordinary/path\x07'), 'ordinary/path')
  assert.equal(parseParts([huge.slice(0, 8), huge.slice(8), '\x1b', '\\', valid], { maxChars: limit }), paths[0])
})

test('OSC7: partial state is private to its PTY and cannot create phantom cwd changes', () => {
  const one = createOsc7Parser(), two = createOsc7Parser()
  const prefix = '\x1b]7;'
  assert.equal(one(prefix + urls[0]), null)
  assert.equal(two('\x07'), null)
  assert.equal(two(osc(urls[1])), paths[1])
  assert.equal(one('\x07'), paths[0])
  assert.equal(one('\x1b]0;title\x07' + '\x1b[32m' + 'regular text'), null)
  assert.equal(two('\\'), null)
})
