// window.sush for the Kitsunebi build: the same API the Electron preload
// exposes (src/preload/index.js), implemented over window.kitsunebi. Imported
// ahead of the renderer, so it is in place before React mounts.
import { basename, boot, dirname, env, fs, invoke, join, on, run } from './kb'
import { clipDiff, diffArgs } from '../main/git-diff'
import { addToTasks, describeNote, normalizeTask, noteName, parseTasks, patchTasks, removeFromTasks, serializeTasks } from '../main/project-notes.mjs'
import { parseGitPorcelainZ } from '../main/git-porcelain'
import * as users from './users'
import * as pty from './pty'
import { readSushrcRaw, writeSushrcRaw } from './sushrc'
import * as oauth from './oauth'
import * as license from './license'
import * as voice from './voice'
import * as github from './github'
import { parseLsof, parseNetstat, parseSs, uniquePorts } from './ports'

await boot()
await Promise.all([users.initUsers(), pty.initPty(), license.initLicense()])
users.setIdentityTransitionHandler(() => { pty.closeAll(); github.clearGitHubCache() })

const ok = (value = {}) => ({ ok: true, ...value })
const fail = error => ({ ok: false, error: String(error?.message || error) })
const NOT_YET = 'Not in the Kitsunebi build of Sush yet.'
const notYet = () => Promise.resolve({ ok: false, error: NOT_YET })
const needUser = () => (users.getActiveUser() ? null : { ok: false, error: 'Sign in to an identity first.' })

// ── Paths the in-app editors may touch (src/main/ipc.js, fs-guard.js) ─────
const READ_FILE_MAX_BYTES = 8 * 1024 * 1024
const fold = p => (env.platform === 'win32' ? p.toLowerCase() : p)
function guarded(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return { ok: false, error: 'Missing path' }
  const path = join(text)
  if (/^([\\/]|[A-Za-z]:[\\/]?)$/.test(path)) return { ok: false, error: 'Refusing to operate on a protected path' }
  return { ok: true, path }
}
const SENSITIVE_DIRS = ['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.config/gh', '.claude', '.codex']
const STARTUP_FILES = new Set([
  '.bashrc', '.bash_profile', '.bash_login', '.profile', '.zshrc', '.zshenv', '.zprofile', '.zlogin',
  '.config/fish/config.fish', '.gitconfig', '.npmrc', '.netrc', '.pypirc'
])
function sensitiveWritePath(target) {
  const home = fold(join(env.home)) + env.sep
  const full = fold(join(target))
  if (!full.startsWith(home)) return false
  const rel = full.slice(home.length).split(/[\\/]/).join('/')
  if (STARTUP_FILES.has(rel)) return true
  if (rel.split('/')[0] === 'Documents' && rel.split('/').pop().startsWith('Microsoft.PowerShell_profile')) return true
  return SENSITIVE_DIRS.some(dir => rel === dir || rel.startsWith(`${dir}/`))
}

async function listDir(path) {
  const candidate = path == null ? '' : String(path).trim()
  if (!candidate || !(await fs.isDir(candidate))) return { path: candidate, entries: [], exists: false }
  try {
    const entries = (await fs.readDir(candidate))
      .filter(e => e.name !== '.git' && e.name !== 'node_modules')
      .map(e => ({ name: e.name, dir: !!e.isDir }))
      .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1))
    return { path: candidate, entries, exists: true }
  } catch (err) {
    return { path: candidate, entries: [], exists: false, error: String(err?.message || err) }
  }
}

// ── Snippets: ~/.sush/snippets.json, shared with the Electron build ──────
const snippetsPath = () => join(env.home, '.sush', 'snippets.json')
const loadSnippets = () => fs.readJson(snippetsPath(), {})

// ── git, with a ceiling and never a prompt ────────────────────────────────
const git = (cwd, args, timeoutMs = 30000) =>
  run('git', args, { cwd, env: { GIT_TERMINAL_PROMPT: '0' }, timeoutMs })

async function gitStatus(cwd) {
  const dir = cwd && String(cwd).trim()
  if (!dir || !(await fs.isDir(dir))) return { repo: false, dir: String(cwd || ''), files: [], error: 'Working directory does not exist' }
  try {
    const head = await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])
    if (head.code !== 0) return { repo: false, dir, files: [] }
    const status = await git(dir, ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all'])
    if (status.code !== 0) throw new Error(status.stderr.trim() || 'git status failed')
    return { repo: true, dir, branch: head.stdout.trim(), files: parseGitPorcelainZ(status.stdout) }
  } catch (err) {
    return { repo: false, dir, files: [], error: String(err?.message || err) }
  }
}

