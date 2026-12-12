import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { isAppLocked, registerIpcHandlers, registerPopout, popoutWindow } from '../src/main/ipc.js'

// Lock Sush is drawn only in the main window. A pop-out window must not keep
// showing a thread or typing into it while the main window shows the PIN.

const { write } = vi.hoisted(() => ({ write: vi.fn() }))
vi.mock('systeminformation', () => ({ default: {} }))
const handlers = new Map()
const listeners = new Map()
const dir = mkdtempSync(join(tmpdir(), 'sush-popout-lock-'))
vi.mock('electron', () => ({
  safeStorage: {},
  app: { getAppPath: () => process.cwd(), getPath: () => dir, once() {} },
  ipcMain: {
    handle: (name, handler) => handlers.set(name, handler),
    on: (name, listener) => listeners.set(name, listener)
  },
  Notification: class { static isSupported() { return false } }
}))
vi.mock('../src/main/shell/spawn.js', () => ({
  spawnPty: shell => ({ shell, proc: { pid: undefined, write, onData() {}, onExit() {} } })
}))
vi.mock('../src/main/shell/sushrc.js', () => ({ loadSushrc: () => ({ settings: {} }) }))
vi.mock('../src/main/users.js', () => ({
  initUsers() {}, setIdentityTransitionHandler() {}, signOut() {},
  activeUserEnv: () => ({}), getActiveUser: () => ({ id: 'alice' })
}))

const mainContents = { id: 1, send() {} }
const popoutContents = { id: 2, send() {} }
function fakeWindow(webContents) {
  const closed = []
  const win = {
    webContents,
    destroyed: false,
    isDestroyed: () => win.destroyed,
    on: (name, fn) => { if (name === 'closed') closed.push(fn) },
    close: () => { win.destroyed = true; closed.forEach(fn => fn()) }
  }
  return win
}

const fromMain = { sender: mainContents }
const fromPopout = { sender: popoutContents }
const input = (event, data) => listeners.get('sush:pty-input')(event, { tabId: 'thread', data })

beforeAll(async () => {
  registerIpcHandlers({ isDestroyed: () => false, webContents: mainContents })
  await handlers.get('sush:pty-start')({ sender: mainContents }, { tabId: 'thread', cwd: dir })
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

it('ignores a lock change from any window but the main one', async () => {
  expect(await handlers.get('sush:set-locked')(fromPopout, true)).toBe(false)
  expect(isAppLocked()).toBe(false)
})

it('closes pop-outs and drops their input while locked, then accepts it again', async () => {
  const popout = fakeWindow(popoutContents)
  registerPopout('thread', popout)
  input(fromPopout, 'a')
  expect(write).toHaveBeenLastCalledWith('a')

  expect(await handlers.get('sush:set-locked')(fromMain, true)).toBe(true)
  expect(popout.destroyed).toBe(true)
  expect(popoutWindow('thread')).toBeNull()

  write.mockClear()
  input(fromPopout, 'typed while locked')
  expect(write).not.toHaveBeenCalled()
  // The lock screen itself lives in the main window.
  input(fromMain, '\x03')
  expect(write).toHaveBeenCalledWith('\x03')

  expect(await handlers.get('sush:set-locked')(fromMain, false)).toBe(false)
  write.mockClear()
  input(fromPopout, 'b')
  expect(write).toHaveBeenCalledWith('b')
})
