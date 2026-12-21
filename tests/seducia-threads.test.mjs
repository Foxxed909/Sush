import { describe, expect, it, beforeEach } from 'vitest'
import { claimApproval, finishApproval, enqueueMessage, claimMessage, finishMessage, manageQueue, __resetSeduciaThreads, activeThread, newThread, removeThread, selectThread, threadStatus, updateThread } from '../src/renderer/src/lib/seduciaThreads.js'

const mem = new Map()
globalThis.localStorage = { getItem: k => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: k => mem.delete(k), clear: () => mem.clear() }

describe('Seducia threads', () => {
  beforeEach(() => { localStorage.clear(); __resetSeduciaThreads(null) })

  it('titles a thread from its first ask and derives status', () => {
    const t = activeThread()
    updateThread(t.id, x => ({ ...x, log: [{ id: 1, role: 'you', text: 'tidy   up the repo' }, { id: 2, role: 'seducia', text: '', streaming: true }] }))
    expect(activeThread().title).toBe('tidy up the repo')
    expect(threadStatus(activeThread())).toBe('working')
    updateThread(t.id, x => ({ ...x, log: x.log.map(e => ({ ...e, streaming: false, approvals: e.role === 'seducia' ? [{ key: 'a', status: null }] : undefined })) }))
    expect(threadStatus(activeThread())).toBe('needs')
  })

  it('reuses an empty chat, switches threads and never leaves zero', () => {
    const first = activeThread().id
    expect(newThread()).toBe(first)
    updateThread(first, x => ({ ...x, log: [{ id: 1, role: 'you', text: 'a' }] }))
    const second = newThread()
    expect(second).not.toBe(first)
    selectThread(first)
    expect(activeThread().id).toBe(first)
    removeThread(first)
    removeThread(second)
    expect(activeThread()).toBeTruthy()
  })
})

