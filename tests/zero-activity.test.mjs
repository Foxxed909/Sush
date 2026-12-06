import { test } from 'vitest'
import assert from 'node:assert/strict'
import { watchActivity, startActivePolling, createActiveFrameLoop } from '../src/renderer/src/lib/activityScheduling.js'

function fixture() {
  function target() {
    const handlers = new Map()
    return {
      addEventListener(name, fn) { if (!handlers.has(name)) handlers.set(name, new Set()); handlers.get(name).add(fn) },
      removeEventListener(name, fn) { handlers.get(name)?.delete(fn) },
      emit(name) { for (const fn of handlers.get(name) || []) fn() },
      count() { return [...handlers.values()].reduce((n, set) => n + set.size, 0) }
    }
  }
  let focus = true
  const observers = new Set()
  const win = target()
  const doc = Object.assign(target(), { hidden: false, body: { dataset: {} }, hasFocus: () => focus })
  class Observer {
    constructor(fn) { this.fn = fn }
    observe(body, opts) { assert.equal(body, doc.body); assert.deepEqual(opts.attributeFilter, ['data-sleeping']); observers.add(this.fn) }
    disconnect() { observers.delete(this.fn) }
  }
  let now = 0, seq = 0, wakes = 0
  const tasks = new Map()
  const schedule = (fn, delay, repeat = false) => { const id = seq++; tasks.set(id, { fn, at: now + delay, delay, repeat }); return id }
  const cancel = id => tasks.delete(id)
  return {
    win, doc, Observer,
    sleep(value) { if (value) doc.body.dataset.sleeping = '1'; else delete doc.body.dataset.sleeping; for (const fn of observers) fn() },
    focus(value) { focus = value; win.emit(value ? 'focus' : 'blur') },
    hide(value) { doc.hidden = value; doc.emit('visibilitychange') },
    schedule, cancel,
    interval: (fn, delay) => schedule(fn, delay, true),
    request: fn => schedule(() => fn(now), 16),
    pending: () => tasks.size,
    wakes: () => wakes,
    listeners: () => win.count() + doc.count() + observers.size,
    advance(ms) {
      const end = now + ms
      while (tasks.size) {
        const [id, task] = [...tasks].sort((a, b) => a[1].at - b[1].at)[0]
        if (task.at > end) break
        now = task.at; wakes++
        if (task.repeat) task.at += task.delay
        else tasks.delete(id)
        task.fn()
      }
      now = end
    }
  }
}

const activity = env => ({ win: env.win, doc: env.doc, Observer: env.Observer })
const polling = env => ({ ...activity(env), schedule: env.interval, cancel: env.cancel })
const frames = env => ({ request: env.request, cancelFrame: env.cancel, schedule: env.schedule, cancelTimer: env.cancel })

test('polling: sleeping cancels timers, wake reads immediately exactly once', () => {
  const env = fixture()
  let reads = 0
  const stop = startActivePolling(() => reads++, 1000, polling(env))
  assert.equal(reads, 1)
  assert.equal(env.pending(), 1)
  env.advance(3000)
  assert.equal(reads, 4)
  env.sleep(true)
  assert.equal(env.pending(), 0)
  const before = env.wakes()
  env.advance(60_000)
  assert.equal(env.wakes(), before)
  env.sleep(false); env.focus(true); env.hide(false)
  assert.equal(reads, 5)
  assert.equal(env.pending(), 1)
  stop(); env.advance(60_000); env.sleep(true); env.sleep(false)
  assert.equal(reads, 5)
  assert.equal(env.pending(), 0)
  assert.equal(env.listeners(), 0)
})

