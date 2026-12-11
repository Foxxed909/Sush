# Sush on Kitsunebi

This branch builds the same React UI as a [Kitsunebi](https://github.com/Foxxed909/Kitsunebi)
app instead of an Electron one. The Electron build is untouched: `npm run dev`,
`npm run build` and `npm run package` work as before.

```sh
npm run kb:build                                  # out/kitsunebi: the app folder
kitsunebi run out/kitsunebi                       # run it
kitsunebi pack out/kitsunebi -o sush              # one executable
```

It needs a Kitsunebi runtime with `os.info().shell`, the `version` manifest
field, `secret.*` and `process.run`'s `stdin` (Kitsunebi `main` from
2026-12-11 on). On Linux, signing in needs a Secret Service (GNOME Keyring,
KWallet) for the token.

## How it works

- `src/kitsunebi/` stands in for the Electron main process and preload. It
  builds `window.sush`, the same API `src/preload/index.js` exposes, on
  `window.kitsunebi` (files, processes, terminals, clipboard, window).
- `vite.kitsunebi.config.mjs` builds `src/renderer` with that shim imported
  ahead of `main.jsx`, and writes `kitsunebi.json` stamped with the
  `package.json` version.
- Main-process code is ported to async JS module by module, because
  Kitsunebi's bridge has no synchronous calls. Pure modules are shared
  directly (`git-porcelain.js`, `git-diff.js`, `shell/scrollback-core.js`).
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
| GitHub sign-in (Device Flow), link/unlink, sign-in by account, `gh` login, GitHub status | Ported; token in the OS credential store (`kitsunebi.secret`) |
| Google sign-in, provider connect (Claude, Codex, Gemini) | Not yet; Kitsunebi now has `loopback.listen` for their redirects |
| GitHub data: repos, your PRs/reviews/issues, notifications | Ported (`github-map.mjs` shared); gh CLI login first, then the stored token. Not checked against live data: this container's proxy blocks those endpoints |
| Seducia's cloud voice (OpenAI, ElevenLabs), Whisper dictation over OpenAI, Quiet Credits | Ported; keys in the OS credential store. Local whisper.cpp not yet. The microphone comes through Kitsunebi's `media` grant |
| Other secrets | Not yet |
| Git stage, unstage, commit, diffs, swarm worktrees | Ported (worktree writes need the repo under `$HOME`) |
| Docker, ports (`ss`/`lsof`/`netstat`), kill, system stats (Kitsunebi `os.stats`; per-shell figures from `ps`, none on Windows yet) | Ported; no GPU, network or Wi-Fi figures |
| License: unlock codes, trials, plan gates | Ported (`license-core.mjs` and `license-tiers.mjs` shared; HMAC from @noble/hashes) |
| Project memory notes and tasks | Ported (`project-notes.mjs` shared) |
| MCP config, hunt | Not yet |
| Pop-out threads, tray, battery, keep awake, window material, opacity | Not yet |
| Dropped-file paths | Done: `"fileDrop": true`; the shim replays Kitsunebi's `window:drop` as a DOM drop whose files `pathForFile` resolves |

Calls that are not ported answer `{ ok: false, error: 'Not in the Kitsunebi build of Sush yet.' }`.

Known differences from the Electron build:

- Everything runs in the page. Electron keeps tokens in the main process;
  here the GitHub token is read from the credential store by page code when
  it is needed. Kitsunebi only loads the app's own pages, but content that
  Sush renders must stay escaped.
- Tokens and API keys saved by the Electron build (encrypted with Electron's
  safeStorage) can't be read here: sign in to GitHub and re-enter voice keys
  once. Keys the Electron build stored in plain text still work.
- Windows shells start without Sush's PowerShell prompt bootstrap, so cwd
  tracking there waits for that port.

## Measured

Linux, Xvfb, no GPU, at the lock screen: about 213 MB total PSS for the
whole process tree and about 0.85–0.91 s to the first painted frame. The app
folder is 2.1 MB, and the Kitsunebi runtime is 2.2 MB. For comparison,
Electron's own `dist` folder is 312 MB. The Electron build of Sush did not
open a window in the same container, so there is no head-to-head memory
figure yet.
