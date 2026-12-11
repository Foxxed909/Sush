# Sush on Kitsunebi

This branch builds the same React UI as a [Kitsunebi](https://github.com/Foxxed909/Kitsunebi)
app instead of an Electron one. The Electron build is untouched: `npm run dev`,
`npm run build` and `npm run package` work as before.

```sh
npm run kb:build                                  # out/kitsunebi: the app folder
kitsunebi run out/kitsunebi                       # run it
kitsunebi pack out/kitsunebi -o sush              # one executable
```

It needs a Kitsunebi runtime with `os.info().shell` and the `version` manifest
field (Kitsunebi `main` from 2026-12-11 on).

## How it works

- `src/kitsunebi/` stands in for the Electron main process and preload. It
  builds `window.sush`, the same API `src/preload/index.js` exposes, on
  `window.kitsunebi` (files, processes, terminals, clipboard, window).
- `vite.kitsunebi.config.mjs` builds `src/renderer` with that shim imported
  ahead of `main.jsx`, and writes `kitsunebi.json` stamped with the
  `package.json` version.
- Main-process code is ported to async JS module by module, because
  Kitsunebi's bridge has no synchronous calls. Pure modules are shared
  directly (`git-porcelain.js`, `shell/scrollback-core.js`).
- It reads and writes the same files as the Electron build (`sush-users.json`
  and the identity trees in Electron's userData folder, `~/.sush/snippets.json`,
  `~/.sushrc`, `sush-scrollback.json`). PIN hashes use the same scrypt
  parameters, so existing identities unlock in either build.

## Status

| Area | State |
|---|---|
| Identities: create, edit, delete, PIN lock, sign out, per-identity CLI env | Ported |
| Terminals: tabs, banner, `.sushrc` env/startup, OSC 7 cwd, scrollback restore | Ported |
| Files: read/write (same guards), list, exists, open path, npm scripts | Ported |
| Clipboard, window controls, UI scale, open URL, snippets, `.sushrc` editor, git status | Ported |
| Smart input and the command registry | Not yet |
| Account slots, finance, usage, limits | Not yet |
| Claude panel, Seducia, Thread bridge, provider capabilities | Not yet |
| OAuth (GitHub, Google), provider connect, GitHub data | Not yet: needs a loopback listener in Kitsunebi |
| Secrets, TTS/STT keys | Not yet: needs OS keychain storage in Kitsunebi |
| Git stage/commit/diff/worktrees, Docker, ports, system stats | Not yet |
| License, credits, MCP config, memory notes, tasks, hunt | Not yet |
| Pop-out threads, tray, battery, keep awake, window material, opacity | Not yet |
| Dropped-file paths | Not yet: needs a drop event with paths in Kitsunebi |

Calls that are not ported answer `{ ok: false, error: 'Not in the Kitsunebi build of Sush yet.' }`.

Known differences from the Electron build:

- Everything runs in the page. Electron keeps tokens in the main process; once
  the token-handling parts are ported, they will be reachable from page code.
  Kitsunebi only loads the app's own pages, but content that Sush renders must
  stay escaped.
- Windows shells start without Sush's PowerShell prompt bootstrap, so cwd
  tracking there waits for that port.

## Measured

Linux, Xvfb, no GPU, at the lock screen: about 213 MB total PSS for the
whole process tree and about 0.85–0.91 s to the first painted frame. The app
folder is 2.1 MB, and the Kitsunebi runtime is 2.2 MB. For comparison,
Electron's own `dist` folder is 312 MB. The Electron build of Sush did not
open a window in the same container, so there is no head-to-head memory
figure yet.
