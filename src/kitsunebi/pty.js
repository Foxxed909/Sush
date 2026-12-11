// Terminal sessions on Kitsunebi's pty: the tab model of src/main/ipc.js
// (banner, .sushrc env and startup commands, OSC 7 cwd tracking, scrollback)
// without node-pty. The agent Thread bridge is not ported yet.
import { invoke, on, env, fs, join, basename } from './kb'
import { ScrollbackCore } from '../main/shell/scrollback-core'
import { activeUserEnv } from './users'
import { loadSushrc } from './sushrc'

const listeners = { data: new Set(), exit: new Set(), state: new Set() }
const emit = (kind, payload) => {
  for (const fn of listeners[kind]) {
    try { fn(payload) } catch (err) { console.error(err) }
  }
}
export const subscribe = (kind, fn) => {
  listeners[kind].add(fn)
  return () => listeners[kind].delete(fn)
}

const sessions = new Map()
export const contexts = new Map()
export let scrollback = new ScrollbackCore()

export async function initPty() {
  const file = join(env.userData, 'sush-scrollback.json')
  scrollback = new ScrollbackCore(json => { fs.writeText(file, json).catch(() => {}) })
  scrollback.load(await fs.readJson(file, {}))
  addEventListener('pagehide', () => scrollback.flush())
}

const WELCOME_ART = [
  '\x1b[38;2;255;107;157m\x1b[1m',
  '   _____ _    _  _____ _    _',
  '  / ____| |  | |/ ____| |  | |',
  ' | (___ | |  | | (___ | |__| |',
  '  \\___ \\| |  | |\\___ \\|  __  |',
  '  ____) | |__| |____) | |  | |',
  ' |_____/ \\____/|_____/|_|  |_|',
  '\x1b[0m'
].join('\r\n')

function banner(shellLabel, cwd) {
  const folder = basename(cwd) || cwd
  const dim = '\x1b[2m', reset = '\x1b[0m', pink = '\x1b[38;2;255;107;157m', cyan = '\x1b[36m', green = '\x1b[32m'
  return WELCOME_ART + '\r\n' + [
    `${dim}  ╭──────────────────────────────────────╮${reset}`,
    `${dim}  │${reset}  ${pink}v${env.version}${reset}  ${dim}·${reset}  ${cyan}Sush    ${reset}  ${dim}│${reset}`,
    `${dim}  │${reset}  ${green}✓${reset} ${shellLabel}  ${dim}·${reset}  ${pink}${folder}${reset}  ${dim}│${reset}`,
    `${dim}  ╰──────────────────────────────────────╯${reset}`,
    ''
  ].join('\r\n') + '\r\n'
}

function restoreBanner(text) {
  const bar = '\x1b[38;2;120;130;140m' + '─'.repeat(20) + ' restored history ' + '─'.repeat(20) + '\x1b[0m'
  const body = String(text).replace(/\n/g, '\r\n')
  return `\r\n${bar}\r\n\x1b[2m${body}\x1b[0m\r\n${bar.replace('restored history', '─────────────────')}\r\n\r\n`
}

export function defaultShell(shellId) {
  if (env.platform === 'win32') {
    if (shellId === 'cmd') return { id: 'cmd', label: 'Command Prompt', file: 'cmd.exe', args: ['/K', 'prompt @ $P $G '] }
    const pwsh = shellId === 'pwsh'
    return {
      id: pwsh ? 'pwsh' : 'powershell',
      label: pwsh ? 'PowerShell 7' : 'Windows PowerShell',
      file: pwsh ? 'pwsh.exe' : 'powershell.exe',
      args: ['-NoLogo']
    }
  }
  const file = ['bash', 'zsh', 'sh'].includes(shellId)
    ? shellId
    : env.shell || (env.platform === 'darwin' ? '/bin/zsh' : '/bin/bash')
  const name = basename(file)
  return { id: name, label: name, file, args: ['-l'] }
}

// OSC 7 (ESC ] 7 ; file://host/path BEL|ST) reports the shell's cwd. Parsed
// across chunks, as in src/main/osc7.js.
function decodeCwd(value) {
  try {
    const url = new URL(value)
    const path = decodeURIComponent(url.pathname)
    return env.platform === 'win32' ? path.replace(/^\/([A-Za-z]:)/, '$1').replace(/\//g, '\\') : path
  } catch {
    try { return decodeURIComponent(value.replace(/^file:\/+/, '/')) } catch { return null }
  }
}

function osc7Parser(maxChars = 16_384) {
  let mode = 'text'
  let value = ''
  const boundary = /[\x07\x1b]/g
  return data => {
    const text = String(data ?? '')
    let cwd = null
    const finish = () => {
      if (value !== null) {
        const decoded = decodeCwd(value)
        if (decoded !== null) cwd = decoded
      }
      value = ''
      mode = 'text'
    }
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (mode === 'text') {
        const next = text.indexOf('\x1b', i)
        if (next < 0) break
        i = next
        mode = 'escape'
        continue
      }
      if (mode === 'payload') {
        boundary.lastIndex = i
        const match = boundary.exec(text)
        const end = match ? match.index : text.length
        if (value !== null) value = end - i > maxChars - value.length ? null : value + text.slice(i, end)
        if (!match) break
        i = end
        if (match[0] === '\x07') finish()
        else mode = 'end'
        continue
      }
      if (mode === 'end') {
        if (ch === '\\') { finish(); continue }
        value = ''
        mode = 'escape'
      }
      if (ch === '\x1b') mode = 'escape'
      else if (mode === 'escape' && ch === ']') mode = 'osc'
      else if (mode === 'osc' && ch === '7') mode = 'seven'
      else if (mode === 'seven' && ch === ';') { value = ''; mode = 'payload' }
      else mode = 'text'
    }
    return cwd
  }
}

