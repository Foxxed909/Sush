// Mic capture for Whisper dictation. Replaces the old Web Speech API path —
// Electron ships no Google speech backend, so SpeechRecognition failed with a
// `network` error in the packaged app. MediaRecorder + getUserMedia DO work in
// Chromium/Electron, so we record a short clip and hand the bytes to main,
// which transcribes them via the user's Whisper key.

const hasWebAudio = () => typeof window !== 'undefined' && !!(window.AudioContext || window.webkitAudioContext)

export const dictationSupported =
  typeof navigator !== 'undefined' &&
  !!navigator.mediaDevices?.getUserMedia &&
  typeof window !== 'undefined' &&
  (typeof window.MediaRecorder !== 'undefined' || hasWebAudio())

// 16 kHz mono PCM WAV from Float32 sample chunks: what Whisper reads natively.
// Used where MediaRecorder is missing or can't encode (WebKitGTK without
// GStreamer's fmp4 muxer starts recording but yields no data).
export function encodeWav(chunks, inRate, outRate = 16000) {
  const total = chunks.reduce((n, c) => n + c.length, 0)
  const all = new Float32Array(total)
  let at = 0
  for (const c of chunks) { all.set(c, at); at += c.length }
  const ratio = inRate / outRate
  const outLen = total ? Math.max(1, Math.floor(total / ratio)) : 0
  const view = new DataView(new ArrayBuffer(44 + outLen * 2))
  const text = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)) }
  text(0, 'RIFF'); view.setUint32(4, 36 + outLen * 2, true); text(8, 'WAVE')
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
  view.setUint32(24, outRate, true); view.setUint32(28, outRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
  text(36, 'data'); view.setUint32(40, outLen * 2, true)
  for (let i = 0; i < outLen; i++) {
    // Average the input samples that fall in this output sample.
    const start = Math.min(total - 1, Math.floor(i * ratio))
    const end = Math.min(total, Math.max(start + 1, Math.floor((i + 1) * ratio)))
    let sum = 0
    for (let j = start; j < end; j++) sum += all[j]
    const v = Math.max(-1, Math.min(1, sum / (end - start)))
    view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true)
  }
  return new Uint8Array(view.buffer)
}

function bytesToBase64(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

// The host can ask for WAV capture when its MediaRecorder is unreliable.
const wantsWav = () => typeof window.MediaRecorder === 'undefined' || !pickMime() || window.sush?.preferWavCapture === true

// Pick the best container the platform's MediaRecorder actually supports.
// Whisper accepts webm/ogg/mp4/wav; opus-in-webm is the Chromium default.
function pickMime() {
  const want = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
  for (const m of want) {
    try { if (window.MediaRecorder?.isTypeSupported?.(m)) return m } catch {}
  }
  return ''
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onloadend = () => {
      const s = String(r.result || '')
      const comma = s.indexOf(',')
      resolve(comma >= 0 ? s.slice(comma + 1) : '')
    }
    r.onerror = reject
    r.readAsDataURL(blob)
  })
}

// One capture at a time. start() opens the mic and records; stop() resolves the
// clip; cancel() throws it away. The stream is always released so the OS mic
// indicator turns off the moment we're done.
export class DictationRecorder {
  constructor() {
    this.stream = null
    this.rec = null
    this.chunks = []
    this.startedAt = 0
    this.pcm = null
  }

  get active() { return !!this.rec || !!this.pcm }

  async start() {
    if (this.rec || this.pcm) return
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    if (wantsWav()) { this.startPcm(); return }
    const mimeType = pickMime()
    this.chunks = []
    this.rec = new MediaRecorder(this.stream, mimeType ? { mimeType } : undefined)
    this.rec.ondataavailable = (e) => { if (e.data && e.data.size) this.chunks.push(e.data) }
    this.startedAt = Date.now()
    this.rec.start()
  }

  // Stop and resolve { base64, mime, seconds }, or null when nothing usable was
  // captured (too short / mic produced no data).
  stop() {
    if (this.pcm) return Promise.resolve(this.stopPcm())
    return new Promise((resolve) => {
      const rec = this.rec
      if (!rec) { resolve(null); return }
      const seconds = (Date.now() - this.startedAt) / 1000
      rec.onstop = async () => {
        this.releaseStream()
        const mime = rec.mimeType || 'audio/webm'
        const blob = new Blob(this.chunks, { type: mime })
        this.chunks = []
        this.rec = null
        if (!blob.size) { resolve(null); return }
        try {
          const base64 = await blobToBase64(blob)
          resolve(base64 ? { base64, mime, seconds } : null)
        } catch { resolve(null) }
      }
      try { rec.stop() } catch { this.releaseStream(); this.rec = null; resolve(null) }
    })
  }

  startPcm() {
    const Ctx = window.AudioContext || window.webkitAudioContext
    const ctx = new Ctx()
    const source = ctx.createMediaStreamSource(this.stream)
    const node = ctx.createScriptProcessor(4096, 1, 1)
    const chunks = []
    node.onaudioprocess = (e) => { chunks.push(new Float32Array(e.inputBuffer.getChannelData(0))) }
    source.connect(node)
    node.connect(ctx.destination)
    this.pcm = { ctx, source, node, chunks }
    this.startedAt = Date.now()
  }

  closePcm() {
    const pcm = this.pcm
    this.pcm = null
    if (!pcm) return null
    try { pcm.source.disconnect(); pcm.node.disconnect() } catch {}
    try { pcm.ctx.close() } catch {}
    this.releaseStream()
    return pcm
  }

  stopPcm() {
    const seconds = (Date.now() - this.startedAt) / 1000
    const pcm = this.closePcm()
    if (!pcm?.chunks.length) return null
    const wav = encodeWav(pcm.chunks, pcm.ctx.sampleRate)
    return wav.length > 44 ? { base64: bytesToBase64(wav), mime: 'audio/wav', seconds } : null
  }

  cancel() {
    this.closePcm()
    const rec = this.rec
    this.rec = null
    this.chunks = []
    try { if (rec && rec.state !== 'inactive') { rec.onstop = null; rec.stop() } } catch {}
    this.releaseStream()
  }

  releaseStream() {
    try { this.stream?.getTracks().forEach(t => t.stop()) } catch {}
    this.stream = null
  }
}

// "12m left" / "45s left" from a seconds balance, for the dictation UI.
export function formatCredits(remainingSec) {
  const s = Math.max(0, Math.round(Number(remainingSec) || 0))
  if (s >= 600) return `${Math.round(s / 60)}m left`
  if (s >= 60) return `${Math.floor(s / 60)}m ${s % 60}s left`
  return `${s}s left`
}
