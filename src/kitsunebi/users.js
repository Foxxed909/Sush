// Sush Identities on Kitsunebi: the same store file (userData/sush-users.json),
// the same scrypt PIN hashes and the same per-identity home trees as
// src/main/users.js, so an Electron install's identities carry over.
import { scrypt } from '@noble/hashes/scrypt.js'
import { env, fs, join, dirname, hex, randomHex } from './kb'

const STORE_VERSION = 2
const IDENTITY_ID = /^[0-9a-f]{8}$/

const emptyStore = () => ({
  version: STORE_VERSION,
  users: [],
  activeId: null,
  lastUserId: null,
  legacyOwnerId: null,
  legacyOwnershipEstablished: false
})

let store = emptyStore()
let transition = null

export const setIdentityTransitionHandler = fn => { transition = typeof fn === 'function' ? fn : null }
const storeFile = () => join(env.userData, 'sush-users.json')
const validId = v => (typeof v === 'string' && IDENTITY_ID.test(v) ? v : null)
export const identityDir = id => (validId(id) ? join(env.userData, 'identities', id) : null)
export const userHomeDir = id => {
  const dir = identityDir(id)
  if (!dir) throw new Error('Invalid identity id')
  return join(dir, 'home')
}

export async function initUsers() {
  store = emptyStore()
  const data = await fs.readJson(storeFile())
  if (!data || !Array.isArray(data.users)) return
  const seen = new Set()
  const users = data.users.filter(u => {
    const id = validId(u?.id)
    if (!id || seen.has(id)) return false
    seen.add(id)
    return true
  })
  const lastUserId = validId(data.lastUserId)
  const hasOwner = data.legacyOwnershipEstablished === true || Object.hasOwn(data, 'legacyOwnerId')
  const legacyOwnerId = hasOwner ? validId(data.legacyOwnerId) : (users[0]?.id || null)
  store = {
    version: STORE_VERSION,
    users,
    activeId: null,
    lastUserId: lastUserId && seen.has(lastUserId) ? lastUserId : null,
    legacyOwnerId,
    legacyOwnershipEstablished: hasOwner || !!legacyOwnerId
  }
}

async function save() {
  try {
    // activeId is runtime-only: a fresh launch starts signed out.
    const { activeId, ...rest } = store
    await fs.writeJson(storeFile(), rest)
    return true
  } catch { return false }
}

const snapshot = () => JSON.parse(JSON.stringify(store))
const encoder = new TextEncoder()
// Same parameters as Node's scryptSync defaults (N=16384, r=8, p=1).
const hashPin = (pin, salt) => hex(scrypt(encoder.encode(String(pin)), encoder.encode(salt), { N: 16384, r: 8, p: 1, dkLen: 32 }))

function publicUser(user) {
  if (!user) return null
  const { pinHash, pinSalt, ...rest } = user
  return { ...rest, hasPin: !!pinHash }
}
const findUser = id => store.users.find(u => u.id === id) || null

async function ensureUserDirs(user) {
  const home = userHomeDir(user.id)
  const dirs = [
    home, join(home, '.claude'), join(home, '.codex'), join(home, '.gh'), join(home, '.config'),
    join(home, '.cache'), join(home, '.local', 'share'), join(home, '.local', 'state'),
    join(home, 'AppData', 'Roaming'), join(home, 'AppData', 'Local')
  ]
  await Promise.all(dirs.map(d => fs.mkdir(d).catch(() => {})))
  return home
}

export const listUsers = () => store.users.map(publicUser)
export const getActiveUser = () => publicUser(findUser(store.activeId))
export const getLastUserId = () => store.lastUserId

const PIN = /^\d{4,8}$/
function setPin(user, value) {
  user.pinSalt = randomHex(16)
  user.pinHash = hashPin(value, user.pinSalt)
  user.pinLength = value.length
}

