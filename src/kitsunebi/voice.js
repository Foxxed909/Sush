// Seducia's cloud voice (TTS), Whisper dictation (STT) and the Quiet Credits
// meter, as in src/main/{tts,stt,credits}.js. Settings live in the same
// per-identity sush-tts.json / sush-stt.json; API keys live in the OS
// credential store (kitsunebi.secret) instead of safeStorage.
import { env, fs, invoke, join } from './kb'
import * as license from './license'
import { getActiveUser, identityDir } from './users'

// ── Per-identity config ──────────────────────────────────────────────────
function store({ fileName, secretName, normalize, empty }) {
  const target = () => {
    const user = getActiveUser()
    const dir = user && identityDir(user.id)
    return dir ? { user, file: join(dir, fileName), secret: `identity:${user.id}:${secretName}` } : null
  }
  async function load() {
    const t = target()
    if (!t) return { ok: false, error: 'no-user' }
    let config = empty()
    const raw = await fs.readJson(t.file, null)
    if (raw) {
      try { config = normalize(raw) } catch { return { ok: false, error: 'config-invalid' } }
    }
    // A plaintext key the Electron build wrote still works; one it encrypted
    // with safeStorage can't be read here, so it counts as unset.
    let key = await invoke('secret.get', { key: t.secret }).catch(() => null)
    if (!key && config.key && !config.keyEnc) key = config.key
    return { ok: true, t, config, key: key || '' }
  }
  async function save(loaded, config, apiKey) {
    const { t } = loaded
    if (apiKey !== undefined) {
      const key = String(apiKey || '').slice(0, 4096)
      try {
        if (key) await invoke('secret.set', { key: t.secret, value: key })
        else await invoke('secret.delete', { key: t.secret })
      } catch (err) { return { ok: false, error: String(err?.message || err) } }
      loaded.key = key
      config = { ...config, key: '', keyEnc: false }
    }
    try { await fs.writeJson(t.file, config) } catch { return { ok: false, error: 'persist-failed' } }
    return { ok: true }
  }
  return { load, save }
}

// The credential store is the OS's own, so the key is always protected.
const storeStatus = { safeStorage: true, safeStorageBackend: 'kitsunebi.secret' }

// ── TTS ──────────────────────────────────────────────────────────────────
const TTS_PROVIDERS = ['system', 'openai', 'elevenlabs']
const TTS_DEFAULTS = {
  openai: { model: 'gpt-4o-mini-tts', voice: 'alloy' },
  elevenlabs: { model: 'eleven_turbo_v2_5', voice: '21m00Tcm4TlvDq8ikWAM' }
}
const tts = store({
  fileName: 'sush-tts.json',
  secretName: 'tts',
  empty: () => ({ provider: 'system', voice: '', model: '', key: '', keyEnc: false }),
  normalize: data => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('config-invalid')
    return {
      provider: typeof data.provider === 'string' ? data.provider : 'system',
      voice: typeof data.voice === 'string' ? data.voice.slice(0, 120) : '',
      model: typeof data.model === 'string' ? data.model.slice(0, 80) : '',
      key: typeof data.key === 'string' ? data.key.slice(0, 4096) : '',
      keyEnc: data.keyEnc === true
    }
  }
})

const ttsPublic = (c, key) => ({
  provider: TTS_PROVIDERS.includes(c.provider) ? c.provider : 'system',
  voice: c.voice || '',
  model: c.model || '',
  hasKey: !!key,
  ...storeStatus,
  defaults: TTS_DEFAULTS
})

export async function ttsConfigGet() {
  const loaded = await tts.load()
  if (!loaded.ok) return { ok: false, error: loaded.error, ...ttsPublic({}, '') }
  return ttsPublic(loaded.config, loaded.key)
}

export async function ttsConfigSet({ provider, voice, model, apiKey } = {}) {
  // Cloud voices are a paid tier; the system voice is always free.
  if (provider && provider !== 'system' && !license.can('cloudTts')) {
    return { ok: false, error: 'Cloud voices are a Plus feature. Redeem a code in Settings ▸ Plan.', locked: true, ...(await ttsConfigGet()) }
  }
  const loaded = await tts.load()
  if (!loaded.ok) return { ok: false, error: loaded.error }
  const c = { ...loaded.config }
  if (provider !== undefined) c.provider = TTS_PROVIDERS.includes(provider) ? provider : 'system'
  if (voice !== undefined) c.voice = String(voice || '').slice(0, 120)
  if (model !== undefined) c.model = String(model || '').slice(0, 80)
  const saved = await tts.save(loaded, c, apiKey)
  if (!saved.ok) return saved
  return { ok: true, ...ttsPublic(c, loaded.key) }
}

