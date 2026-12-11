// window.sush for the Kitsunebi build: the same API the Electron preload
// exposes (src/preload/index.js), implemented over window.kitsunebi. Imported
// ahead of the renderer, so it is in place before React mounts.
import { basename, boot, env, fs, invoke, join, on, run } from './kb'
import { parseGitPorcelainZ } from '../main/git-porcelain'
import * as users from './users'
import * as pty from './pty'
import { readSushrcRaw, writeSushrcRaw } from './sushrc'
import * as oauth from './oauth'

await boot()
await Promise.all([users.initUsers(), pty.initPty()])
users.setIdentityTransitionHandler(() => pty.closeAll())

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

  gitStatus: ({ cwd } = {}) => gitStatus(cwd),

  // Event streams the Kitsunebi build has no source for yet: subscribe, never fire.
  onClaudePanelEvent: () => () => {},
  onLicenseChanged: () => () => {},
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
  githubStatus: () => oauth.githubStatus()
}

// Everything else the preload exposes answers { ok: false } until ported.
const PENDING = [
  'runSmartInput', 'seduciaCli', 'checkClis', 'providerCapabilities', 'threadRead',
  'accountsList', 'accountsAdd', 'accountsSwitch', 'accountsRemove', 'accountsRename', 'accountsSetPolicy',
  'accountsUsageRead', 'accountsPoolStats', 'financeSummary', 'financeSet',
  'claudePanelStart', 'claudePanelStop', 'claudeLimitsGet', 'claudeLimitsCheck', 'usageSnapshot',
  'ttsConfigGet', 'ttsConfigSet', 'ttsSynthesize', 'sttConfigGet', 'sttConfigSet', 'sttTranscribe', 'creditsGet',
  'licenseGet', 'licenseRedeem', 'licenseClear', 'batteryStatus', 'popoutThread',
  'mcpList', 'mcpAdd', 'mcpRemove', 'machineHealth', 'keepAwake', 'huntSearch',
  'memoryList', 'memoryRead', 'memoryWrite', 'tasksRead', 'tasksAdd', 'tasksUpdate', 'tasksDelete',
  'getAllCommands', 'getSystemStats', 'getSystemStatsLite', 'getPorts', 'killPid',
  'gitStage', 'gitUnstage', 'gitCommit', 'gitDiffStaged', 'gitDiffFile', 'gitDiffHead',
  'geminiThread', 'geminiCompression', 'gitWorktreeAdd', 'handoffPrepare', 'gitWorktreeRemove',
  'dockerPs', 'dockerStop', 'dockerLogs', 'bridgePublish', 'bridgeTerminal', 'recentWork', 'factoryReset',
  'oauthGitHubStart', 'oauthGitHubCancel', 'oauthGoogleStart', 'oauthGoogleCancel',
  'connectStart', 'connectFinish', 'connectCancel', 'connectStatus', 'connectDisconnect', 'connectTest', 'oauthUnlink',
  'githubStatus', 'githubRepos', 'githubWork', 'githubNotifications', 'githubNotificationRead'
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
