import { useSyncExternalStore } from 'react'

// Seducia conversations as threads (after T3: every conversation is a thread
// with a status in the sidebar). A tiny external store shared by the chat
// pane and the sidebar, persisted per user (localStorage keys starting with
// `sush` are scoped by lib/userScope).
//
// thread: { id, title, log: [entry], ai: [{ role, content }], createdAt, updatedAt }
// Status is derived, never stored: working (a reply is streaming), needs
// (an action waits for approval), settled.

const KEY = 'sush-seducia-threads'
const MAX_THREADS = 30
const MAX_LOG = 200
const MAX_AI = 40

let seq = Date.now()
export const nextEntryId = () => ++seq
const newId = () => `sz-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`

function blank(now = Date.now()) {
  return { id: newId(), title: '', log: [], ai: [], createdAt: now, updatedAt: now }
}

function recoverEntry(e) {
  if (e.approvals?.some(a => a.status === 'dispatching')) {
    return { ...e, error: true, text: e.text + '\nInterrupted during approval. Check what ran before retrying.',
      approvals: e.approvals.map(a => a.status === 'dispatching' ? { ...a, status: 'unknown' } : a) }
  }
  return e.streaming ? { ...e, streaming: false, text: e.text || '(interrupted)' } : e
}

// The ID alone blocks replay. This synchronous checksum only distinguishes
// a retry from an accidental change of payload. It is not a security token.
function receiptFor({ id, text, context }) {
  const payload = JSON.stringify([text, context])
  let a = 2166136261
  let b = 5381
  for (let i = 0; i < payload.length; i++) {
    const unit = payload.charCodeAt(i)
    a = Math.imul(a ^ unit, 16777619)
    b = Math.imul(b, 33) ^ unit
  }
  return { id, fingerprint: (a >>> 0).toString(36) + '.' + (b >>> 0).toString(36) }
}

function recoverThread(t) {
  if (!Array.isArray(t.log) || !Array.isArray(t.ai) || (t.queue && !Array.isArray(t.queue))) {
    throw new Error('Missing thread history')
  }
  const queue = t.queue || []
  const interrupted = queue[0]?.running
  const log = (t.log || []).map(e => {
    if (interrupted && e.streaming && e.id === queue[0].id) {
      return { ...e, streaming: false, error: true,
        text: 'Interrupted. Check what ran before retrying. This message was not replayed.' }
    }
    return recoverEntry(e)
  })
  // Never send on startup, even when the previous process died before dispatch.
  const waiting = interrupted ? queue.slice(1) : queue
  const receipts = (t.receipts || []).map(r => r.text !== undefined ? receiptFor(r) : r)
  const title = !log.length && receipts.length ? '' : t.title
  return { ...t, title, receipts, log, queue: waiting, held: !!waiting.length }
}

// Detect stale snapshots (including another window saving between turns).
// This is a guard against overwriting newer history, not a cross-process lock.
let snapshot
let unreadable = false

function load() {
  try {
    snapshot = localStorage.getItem(KEY)
    const raw = JSON.parse(snapshot || 'null')
    if (raw && !Array.isArray(raw.threads)) throw new Error('Invalid thread store')
    if (raw && Array.isArray(raw.threads) && raw.threads.length) {
      // A reply that was streaming when the app closed will never finish.
      const threads = raw.threads.filter(t => t && t.id).map(recoverThread)
      const activeId = threads.some(t => t.id === raw.activeId) ? raw.activeId : threads[0].id
      return { threads, activeId }
    }
  } catch { unreadable = true }
  const t = blank()
  return { threads: [t], activeId: t.id }
}

let state = null
const listeners = new Set()
let saveTimer = null

function get() {
  if (!state) state = load()
  return state
}

// History eviction must not drop outstanding work.
function retain(threads) {
  return threads.filter((t, i) => i < MAX_THREADS || t.queue?.length || awaitingDecision(t))
}

function awaitingDecision(t) {
  return t.log.some(e => e.approvals?.some(a => !a.status || a.status === 'dispatching'))
}

