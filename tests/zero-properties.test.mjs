import { test } from 'vitest'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ScrollbackStore } from '../src/main/shell/scrollback.js'
import { createPtyLaunchGate } from '../src/main/pty-launch-gate.js'

function withStore(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'sush-zero-'))
  const store = new ScrollbackStore(dir)
  try { return fn(store, dir) }
  finally { store.flush(); rmSync(dir, { recursive: true, force: true }) }
}

function generator(seed) {
  return max => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return (seed >>> 8) % max
  }
}

test('scrollback: every two-way partition and seeded multi-way partitions preserve plain text', () => withStore(store => {
  const corpus = [
    ['hello\x1b[31mred\x1b[0m\nworld', 'hellored\nworld'],
    ['a\x1b]0;window title\x07b', 'ab'],
    ['a\x1b]8;;https://example.test\x1b\\link\x1b]8;;\x1b\\z', 'alinkz'],
    ['a\x1bPignored payload\x1b\\b\x1b(Bc', 'abc'],
    ['🙂\x1b[?25lΩ\x1b[?25hİΣ', '🙂ΩİΣ'],
    ['a\x1b[123\nend', 'a\nend'],
    ['first\x1b]unterminated', 'first']
  ]
  for (const [source, expected] of corpus) {
    for (let split = 0; split <= source.length; split++) {
      store.attach('one', null, { persist: false })
      store.append('one', source.slice(0, split))
      store.append('one', source.slice(split))
      assert.equal(store.tail('one', 60_000), expected, JSON.stringify({ source, split }))
    }
  }
  const next = generator(0x5a55)
  const source = corpus.slice(0, 5).map(([s]) => s).join(' | ')
  const expected = corpus.slice(0, 5).map(([, s]) => s).join(' | ')
  for (let trial = 0; trial < 256; trial++) {
    store.attach('one', null, { persist: false })
    for (let offset = 0; offset < source.length;) {
      const size = 1 + next(13)
      store.append('one', source.slice(offset, offset + size))
      offset += size
    }
    assert.equal(store.tail('one', 60_000), expected, `partition trial ${trial}`)
  }
}))

test('scrollback: retained history matches an independent bounded recency model', () => withStore((store, dir) => {
  const next = generator(0x7123)
  const model = []
  for (let step = 0; step < 600; step++) {
    const key = `u:user:workspace-${next(87)}`
    const text = `value-${step}`
    const persist = next(5) !== 0
    store.attach('one', key, { persist })
    store.append('one', text)
    store.persist('one')
    if (persist) {
      const index = model.findIndex(row => row[0] === key)
      if (index >= 0) model.splice(index, 1)
      model.push([key, text])
      if (model.length > 40) model.shift()
    }
    assert.deepEqual([...store.saved], model, `seed 0x7123 step ${step}`)
    assert.equal(store.live.size, 0)
  }
  store.flush()
  assert.deepEqual(Object.entries(JSON.parse(readFileSync(store.file, 'utf8'))), model)
  assert.deepEqual([...new ScrollbackStore(dir).saved], model)
}))

test('scrollback: legacy snapshots and live tails obey the retention limits', () => withStore((store, dir) => {
  const old = Object.fromEntries(Array.from({ length: 55 }, (_, i) => [`u:user:old-${i}`, 'x'.repeat(61_000)]))
  writeFileSync(store.file, JSON.stringify(old))
  const loaded = new ScrollbackStore(dir)
  assert.equal(loaded.saved.size, 40)
  assert.equal(loaded.saved.has('u:user:old-14'), false)
  assert.equal(loaded.saved.get('u:user:old-15').length, 60_000)
  loaded.attach('a', 'u:user:new')
  for (let i = 0; i < 100; i++) loaded.append('a', `${i}:` + 'y'.repeat(1000))
  assert.equal(loaded.live.get('a').text.length, 60_000)
  assert.equal(loaded.tail('a').length, 2400)
  loaded.persist('a')
  assert.equal(loaded.restoreFor('u:user:new').length, 6000)
  loaded.flush()
}))