export async function createUser({ name, color, avatar, avatarUrl, pin, isolation } = {}) {
  const previous = snapshot()
  const trimmed = String(name ?? '').trim().slice(0, 32)
  if (!trimmed) return { ok: false, error: 'Name is required' }
  if (store.users.some(u => u.name.toLowerCase() === trimmed.toLowerCase())) {
    return { ok: false, error: 'A user with that name already exists' }
  }
  const user = {
    id: crypto.randomUUID().slice(0, 8),
    name: trimmed,
    color: String(color || '#ff6b9d'),
    avatar: String(avatar || trimmed[0].toUpperCase()).slice(0, 2),
    isolation: isolation === 'full' ? 'full' : 'cli',
    createdAt: Date.now(),
    lastUsedAt: null
  }
  if (typeof avatarUrl === 'string' && avatarUrl.trim()) user.avatarUrl = avatarUrl.trim()
  const pinValue = String(pin ?? '').trim()
  if (pinValue) {
    if (!PIN.test(pinValue)) return { ok: false, error: 'PIN must be 4–8 digits' }
    setPin(user, pinValue)
  }
  store.users.push(user)
  if (!store.legacyOwnershipEstablished) {
    store.legacyOwnerId = user.id
    store.legacyOwnershipEstablished = true
  }
  const dir = identityDir(user.id)
  const fresh = !(await fs.exists(dir))
  await ensureUserDirs(user)
  if (!(await save())) {
    store = previous
    if (fresh) await fs.remove(dir, true).catch(() => {})
    return { ok: false, error: 'Could not save identity' }
  }
  return { ok: true, user: publicUser(user) }
}

export async function updateUser({ id, patch = {}, newPin } = {}) {
  const previous = snapshot()
  const user = findUser(id)
  if (!user) return { ok: false, error: 'User not found' }
  const requestedPin = String(newPin ?? '').trim()
  if (newPin !== undefined && requestedPin && !PIN.test(requestedPin)) return { ok: false, error: 'PIN must be 4–8 digits' }
  if (typeof patch.name === 'string' && patch.name.trim()) {
    const next = patch.name.trim().slice(0, 32)
    if (store.users.some(u => u.id !== id && u.name.toLowerCase() === next.toLowerCase())) {
      return { ok: false, error: 'A user with that name already exists' }
    }
    user.name = next
  }
  if (typeof patch.color === 'string') user.color = patch.color
  if (typeof patch.avatar === 'string' && patch.avatar.trim()) user.avatar = patch.avatar.trim().slice(0, 2)
  if (patch.isolation === 'full' || patch.isolation === 'cli') user.isolation = patch.isolation
  if (typeof patch.avatarUrl === 'string') {
    if (patch.avatarUrl.trim()) user.avatarUrl = patch.avatarUrl.trim()
    else delete user.avatarUrl
  }
  if (newPin !== undefined) {
    if (!requestedPin) { delete user.pinHash; delete user.pinSalt; delete user.pinLength }
    else setPin(user, requestedPin)
  }
  if (!(await save())) {
    store = previous
    return { ok: false, error: 'Could not save identity' }
  }
  return { ok: true, user: publicUser(user) }
}

export async function deleteUser({ id, wipeData } = {}) {
  const previous = snapshot()
  if (!findUser(id)) return { ok: false, error: 'User not found' }
  let staged = null
  const original = identityDir(id)
  if (wipeData) {
    if (!original) return { ok: false, error: 'Invalid identity data path' }
    try {
      if (await fs.exists(original)) {
        staged = join(dirname(original), `.deleting-${id}-${randomHex(4)}`)
        await fs.rename(original, staged)
      }
    } catch {
      return { ok: false, error: 'Could not fully wipe identity data; identity was not removed.' }
    }
  }
  store.users = store.users.filter(u => u.id !== id)
  if (store.activeId === id) store.activeId = null
  if (store.lastUserId === id) store.lastUserId = null
  if (!(await save())) {
    store = previous
    if (staged) {
      try { await fs.rename(staged, original) } catch {
        return { ok: false, error: 'Could not save identity, and its data could not be restored automatically.' }
      }
    }
    return { ok: false, error: 'Could not save identity' }
  }
  if (staged) {
    try { await fs.remove(staged, true) } catch {
      return { ok: true, warning: 'Identity removed, but some quarantined data could not be erased.' }
    }
  }
  return { ok: true }
}

function verifyPin(user, pin) {
  if (!user.pinHash || !user.pinSalt) return true
  const candidate = hashPin(String(pin ?? ''), user.pinSalt)
  // Constant-time compare.
  if (candidate.length !== user.pinHash.length) return false
  let diff = 0
  for (let i = 0; i < candidate.length; i++) diff |= candidate.charCodeAt(i) ^ user.pinHash.charCodeAt(i)
  return diff === 0
}