function save(s) {
  if (unreadable) throw new Error('Cannot safely read chat history. Restore it before sending.')
  if (snapshot !== undefined && localStorage.getItem(KEY) !== snapshot) {
    throw new Error('Chat history changed elsewhere. Reload before sending.')
  }
  const threads = retain(s.threads.filter(t => t.log.length || t.queue?.length || t.receipts?.length))
    .map(t => ({
      ...t,
      log: t.log.filter((e, i) => i >= t.log.length - MAX_LOG || e.streaming ||
        e.approvals?.some(a => !a.status || a.status === 'dispatching')),
      ai: t.ai.slice(-MAX_AI)
    }))
  const serialized = JSON.stringify({ threads, activeId: s.activeId })
  localStorage.setItem(KEY, serialized)
  snapshot = serialized
}

// Commit before dispatch. After a crash we cannot infer whether a command landed.
export function claimApproval(threadId, entry, go, context) {
  const s = get()
  const t = activeThread(s)
  if (threadId !== t.id || !t.log.includes(entry) || !entry.approvals?.some(a => !a.status)) return false
  if (go && entry.context !== context) return false
  const log = t.log.map(e => e !== entry ? e : {
    ...e, approvals: e.approvals.map(a => a.status ? a : { ...a, status: go ? 'dispatching' : 'skipped' })
  })
  const next = { ...s, threads: s.threads.map(x => x === t ? { ...t, log, held: t.held || (!go && !!t.queue?.length) } : x) }
  save(next)
  set(next, true)
  return true
}

export function finishApproval(threadId, entryId, outcomes, rows) {
  const t = get().threads.find(x => x.id === threadId)
  if (!t) return
  const blocked = [...outcomes.values()].some(status => status !== 'approved')
  const log = t.log.map(e => e.id === entryId && e.approvals?.length
    ? { ...e, approvals: e.approvals.map(a => ({ ...a, status: a.status === 'dispatching' ? (outcomes.get(a.key) || 'skipped') : a.status })), activity: [...(e.activity || []), ...rows] }
    : e)
  commit(t, { log, held: t.held || (blocked && !!t.queue?.length) }, true)
}

function persist() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    try { save(get()) } catch {}
  }, 400)
}

function set(next, saved = false) {
  state = next
  if (saved) clearTimeout(saveTimer)
  else persist()
  listeners.forEach(l => l())
}