// The Electron build's git handlers, over process.run. Each answers the same
// shape; git's own message is the error.
const gitError = (r, fallback) => (r.stderr || r.stdout || '').trim().slice(0, 2000) || fallback
const repoFile = file => typeof file === 'string' && file && !file.includes('\0')

async function inRepo(cwd, fn, extra = {}) {
  const dir = cwd && String(cwd).trim()
  if (!dir || !(await fs.isDir(dir))) return { ok: false, ...extra, error: 'Working directory does not exist' }
  try { return await fn(dir) } catch (err) { return { ok: false, ...extra, error: String(err?.message || err) } }
}

const gitStage = ({ cwd, file } = {}) => inRepo(cwd, async dir => {
  if (!repoFile(file)) return fail('A valid file path is required')
  const r = await git(dir, ['-c', 'core.quotepath=false', 'add', '--', file])
  return r.code === 0 ? ok() : fail(gitError(r, 'git add failed'))
})

const gitUnstage = ({ cwd, file } = {}) => inRepo(cwd, async dir => {
  if (!repoFile(file)) return fail('A valid file path is required')
  let r = await git(dir, ['-c', 'core.quotepath=false', 'restore', '--staged', '--', file])
  // No `restore` (old git) or no HEAD yet: fall back to reset.
  if (r.code !== 0) r = await git(dir, ['reset', 'HEAD', '--', file])
  return r.code === 0 ? ok() : fail(gitError(r, 'git restore failed'))
})

const gitCommit = ({ cwd, message } = {}) => inRepo(cwd, async dir => {
  const msg = String(message || '').trim().slice(0, 10000)
  if (!msg) return fail('Empty commit message')
  const r = await git(dir, ['commit', '-m', msg], 120000)
  return r.code === 0 ? { ok: true, output: r.stdout.trim() } : fail(gitError(r, 'git commit failed'))
})

const gitDiffStaged = ({ cwd } = {}) => inRepo(cwd, async dir => {
  const r = await git(dir, ['diff', '--cached', '--stat'])
  return r.code === 0 ? { ok: true, diff: r.stdout.trim() } : { ok: false, diff: '', error: gitError(r, 'git diff failed') }
}, { diff: '' })

// process.run stops reading at 8 MB; output that long is too large to show.
const TOO_LARGE = 8 * 1024 * 1024 - 1

