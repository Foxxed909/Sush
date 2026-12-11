// The Kitsunebi side of Sush: a thin layer over window.kitsunebi that the
// ported main-process modules share. Paths, platform and file helpers live
// here so each module reads like its Electron original.

const k = window.kitsunebi

export const invoke = (cmd, args) => k.invoke(cmd, args)
export const on = (name, fn) => k.on(name, fn)

export const env = {
  platform: 'linux',
  sep: '/',
  home: '',
  shell: '',
  version: '',
  // The Kitsunebi process, which kill must not touch.
  pid: 0,
  // Electron's userData for the packaged app, so the Kitsunebi build finds the
  // identities, snippets and history an Electron install already has.
  userData: ''
}

export async function boot() {
  const [paths, info, version] = await Promise.all([k.app.paths(), k.os.info(), k.app.version()])
  env.platform = { macos: 'darwin', windows: 'win32' }[info.os] || info.os
  env.sep = env.platform === 'win32' ? '\\' : '/'
  env.home = paths.home
  env.shell = info.shell || ''
  env.pid = Number(info.pid) || 0
  env.version = String(version || '')
  env.userData = env.platform === 'darwin'
    ? join(env.home, 'Library', 'Application Support', 'Sush')
    : env.platform === 'win32'
      ? join(env.home, 'AppData', 'Roaming', 'Sush')
      : join(env.home, '.config', 'Sush')
}

export function join(...parts) {
  const sep = env.sep
  const joined = parts.filter(p => p != null && p !== '').map(String).join(sep)
  const lead = /^[\\/]{1}/.test(joined) ? sep : ''
  const segs = []
  for (const seg of joined.split(/[\\/]+/)) {
    if (!seg || seg === '.') continue
    if (seg === '..' && segs.length && segs[segs.length - 1] !== '..') segs.pop()
    else segs.push(seg)
  }
  return lead + segs.join(sep)
}

export const basename = p => String(p ?? '').split(/[\\/]/).filter(Boolean).pop() || ''
export const dirname = p => {
  const s = String(p ?? '')
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'))
  return i <= 0 ? (i === 0 ? env.sep : '.') : s.slice(0, i)
}

export function expandHome(value) {
  const v = String(value ?? '').trim()
  if (v === '~') return env.home
  if (v.startsWith('~/') || v.startsWith('~\\')) return join(env.home, v.slice(2))
  return v
}

export const fs = {
  async readText(path) {
    try { return await k.fs.readText({ path }) } catch { return null }
  },
  async exists(path) {
    try { return !!(await k.fs.exists({ path })) } catch { return false }
  },
  async isDir(path) {
    try { return !!(await k.fs.stat({ path }))?.isDir } catch { return false }
  },
  stat: path => k.fs.stat({ path }),
  readDir: path => k.fs.readDir({ path }),
  mkdir: path => k.fs.mkdir({ path }),
  remove: (path, recursive = false) => k.fs.remove({ path, recursive }),
  rename: (from, to) => k.fs.rename({ from, to }),
  // Kitsunebi's writeText is atomic (temp file, then rename).
  async writeText(path, text) {
    await k.fs.mkdir({ path: dirname(path) }).catch(() => {})
    return k.fs.writeText({ path, text: String(text ?? '') })
  },
  async readJson(path, fallback = null) {
    const text = await fs.readText(path)
    if (text == null) return fallback
    try { return JSON.parse(text) } catch { return fallback }
  },
  writeJson: (path, value) => fs.writeText(path, JSON.stringify(value, null, 2))
}

export const run = (cmd, args = [], opts = {}) => k.process.run({ cmd, args, ...opts })

export const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
export const randomHex = n => hex(crypto.getRandomValues(new Uint8Array(n)))
