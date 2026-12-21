import React, { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Icon from './Icons'
import { rgba } from '../lib/ui'
import { DictationRecorder, dictationSupported } from '../lib/dictation'

// Hush — Sush's voice-to-text tool. Tap the mic (or Ctrl+Shift+S anywhere,
// including inside a terminal), speak, and the words are typed into the focused
// terminal and SENT (auto-send; settings.hushAutoSend=false keeps a review step
// instead). Separate from Seducia on purpose: Hush is dictation, not an
// assistant — your words go in verbatim, nothing is interpreted.
//
// Engine: Whisper over the user's own key (handled in main). This replaced the
// browser Web Speech API, which doesn't work in Electron (no Google speech
// backend → `network` error). Capture is MediaRecorder; main does transcription
// and sends the clip to the user's own engine (local whisper.cpp or cloud key).

// Safety cap: a forgotten-open mic stops at 30s and transcribes what it has
// instead of recording indefinitely. It does NOT discard the clip; Esc is the no-cost cancel.
const MAX_CLIP_MS = 30000

// `dock`: an element to render the mic into (the Nightly composer); without
// one it floats bottom-right, clear of the rail.
export default function Hush({ accent, enabled = true, autoSend = true, onInsert, dock = null }) {
  const [state, setState] = useState('idle')   // idle | listening | transcribing | flash | error
  const [errMsg, setErrMsg] = useState('')
  const [localStt, setLocalStt] = useState(false)
  const recRef = useRef(null)
  const timersRef = useRef([])
  const capTimerRef = useRef(null)
  const startingRef = useRef(false)   // mic still opening; a second tap must not open another
  const goneRef = useRef(false)
  const stateRef = useRef(state)
  stateRef.current = state

  const later = useCallback((fn, ms) => { timersRef.current.push(setTimeout(fn, ms)) }, [])

  const clearCap = useCallback(() => {
    if (capTimerRef.current) { clearTimeout(capTimerRef.current); capTimerRef.current = null }
  }, [])

  useEffect(() => {
    let live = true
    window.sush?.sttConfigGet?.()
      .then(c => { if (live && c) setLocalStt(c.provider === 'local') })
      .catch(() => {})
    return () => { live = false }
  }, [])

  const fail = useCallback((msg) => {
    if (!msg) { setState('idle'); return }
    setErrMsg(msg)
    setState('error')
    later(() => { setErrMsg(''); setState('idle') }, 3200)
  }, [later])

  // Stop the active capture, transcribe it, and insert the text.
  const finish = useCallback(async () => {
    clearCap()
    const rec = recRef.current
    if (!rec) { setState('idle'); return }
    recRef.current = null
    setState('transcribing')
    let clip = null
    try { clip = await rec.stop() } catch { clip = null }
    if (!clip || clip.seconds < 0.3) { fail("Didn't catch that — hold the mic a touch longer."); return }
    try {
      const res = await window.sush?.sttTranscribe?.({ audio: clip.base64, mime: clip.mime, seconds: clip.seconds })
      if (res?.ok && res.text) {
        onInsert?.(res.text)
        setState('flash')
        later(() => setState('idle'), 1100)
      } else if (res?.error === 'no-key') {
        fail('Add a Whisper key in Settings ▸ Voice to enable dictation.')
      } else if (res?.error) {
        fail(res.error.length > 90 ? res.error.slice(0, 90) + '…' : res.error)
      } else {
        fail("Didn't catch that. Try again, a touch louder.")
      }
    } catch (e) {
      fail(e?.message || 'Transcription failed.')
    }
  }, [clearCap, fail, later, onInsert])

  const begin = useCallback(async () => {
    if (startingRef.current || stateRef.current === 'listening' || stateRef.current === 'transcribing') return
    startingRef.current = true
    try {
      const cfg = await window.sush?.sttConfigGet?.()
      if (cfg) setLocalStt(cfg.provider === 'local')
    } catch {}
    const rec = new DictationRecorder()
    try {
      await rec.start()
    } catch (e) {
      const denied = e?.name === 'NotAllowedError' || e?.name === 'SecurityError'
      fail(denied ? 'Microphone permission denied — allow it for Sush in your OS settings.'
                  : (e?.name === 'NotFoundError' ? 'No microphone found.' : 'Could not start the microphone.'))
      return
    } finally {
      startingRef.current = false
    }
    if (goneRef.current) { rec.cancel(); return }
    recRef.current = rec
    setErrMsg('')
    setState('listening')
    capTimerRef.current = setTimeout(() => { if (stateRef.current === 'listening') finish() }, MAX_CLIP_MS)
  }, [fail, finish])

  const toggle = useCallback(() => {
    if (stateRef.current === 'listening') finish()
    else if (stateRef.current === 'idle' || stateRef.current === 'error') begin()
  }, [begin, finish])

  // Abandon an active recording without transcribing (spends nothing).
  const cancel = useCallback(() => {
    clearCap()
    const rec = recRef.current
    recRef.current = null
    try { rec?.cancel() } catch {}
    setState('idle')
  }, [clearCap])

  // App-level hotkey (Ctrl+Shift+S) arrives as a window event so terminals,
  // modals, and the home screen all reach the same toggle. Routed through a ref
  // so the listener is subscribed exactly once.
  const toggleRef = useRef(toggle)
  toggleRef.current = toggle
  useEffect(() => {
    const handler = () => toggleRef.current()
    window.addEventListener('sush:hush-toggle', handler)
    return () => window.removeEventListener('sush:hush-toggle', handler)
  }, [])

  // Esc while listening throws the clip away — no transcription.
  const cancelRef = useRef(cancel)
  cancelRef.current = cancel
  useEffect(() => {
    if (state !== 'listening') return
    const onEsc = (e) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      cancelRef.current()
    }
    window.addEventListener('keydown', onEsc, { capture: true })
    return () => window.removeEventListener('keydown', onEsc, { capture: true })
  }, [state])

  useEffect(() => {
    goneRef.current = false
    const timers = timersRef.current
    return () => {
      goneRef.current = true
      clearCap()
      try { recRef.current?.cancel() } catch {}
      timers.forEach(clearTimeout)
    }
  }, [clearCap])

  if (!enabled || !dictationSupported) return null
  const listening = state === 'listening'
  const transcribing = state === 'transcribing'
  const flash = state === 'flash'
  const errored = state === 'error'
  const showPill = listening || transcribing || flash || errored

  const docked = !!dock
  const size = docked ? 30 : 36
  const ui = (
    <div style={docked
      ? { position: 'relative', display: 'flex', alignItems: 'center' }
      : { position: 'fixed', right: 18, bottom: 18, zIndex: 340, display: 'flex', flexDirection: 'row-reverse', alignItems: 'center', gap: 8 }}>
      <button
        onClick={toggle}
        title={listening ? 'Stop & transcribe' : 'Hush — speak into the focused terminal (Ctrl+Shift+S)'}
        className={`flex items-center justify-center${listening ? ' sush-orb' : ''}`}
        style={{
          width: size, height: size, borderRadius: docked ? 9 : '50%', cursor: 'pointer', flexShrink: 0,
          border: `1px solid ${listening ? 'transparent' : docked ? 'transparent' : rgba(accent, 0.3)}`,
          background: listening ? '#ff5370' : transcribing ? '#7c8aff' : flash ? '#5fd3a8' : errored ? '#ffb74d' : docked ? 'transparent' : 'rgba(10,13,17,0.85)',
          color: listening || transcribing || flash || errored ? '#05070b' : 'var(--text-3)',
          boxShadow: listening ? '0 8px 24px rgba(255,83,112,0.4)' : docked ? 'none' : '0 6px 18px rgba(0,0,0,0.4)',
          transition: 'background 180ms cubic-bezier(0.22,1,0.36,1), box-shadow 180ms ease, border-color 180ms ease'
        }}
      >
        <Icon name={flash ? 'check' : errored ? 'x' : transcribing ? 'refresh' : 'mic'} size={15} strokeWidth={2.2} className={transcribing ? 'sush-spin' : undefined} />
      </button>
      {showPill && (
        <div
          data-glass
          className="seducia-pill"
          style={{ ...(docked ? { position: 'absolute', right: 0, bottom: 'calc(100% + 12px)', width: 'max-content' } : null), maxWidth: 'min(420px, 56vw)', padding: '8px 13px', borderRadius: 12, background: 'rgba(8,10,14,0.9)', border: `1px solid ${errored ? 'rgba(255,183,77,0.4)' : rgba(accent, 0.3)}`, boxShadow: '0 8px 24px rgba(0,0,0,0.45)' }}
        >
          <div style={{ fontSize: 9, fontWeight: 900, letterSpacing: 1, color: flash ? '#5fd3a8' : errored ? '#ffb74d' : transcribing ? '#9aa6ff' : accent, marginBottom: 2 }}>
            {flash ? (autoSend ? 'SENT TO TERMINAL' : 'TYPED — PRESS ENTER TO SEND')
              : transcribing ? 'HUSH — TRANSCRIBING…'
              : errored ? 'HUSH'
              : 'HUSH — LISTENING'}
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-2)', lineHeight: 1.4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {errored ? errMsg
              : transcribing ? 'Turning your words into text…'
              : listening ? 'Speak now — tap again to send, Esc to cancel.'
              : 'Done.'}
          </div>
          {localStt && !errored && (
            <div style={{ fontSize: 9.5, marginTop: 3, color: 'var(--text-4)', fontWeight: 600 }}>
              Local whisper.cpp · free
            </div>
          )}
        </div>
      )}
    </div>
  )
  return docked ? createPortal(ui, dock) : ui
}
