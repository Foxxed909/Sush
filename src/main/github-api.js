import { spawn } from 'child_process'
import { getActiveUser, activeUserEnv, userHomeDir } from './users'
import { resolveExecutable, shimSpawnSpec } from './exec'
import { getToken, encryptionAvailable } from './oauth/tokenStore'
import { getOauthConfig } from './oauth/config'
import { syncGitHubCliToken } from './oauth/github-cli-auth'
import { WORK_QUERIES, mapNotification, mapRepo, mapSearchItem, repoListPath } from './github-map.mjs'

// GitHub REST client for the ACTIVE identity. Token resolution prefers the
// identity's gh CLI login (GH_CONFIG_DIR redirection makes `gh auth token`
// return THEIR login, not the host's), then the device-flow vault. Tokens
// stay in main — the renderer only ever sees mapped list data.

const API = 'https://api.github.com'
const TOKEN_TTL = 5 * 60 * 1000
const GH_MISS_TTL = 60 * 1000   // don't spawn gh on every poll after a miss

let tokenCache = null            // { userId, token, source, at }
const ghMissAt = new Map()       // userId -> last gh-cli miss timestamp
const etagCache = new Map()      // `${userId}:${key}` -> { etag, data }
const inflight = new Map()       // single-flight guard per cache key

export function clearGitHubCache() {
  tokenCache = null
  ghMissAt.clear()
  etagCache.clear()
  inflight.clear()
}

function ghCliToken() {
  return new Promise(resolve => {
    const bin = resolveExecutable('gh')
    if (!bin) return resolve(null)
    const { file, args } = shimSpawnSpec(bin, ['auth', 'token'])
    let out = ''
    let child
    try {
      child = spawn(file, args, { env: { ...process.env, ...activeUserEnv() }, windowsHide: true })
    } catch {
      return resolve(null)
    }
    const timer = setTimeout(() => { try { child.kill() } catch {} ; resolve(null) }, 8000)
    child.stdout.on('data', d => { out += d })
    child.on('error', () => { clearTimeout(timer); resolve(null) })
    child.on('close', code => {
      clearTimeout(timer)
      resolve(code === 0 && out.trim() ? out.trim() : null)
    })
  })
}

async function resolveGitHubToken() {
  const user = getActiveUser()
  if (!user) return null
  const now = Date.now()
  if (tokenCache && tokenCache.userId === user.id && now - tokenCache.at < TOKEN_TTL) return tokenCache
  if (now - (ghMissAt.get(user.id) || 0) > GH_MISS_TTL) {
    const cliToken = await ghCliToken()
    if (cliToken) {
      tokenCache = { userId: user.id, token: cliToken, source: 'gh-cli', at: now }
      return tokenCache
    }
    ghMissAt.set(user.id, now)
  }
  const vaultToken = getToken(user.id, 'github')
  if (vaultToken) {
    // Repair identities connected before Sush learned to hand the OAuth token
    // to gh. This runs only after gh auth token missed, never exposes the token
    // to the renderer, and leaves the vault as the fallback if gh is absent.
    const synced = await syncGitHubCliToken({ token: vaultToken, configDir: `${userHomeDir(user.id)}/.gh` })
    if (synced.ok) ghMissAt.delete(user.id)
    tokenCache = { userId: user.id, token: vaultToken, source: 'device', at: now }
    return tokenCache
  }
  return null
}

function authHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Sush-Terminal'
  }
}