test('polling: all 512 three-transition sequences respect combined activity conditions', () => {
  // Exhaustively enumerate the six transition types, plus duplicate events.
  const actions = ['sleep', 'wake', 'blur', 'focus', 'hide', 'show', 'tick', 'duplicate']
  // 8^3 traces, with an initial active state and three arbitrary transitions.
  for (const a of actions) for (const b of actions) for (const c of actions) {
    const env = fixture()
    let reads = 0
    let active = true, sleep = false, focus = true, hidden = false
    const stop = startActivePolling(() => reads++, 100, polling(env))
    let expected = 1
    for (const action of [a, b, c]) {
      if (action === 'sleep') { sleep = true; env.sleep(true) }
      if (action === 'wake') { sleep = false; env.sleep(false) }
      if (action === 'blur') { focus = false; env.focus(false) }
      if (action === 'focus') { focus = true; env.focus(true) }
      if (action === 'hide') { hidden = true; env.hide(true) }
      if (action === 'show') { hidden = false; env.hide(false) }
      if (action === 'duplicate') { env.focus(focus); env.hide(hidden); env.sleep(sleep) }
      if (action === 'tick') { env.advance(100); if (active) expected++ }
      const next = focus && !sleep && !hidden
      if (next && !active) expected++
      active = next
      assert.equal(reads, expected, [a, b, c, action].join('/'))
      assert.equal(env.pending(), active ? 1 : 0)
    }
    stop(); assert.equal(env.pending(), 0); assert.equal(env.listeners(), 0)
  }
})

test('frame loop: no timer or RAF while hidden or sleeping; visible unfocused still draws', () => {
  const env = fixture()
  let drawn = 0
  const loop = createActiveFrameLoop(() => { drawn++; return 50 }, frames(env))
  const stop = watchActivity(loop.setActive, { ...activity(env), requireFocus: false })
  env.advance(16)
  assert.equal(drawn, 1)
  env.focus(false)
  env.advance(66)
  assert.equal(drawn, 2)
  env.hide(true); loop.kick(); assert.equal(env.pending(), 0)
  let before = env.wakes()
  env.advance(60_000); assert.equal(env.wakes(), before)
  env.sleep(true); env.hide(false); assert.equal(env.pending(), 0)
  env.sleep(false); assert.equal(env.pending(), 1)
  env.advance(16); assert.equal(drawn, 3)
  loop.kick(); loop.kick(); assert.equal(env.pending(), 1)
  env.sleep(true); before = env.wakes()
  env.advance(60_000); assert.equal(env.wakes(), before)
  stop(); loop.dispose(); env.sleep(false); loop.kick(); assert.equal(env.pending(), 0); assert.equal(env.listeners(), 0)
})

test('frame loop: kick interrupts idle delay, pause during RAF cancels it', () => {
  const env = fixture()
  let framesDrawn = 0
  const loop = createActiveFrameLoop(() => { framesDrawn++; return 250 }, frames(env))
  loop.setActive(true); env.advance(16)
  assert.equal(framesDrawn, 1)
  loop.kick(); assert.equal(env.pending(), 1)
  env.advance(16); assert.equal(framesDrawn, 2)
  loop.kick(); loop.setActive(false)
  env.advance(1000); assert.equal(framesDrawn, 2)
  loop.setActive(true); env.advance(16); assert.equal(framesDrawn, 3)
  loop.dispose(); assert.equal(env.pending(), 0)
})

test('scheduler cost: one minute asleep produces zero polling or frame callbacks', () => {
  const env = fixture()
  let reads = 0, draws = 0
  const intervals = [1000, 2000, 5000, 5000, 10_000, 30_000, 120_000]
  const stops = intervals.map(ms => startActivePolling(() => reads++, ms, polling(env)))
  const loop = createActiveFrameLoop(() => { draws++; return 50 }, frames(env))
  const unwatch = watchActivity(loop.setActive, { ...activity(env), requireFocus: false })
  env.sleep(true)
  const baseline = intervals.reduce((sum, ms) => sum + Math.floor(60_000 / ms), 0)
  assert.equal(baseline, 122)
  const before = env.wakes()
  env.advance(60_000)
  assert.equal(env.wakes() - before, 0)
  assert.equal(reads, intervals.length)
  assert.equal(draws, 0)
  stops.forEach(stop => stop()); unwatch(); loop.dispose(); assert.equal(env.listeners(), 0)
})