const publicState = s => ({
  tabId: s.tabId,
  label: s.label,
  pid: s.pid,
  shell: s.shell,
  shellId: s.shellId,
  shellLabel: s.shellLabel,
  cwd: s.cwd,
  profileId: s.profileId,
  status: s.status,
  lastActiveAt: s.lastActiveAt,
  threadBridge: false
})

async function startCwd(cwd, fallback) {
  for (const candidate of [cwd, fallback]) {
    const dir = candidate && String(candidate).trim()
    if (dir && (await fs.isDir(dir))) return dir
  }
  return env.home
}

const cleanBudget = v => {
  const n = Math.round(Number(v))
  return Number.isFinite(n) && n > 0 && n <= 10_000_000 ? n : null
}

export async function startPty({ tabId, cols, rows, cwd, shellId, profileId, restoreKey, persistScrollback = true, bootCommand, agentId, contextBudget, attachOnly = false } = {}) {
  if (!tabId) throw new Error('Missing terminal tab id')
  const existing = sessions.get(tabId)
  if (!existing && attachOnly) return { status: 'exited' }
  if (existing) {
    // A remounted xterm (after unlock) gets the live tail back.
    const tail = scrollback.tail(tabId, 6000)
    if (tail) emit('data', { tabId, data: restoreBanner(tail) })
    emit('state', publicState(existing))
    const { tabId: _, label, pid, ...rest } = publicState(existing)
    return { pid, ...rest }
  }

  const home = await loadSushrc()
  const shell = defaultShell(shellId)
  const dir = await startCwd(cwd, home.settings.cwd)
  emit('data', { tabId, data: banner(shell.label, dir) })
  if (persistScrollback) {
    const restored = scrollback.restoreFor(restoreKey)
    if (restored) emit('data', { tabId, data: restoreBanner(restored) })
  }

  const budget = cleanBudget(contextBudget)
  const ptyEnv = {
    ...Object.fromEntries(Object.entries(home.env || {}).map(([k, v]) => [k, String(v)])),
    ...(await activeUserEnv()),
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    SUSH: '1',
    SUSH_PROFILE_ID: profileId ?? '',
    SUSH_SHELL_ID: shell.id,
    SUSH_TAB_ID: tabId,
    ...(agentId === 'claude' && budget ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(Math.max(100_000, budget)) } : {})
  }
  const { id, pid } = await invoke('pty.spawn', {
    cmd: shell.file,
    args: shell.args,
    cwd: dir,
    env: ptyEnv,
    cols: Number(cols) || 80,
    rows: Number(rows) || 24
  })

  const session = {
    tabId,
    id,
    pid,
    label: basename(dir) || shell.label,
    shell: [shell.file, ...shell.args].join(' '),
    shellId: shell.id,
    shellLabel: shell.label,
    cwd: dir,
    profileId,
    status: 'running',
    lastActiveAt: Date.now(),
    off: []
  }
  sessions.set(tabId, session)
  contexts.set(tabId, { cwd: dir, aliases: { ...home.alias } })
  scrollback.attach(tabId, restoreKey, { persist: !!persistScrollback })
  emit('state', publicState(session))

  // .sushrc [startup] lines, then the tab's boot command, at the first prompt.
  const queued = [...(home.startup || []), bootCommand]
    .map(c => String(c ?? '').replace(/[\r\n]+/g, ' ').trim())
    .filter(Boolean)
  let flushed = !queued.length
  const flush = () => {
    if (flushed) return
    flushed = true
    clearTimeout(session.bootTimer)
    if (sessions.get(tabId) !== session) return
    for (const command of queued) invoke('pty.write', { id, data: `${command}\r` }).catch(() => {})
  }
  if (!flushed) session.bootTimer = setTimeout(flush, 900)

  const parse = osc7Parser()
  session.off.push(on(`pty:${id}`, data => {
    if (sessions.get(tabId) !== session) return
    session.lastActiveAt = Date.now()
    scrollback.append(tabId, data)
    const next = parse(data)
    if (next && next !== session.cwd) {
      session.cwd = next
      session.label = basename(next) || session.label
      const ctx = contexts.get(tabId)
      if (ctx) ctx.cwd = next
      emit('state', publicState(session))
    }
    emit('data', { tabId, data })
  }))
  session.off.push(on(`pty:${id}:exit`, ({ code } = {}) => {
    if (sessions.get(tabId) !== session) return
    clearTimeout(session.bootTimer)
    session.status = 'exited'
    session.lastActiveAt = Date.now()
    scrollback.persist(tabId)
    emit('state', publicState(session))
    sessions.delete(tabId)
    session.off.forEach(off => off())
    emit('exit', { tabId, exitCode: code ?? null, signal: null })
  }))

  const { tabId: _, label, ...rest } = publicState(session)
  return rest
}

export function writePty(tabId, data) {
  const s = sessions.get(tabId)
  if (s) invoke('pty.write', { id: s.id, data: String(data ?? '') }).catch(() => {})
}

export function resizePty(tabId, cols, rows) {
  const s = sessions.get(tabId)
  if (s) invoke('pty.resize', { id: s.id, cols: Math.max(2, Number(cols) || 80), rows: Math.max(2, Number(rows) || 24) }).catch(() => {})
}

export function closePty(tabId) {
  const s = sessions.get(tabId)
  contexts.delete(tabId)
  if (!s) return
  clearTimeout(s.bootTimer)
  scrollback.persist(tabId)
  sessions.delete(tabId)
  s.off.forEach(off => off())
  invoke('pty.kill', { id: s.id }).catch(() => {})
}

export function closeAll() {
  for (const tabId of [...sessions.keys()]) closePty(tabId)
}

export const listSessions = () => [...sessions.values()].map(publicState)
