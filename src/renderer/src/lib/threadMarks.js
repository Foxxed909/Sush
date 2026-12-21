// Per-thread marks the user sets by hand: pinned, settled, snoozed. Kept in
// localStorage and shared through one event, so the sidebar, the palette and
// the composer all see the same state.
import { useEffect, useState } from 'react'
import { readStoredArray } from './storage'

const KEYS = { pinned: 'sush-shell-pinned-threads', settled: 'sush-shell-settled-threads' }
const SNOOZE_KEY = 'sush-shell-snoozed-threads'
const EVENT = 'sush:thread-marks'

function readSnoozed() {
  try {
    const raw = JSON.parse(localStorage.getItem(SNOOZE_KEY) || '{}')
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  } catch { return {} }
}

function read() {
  return {
    pinned: new Set(readStoredArray(KEYS.pinned).filter(Boolean)),
    settled: new Set(readStoredArray(KEYS.settled).filter(Boolean)),
    snoozed: readSnoozed()
  }
}

const changed = () => window.dispatchEvent(new Event(EVENT))

export function toggleMark(kind, key) {
  if (!key || !KEYS[kind]) return
  const set = read()[kind]
  if (set.has(key)) set.delete(key); else set.add(key)
  try { localStorage.setItem(KEYS[kind], JSON.stringify([...set])) } catch {}
  changed()
}

// Forget everything marked under a key that is about to name a new thread.
export function clearThreadMarks(key) {
  if (!key) return
  const marks = read()
  let dirty = false
  for (const kind of Object.keys(KEYS)) {
    if (!marks[kind].delete(key)) continue
    dirty = true
    try { localStorage.setItem(KEYS[kind], JSON.stringify([...marks[kind]])) } catch {}
  }
  if (key in marks.snoozed) {
    dirty = true
    delete marks.snoozed[key]
    try { localStorage.setItem(SNOOZE_KEY, JSON.stringify(marks.snoozed)) } catch {}
  }
  if (dirty) changed()
}

// until: epoch ms, or 0 to snooze until the thread needs you. null wakes it.
export function setSnooze(key, until) {
  if (!key) return
  const snoozed = readSnoozed()
  if (until == null) delete snoozed[key]
  else snoozed[key] = Number(until) || 0
  try { localStorage.setItem(SNOOZE_KEY, JSON.stringify(snoozed)) } catch {}
  changed()
}

export function isSnoozed(snoozed, key, now = Date.now()) {
  if (!snoozed || !(key in snoozed)) return false
  const until = Number(snoozed[key]) || 0
  return until === 0 || until > now
}

// Snooze presets: an hour, the evening, tomorrow morning, or until it needs you.
export function snoozeOptions(now = Date.now()) {
  const at = (days, hour) => {
    const d = new Date(now)
    d.setDate(d.getDate() + days)
    d.setHours(hour, 0, 0, 0)
    return d.getTime()
  }
  const evening = at(0, 18)
  return [
    { id: '1h', label: 'For 1 hour', until: now + 3_600_000 },
    ...(evening > now + 3_600_000 ? [{ id: 'evening', label: 'Until this evening', until: evening }] : []),
    { id: 'tomorrow', label: 'Until tomorrow', until: at(1, 9) },
    { id: 'needed', label: 'Until it needs me', until: 0 }
  ]
}

export function useThreadMarks() {
  const [marks, setMarks] = useState(read)
  useEffect(() => {
    const sync = () => setMarks(read())
    window.addEventListener(EVENT, sync)
    window.addEventListener('storage', sync)
    return () => { window.removeEventListener(EVENT, sync); window.removeEventListener('storage', sync) }
  }, [])
  return marks
}
