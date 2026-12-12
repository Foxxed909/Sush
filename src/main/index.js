import { app, BrowserWindow, shell, session, ipcMain } from 'electron'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { existsSync } from 'fs'
import { registerIpcHandlers, registerPopout, popoutWindow, isAppLocked } from './ipc'

// Set the Nightly profile before requesting the single-instance lock or
// opening any stores. Stable keeps its existing userData path unchanged.
if (__SUSH_NIGHTLY__) {
  app.setName('Sush Nightly')
  app.setPath('userData', join(app.getPath('appData'), 'Sush Nightly'))
}

const trustedRendererContents = new Set()
// The in-app Browser's cookies, storage and cache live in their own session,
// separate from Sush's renderer (and its microphone grant).
const BROWSER_PARTITION = 'persist:sush-browser'

function isTrustedRendererUrl(raw) {
  try {
    const url = new URL(String(raw || ''))
    if (process.env.NODE_ENV === 'development' && process.env.ELECTRON_RENDERER_URL) {
      return url.origin === new URL(process.env.ELECTRON_RENDERER_URL).origin
    }
    // Compare the document itself; a #fragment must not make IPC refuse.
    const page = pathToFileURL(join(__dirname, '../renderer/index.html'))
    return url.protocol === 'file:' && url.pathname === page.pathname
  } catch {
    return false
  }
}

function trustedPermissionSource(contents, sourceUrl) {
  const source = String(sourceUrl || '')
  return !!contents &&
    trustedRendererContents.has(contents.id) &&
    isTrustedRendererUrl(contents.getURL()) &&
    (!source || source === 'file://' || isTrustedRendererUrl(source))
}

// Every privileged channel is registered in ipc.js. Only Sush's own top-level
// renderer may call them: a <webview> guest has no preload today, but this
// keeps a future renderer/preload regression from handing the file, PTY and
// shell bridges to a remote page.
function trustedIpcEvent(event) {
  const contents = event?.sender
  const frame = event?.senderFrame
  if (!contents || !trustedRendererContents.has(contents.id)) return false
  if (frame && frame.parent) return false
  return isTrustedRendererUrl(frame?.url || contents.getURL())
}

function installIpcSenderGuard() {
  const handle = ipcMain.handle.bind(ipcMain)
  const on = ipcMain.on.bind(ipcMain)
  ipcMain.handle = (channel, listener) => handle(channel, (event, ...args) => {
    if (!trustedIpcEvent(event)) throw new Error(`Refused IPC ${channel} from an untrusted sender`)
    return listener(event, ...args)
  })
  ipcMain.on = (channel, listener) => on(channel, (event, ...args) => {
    if (!trustedIpcEvent(event)) return
    listener(event, ...args)
  })
}

function installPermissionPolicy() {
  const ses = session.defaultSession
  // Electron approves permission requests by default. The right-panel webview
  // intentionally loads arbitrary sites, so deny its camera/mic/location/etc.
  // The local Sush renderer remains trusted (it needs microphone access for Hush).
  ses.setPermissionCheckHandler((contents, _permission, requestingOrigin, details) => {
    const source = details?.requestingUrl || details?.securityOrigin || requestingOrigin
    return trustedPermissionSource(contents, source)
  })
  ses.setPermissionRequestHandler((contents, _permission, callback, details) => {
    const source = details?.requestingUrl || details?.securityOrigin
    callback(trustedPermissionSource(contents, source))
  })
  const browser = session.fromPartition(BROWSER_PARTITION)
  browser.setPermissionCheckHandler(() => false)
  browser.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
}

// Window/taskbar icon. Dev runs from out/main (resources/ at project root);
// packaged builds carry it in process.resourcesPath via extraResources.
function appIcon() {
  for (const p of [
    join(__dirname, '../../resources/icon.ico'),
    join(process.resourcesPath || '', 'icon.ico')
  ]) {
    if (p && existsSync(p)) return p
  }
  return undefined
}

// The main window is the first one that is not a pop-out.
let mainWin = null
function mainWindow() {
  return mainWin && !mainWin.isDestroyed() ? mainWin : null
}