export function subscribe(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function useSeduciaThreads() {
  return useSyncExternalStore(subscribe, get, get)
}

export function activeThread(s = get()) {
  return s.threads.find(t => t.id === s.activeId) || s.threads[0]
}

const titleFrom = text => {
  const t = String(text || '').replace(/\s+/g, ' ').trim()
  return t.length > 48 ? `${t.slice(0, 47)}…` : t
}

export function updateThread(id, fn) {
  const s = get()
  let touched = false
  const threads = s.threads.map(t => {
    if (t.id !== id) return t
    touched = true
    const next = fn(t)
    const firstAsk = !next.title && next.log.find(e => e.role === 'you')
    return { ...next, title: next.title || (firstAsk ? titleFrom(firstAsk.text) : ''), updatedAt: Date.now() }
  })
  if (!touched) return
  // Most recently touched first.
  threads.sort((a, b) => b.updatedAt - a.updatedAt)
  set({ ...s, threads })
}

export function selectThread(id) {
  const s = get()
  if (s.threads.some(t => t.id === id) && s.activeId !== id) set({ ...s, activeId: id })
}

// A new chat; reuses an untouched empty one instead of piling them up.
export function newThread() {
  const s = get()
  const empty = s.threads.find(t => !t.log.length && !t.queue?.length)
  if (empty) { set({ ...s, activeId: empty.id }); return empty.id }
  const t = blank()
  set({ threads: retain([t, ...s.threads]), activeId: t.id })
  return t.id
}

export function removeThread(id) {
  const s = get()
  const threads = s.threads.filter(t => t.id !== id)
  if (!threads.length) threads.push(blank())
  set({ threads, activeId: s.activeId === id ? threads[0].id : s.activeId })
}

export function threadStatus(t) {
  const log = t?.log || []
  if (log.some(e => e.streaming)) return 'working'
  if (t?.queue?.length || log.some(e => e.approvals?.some(a => !a.status))) return 'needs'
  return 'settled'
}

// One renderer owns the thread store. Commit the queue and transcript in one
// storage write before acknowledging a message or giving it to the CLI.
function commit(t, patch, finishing = false) {
  const s = get()
  const updated = { ...t, ...patch, updatedAt: Date.now() }
  const next = { ...s, threads: [updated, ...s.threads.filter(x => x !== t)] }
  try {
    save(next)
  } catch (error) {
    // The persisted claim is still safe on reload. Keep the reply in memory
    // and hold later work until the user can save again.
    if (finishing) {
      updated.held = !!updated.queue?.length
      set(next)
    }
    throw error
  }
  set(next, true)
}

export function enqueueMessage(threadId, id, text, context) {
  const t = activeThread()
  if (t.id !== threadId || !id || !text.trim()) throw new Error('Check the active conversation.')
  const queue = t.queue || []
  const item = { id, text, context }
  const receipt = receiptFor(item)
  const existing = t.receipts?.find(r => r.id === id)
  if (existing) {
    if (existing.fingerprint !== receipt.fingerprint) throw new Error('Message ID conflict.')
    return false
  }
  // A burst of discarded drafts can evict a receipt long before the log row.
  if (queue.some(m => m.id === id) || t.log.some(e => e.role === 'seducia' && e.id === id)) return false
  const askId = 'ask-' + id
  if (queue.some(m => m.id === askId || 'ask-' + m.id === id) ||
      t.log.some(e => e.id === id || e.id === askId)) throw new Error('Message ID conflict.')
  if (queue.length >= 50) throw new Error('Queue full. Wait or remove a message.')
  // Keep receipts independently of transcript trimming, including interrupted turns.
  commit(t, { queue: [...queue, item],
    receipts: [...(t.receipts || []), receipt].slice(-MAX_LOG) })
  return true
}

export function claimMessage(threadId, context) {
  const t = activeThread()
  const item = t.queue?.[0]
  if (t.id !== threadId || !item || item.running || t.held || awaitingDecision(t) || item.context !== context) return null
  // Also guard jobs saved by older builds before the enqueue check existed.
  if (t.log.some(e => e.id === item.id || e.id === 'ask-' + item.id)) {
    throw new Error('Duplicate queued ID. Discard this message.')
  }
  // Keep an unanswered prompt out of future model calls after Stop or a crash.
  const ai = [...t.ai, { role: 'user', content: item.text }]
  commit(t, { title: t.title || titleFrom(item.text), queue: [{ ...item, running: true }, ...t.queue.slice(1)],
    log: [...t.log, { id: 'ask-' + item.id, role: 'you', text: item.text },
      { id: item.id, role: 'seducia', text: '', streaming: true, startedAt: Date.now() }] })
  return { id: item.id, ai }
}

export function finishMessage(threadId, id, patch, answer) {
  const t = get().threads.find(x => x.id === threadId)
  const item = t?.queue?.[0]
  if (!item?.running || item.id !== id) return false
  const queue = t.queue.slice(1)
  const log = t.log.map(e => e.streaming && e.id === id ? { ...e, ...patch, streaming: false, doneAt: Date.now() } : e)
  const ai = answer == null ? t.ai : [...t.ai, { role: 'user', content: item.text }, { role: 'assistant', content: answer }]
  commit(t, { queue, log, ai, held: !!queue.length && !!patch.error }, true)
  return true
}

export function manageQueue(threadId, id, context, discard = false) {
  const t = activeThread()
  const item = t.queue?.[0]
  if (t.id !== threadId || !item || item.id !== id || item.running) return
  // Rebind only the displayed message on explicit confirmation.
  const queue = discard ? t.queue.slice(1) : [{ ...item, context }, ...t.queue.slice(1)]
  commit(t, { queue, held: discard && !!queue.length })
}

// Test hook.
export function __resetSeduciaThreads(next = null) {
  clearTimeout(saveTimer)
  unreadable = false
  snapshot = undefined
  state = next
  listeners.forEach(l => l())
}