describe('durable Seducia message queue', () => {
  let id
  beforeEach(() => {
    localStorage.clear()
    __resetSeduciaThreads()
    id = activeThread().id
  })
  const send = key => enqueueMessage(id, key, 'ask ' + key, 'A')
  const take = () => claimMessage(id, 'A')
  const done = key => finishMessage(id, key, { text: 'ok' }, 'ok')
  const reload = () => { __resetSeduciaThreads(); return activeThread() }

  it('deduplicates a lost acknowledgement before, during and after execution', () => {
    expect(send('a')).toBe(true)
    expect(send('a')).toBe(false)
    expect(take().id).toBe('a')
    expect(send('a')).toBe(false)
    expect(take()).toBeNull()
    expect(done('a')).toBe(true)
    expect(reload().log).toHaveLength(2)
    expect(send('a')).toBe(false)
    expect(() => enqueueMessage(id, 'a', 'different', 'A')).toThrow(/conflict/)
    expect(enqueueMessage(id, 'b', 'ask a', 'A')).toBe(true)
  })

  it('preserves FIFO and fences a late completion from an old turn', () => {
    send('a')
    take()
    send('b')
    send('c')
    expect(take()).toBeNull()
    done('a')
    expect(take().ai.map(m => m.content)).toEqual(['ask a', 'ok', 'ask b'])
    expect(done('a')).toBe(false)
    expect(take()).toBeNull()
    done('b')
    expect(take().id).toBe('c')
  })

  it('retains a queued-only thread across restart and requires explicit resume', () => {
    send('a')
    expect(reload().queue[0].id).toBe('a')
    expect(take()).toBeNull()
    manageQueue(id, 'a', 'A')
    expect(take().id).toBe('a')
  })

  it('never replays an uncertain dispatch or smuggles it into later history', () => {
    send('a')
    take()
    send('b')
    expect(reload().log.at(-1).text).toMatch(/Interrupted/)
    expect(send('a')).toBe(false)
    expect(take()).toBeNull()
    manageQueue(id, 'b', 'A')
    expect(take().ai).toEqual([{ role: 'user', content: 'ask b' }])
  })

  it('holds queued corrections on stop and protects against stale resume buttons', () => {
    send('a')
    take()
    send('b')
    send('c')
    finishMessage(id, 'a', { error: true, text: 'Stopped' })
    expect(take()).toBeNull()
    manageQueue(id, 'b', 'A', true)
    manageQueue(id, 'b', 'A')
    expect(take()).toBeNull()
    manageQueue(id, 'c', 'A')
    expect(take().id).toBe('c')
  })

  it('commits the reply and dequeue together even before the debounce timer', () => {
    send('a')
    take()
    send('b')
    done('a')
    const t = reload()
    expect(t.log.map(e => e.text)).toEqual(['ask a', 'ok'])
    expect(t.ai.map(m => m.content)).toEqual(['ask a', 'ok'])
    expect(t.queue.map(m => m.id)).toEqual(['b'])
    expect(take()).toBeNull()
    manageQueue(id, 'b', 'A')
    expect(take().ai.map(m => m.content)).toEqual(['ask a', 'ok', 'ask b'])
  })

  it('prevents cross-thread and cross-terminal dispatch', () => {
    send('a')
    expect(claimMessage(id, 'B')).toBeNull()
    expect(newThread()).not.toBe(id)
    expect(take()).toBeNull()
    selectThread(id)
    manageQueue(id, 'a', 'B')
    expect(take()).toBeNull()
    expect(claimMessage(id, 'B').id).toBe('a')
  })

  it('holds work through approval and after uncertain command dispatch', () => {
    send('a')
    take()
    send('b')
    finishMessage(id, 'a', { approvals: [{ key: 'k' }], context: 'A' }, 'ok')
    expect(take()).toBeNull()
    expect(claimApproval(id, activeThread().log.at(-1), true, 'A')).toBe(true)
    expect(take()).toBeNull()
    finishApproval(id, 'a', new Map([['k', 'queued']]), [])
    expect(take()).toBeNull()
    expect(activeThread().held).toBe(true)
  })

  it('does not acknowledge or dispatch if storage fails', () => {
    const save = localStorage.setItem
    const fail = () => { throw new Error('quota') }
    try {
      localStorage.setItem = fail
      expect(() => send('a')).toThrow(/quota/)
      expect(take()).toBeNull()
      localStorage.setItem = save
      send('a')
      localStorage.setItem = fail
      expect(take).toThrow(/quota/)
      expect(activeThread().log).toHaveLength(0)
      localStorage.setItem = save
      take()
      send('b')
      localStorage.setItem = fail
      expect(() => done('a')).toThrow(/quota/)
      expect(take()).toBeNull()
      expect(reload().queue.map(m => m.id)).toEqual(['b'])
    } finally { localStorage.setItem = save }
  })

  it('retains pending messages when history rotates and rejects overflow', () => {
    for (let i = 0; i < 50; i++) send('job' + i)
    expect(() => send('extra')).toThrow(/full/)
    for (let i = 0; i < 35; i++) {
      const other = newThread()
      updateThread(other, t => ({ ...t, log: [{ role: 'you', text: 'another' }] }))
    }
    reload()
    selectThread(id)
    expect(activeThread().queue).toHaveLength(50)
  })

  it('refuses to overwrite a newer snapshot from another window', () => {
    send('a')
    localStorage.setItem('sush-seducia-threads', '{"threads":[]}')
    expect(take).toThrow(/changed elsewhere/)
    expect(localStorage.getItem('sush-seducia-threads')).toBe('{"threads":[]}')
  })

  it('preserves unreadable history instead of silently replacing it', () => {
    localStorage.setItem('sush-seducia-threads', '{broken')
    id = reload().id
    expect(() => send('a')).toThrow(/history/)
    expect(localStorage.getItem('sush-seducia-threads')).toBe('{broken')
  })

  it('rejects a replay after 200 discards evict the original receipt', () => {
    send('original')
    take()
    done('original')
    for (let i = 0; i < 200; i++) {
      send('skip' + i)
      manageQueue(id, 'skip' + i, 'A', true)
    }
    const t = reload()
    expect(t.receipts.some(r => r.id === 'original')).toBe(false)
    expect(send('original')).toBe(false)
    expect(take()).toBeNull()
    expect(done('original')).toBe(false)
    expect(activeThread().log.map(e => e.text)).toEqual(['ask original', 'ok'])
  })

  it('removes discarded text and context from storage while remembering the ID', () => {
    const submit = () => enqueueMessage(id, 'token', 'private draft', 'private folder')
    submit()
    manageQueue(id, 'token', 'private folder', true)
    const saved = localStorage.getItem('sush-seducia-threads')
    expect(saved).not.toContain('private draft')
    expect(saved).not.toContain('private folder')
    expect(reload().receipts[0].fingerprint).toBeTruthy()
    expect(submit()).toBe(false)
    expect(() => enqueueMessage(id, 'token', 'different', 'private folder')).toThrow(/conflict/)
  })

  it('compacts legacy receipts and removes the old queued title on the next save', () => {
    const old = { id: 'old', text: 'discarded text', context: 'old directory' }
    localStorage.setItem('sush-seducia-threads', JSON.stringify({
      activeId: id, threads: [{ id, title: old.text, log: [], ai: [], receipts: [old] }]
    }))
    reload()
    send('fresh')
    const saved = localStorage.getItem('sush-seducia-threads')
    expect(saved).not.toContain(old.text)
    expect(saved).not.toContain(old.context)
    expect(enqueueMessage(id, old.id, old.text, old.context)).toBe(false)
    take()
    expect(activeThread().title).toBe('ask fresh')
  })

  it('never rewrites an older reply when a legacy running ID collides', () => {
    send('a')
    take()
    const older = { id: 'a', role: 'seducia', text: 'original' }
    updateThread(id, t => ({ ...t, log: [older, ...t.log] }))
    done('a')
    expect(activeThread().log[0]).toEqual(older)
    expect(activeThread().log.at(-1).text).toBe('ok')
  })

  it('rejects IDs that collide with user rows and pending reply IDs', () => {
    send('a')
    expect(() => send('ask-a')).toThrow(/conflict/)
    take()
    done('a')
    expect(() => send('ask-a')).toThrow(/conflict/)
  })

  it('blocks a duplicate already queued by an older build', () => {
    send('a')
    updateThread(id, t => ({ ...t, log: [{ id: 'a', role: 'seducia', text: 'old reply' }] }))
    expect(take).toThrow(/Duplicate queued ID/)
    expect(activeThread().queue[0].running).toBeFalsy()
    manageQueue(id, 'a', 'A', true)
    expect(reload().log[0].text).toBe('old reply')
  })
})