const gitDiffHead = ({ cwd } = {}) => inRepo(cwd, async dir => {
  const hasHead = (await git(dir, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0
  const r = await git(dir, ['-c', 'core.quotepath=false', 'diff', hasHead ? 'HEAD' : '--cached', '--no-color', '--no-ext-diff', '--no-textconv', '-M'])
  if (r.stdout.length >= TOO_LARGE) return { ok: true, diff: '', truncated: true, tooLarge: true }
  return r.code === 0 ? { ok: true, ...clipDiff(r.stdout, 300_000) } : { ok: false, diff: '', error: gitError(r, 'git diff failed') }
}, { diff: '' })

const gitDiffFile = ({ cwd, path, staged, untracked } = {}) => inRepo(cwd, async dir => {
  const args = diffArgs({ path, staged: staged === true, untracked: untracked === true, nullDevice: env.platform === 'win32' ? 'NUL' : '/dev/null' })
  if (!args) return { ok: false, diff: '', error: 'Invalid file path' }
  const r = await git(dir, args)
  // `git diff --no-index` exits 1 when the files differ; the diff is on stdout.
  if (r.code === 0 || (untracked === true && r.code === 1 && r.stdout)) return { ok: true, ...clipDiff(r.stdout) }
  return { ok: false, diff: '', error: gitError(r, 'git diff failed') }
}, { diff: '' })

// Each agent in a swarm gets its own worktree under
// <repo>/.sush-worktrees/<name>, on a sush/<name> branch.
const gitWorktreeAdd = async (payload = {}) => license.can('developerWorkflows')
  ? addWorktree(payload)
  : fail('Isolated worktrees are available on Dev, Max, and Enterprise.')

const addWorktree = ({ cwd, name }) => inRepo(cwd, async dir => {
  const safe = String(name ?? '').trim().replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
  if (!safe || safe === '.' || safe === '..') return fail('A valid worktree name is required')
  const top = await git(dir, ['rev-parse', '--show-toplevel'])
  const root = top.stdout.trim()
  if (top.code !== 0 || !root) return fail('Not a git repository')
  const wtDir = join(root, '.sush-worktrees', safe)
  const branch = `sush/${safe}`
  if (await fs.exists(wtDir)) return { ok: true, path: wtDir, branch, reused: true }
  await fs.mkdir(join(root, '.sush-worktrees'))
  // Keep the worktrees out of the main checkout's status without touching
  // the tracked .gitignore.
  try {
    const common = (await git(root, ['rev-parse', '--git-common-dir'])).stdout.trim()
    const absolute = /^([\\/]|[A-Za-z]:)/.test(common)
    const exclude = join(absolute ? common : join(root, common), 'info', 'exclude')
    const cur = (await fs.readText(exclude)) ?? ''
    if (!/^\/?\.sush-worktrees\/?$/m.test(cur)) {
      await fs.writeText(exclude, `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}.sush-worktrees/\n`)
    }
  } catch {}
  let r = await git(root, ['worktree', 'add', '-b', branch, wtDir, 'HEAD'], 60000)
  if (r.code !== 0 && /already (exists|used)/i.test(r.stderr)) r = await git(root, ['worktree', 'add', wtDir, branch], 60000)
  return r.code === 0 ? { ok: true, path: wtDir, branch } : fail(gitError(r, 'git worktree failed').slice(0, 300))
})

// Only a clean Sush worktree is removed; its branch always stays.
const gitWorktreeRemove = ({ path } = {}) => inRepo(path, async dir => {
  if (!/[\\/]\.sush-worktrees[\\/][^\\/]+[\\/]?$/.test(dir)) return fail('Not a Sush worktree')
  const status = await git(dir, ['status', '--porcelain'])
  if (status.code !== 0) return fail(gitError(status, 'git status failed').slice(0, 300))
  const changes = status.stdout.trim()
  if (changes) return { ok: false, dirty: true, changes: changes.split('\n').length }
  const r = await git(dirname(dirname(dir)), ['worktree', 'remove', dir], 60000)
  return r.code === 0 ? ok() : fail(gitError(r, 'git worktree remove failed').slice(0, 300))
})

// ── Project memory notes and tasks ───────────────────────────────────────
// <cwd>/.sushmemory/*.md and <cwd>/.sush/tasks.json, as in the Electron build.
const projectDir = async cwd => {
  const dir = cwd && String(cwd).trim()
  return dir && (await fs.isDir(dir)) ? dir : env.home
}
const memoryDir = async cwd => join(await projectDir(cwd), '.sushmemory')

async function memoryList({ cwd } = {}) {
  const dir = await memoryDir(cwd)
  try {
    if (!(await fs.isDir(dir))) return { dir, notes: [] }
    const files = (await fs.readDir(dir)).map(e => e.name).filter(n => n.toLowerCase().endsWith('.md'))
    const notes = await Promise.all(files.map(async file => describeNote(file, (await fs.readText(join(dir, file))) ?? '')))
    return { dir, notes }
  } catch (err) { return { dir, notes: [], error: String(err?.message || err) } }
}

async function memoryRead({ cwd, name } = {}) {
  const safe = noteName(name)
  return { name: safe, content: (await fs.readText(join(await memoryDir(cwd), `${safe}.md`))) ?? '' }
}

async function memoryWrite({ cwd, name, content } = {}) {
  const safe = noteName(name, 'note')
  try {
    await fs.writeText(join(await memoryDir(cwd), `${safe}.md`), String(content ?? ''))
    return { name: safe, ok: true }
  } catch (err) { return { name: safe, ok: false, error: String(err?.message || err) } }
}

const tasksFile = async cwd => join(await projectDir(cwd), '.sush', 'tasks.json')

async function tasksRead({ cwd } = {}) {
  const file = await tasksFile(cwd)
  try {
    const text = await fs.readText(file)
    return { ok: true, file, tasks: text == null ? [] : parseTasks(text) }
  } catch (err) { return { ok: false, file, tasks: [], error: String(err?.message || err) } }
}

async function tasksChange(cwd, change) {
  const current = await tasksRead({ cwd })
  if (!current.ok) return current
  const tasks = change(current.tasks).map(t => normalizeTask(t))
  try {
    await fs.writeText(current.file, serializeTasks(tasks))
    return { ok: true, file: current.file, tasks }
  } catch (err) { return { ok: false, file: current.file, tasks: [], error: String(err?.message || err) } }
}

// ── System stats, ports, Docker ───────────────────────────────────────────
// CPU and memory come from Kitsunebi's os.stats (no child process); per-shell
// figures from `ps` on macOS and Linux.
async function shellStats() {
  const list = pty.listSessions().filter(s => s.pid)
  const out = {}
  if (!list.length) return out
  const rows = new Map()
  if (env.platform !== 'win32') {
    const r = await run('ps', ['-o', 'pid=,pcpu=,pmem=,rss=', '-p', list.map(s => s.pid).join(',')], { timeoutMs: 5000 }).catch(() => null)
    for (const line of (r?.stdout || '').split('\n')) {
      const [pid, cpu, mem, rss] = line.trim().split(/\s+/).map(Number)
      if (pid) rows.set(pid, { cpu, mem, memRss: rss })
    }
  }
  for (const s of list) {
    const p = rows.get(s.pid)
    out[s.tabId] = { pid: s.pid, label: s.label, cwd: s.cwd, cpu: p?.cpu ?? 0, mem: p?.mem ?? 0, memRss: p?.memRss ?? 0 }
  }
  return out
}

async function systemStatsLite() {
  try {
    const s = await invoke('os.stats')
    return { cpu: { load: s.cpu.load }, memory: s.memory, uptime: s.uptime }
  } catch (err) { return { error: String(err?.message || err) } }
}

async function systemStats() {
  try {
    const [s, sessions] = await Promise.all([invoke('os.stats'), shellStats()])
    return {
      cpu: { load: s.cpu.load, cores: [] },
      memory: { ...s.memory, swapUsed: 0, swapTotal: 0 },
      gpu: [],
      network: [],
      wifi: [],
      sessions,
      uptime: s.uptime
    }
  } catch (err) { return { error: String(err?.message || err) } }
}

async function listPorts() {
  try {
    let rows = []
    if (env.platform === 'win32') {
      const [net, tasks] = await Promise.all([
        run('netstat', ['-ano', '-p', 'TCP'], { timeoutMs: 10000 }),
        run('tasklist', ['/FO', 'CSV', '/NH'], { timeoutMs: 10000 }).catch(() => ({ stdout: '' }))
      ])
      rows = parseNetstat(net.stdout, tasks.stdout)
    } else {
      const ss = env.platform === 'linux' ? await run('ss', ['-ltnpH'], { timeoutMs: 10000 }).catch(() => null) : null
      if (ss?.code === 0) rows = parseSs(ss.stdout)
      else {
        const lsof = await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn'], { timeoutMs: 10000 })
        // lsof exits 1 when nothing is listening.
        if (lsof.code > 1) throw new Error(lsof.stderr.trim() || 'lsof failed')
        rows = parseLsof(lsof.stdout)
      }
    }
    return { ok: true, ports: uniquePorts(rows) }
  } catch (err) {
    const missing = /not found|No such file|cannot find/i.test(String(err?.message || err))
    return { ok: false, ports: [], error: missing ? 'Listing ports needs `ss` or `lsof`.' : String(err?.message || err) }
  }
}

async function killPid({ pid } = {}) {
  const n = Number(pid)
  if (!n || !Number.isInteger(n) || n <= 1) return fail('Invalid PID')
  if (n === env.pid) return fail('That process is Sush itself.')
  const r = env.platform === 'win32'
    ? await run('taskkill', ['/PID', String(n), '/F'], { timeoutMs: 10000 })
    : await run('kill', ['-TERM', String(n)], { timeoutMs: 10000 })
  return r.code === 0 ? ok() : fail(r.stderr.trim() || 'kill failed')
}

const containerId = id => id && /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(String(id))
const docker = (args, timeoutMs) => run('docker', args, { timeoutMs })

async function dockerPs() {
  try {
    const r = await docker(['ps', '--format', '{{json .}}'], 10000)
    if (r.code !== 0) return { ok: false, containers: [], error: r.stderr.trim() || 'docker ps failed' }
    const containers = r.stdout.trim().split('\n').filter(Boolean).map(line => {
      try { return JSON.parse(line) } catch { return null }
    }).filter(Boolean)
    return { ok: true, containers }
  } catch (err) { return { ok: false, containers: [], error: String(err?.message || err) } }
}

async function dockerStop({ id } = {}) {
  if (!containerId(id)) return fail('Invalid container ID')
  try {
    const r = await docker(['stop', String(id)], 30000)
    return r.code === 0 ? ok() : fail(r.stderr.trim() || 'docker stop failed')
  } catch (err) { return fail(err) }
}

async function dockerLogs({ id, tail = 100 } = {}) {
  if (!containerId(id)) return { ok: false, logs: '', error: 'Invalid container ID' }
  try {
    const n = String(Math.min(500, Math.max(1, Number(tail) || 100)))
    const r = await docker(['logs', '--tail', n, String(id)], 10000)
    const logs = (r.stdout + r.stderr).trim()
    return r.code === 0 ? { ok: true, logs } : { ok: false, logs, error: r.stderr.trim() || 'docker logs failed' }
  } catch (err) { return { ok: false, logs: '', error: String(err?.message || err) } }
}

async function openPath(target) {
  const path = String(target ?? '')
  if (!(await fs.exists(path))) return fail('Path does not exist')
  const [cmd, args] = env.platform === 'darwin' ? ['open', [path]]
    : env.platform === 'win32' ? ['explorer.exe', [path]]
      : ['xdg-open', [path]]
  try {
    const r = await run(cmd, args, { timeoutMs: 10000 })
    // explorer.exe exits 1 even when it opened the folder.
    return r.code === 0 || env.platform === 'win32' ? ok() : fail(r.stderr.trim() || `${cmd} failed`)
  } catch (err) { return fail(err) }
}

const windowControl = action => {
  if (action === 'minimize' || action === 'minimize-tray') return invoke('window.minimize')
  if (action === 'maximize') return invoke('window.state').then(s => invoke('window.maximize', !s.maximized))
  if (action === 'close') return invoke('window.close')
}

// The webview's own drop event carries files without paths (on Linux, an
// empty list). Kitsunebi's window:drop has the paths, so the webview's file
// drops are swallowed and replayed at the same point with File objects
// that pathForFile maps back to their paths.
const dropPaths = new WeakMap()
window.addEventListener('drop', e => {
  if (e.isTrusted && e.dataTransfer?.types?.includes('Files')) {
    e.preventDefault()
    e.stopPropagation()
  }
}, true)
on('window:drop', ({ paths = [], x, y } = {}) => {
  const target = document.elementFromPoint(x, y)
  if (!target || !paths.length) return
  const data = new DataTransfer()
  for (const path of paths) {
    const file = new File([], basename(path))
    dropPaths.set(file, path)
    data.items.add(file)
  }
  target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y, dataTransfer: data }))
})