async function doActivate(user, source = 'pin') {
  const previous = snapshot()
  const previousUserId = store.activeId
  store.activeId = user.id
  store.lastUserId = user.id
  user.lastUsedAt = Date.now()
  await ensureUserDirs(user)
  if (!(await save())) {
    store = previous
    return null
  }
  if (previousUserId && previousUserId !== user.id) {
    try { transition?.({ previousUserId, nextUserId: user.id, source }) } catch {}
  }
  return publicUser(user)
}

export async function activateUser({ id, pin } = {}) {
  const user = findUser(id)
  if (!user) return { ok: false, error: 'User not found' }
  if (!verifyPin(user, pin)) return { ok: false, error: 'Wrong PIN' }
  const activated = await doActivate(user)
  return activated ? { ok: true, user: activated } : { ok: false, error: 'Could not save identity' }
}

// ── Provider links (GitHub / Google): the same records as src/main/users.js ─
const subjectOf = (record, provider) => String((provider === 'google' ? record?.sub : record?.id) ?? '')
export function findUserByProvider(provider, subject) {
  const want = String(subject ?? '')
  return want ? store.users.find(u => subjectOf(u.providers?.[provider], provider) === want) || null : null
}

export async function linkProvider({ id, provider, profile } = {}) {
  const previous = snapshot()
  const user = findUser(id)
  if (!user) return { ok: false, error: 'User not found' }
  if (provider !== 'google' && provider !== 'github') return { ok: false, error: 'Unknown provider' }
  const subject = provider === 'google' ? profile?.sub : profile?.id
  if (!subject) return { ok: false, error: 'Provider profile is missing its id' }
  const other = findUserByProvider(provider, subject)
  if (other && other.id !== user.id) return { ok: false, error: `That ${provider} account is already linked to "${other.name}"` }
  const record = provider === 'google'
    ? { sub: String(profile.sub), email: profile.email || '', name: profile.name || '', picture: profile.picture || '', linkedAt: Date.now() }
    : { id: String(profile.id), login: profile.login || '', name: profile.name || '', avatarUrl: profile.avatarUrl || '', linkedAt: Date.now() }
  user.providers = { ...(user.providers || {}), [provider]: record }
  const picture = provider === 'google' ? record.picture : record.avatarUrl
  if (!user.avatarUrl && picture) user.avatarUrl = picture
  if (!(await save())) {
    store = previous
    return { ok: false, error: 'Could not save identity' }
  }
  return { ok: true, user: publicUser(user) }
}

export async function unlinkProvider({ id, provider } = {}) {
  const previous = snapshot()
  const user = findUser(id)
  if (!user) return { ok: false, error: 'User not found' }
  const record = user.providers?.[provider]
  if (!record) return { ok: false, error: 'Not linked' }
  const picture = provider === 'google' ? record.picture : record.avatarUrl
  if (user.avatarUrl && user.avatarUrl === picture) delete user.avatarUrl
  delete user.providers[provider]
  if (!Object.keys(user.providers).length) delete user.providers
  if (!(await save())) {
    store = previous
    return { ok: false, error: 'Could not save identity' }
  }
  return { ok: true, user: publicUser(user) }
}

// A verified provider sign-in skips the PIN: it proved a live session with
// the linked account.
export async function activateUserViaProvider({ provider, subject } = {}) {
  const user = findUserByProvider(provider, subject)
  if (!user) return { ok: false, error: 'no-match' }
  const activated = await doActivate(user, `provider:${provider}`)
  return activated ? { ok: true, user: activated } : { ok: false, error: 'Could not save identity' }
}

export async function signOut() {
  store.activeId = null
  await save()
  return { ok: true }
}

// Environment overlay for terminals under the active identity. Account slots
// (accounts.js) are not ported yet, so only the identity's own tree applies.
export async function activeUserEnv() {
  const user = findUser(store.activeId)
  if (!user) return {}
  const home = await ensureUserDirs(user)
  const out = {
    SUSH_USER: user.name,
    SUSH_USER_ID: user.id,
    SUSH_USER_HOME: home,
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    CODEX_HOME: join(home, '.codex'),
    GH_CONFIG_DIR: join(home, '.gh'),
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
    XDG_CACHE_HOME: join(home, '.cache')
  }
  if (user.isolation === 'full') {
    out.HOME = home
    out.USERPROFILE = home
    out.APPDATA = join(home, 'AppData', 'Roaming')
    out.LOCALAPPDATA = join(home, 'AppData', 'Local')
  }
  return out
}
