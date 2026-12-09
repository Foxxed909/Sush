# Foxfire: a desktop runtime as capable as Electron, as light as Tauri

Working name. The goal is to run Sush (and later any web-UI desktop app) at
roughly a third of Electron's memory without losing what Sush uses Electron
for: PTYs, file and process access, native windows, tray, vibrancy, and an
in-app browser.

## Why Electron is heavy (measured on Sush, Dec 2026)

| | Empty Electron | Sush on Electron |
|---|---|---|
| Memory, 4 processes | ~390 MB | ~450 MB |
| Warm launch to first painted window | — | ~180–210 ms |
| Sush renderer to interactive sidebar | — | ~80–90 ms |

Sush adds only ~60 MB. The rest is a private copy of Chromium (browser, GPU,
network and renderer processes) plus Node in the main process. Speed is
already fine. **Memory and download size are the real targets.**

## Architecture

```
┌────────────────────────── Foxfire host (Rust) ──────────────────────────┐
│ tao: windows, menus, tray, traffic lights, vibrancy/Mica                 │
│ wry: system webview (WKWebView · WebView2 · WebKitGTK)                   │
│ core services in Rust: pty (portable-pty), fs, process, git, power,      │
│   notifications, clipboard, keychain, global shortcuts                   │
│ IPC broker: typed channels, sender checks, binary streams for PTY data   │
└──────────────┬───────────────────────────────────────────┬──────────────┘
               │ invoke / events (JSON + binary frames)    │ stdio (msgpack)
        ┌──────▼──────┐                             ┌──────▼──────────────┐
        │ Web UI      │                             │ JS "main" (optional)│
        │ any framework│                            │ Node/Bun sidecar for│
        │ foxfire.js   │                            │ app logic not yet   │
        └─────────────┘                             │ ported to Rust      │
                                                    └─────────────────────┘
```

Key decisions:

1. **System webview, not bundled Chromium.** This is where most of the memory
   saving comes from. Cost: three engines to test. WebView2 is Chromium;
   WKWebView and WebKitGTK are WebKit.
2. **Rust host for every native capability.** The hot paths (PTY output,
   file watching, git status) never cross into JavaScript in the host.
3. **Optional JS sidecar.** This is the "Electron power" escape hatch:
   existing Node main-process code (Sush's `ipc.js`, ~2,400 lines) runs
   unchanged at first, then moves to Rust module by module. An app that
   needs none of it ships with no Node at all.
4. **Electron-shaped API.** `app`, `BrowserWindow`, `ipcMain`/`ipcRenderer`,
   `contextBridge`, `shell`, `dialog`, `Tray`, `powerSaveBlocker` exist with
   the same names and semantics where it is feasible, so a port is mostly
   mechanical. Where they differ, the docs say so.
5. **Customization as a first-class layer.** Window chrome, materials,
   motion and density tokens, keybindings and plugins come from one
   declarative `foxfire.config.ts` and can be changed at runtime.

## Size and memory targets

| | Electron (Sush today) | Foxfire with Node sidecar | Foxfire, all Rust |
|---|---|---|---|
| Memory | ~450 MB | ~150–200 MB | ~90–130 MB |
| Installer | ~100 MB | ~45 MB | ~8–12 MB |

These are estimates from Tauri and wry apps of similar shape. M1 measures them
with the same harness as Sush (`tools/shot.mjs --perf` plus the Xvfb launch
probe).

## Milestones

| | Deliverable | Done when |
|---|---|---|
| M0 | Repo, CI on macOS/Windows/Linux, hello window, perf probe | Window opens on all three; memory and launch numbers are published |
| M1 | IPC broker, `invoke`/events, sender checks, `contextBridge` shim | Sush's preload surface (119 keys) is typed and callable |
| M2 | Rust PTY service with binary streaming into xterm.js | 4 agents streaming at once, no dropped bytes, under 1 ms per frame |
| M3 | Node sidecar runs Sush's `ipc.js` unchanged | Sush boots on Foxfire with every screen working (shot walk passes) |
| M4 | Native chrome: traffic lights, vibrancy/Mica, tray, menus, multiple windows | Pop-out windows, tray and macOS look are equal to Electron Sush |
| M5 | Port the hot paths to Rust: fs, git, health, power, accounts | Sidecar is idle on a typical session; memory target met |
| M6 | In-app browser without `<webview>`: a child webview per tab | The Browser panel works on all three engines |
| M7 | Plugins and `foxfire.config.ts`; packaging, signing, auto-update | Sush ships a Foxfire build alongside Electron |

## Risks

- **Engine differences.** WebKit lags Chromium on some APIs. xterm's WebGL
  renderer, `backdrop-filter`, `:has()` and `color-mix()` are all supported in
  current Safari and WebKitGTK. Linux WebKitGTK has the weakest GPU path, so a
  canvas fallback is needed.
- **`<webview>` has no equivalent.** M6 replaces it with native child webviews.
- **Linux dependencies.** WebKitGTK must be installed; packages declare it.
- **Two runtimes during migration.** The sidecar keeps the port incremental,
  but until M5 it costs ~40 MB.

## First step

M0 in a new repository `foxfire`: a cargo workspace (`foxfire-core`,
`foxfire-cli`), a `@foxfire/api` npm package, and a CI matrix.
