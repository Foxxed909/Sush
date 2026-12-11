// GitHub REST for the active identity, as in src/main/github-api.js, over
// kitsunebi.net.fetch. The token is the identity's gh CLI login when it has
// one, else the Device Flow token in the credential store.
import { WORK_QUERIES, mapNotification, mapRepo, mapSearchItem, repoListPath } from '../main/github-map.mjs'
import { invoke, run } from './kb'
import { getToken } from './oauth'
import { activeUserEnv, getActiveUser } from './users'

const API = 'https://api.github.com'
const TOKEN_TTL = 5 * 60 * 1000
const GH_MISS_TTL = 60 * 1000 // don't run gh on every poll after a miss

let tokenCache = null // { userId, token, source, at }
const ghMissAt = new Map()
const etagCache = new Map() // `${userId}:${key}` -> { etag, data }
const inflight = new Map()

export function clearGitHubCache() {
  tokenCache = null
  ghMissAt.clear()
  etagCache.clear()
  inflight.clear()
}

async function ghCliToken() {
  try {
    const r = await run('gh', ['auth', 'token'], { env: await activeUserEnv(), timeoutMs: 8000 })
    return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null
  } catch {
    return null // no gh on PATH
  }
}

async function resolveToken() {
  const user = getActiveUser()
  if (!user) return null
  const now = Date.now()
  if (tokenCache?.userId === user.id && now - tokenCache.at < TOKEN_TTL) return tokenCache
  if (now - (ghMissAt.get(user.id) || 0) > GH_MISS_TTL) {
    const cli = await ghCliToken()
    if (cli) return (tokenCache = { userId: user.id, token: cli, source: 'gh-cli', at: now })
    ghMissAt.set(user.id, now)
  }
  const vault = await getToken(user.id, 'github')
  return vault ? (tokenCache = { userId: user.id, token: vault, source: 'device', at: now }) : null
}

const authHeaders = token => ({
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'Sush-Terminal'
})

async function ghFetch(path, { etagKey, method = 'GET' } = {}) {
  const resolved = await resolveToken()
  if (!resolved) return { ok: false, error: 'not-connected' }
  const headers = authHeaders(resolved.token)
  const key = etagKey ? `${resolved.userId}:${etagKey}` : null
  const cached = key ? etagCache.get(key) : null
  if (cached?.etag) headers['If-None-Match'] = cached.etag

  let res
  try {
    res = await invoke('net.fetch', { url: API + path, method, headers, timeoutMs: 20000 })
  } catch {
    return { ok: false, error: 'offline' }
  }
  const header = name => res.headers?.[name] ?? ''
  if (res.status === 304 && cached) return { ok: true, data: cached.data, header }
  if (res.status === 401) {
    // Stale or revoked: re-resolve next time, giving the other source a turn.
    tokenCache = null
    return { ok: false, error: 'not-connected' }
  }
  if ((res.status === 403 || res.status === 429) && header('x-ratelimit-remaining') === '0') {
    return { ok: false, error: 'rate-limited', rateLimited: true, resetAt: Number(header('x-ratelimit-reset') || 0) * 1000 }
  }
  let data = null
  try { data = res.body ? JSON.parse(res.body) : null } catch {}
  if (res.status < 200 || res.status >= 300) return { ok: false, error: data?.message || `GitHub returned ${res.status}` }
  if (key) etagCache.set(key, { etag: header('etag'), data })
  return { ok: true, data, header }
}

function singleFlight(key, fn) {
  if (inflight.has(key)) return inflight.get(key)
  const p = fn().finally(() => { if (inflight.get(key) === p) inflight.delete(key) })
  inflight.set(key, p)
  return p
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
      // Not connected is the normal state: the badge poll stays a no-op.
      if (res.error === 'not-connected') return { ok: true, notifications: [], unreadCount: 0, connected: false }
      return res
    }
    const list = (res.data || []).map(mapNotification)
    const pollSeconds = Number(res.header('x-poll-interval')) || 60
    return { ok: true, notifications: list, unreadCount: list.filter(n => n.unread).length, pollSeconds, connected: true }
  })
}

export async function markNotificationRead(id) {
  const res = await ghFetch(`/notifications/threads/${encodeURIComponent(String(id))}`, { method: 'PATCH' })
  // Drop notification ETags so the next poll refetches.
  for (const key of [...etagCache.keys()]) if (key.includes(':notifs:')) etagCache.delete(key)
  return res.ok ? { ok: true } : { ok: false, error: res.error }
}