function createWindow(popout = null) {
  // macOS gets the native window: real traffic lights inset into the
  // sidebar header, and vibrancy when the user turns it on. Other platforms
  // draw their own frame.
  const mac = process.platform === 'darwin'
  const win = new BrowserWindow({
    width: popout ? 820 : 1200,
    height: popout ? 560 : 800,
    minWidth: popout ? 420 : 600,
    minHeight: popout ? 280 : 400,
    show: false,
    ...(popout ? { title: popout.title } : {}),
    icon: appIcon(),
    backgroundColor: '#0d0d0d',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webviewTag: true // powers the in-app Browser panel
    },
    ...(mac
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: popout ? { x: 16, y: 13 } : { x: 20, y: 19 }, visualEffectState: 'followWindow' }
      : { frame: false, titleBarStyle: 'hidden' })
  })
  // Show on the first painted frame, so the window never flashes empty.
  win.once('ready-to-show', () => win.show())
  // A renderer that never paints must not leave an invisible window behind.
  setTimeout(() => { if (!win.isDestroyed() && !win.isVisible()) win.show() }, 5000)
  const contentsId = win.webContents.id
  trustedRendererContents.add(contentsId)
  win.webContents.once('destroyed', () => trustedRendererContents.delete(contentsId))

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    // A renderer regression must not be able to smuggle a preload or Node
    // integration into the remote browser guest.
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    webPreferences.partition = BROWSER_PARTITION
    if (!/^https?:\/\//i.test(String(params?.src || ''))) event.preventDefault()
  })

  // The privileged preload belongs only to Sush's own renderer. Prevent the
  // main webContents from navigating to a remote or arbitrary local document
  // that would otherwise inherit that bridge.
  const keepMainRenderer = (event, url) => {
    if (!isTrustedRendererUrl(url)) event.preventDefault()
  }
  win.webContents.on('will-navigate', keepMainRenderer)
  win.webContents.on('will-redirect', keepMainRenderer)

  // Frameless windows have no menu, so wire DevTools to F12 / Ctrl+Shift+I
  // ourselves (it's no longer auto-opened — see below). Dev builds only, or
  // SUSH_DEVTOOLS=1: in a packaged build DevTools hands anyone the full
  // privileged bridge (file writes, settings, account tokens) from a console.
  const devToolsAllowed = !app.isPackaged || process.env.SUSH_DEVTOOLS === '1'
  win.webContents.on('before-input-event', (_e, input) => {
    if (!devToolsAllowed || input.type !== 'keyDown') return
    const toggle = input.key === 'F12' ||
      ((input.control || input.meta) && input.shift && input.key.toLowerCase() === 'i')
    if (toggle) win.webContents.toggleDevTools()
  })

  if (process.env.NODE_ENV === 'development') {
    win.loadURL(popout ? `${process.env.ELECTRON_RENDERER_URL}#${popoutHash(popout)}` : process.env.ELECTRON_RENDERER_URL)
    // DevTools is a full second renderer — heavy in dev. Don't auto-open it;
    // set SUSH_DEVTOOLS=1 (or just press F12 / Ctrl+Shift+I) when you need it.
    if (process.env.SUSH_DEVTOOLS === '1') win.webContents.openDevTools({ mode: 'detach' })
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'), popout ? { hash: popoutHash(popout) } : undefined)
  }

  if (popout) registerPopout(popout.tabId, win)
  else {
    mainWin = win
    // Pop-outs belong to the main window: they close with it.
    win.on('closed', () => { for (const w of BrowserWindow.getAllWindows()) if (w !== win && !w.isDestroyed()) w.close() })
    registerIpcHandlers(win)
  }
  return win
}

function popoutHash({ tabId, title }) {
  return `popout=${encodeURIComponent(tabId)}&title=${encodeURIComponent(title || '')}`
}

// Pop a thread out into its own window, or bring its window forward.
function openPopout(_event, { tabId, title } = {}) {
  if (!tabId || typeof tabId !== 'string') return { ok: false }
  if (isAppLocked()) return { ok: false, error: 'Unlock Sush first.' }
  const existing = popoutWindow(tabId)
  if (existing) { existing.focus(); return { ok: true } }
  createWindow({ tabId, title: String(title || 'Sush').slice(0, 120) })
  return { ok: true }
}

// One Sush at a time. Two instances shared accounts, scrollback and
// settings files with no coordination and could corrupt them; a second launch
// now just brings the existing window forward.
const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const win = mainWindow()
    if (!win) return
    if (!win.isVisible()) win.show()
    if (win.isMinimized()) win.restore()
    win.focus()
  })
}

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return
  installPermissionPolicy()
  installIpcSenderGuard()
  ipcMain.handle('sush:popout-thread', openPopout)
  createWindow()
  app.on('activate', () => {
    if (!mainWindow()) createWindow()
  })
})

// The in-app Browser uses <webview>, whose guest pages get their own
// webContents. Keep target=_blank / window.open links from spawning bare
// Electron windows: open external http(s) links in the system browser instead.
app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() !== 'webview') return
  const keepWebGuestRemote = (event, url) => {
    if (!/^https?:\/\//i.test(String(url || ''))) event.preventDefault()
  }
  contents.on('will-navigate', keepWebGuestRemote)
  contents.on('will-redirect', keepWebGuestRemote)
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