test('scrollback: lazy line scan matches the original split-based search over generated inputs', () => withStore(store => {
  const next = generator(0x9981)
  const atoms = ['foo', 'FOO', 'bar', 'BAR', '', ' Σ ', 'İ', '🙂', ' ', 'x'.repeat(230), 'FOO\r']
  const terms = ['foo', 'bar', 'Σ', 'i', '🙂', 'missing', 'foo\nbar', ' ']
  for (let trial = 0; trial < 500; trial++) {
    const text = Array.from({ length: 1 + next(100) }, () => atoms[next(atoms.length)]).join('\n')
    const term = terms[next(terms.length)]
    const max = next(12)
    store.attach('live', 'u:owner:live', { persist: false })
    store.append('live', text)
    store.attach('other', 'u:other:live', { persist: false })
    store.append('other', text)
    const q = term.trim().toLowerCase()
    const hits = q ? text.split('\n').map((value, i) => ({ value, line: i + 1 }))
      .filter(row => row.value.toLowerCase().includes(q)).slice(0, max)
      .map(row => ({ line: row.line, text: row.value.trim().slice(0, 200) })) : []
    const expected = hits.length ? [{ tabId: 'live', lines: hits }] : []
    assert.deepEqual(store.search(term, { maxPerSession: max, savedKeyPrefix: 'u:owner:' }), expected, `seed 0x9981 trial ${trial}`)
  }
}))

// Exhaustive finite scheduler: two tab IDs, one slot, six actions, four steps.
// 'close' and 'switch' also remove live sessions, as the real IPC teardown does.
test('PTY: bounded scheduler preserves capacity, deduplication and cancellation (1296 traces)', async () => {
  const actions = ['launch-a', 'launch-b', 'close-a', 'close-b', 'complete', 'switch']
  async function check(trace) {
    const sessions = new Map()
    const actualQueue = []
    let owner = 'user-a'
    const gate = createPtyLaunchGate({ sessions, limit: 1, identity: () => owner, start: async ({ tabId }, current) => {
      await new Promise(resolve => actualQueue.push({ tabId, resolve }))
      current()
      sessions.set(tabId, owner)
    } })
    const active = new Map()
    const pending = new Map()
    const expectedQueue = []
    const context = trace.join(', ')
    async function complete() {
      if (!expectedQueue.length) return
      const expected = expectedQueue.shift()
      const actual = actualQueue.shift()
      assert.equal(actual?.tabId, expected.id, context)
      const succeeds = pending.get(expected.id) === expected && expected.owner === owner
      actual.resolve()
      assert.equal(await expected.result, succeeds, context)
      if (succeeds) active.set(expected.id, owner)
      if (pending.get(expected.id) === expected) pending.delete(expected.id)
    }
    for (const action of trace) {
      const id = action.slice(-1)
      if (action.startsWith('launch')) {
        const job = gate.launch({ tabId: id })
        const result = job.then(() => true, () => false)
        if (pending.has(id)) {
          assert.equal(job, pending.get(id).job, context)
        } else if (!active.has(id) && (active.size || pending.size)) {
          await Promise.resolve()
          assert.equal(actualQueue.length, expectedQueue.length, context)
          assert.equal(await result, false, context)
        } else {
          const token = { id, owner, job, result }
          pending.set(id, token)
          expectedQueue.push(token)
        }
        await Promise.resolve()
      } else if (action.startsWith('close')) {
        gate.cancel(id); sessions.delete(id); pending.delete(id); active.delete(id)
      } else if (action === 'switch') {
        gate.cancelAll(); sessions.clear(); pending.clear(); active.clear()
        owner = owner === 'user-a' ? 'user-b' : 'user-a'
      } else await complete()
      assert.deepEqual([...sessions], [...active], context)
      assert.ok(sessions.size <= 1, context)
      assert.equal(actualQueue.length, expectedQueue.length, context)
    }
    while (expectedQueue.length) await complete()
    assert.deepEqual([...sessions], [...active], context)
  }
  for (const a of actions) for (const b of actions) for (const c of actions) for (const d of actions) await check([a, b, c, d])
}, 15000)

test('scrollback: live results replace saved results for the same key and respect owner prefixes', () => withStore(store => {
  for (const key of ['u:one:work', 'u:one:closed', 'u:two:work']) {
    store.attach(key, key)
    store.append(key, 'hit saved')
    store.persist(key)
  }
  store.attach('live', 'u:one:work', { persist: false })
  store.append('live', 'hit live')
  const live = { tabId: 'live', lines: [{ line: 1, text: 'hit live' }] }
  const saved = { key: 'u:one:closed', saved: true, lines: [{ line: 1, text: 'hit saved' }] }
  assert.deepEqual(store.search('hit', { savedKeyPrefix: 'u:one:' }), [live, saved])
  assert.deepEqual(store.search('hit', { savedKeyPrefix: 'u:one:', includeSaved: false }), [live])
  assert.deepEqual(store.search('hit', { savedKeyPrefix: 'u:two:' }), [{ key: 'u:two:work', saved: true, lines: [{ line: 1, text: 'hit saved' }] }])
}))
