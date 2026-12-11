// GitHub sign-in on Kitsunebi: the Device Flow of src/main/oauth/github.js
// over kitsunebi.net.fetch. The token lives in the OS credential store
// (kitsunebi.secret), never in a file, and is handed to the identity's `gh`
// on stdin. Events reach the renderer as onOauthEvent payloads.
import { env, fs, invoke, join, randomHex } from './kb'
import { activateUserViaProvider, getActiveUser, linkProvider, userHomeDir } from './users'

const DEFAULT_GITHUB_CLIENT_ID = 'Ov23lidlNNPLGTU05JOD'
const SCOPES = 'repo read:user notifications read:org gist'

// ── Events ──────────────────────────────────────────────────────────────────
const listeners = new Set()
export const onOauthEvent = fn => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
const emit = payload => {
  for (const fn of listeners) {
    try { fn(payload) } catch (err) { console.error(err) }
  }
}

// ── Tickets: a sign-in with no matching identity parks its profile here ────
const TICKET_TTL = 5 * 60 * 1000
const tickets = new Map()
function createTicket(payload) {
  const now = Date.now()
  for (const [id, t] of tickets) if (now > t.expiresAt) tickets.delete(id)
  const id = randomHex(12)
  tickets.set(id, { ...payload, expiresAt: now + TICKET_TTL })
  return id
}
export function peekTicket(id) {
  const t = tickets.get(id)
  if (!t) return null
  if (Date.now() > t.expiresAt) { tickets.delete(id); return null }
  return t
}
export const consumeTicket = id => {
  const t = peekTicket(id)
  if (t) tickets.delete(id)
  return t
}

// ── Config: userData/sush-oauth.json, as in the Electron build ─────────────
async function githubClientId() {
  const data = await fs.readJson(join(env.userData, 'sush-oauth.json'), {})
  return String(data?.github?.clientId || '').trim() || DEFAULT_GITHUB_CLIENT_ID
}

// ── Tokens in the credential store ─────────────────────────────────────────
const tokenKey = (userId, provider) => `identity:${userId}:${provider}`
export const getToken = (userId, provider) => invoke('secret.get', { key: tokenKey(userId, provider) }).catch(() => null)
export const deleteToken = (userId, provider) => invoke('secret.delete', { key: tokenKey(userId, provider) }).catch(() => {})

async function syncGitHubCli(token, configDir) {
  try {
    await fs.mkdir(configDir).catch(() => {})
    const r = await invoke('process.run', {
      cmd: 'gh',
      args: ['auth', 'login', '--hostname', 'github.com', '--with-token', '--git-protocol', 'https'],
      env: { GH_CONFIG_DIR: configDir },
      stdin: `${token}\n`,
      timeoutMs: 20000
    })
    if (r.code === 0) return null
    const line = `${r.stderr}\n${r.stdout}`.split(/\r?\n/).map(l => l.trim()).find(Boolean)
    return `GitHub CLI was not signed in: ${line || `gh exited ${r.code}`}`
  } catch (err) {
    return `GitHub CLI was not signed in: ${/not found|No such file|cannot find/i.test(err.message) ? 'gh was not found on PATH.' : err.message}`
  }
}

export async function persistGitHubLogin(userId, token) {
  const warnings = []
  try {
    await invoke('secret.set', { key: tokenKey(userId, 'github'), value: token })
  } catch (err) {
    warnings.push(`The GitHub token could not be saved: ${err.message}`)
  }
  const cli = await syncGitHubCli(token, join(userHomeDir(userId), '.gh'))
  if (cli) warnings.push(cli)
  return warnings.length ? warnings.join(' ') : undefined
}

// ── GitHub Device Flow ──────────────────────────────────────────────────────
const json = async (url, body, headers = {}) => {
  const res = await invoke('net.fetch', {
    url,
    method: body ? 'POST' : 'GET',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    timeoutMs: 20000
  })
  return JSON.parse(res.body || 'null')
}

let active = null
function stop(emitCancel) {
  if (!active) return
  active.cancelled = true
  clearTimeout(active.timer)
  active = null
  if (emitCancel) emit({ provider: 'github', phase: 'cancelled' })
}
export function cancelGitHubFlow() {
  stop(true)
  return { ok: true }
}

