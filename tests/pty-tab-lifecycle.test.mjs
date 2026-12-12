import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { registerIpcHandlers } from '../src/main/ipc.js'
import { runtime } from '../src/main/shell/runtime.js'

const { processes, write } = vi.hoisted(() => ({ processes: vi.fn(), write: vi.fn() }))
vi.mock('systeminformation', () => ({ default: { processes } }))
const handlers = new Map()
const dir = mkdtempSync(join(tmpdir(), 'sush-exited-'))
const notify = vi.fn()
const proc = {}
vi.mock('electron', () => ({
  safeStorage: {},
  app: { getAppPath: () => process.cwd(), getPath: () => dir, once() {} },
  ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} },
  Notification: class {
    static isSupported() { return true }
    show() { notify() }
  }
}))
vi.mock('../src/main/shell/spawn.js', () => ({
  spawnPty: (shell, opts) => ({
    shell,
    proc: {
      pid: opts.env.SUSH_TAB_ID === 'agent-boot' ? 123 : undefined,
      write,
      onData(fn) { proc.write = fn },
      onExit(fn) { proc.exit = () => fn({ exitCode: 0 }) }
    }
  })
}))
vi.mock('../src/main/shell/sushrc.js', () => ({ loadSushrc: () => ({ settings: {} }) }))
vi.mock('../src/main/users.js', () => ({
  initUsers() {}, setIdentityTransitionHandler() {}, signOut() {},
  activeUserEnv: () => ({}), getActiveUser: () => ({ id: 'alice' })
}))

const call = (name, payload) => handlers.get('sush:' + name)({}, payload)
const start = (tabId, persistScrollback = false) => call('pty-start', {
  tabId, cwd: dir, restoreKey: 'u:alice:project', persistScrollback
})
const tail = tabId => call('get-scrollback', { tabId }).text

beforeAll(() => {
  vi.useFakeTimers()
  registerIpcHandlers({ isDestroyed: () => false, webContents: { send() {} } })
})
afterAll(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

it('keeps a volatile tail readable until tab close without saving it', async () => {
  const tabId = 'volatile'
  await start(tabId)
  proc.write('private output')
  proc.exit()
  expect(tail(tabId)).toBe('private output')
  call('close-tab', { tabId })
  expect(tail(tabId)).toBe('')
  runtime.scrollback.flush()
  expect(readFileSync(runtime.scrollback.file, 'utf8')).not.toContain('private output')
})

it('saves on exit but closing an older tab cannot overwrite a more recent snapshot', async () => {
  for (const tabId of ['older', 'newer']) {
    await start(tabId, true)
    proc.write(tabId)
    proc.exit()
    expect(tail(tabId)).toBe(tabId)
    expect(runtime.scrollback.restoreFor('u:alice:project')).toBe(tabId)
  }
  call('close-tab', { tabId: 'older' })
  expect(runtime.scrollback.restoreFor('u:alice:project')).toBe('newer')
  call('close-tab', { tabId: 'newer' })
})

it.each(['close-tab', 'users-signout'])('cleans up timers and exited tails on %s', async action => {
  const tabId = action
  await start(tabId)
  proc.write('do not retain')
  notify.mockClear()
  const result = await call('run-smart-input', { tabId, input: 'timer 10' })
  expect(result.output).toContain('Timer started')
  proc.exit()
  call(action, { tabId })
  expect(tail(tabId)).toBe('')
  vi.advanceTimersByTime(10000)
  expect(notify).not.toHaveBeenCalled()
})

it('probes only after boot dispatch, shares concurrent snapshots and rejects a stale result', async () => {
  const tabId = 'agent-boot'
  const ready = () => call('agent-running', { tabId })
  await call('pty-start', { tabId, cwd: dir, agentId: 'opencode', bootCommand: 'opencode' })
  expect(await ready()).toBe(false)
  expect(processes).not.toHaveBeenCalled()
  vi.advanceTimersByTime(8000)
  expect(write).toHaveBeenCalledWith('opencode\r')
  vi.advanceTimersByTime(1500)
  // An exited child's PID, so the alive check falls through to a fresh probe.
  const exitedPid = spawnSync(process.execPath, ['-e', '']).pid
  const snapshot = { list: [{ pid: exitedPid, parentPid: 123, name: 'opencode' }] }
  processes.mockResolvedValue(snapshot)
  expect(await Promise.all([ready(), ready()])).toEqual([true, true])
  expect(processes).toHaveBeenCalledTimes(1)
  const pending = ready()
  proc.exit()
  expect(await pending).toBe(false)
  call('close-tab', { tabId })
})

it('reuses a confirmed agent while its process lives and probes again once it exits', async () => {
  const tabId = 'agent-boot'
  const ready = () => call('agent-running', { tabId })
  processes.mockReset()
  await call('pty-start', { tabId, cwd: dir, agentId: 'opencode', bootCommand: 'opencode' })
  vi.advanceTimersByTime(9500)
  // This test process stands in for a live agent.
  processes.mockResolvedValue({ list: [{ pid: process.pid, parentPid: 123, name: 'opencode' }] })
  expect(await ready()).toBe(true)
  expect(await ready()).toBe(true)
  expect(await ready()).toBe(true)
  expect(processes).toHaveBeenCalledTimes(1)
  // The agent quit back to the shell: a later CLI must be found again.
  processes.mockResolvedValue({ list: [] })
  const { processAlive } = await import('../src/main/agent-process.js')
  expect(processAlive(spawnSync(process.execPath, ['-e', '']).pid)).toBe(false)
  proc.exit()
  call('close-tab', { tabId })
})

it('refuses to remove a clean checkout while another terminal is inside it', async () => {
  const root = mkdtempSync(join(dir, 'root-'))
  const path = join(root, '.sush-worktrees', 'test')
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '-q')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '--allow-empty', '-qm', 'base')
  git('worktree', 'add', '--detach', '-q', path)
  const cwd = join(path, 'sub')
  mkdirSync(cwd)
  const tabId = 'live-checkout'
  await call('pty-start', { tabId, cwd })
  const remove = () => call('git-worktree-remove', { path })
  expect(await remove()).toMatchObject({ ok: false, error: 'A terminal is using this worktree' })
  expect(existsSync(cwd)).toBe(true)
  proc.exit()
  call('close-tab', { tabId })
  expect(await remove()).toEqual({ ok: true })
  expect(existsSync(path)).toBe(false)
})