async function ghFetch(path, { etagKey } = {}) {
  const resolved = await resolveGitHubToken()
  if (!resolved) return { ok: false, error: 'not-connected' }
  const headers = authHeaders(resolved.token)
  const key = etagKey ? `${resolved.userId}:${etagKey}` : null
  const cached = key ? etagCache.get(key) : null
  if (cached?.etag) headers['If-None-Match'] = cached.etag

  let res
  try {
    res = await fetch(API + path, { headers })
  } catch {
    return { ok: false, error: 'offline' }
  }

  if (res.status === 304 && cached) return { ok: true, data: cached.data, headers: res.headers }
  if (res.status === 401) {
    // Stale or revoked token: drop the cache so the next call re-resolves
    // (giving the other source its chance).
    tokenCache = null
    return { ok: false, error: 'not-connected' }
  }
  if ((res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0') {
    const resetAt = Number(res.headers.get('x-ratelimit-reset') || 0) * 1000
    return { ok: false, error: 'rate-limited', rateLimited: true, resetAt }
  }
  if (!res.ok) {
    let detail = ''
    try { detail = (await res.json())?.message || '' } catch {}
    return { ok: false, error: detail || `GitHub returned ${res.status}` }
  }
  let data = null
  try { data = await res.json() } catch {}
  if (key) etagCache.set(key, { etag: res.headers.get('etag') || '', data })
  return { ok: true, data, headers: res.headers }
}

function singleFlight(key, fn) {
  if (inflight.has(key)) return inflight.get(key)
  const p = fn().finally(() => {
    // A user switch can clear the map and start a new request with the same
    // logical key before this older request settles. Never delete the newer one.
    if (inflight.get(key) === p) inflight.delete(key)
  })
  inflight.set(key, p)
  return p
}

export async function getGitHubStatus() {
  const cfg = getOauthConfig()
  const base = {
    configured: {
      github: !!cfg.github.clientId,
      google: !!(cfg.google.clientId && cfg.google.clientSecret)
    },
    safeStorage: encryptionAvailable()
  }
  if (!getActiveUser()) return { ...base, connected: false, source: null }
  const resolved = await resolveGitHubToken()
  if (!resolved) return { ...base, connected: false, source: null }
  const me = await ghFetch('/user', { etagKey: 'user' })
  if (!me.ok) return { ...base, connected: me.error !== 'not-connected', source: resolved.source, error: me.error }
  return { ...base, connected: true, source: resolved.source, login: me.data?.login || '' }
}

export function listRepos({ query, page = 1 } = {}) {
  const q = String(query ?? '').trim()
  const p = Math.max(1, Number(page) || 1)
  return singleFlight(`repos:${q}:${p}`, async () => {
    let login = ''
    if (q && !/[:/]/.test(q)) {
      const me = await ghFetch('/user', { etagKey: 'user' })
      login = me.ok ? me.data?.login || '' : ''
    }
    const res = await ghFetch(repoListPath(q, p, login), { etagKey: `repos:${q}:${p}` })
    if (!res.ok) return res
    const items = q ? (res.data?.items || []) : (res.data || [])
    return { ok: true, repos: items.map(mapRepo) }
  })
}

export function getWork() {
  return singleFlight('work', async () => {
    const search = async (q, etagKey) => {
      const res = await ghFetch(`/search/issues?q=${encodeURIComponent(q)}&per_page=20`, { etagKey })
      return res.ok ? { ok: true, items: (res.data?.items || []).map(mapSearchItem) } : res
    }
    const [prs, reviews, issues] = await Promise.all([
      search(WORK_QUERIES.prs, 'work:prs'),
      search(WORK_QUERIES.reviewRequests, 'work:reviews'),
      search(WORK_QUERIES.issues, 'work:issues')
    ])
    const failed = [prs, reviews, issues].find(r => !r.ok)
    if (failed) return failed
    return { ok: true, prs: prs.items, reviewRequests: reviews.items, issues: issues.items }
  })
}

export function getNotifications({ all = false } = {}) {
  return singleFlight(`notifs:${!!all}`, async () => {
    const res = await ghFetch(`/notifications${all ? '?all=true' : ''}`, { etagKey: `notifs:${!!all}` })
    if (!res.ok) {
      // Not connected is the normal state for non-GitHub users — the badge
      // poll must be a cheap no-op, not an error.
      if (res.error === 'not-connected') return { ok: true, notifications: [], unreadCount: 0, connected: false }
      return res
    }
    const list = (res.data || []).map(mapNotification)
    const pollSeconds = Number(res.headers?.get?.('x-poll-interval')) || 60
    return { ok: true, notifications: list, unreadCount: list.filter(n => n.unread).length, pollSeconds, connected: true }
  })
}

export async function markNotificationRead(id) {
  const resolved = await resolveGitHubToken()
  if (!resolved) return { ok: false, error: 'not-connected' }
  try {
    const res = await fetch(`${API}/notifications/threads/${encodeURIComponent(String(id))}`, {
      method: 'PATCH',
      headers: authHeaders(resolved.token)
    })
    // Drop notification ETags so the next poll refetches fresh state.
    for (const key of [...etagCache.keys()]) {
      if (key.includes(':notifs:')) etagCache.delete(key)
    }
    return res.ok ? { ok: true } : { ok: false, error: `GitHub returned ${res.status}` }
  } catch {
    return { ok: false, error: 'offline' }
  }
}