const speed = r => { const n = Number(r); return n >= 0.25 && n <= 4 ? n : 1.0 }

async function post(url, headers, body, label) {
  const res = await invoke('net.fetch', { url, method: 'POST', headers, body, response: 'base64', timeoutMs: 60000 })
  if (res.status >= 200 && res.status < 300) return { ok: true, body: res.bodyBase64 }
  let detail = ''
  try { detail = atob(res.bodyBase64) } catch {}
  return { ok: false, error: `${label} ${res.status}: ${detail.slice(0, 160)}` }
}

export async function ttsSynthesize({ text, rate } = {}) {
  // A lapsed plan falls back to the system voice.
  if (!license.can('cloudTts')) return { ok: false, fallback: true }
  const loaded = await tts.load()
  if (!loaded.ok) return { ok: false, error: loaded.error }
  const c = loaded.config
  const provider = TTS_PROVIDERS.includes(c.provider) ? c.provider : 'system'
  if (provider === 'system') return { ok: false, fallback: true }
  if (!loaded.key) return { ok: false, error: `No API key set for ${provider}.`, fallback: true }
  const input = String(text || '').slice(0, 4000)
  if (!input) return { ok: false, error: 'Empty text' }
  try {
    const r = provider === 'openai'
      ? await post('https://api.openai.com/v1/audio/speech',
        { Authorization: `Bearer ${loaded.key}`, 'Content-Type': 'application/json' },
        JSON.stringify({ model: c.model || TTS_DEFAULTS.openai.model, voice: c.voice || TTS_DEFAULTS.openai.voice, input, response_format: 'mp3', speed: speed(rate) }),
        'OpenAI TTS')
      : await post(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(c.voice || TTS_DEFAULTS.elevenlabs.voice)}`,
        { 'xi-api-key': loaded.key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
        JSON.stringify({ text: input, model_id: c.model || TTS_DEFAULTS.elevenlabs.model }),
        'ElevenLabs')
    return r.ok ? { ok: true, audio: r.body, mime: 'audio/mpeg' } : r
  } catch (err) {
    return { ok: false, error: String(err?.message || 'TTS request failed') }
  }
}

// ── Quiet Credits ────────────────────────────────────────────────────────
const ALLOWANCE_SEC = { free: 300, plus: 3600, dev: 5400, pro: 9000, ultra: 36000, max: 90000, enterprise: 600000 }
const creditsFile = () => join(env.userData, 'sush-credits.json')
const periodKey = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
const nextResetAt = (now = new Date()) => new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime()

async function creditState() {
  const data = await fs.readJson(creditsFile(), null)
  const c = data && typeof data === 'object' ? data : { period: periodKey(), usedSec: 0 }
  if (c.period !== periodKey()) {
    c.period = periodKey()
    c.usedSec = 0
    await fs.writeJson(creditsFile(), c).catch(() => {})
  }
  return c
}

function creditView(c) {
  const tier = license.licensePublic().tier
  const allowanceSec = ALLOWANCE_SEC[tier] ?? ALLOWANCE_SEC.free
  const used = Math.max(0, Number(c.usedSec) || 0)
  return { tier, allowanceSec, usedSec: Math.min(used, allowanceSec), remainingSec: Math.max(0, allowanceSec - used), resetAt: nextResetAt(), period: c.period }
}

export const creditsGet = async () => creditView(await creditState())

async function spend(seconds) {
  const c = await creditState()
  c.usedSec = Math.max(0, (Number(c.usedSec) || 0) + Math.max(0, Math.ceil(Number(seconds) || 0)))
  await fs.writeJson(creditsFile(), c).catch(() => {})
  return creditView(c)
}

// ── STT ──────────────────────────────────────────────────────────────────
const STT_PROVIDERS = ['openai', 'local']
const STT_DEFAULTS = { openai: { model: 'whisper-1' }, local: { model: 'base.en' } }
const LOCAL_PENDING = 'Local Whisper is not in the Kitsunebi build of Sush yet: use OpenAI for now.'
const stt = store({
  fileName: 'sush-stt.json',
  secretName: 'stt',
  empty: () => ({ provider: 'local', model: '', key: '', keyEnc: false, localBin: '', localModel: '' }),
  normalize: data => {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('config-invalid')
    return {
      provider: typeof data.provider === 'string' ? data.provider : 'local',
      model: typeof data.model === 'string' ? data.model.slice(0, 80) : '',
      key: typeof data.key === 'string' ? data.key.slice(0, 4096) : '',
      keyEnc: data.keyEnc === true,
      localBin: typeof data.localBin === 'string' ? data.localBin.slice(0, 500) : '',
      localModel: typeof data.localModel === 'string' ? data.localModel.slice(0, 500) : ''
    }
  }
})

const sttPublic = async (c, key) => ({
  provider: STT_PROVIDERS.includes(c.provider) ? c.provider : 'local',
  model: c.model || '',
  hasKey: !!key,
  localBin: c.localBin || '',
  localModel: c.localModel || '',
  localStatus: { ready: false, error: LOCAL_PENDING },
  ...storeStatus,
  defaults: STT_DEFAULTS,
  credits: await creditsGet()
})

export async function sttConfigGet() {
  const loaded = await stt.load()
  if (!loaded.ok) return { ok: false, error: loaded.error, ...(await sttPublic({}, '')) }
  return sttPublic(loaded.config, loaded.key)
}

export async function sttConfigSet({ provider, model, apiKey, localBin, localModel } = {}) {
  const loaded = await stt.load()
  if (!loaded.ok) return { ok: false, error: loaded.error }
  const c = { ...loaded.config }
  if (provider !== undefined) c.provider = STT_PROVIDERS.includes(provider) ? provider : 'local'
  if (model !== undefined) c.model = String(model || '').slice(0, 80)
  if (localBin !== undefined) c.localBin = String(localBin || '').trim().slice(0, 500)
  if (localModel !== undefined) c.localModel = String(localModel || '').trim().slice(0, 500)
  const saved = await stt.save(loaded, c, apiKey)
  if (!saved.ok) return saved
  return { ok: true, ...(await sttPublic(c, loaded.key)) }
}

// multipart/form-data by hand: net.fetch sends bytes, not FormData.
function multipart(fields, file) {
  const boundary = `----sush${crypto.getRandomValues(new Uint32Array(2)).join('')}`
  const enc = new TextEncoder()
  const parts = []
  for (const [name, value] of Object.entries(fields)) {
    parts.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`))
  }
  parts.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`))
  parts.push(file.bytes)
  parts.push(enc.encode(`\r\n--${boundary}--\r\n`))
  const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { body.set(p, at); at += p.length }
  let binary = ''
  for (let i = 0; i < body.length; i += 0x8000) binary += String.fromCharCode(...body.subarray(i, i + 0x8000))
  return { contentType: `multipart/form-data; boundary=${boundary}`, bodyBase64: btoa(binary) }
}

export async function sttTranscribe({ audio, mime, seconds, language } = {}) {
  const loaded = await stt.load()
  if (!loaded.ok) return { ok: false, error: loaded.error }
  const c = loaded.config
  const provider = STT_PROVIDERS.includes(c.provider) ? c.provider : 'local'
  const dur = Math.max(0, Number(seconds) || 0)
  if (!audio) return { ok: false, error: 'No audio captured.' }
  let bytes
  try { bytes = Uint8Array.from(atob(String(audio)), ch => ch.charCodeAt(0)) } catch { return { ok: false, error: 'Empty audio clip.' } }
  if (!bytes.length) return { ok: false, error: 'Empty audio clip.' }
  if (provider === 'local') return { ok: false, error: LOCAL_PENDING }

  const credits = await creditsGet()
  if (credits.remainingSec <= 0 && dur > 0) return { ok: false, error: 'out-of-credits', credits }
  if (!loaded.key) return { ok: false, error: 'no-key' }
  try {
    const type = mime || 'audio/webm'
    const ext = type.includes('wav') ? 'wav' : type.includes('mp4') ? 'mp4' : 'webm'
    const fields = { model: c.model || STT_DEFAULTS.openai.model, response_format: 'json' }
    if (language) fields.language = String(language).slice(0, 8)
    const form = multipart(fields, { name: `clip.${ext}`, type, bytes })
    const res = await invoke('net.fetch', {
      url: 'https://api.openai.com/v1/audio/transcriptions',
      method: 'POST',
      headers: { Authorization: `Bearer ${loaded.key}`, 'Content-Type': form.contentType },
      bodyBase64: form.bodyBase64,
      timeoutMs: 120000
    })
    if (res.status < 200 || res.status >= 300) return { ok: false, error: `OpenAI transcription ${res.status}: ${String(res.body).slice(0, 200)}` }
    let text = ''
    try { text = JSON.parse(res.body)?.text ?? '' } catch {}
    // Charge what was sent (at least a second), then report the balance.
    return { ok: true, text: String(text).trim(), credits: await spend(Math.max(1, dur)) }
  } catch (err) {
    return { ok: false, error: String(err?.message || 'Transcription failed.') }
  }
}