export async function startGitHubFlow(payload = {}) {
  const mode = payload.mode ?? 'link'
  if (mode !== 'link' && mode !== 'signin') return { ok: false, error: 'Unknown OAuth mode.' }
  let userId = null
  if (mode === 'link') {
    const me = getActiveUser()
    if (!me) return { ok: false, error: 'no-user' }
    if (String(payload.userId ?? '') !== me.id) return { ok: false, error: 'You can only change the active identity.' }
    userId = me.id
  }
  const clientId = await githubClientId()
  stop(false)
  let data
  try {
    data = await json('https://github.com/login/device/code', { client_id: clientId, scope: SCOPES })
  } catch {
    return { ok: false, error: 'Could not reach GitHub. Are you online?' }
  }
  if (!data?.device_code) {
    return { ok: false, error: data?.error_description || 'GitHub rejected the request. Is the client id right and Device Flow enabled on the OAuth App?' }
  }
  const expiresIn = Number(data.expires_in) || 900
  const flow = {
    cancelled: false,
    timer: null,
    deviceCode: data.device_code,
    interval: Math.max(5, Number(data.interval) || 5),
    expiresAt: Date.now() + expiresIn * 1000,
    ctx: { mode, userId, clientId }
  }
  active = flow
  schedule(flow)
  emit({ provider: 'github', phase: 'device-code', userCode: data.user_code, verificationUri: data.verification_uri, expiresIn })
  return { ok: true, userCode: data.user_code, verificationUri: data.verification_uri, expiresIn }
}

const schedule = flow => { flow.timer = setTimeout(() => poll(flow), flow.interval * 1000) }

function finish(flow, event) {
  if (flow.cancelled) return
  flow.cancelled = true
  clearTimeout(flow.timer)
  if (active === flow) active = null
  emit(event)
}

async function poll(flow) {
  if (flow.cancelled) return
  if (Date.now() > flow.expiresAt) return finish(flow, { provider: 'github', phase: 'error', error: 'The code expired. Try again.' })
  let data
  try {
    data = await json('https://github.com/login/oauth/access_token', {
      client_id: flow.ctx.clientId,
      device_code: flow.deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
    })
  } catch {
    if (!flow.cancelled) schedule(flow)
    return
  }
  if (flow.cancelled) return
  if (data?.error === 'authorization_pending') return schedule(flow)
  if (data?.error === 'slow_down') { flow.interval += 5; return schedule(flow) }
  if (data?.error === 'expired_token') return finish(flow, { provider: 'github', phase: 'error', error: 'The code expired. Try again.' })
  if (data?.error === 'access_denied') return finish(flow, { provider: 'github', phase: 'cancelled' })
  if (!data?.access_token) return finish(flow, { provider: 'github', phase: 'error', error: data?.error_description || 'GitHub sign-in failed.' })
  await complete(flow, data.access_token)
}

async function complete(flow, token) {
  let me
  try {
    me = await json('https://api.github.com/user', null, {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Sush-Terminal'
    })
  } catch {
    return finish(flow, { provider: 'github', phase: 'error', error: 'Signed in, but could not read your GitHub profile.' })
  }
  if (flow.cancelled) return
  if (!me?.id) return finish(flow, { provider: 'github', phase: 'error', error: 'GitHub profile came back empty.' })
  const profile = { id: String(me.id), login: me.login || '', name: me.name || '', avatarUrl: me.avatar_url || '' }
  const { mode, userId } = flow.ctx
  if (mode === 'link') {
    const linked = await linkProvider({ id: userId, provider: 'github', profile })
    if (!linked.ok) return finish(flow, { provider: 'github', phase: 'error', error: linked.error })
    const warning = await persistGitHubLogin(userId, token)
    return finish(flow, { provider: 'github', phase: 'success', mode: 'link', user: linked.user, warning })
  }
  const activated = await activateUserViaProvider({ provider: 'github', subject: profile.id })
  if (activated.ok) {
    const warning = await persistGitHubLogin(activated.user.id, token)
    return finish(flow, { provider: 'github', phase: 'success', mode: 'signin', user: activated.user, warning })
  }
  const ticket = createTicket({ provider: 'github', profile, token })
  finish(flow, { provider: 'github', phase: 'success', mode: 'signin', user: null, ticket, profile })
}

// ── Status for Settings and the GitHub panel ───────────────────────────────
export async function githubStatus() {
  const base = { configured: { github: true, google: false }, safeStorage: true }
  const me = getActiveUser()
  if (!me) return { ...base, connected: false, source: null }
  const token = await getToken(me.id, 'github')
  if (!token) return { ...base, connected: false, source: null }
  try {
    const user = await json('https://api.github.com/user', null, {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Sush-Terminal'
    })
    return user?.login
      ? { ...base, connected: true, source: 'oauth', login: user.login }
      : { ...base, connected: true, source: 'oauth', error: 'GitHub did not accept the saved token.' }
  } catch (err) {
    return { ...base, connected: true, source: 'oauth', error: err.message }
  }
}