const sush = {
  platform: env.platform,
  pathForFile: file => dropPaths.get(file) || '',
  // WebKitGTK's MediaRecorder needs GStreamer's fmp4 muxer, which most
  // distributions don't ship: dictation records WAV through Web Audio there.
  preferWavCapture: env.platform === 'linux',

  startPty: payload => {
    const blocked = needUser()
    return blocked ? Promise.reject(new Error(blocked.error)) : pty.startPty(payload)
  },
  ptyInput: ({ tabId, data } = {}) => pty.writePty(tabId, data),
  ptyResize: ({ tabId, cols, rows } = {}) => pty.resizePty(tabId, cols, rows),
  onPtyData: fn => pty.subscribe('data', fn),
  onPtyExit: fn => pty.subscribe('exit', fn),
  onPtyState: fn => pty.subscribe('state', fn),
  getScrollback: async ({ tabId, chars } = {}) => ({ tabId, text: pty.scrollback.tail(tabId, chars) ?? '' }),
  newTab: async ({ tabId, cwd } = {}) => {
    if (!users.getActiveUser()) return { ok: false, error: 'no-user' }
    const dir = cwd || env.home
    pty.contexts.set(tabId, { cwd: dir, aliases: {} })
    return { cwd: dir }
  },
  closeTab: async ({ tabId } = {}) => pty.closePty(tabId),

  copyText: async text => { await invoke('clipboard.writeText', { text: String(text ?? '') }); return true },
  readClipboard: () => invoke('clipboard.readText'),

  windowControl: async action => { await windowControl(action) },
  setOpacity: async () => {},
  setWindowMaterial: async () => ({ ok: false, error: NOT_YET }),
  setUiScale: factor => {
    const f = Number(factor)
    if (f >= 0.75 && f <= 1.5) document.documentElement.style.zoom = String(f)
  },
  appVersion: async () => env.version,
  homeDir: async () => env.home,

  usersList: async () => ({ users: users.listUsers(), active: users.getActiveUser(), lastUserId: users.getLastUserId() }),
  usersCreate: async ({ providerTicket, ...form } = {}) => {
    // Check the ticket first, so a dead one never leaves a half-linked user.
    const ticket = providerTicket ? oauth.peekTicket(providerTicket) : null
    if (providerTicket && !ticket) return fail('Sign-in expired, try again')
    const created = await users.createUser(form)
    if (!created.ok || !ticket) return created
    oauth.consumeTicket(providerTicket)
    const linked = await users.linkProvider({ id: created.user.id, provider: ticket.provider, profile: ticket.profile })
    if (!linked.ok) return { ok: true, user: created.user, warning: linked.error }
    const warning = ticket.provider === 'github' && ticket.token
      ? await oauth.persistGitHubLogin(created.user.id, ticket.token)
      : undefined
    return { ok: true, user: linked.user, warning }
  },
  usersUpdate: async (payload = {}) => {
    const active = users.getActiveUser()
    return active ? users.updateUser({ ...payload, id: active.id }) : fail('Sign in to an identity first.')
  },
  usersDelete: async (payload = {}) => {
    const active = users.getActiveUser()
    if (!active) return fail('Sign in to an identity first.')
    pty.closeAll()
    const deleted = await users.deleteUser({ ...payload, id: active.id })
    return deleted.ok ? { ...deleted, signedOut: true } : deleted
  },
  usersActivate: payload => users.activateUser(payload ?? {}),
  usersSignOut: async () => { pty.closeAll(); return users.signOut() },

  readFile: async ({ path } = {}) => {
    const target = guarded(path)
    if (!target.ok) return target
    try {
      const info = await fs.stat(target.path)
      if (info.isDir) return fail('Path is a directory')
      if (info.size > READ_FILE_MAX_BYTES) return fail(`File is too large to open here (limit 8 MB).`)
      return ok({ content: await invoke('fs.readText', { path: target.path }) })
    } catch (err) { return fail(err) }
  },
  writeFile: async ({ path, content } = {}) => {
    const target = guarded(path)
    if (!target.ok) return target
    if (sensitiveWritePath(target.path)) return fail('Sush does not write credential or shell startup files — edit them in a terminal.')
    try {
      if (await fs.isDir(target.path)) return fail('Path is a directory')
      await invoke('fs.writeText', { path: target.path, text: String(content ?? '') })
      return ok()
    } catch (err) { return fail(err) }
  },
  listDir: ({ path } = {}) => listDir(path),
  dirExists: async ({ path } = {}) => ({ path, exists: await fs.isDir(path) }),
  openExternal: async ({ url } = {}) => {
    const target = String(url ?? '')
    if (!/^https?:\/\//i.test(target)) return fail('Only http(s) URLs can be opened externally')
    try { await invoke('shell.open', target); return ok() } catch (err) { return fail(err) }
  },
  openPath: ({ path } = {}) => openPath(path),
  getNpmScripts: async ({ cwd } = {}) => {
    const pkg = await fs.readJson(join(cwd || env.home, 'package.json'))
    return pkg ? ok({ name: pkg.name, scripts: pkg.scripts || {} }) : { ok: false, scripts: {}, error: 'No package.json' }
  },

  snippetsList: async () => ok({ snippets: Object.entries(await loadSnippets()).map(([name, command]) => ({ name, command: String(command) })) }),
  snippetsSet: async ({ name, command } = {}) => {
    const key = String(name ?? '').trim().slice(0, 80)
    const cmd = String(command ?? '').trim().slice(0, 500)
    if (!key || !cmd) return fail('Name and command are required')
    const snips = await loadSnippets()
    snips[key] = cmd
    try { await fs.writeJson(snippetsPath(), snips); return ok() } catch (err) { return fail(err) }
  },
  snippetsDelete: async ({ name } = {}) => {
    const snips = await loadSnippets()
    if (!(String(name) in snips)) return ok()
    delete snips[String(name)]
    try { await fs.writeJson(snippetsPath(), snips); return ok() } catch (err) { return fail(err) }
  },
  sushrcRead: () => readSushrcRaw(),
  sushrcWrite: ({ content } = {}) => writeSushrcRaw(content),

  ttsConfigGet: () => voice.ttsConfigGet(),
  ttsConfigSet: payload => voice.ttsConfigSet(payload ?? {}),
  ttsSynthesize: payload => voice.ttsSynthesize(payload ?? {}),
  sttConfigGet: () => voice.sttConfigGet(),
  sttConfigSet: payload => voice.sttConfigSet(payload ?? {}),
  sttTranscribe: payload => voice.sttTranscribe(payload ?? {}),
  creditsGet: () => voice.creditsGet(),
  licenseGet: async () => license.licensePublic(),
  licenseRedeem: ({ code } = {}) => license.redeemCode(code),
  licenseClear: () => license.clearLicense(),
  memoryList,
  memoryRead,
  memoryWrite,
  tasksRead,
  tasksAdd: ({ cwd, task } = {}) => tasksChange(cwd, tasks => addToTasks(tasks, task)),
  tasksUpdate: ({ cwd, id, patch } = {}) => tasksChange(cwd, tasks => patchTasks(tasks, id, patch)),
  tasksDelete: ({ cwd, id } = {}) => tasksChange(cwd, tasks => removeFromTasks(tasks, id)),
  gitStatus: ({ cwd } = {}) => gitStatus(cwd),
  gitStage,
  gitUnstage,
  gitCommit,
  gitDiffStaged,
  gitDiffHead,
  gitDiffFile,
  gitWorktreeAdd,
  gitWorktreeRemove,
  getSystemStats: systemStats,
  getSystemStatsLite: systemStatsLite,
  getPorts: listPorts,
  killPid,
  dockerPs,
  dockerStop,
  dockerLogs,

  // Event streams the Kitsunebi build has no source for yet: subscribe, never fire.
  onClaudePanelEvent: () => () => {},
  onLicenseChanged: fn => license.onLicenseChanged(fn),
  onPowerChanged: () => () => {},
  onOauthEvent: fn => oauth.onOauthEvent(fn),
  oauthGitHubStart: payload => oauth.startGitHubFlow(payload ?? {}),
  oauthGitHubCancel: async () => oauth.cancelGitHubFlow(),
  oauthUnlink: async ({ userId, provider } = {}) => {
    const active = users.getActiveUser()
    if (!active) return fail('no-user')
    if (String(userId ?? '') !== active.id) return fail('You can only change the active identity.')
    const res = await users.unlinkProvider({ id: active.id, provider })
    if (res.ok && provider === 'github') await oauth.deleteToken(active.id, 'github')
    return res
  },
  githubStatus: () => oauth.githubStatus(),
  githubRepos: payload => github.listRepos(payload ?? {}),
  githubWork: () => github.getWork(),
  githubNotifications: payload => github.getNotifications(payload ?? {}),
  githubNotificationRead: ({ id } = {}) => github.markNotificationRead(id)
}

// Everything else the preload exposes answers { ok: false } until ported.
const PENDING = [
  'runSmartInput', 'seduciaCli', 'checkClis', 'providerCapabilities', 'threadRead',
  'accountsList', 'accountsAdd', 'accountsSwitch', 'accountsRemove', 'accountsRename', 'accountsSetPolicy',
  'accountsUsageRead', 'accountsPoolStats', 'financeSummary', 'financeSet',
  'claudePanelStart', 'claudePanelStop', 'claudeLimitsGet', 'claudeLimitsCheck', 'usageSnapshot',
  'batteryStatus', 'popoutThread',
  'mcpList', 'mcpAdd', 'mcpRemove', 'machineHealth', 'keepAwake', 'huntSearch',
  'getAllCommands',
  'geminiThread', 'geminiCompression', 'handoffPrepare',
  'bridgePublish', 'bridgeTerminal', 'recentWork', 'factoryReset',
  'oauthGoogleStart', 'oauthGoogleCancel',
  'connectStart', 'connectFinish', 'connectCancel', 'connectStatus', 'connectDisconnect', 'connectTest', 'oauthUnlink'
]
for (const name of PENDING) if (!(name in sush)) sush[name] = notYet

Object.defineProperty(window, 'sush', { value: Object.freeze(sush) })

// Show the window on React's first render instead of Kitsunebi's 1 s fallback.
const root = document.getElementById('root')
const shown = new MutationObserver(() => {
  if (!root.firstChild) return
  shown.disconnect()
  window.kitsunebi.ready()
})
shown.observe(root, { childList: true })
