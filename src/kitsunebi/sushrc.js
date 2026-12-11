// .sushrc on Kitsunebi: the same files and format as src/main/shell/sushrc.js.
// Project .sushrc files stay untrusted, as in the Electron build's default.
import { env, fs, join, expandHome } from './kb'
import { getActiveUser, userHomeDir } from './users'

const sharedPath = () => join(env.home, '.sushrc')
export const sushrcPath = () => {
  const active = getActiveUser()
  return active ? join(userHomeDir(active.id), '.sushrc') : sharedPath()
}

export const DEFAULT_SUSHRC = `# ~/.sushrc — your Sush profile (applies to every shell)
# Top-level settings
prompt = pink
# cwd = ~/Coderoom

[alias]
gs = git status
gp = git pull
dev = npm run dev

[env]
EDITOR = code

[startup]
# commands that run automatically when a new session boots
# doctor
`

export function parseSushrc(text) {
  const profile = { settings: {}, alias: {}, env: {}, startup: [] }
  if (!text) return profile
  let section = 'settings'
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    const head = line.match(/^\[(.+?)\]$/)
    if (head) { section = head[1].trim().toLowerCase(); continue }
    if (section === 'startup') { profile.startup.push(line); continue }
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const key = line.slice(0, eq).trim()
    const value = line.slice(eq + 1).trim()
    if (!key) continue
    if (section === 'alias') profile.alias[key] = value
    else if (section === 'env') profile.env[key] = value
    else profile.settings[key] = value
  }
  if (profile.settings.cwd) profile.settings.cwd = expandHome(profile.settings.cwd)
  return profile
}

async function readAt(file) {
  const text = await fs.readText(file)
  return text == null
    ? { ...parseSushrc(''), exists: false, path: file }
    : { ...parseSushrc(text), exists: true, path: file, raw: text }
}

// An identity inherits the shared ~/.sushrc until it saves its own.
export async function loadSushrc() {
  const file = sushrcPath()
  const own = await readAt(file)
  const shared = sharedPath()
  if (own.exists || file === shared) return own
  const inherited = await readAt(shared)
  return inherited.exists ? { ...inherited, path: file, inheritedFrom: shared } : own
}

export async function readSushrcRaw() {
  const file = sushrcPath()
  const profile = await loadSushrc()
  return {
    ok: true,
    path: file,
    exists: await fs.exists(file),
    inheritedFrom: profile.inheritedFrom,
    content: profile.raw || DEFAULT_SUSHRC
  }
}

export async function writeSushrcRaw(content) {
  const file = sushrcPath()
  try {
    await fs.writeText(file, content)
    return { ok: true, path: file }
  } catch (err) {
    return { ok: false, path: file, error: String(err?.message || err) }
  }
}
