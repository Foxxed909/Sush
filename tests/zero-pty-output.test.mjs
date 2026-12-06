import { test } from 'vitest'
import assert from 'node:assert/strict'
import { createPtyOutputBatcher } from '../src/main/pty-output-batcher.js'

function clock() {
  let time = 0
  let id = 0
  const tasks = new Map()
  return {
    now: () => time,
    schedule(fn, delay) { const key = ++id; tasks.set(key, { fn, at: time + delay }); return key },
    cancel(key) { tasks.delete(key) },
    pending: () => tasks.size,
    advance(to) {
      assert.ok(to >= time)
      while (tasks.size) {
        const [key, task] = [...tasks].sort((a, b) => a[1].at - b[1].at)[0]
        if (task.at > to) break
        tasks.delete(key)
        time = task.at
        task.fn()
      }
      time = to
    }
  }
}

function fixture(options = {}) {
  const timer = clock()
  const sent = []
  const batch = createPtyOutputBatcher(data => sent.push({ data, at: timer.now() }), { ...timer, ...options })
  return { timer, sent, batch }
}

function random(seed) {
  return max => { seed = (Math.imul(1664525, seed) + 1013904223) >>> 0; return (seed >>> 8) % max }
}

test('PTY output: idle chunks are immediate; burst deadline never slides', () => {
  const { timer, sent, batch } = fixture()
  batch.push('a')
  assert.deepEqual(sent, [{ data: 'a', at: 0 }])
  assert.equal(timer.pending(), 0)
  for (let i = 1; i <= 7; i++) { timer.advance(i); batch.push(String(i)) }
  assert.equal(timer.pending(), 1)
  timer.advance(8)
  assert.deepEqual(sent, [{ data: 'a', at: 0 }, { data: '1234567', at: 8 }])
  timer.advance(50)
  batch.push('z')
  assert.deepEqual(sent.at(-1), { data: 'z', at: 50 })
  assert.equal(timer.pending(), 0)
})

test('PTY output: size cap and oversized original chunks preserve order', () => {
  const { timer, sent, batch } = fixture({ maxChars: 8 })
  batch.push('a'); batch.push('bcde'); batch.push('fghij'); batch.push('k'.repeat(12)); batch.push('l')
  assert.deepEqual(sent.map(x => x.data), ['a', 'bcde', 'fghij', 'k'.repeat(12)])
  assert.equal(timer.pending(), 1)
  batch.flush()
  assert.equal(sent.map(x => x.data).join(''), 'abcdefghij' + 'k'.repeat(12) + 'l')
  assert.equal(timer.pending(), 0)
  timer.advance(100)
  assert.equal(sent.length, 5)
})

test('PTY output: explicit flush is an ordering barrier, discard invalidates pending bytes', () => {
  const { timer, sent, batch } = fixture()
  batch.push('first'); batch.push('last'); batch.flush()
  sent.push({ data: '[exit or cwd state]', at: timer.now() })
  assert.equal(sent.map(x => x.data).join(''), 'firstlast[exit or cwd state]')
  batch.push('old secret')
  batch.discard()
  assert.equal(timer.pending(), 0)
  batch.push('new session')
  timer.advance(100)
  assert.equal(sent.map(x => x.data).join(''), 'firstlast[exit or cwd state]new session')
})

test('PTY output: generated partitions, Unicode, ANSI and barriers preserve byte-stream ordering', () => {
  const next = random(0x2002)
  const atoms = ['abc', '\x1b[31m', '\x1b]7;file:///a\x07', '\x1b[0m', '\ud83d', '\ude42', '\r\n', '', 'Ω', 'x'.repeat(900)]
  for (let trial = 0; trial < 300; trial++) {
    const { timer, sent, batch } = fixture({ maxChars: 256 })
    let expected = ''
    for (let step = 0; step < 200; step++) {
      timer.advance(timer.now() + next(5))
      const text = atoms[next(atoms.length)]
      expected += text
      batch.push(text)
      if (next(9) === 0) {
        batch.flush()
        assert.equal(sent.map(x => x.data).join(''), expected, `trial ${trial}, step ${step}`)
        assert.equal(timer.pending(), 0)
      }
      assert.ok(timer.pending() <= 1)
    }
    batch.flush()
    assert.equal(sent.map(x => x.data).join(''), expected, `trial ${trial}`)
    assert.equal(timer.pending(), 0)
  }
})

test('PTY output: interleaved sessions remain independent after close and tab ID reuse', () => {
  const timer = clock()
  const sent = []
  const sessions = new Map()
  function open(id, owner) {
    const token = {}
    sessions.set(id, token)
    const batch = createPtyOutputBatcher(data => {
      if (sessions.get(id) === token) sent.push({ id, owner, data })
    }, timer)
    return batch
  }
  const first = open('same', 'a')
  const other = open('other', 'a')
  first.push('visible'); first.push('discard-me'); other.push('live'); other.push('later')
  first.discard(); sessions.delete('same')
  const replacement = open('same', 'b')
  replacement.push('fresh'); replacement.push('new')
  timer.advance(8)
  assert.deepEqual(sent, [
    { id: 'same', owner: 'a', data: 'visible' },
    { id: 'other', owner: 'a', data: 'live' },
    { id: 'same', owner: 'b', data: 'fresh' },
    { id: 'other', owner: 'a', data: 'later' },
    { id: 'same', owner: 'b', data: 'new' }
  ])
  assert.equal(timer.pending(), 0)
})
