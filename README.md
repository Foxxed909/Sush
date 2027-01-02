# Sush

**The terminal your agents live in.** One place to launch, brief, monitor, and
hand off Claude Code / Codex / Gemini / OpenCode sessions — with multi-account
limit rotation, usage guarding, voice dictation, and full offline operation.

Sush is offline-first: no account, no telemetry, no server. Your license,
settings, and scrollback all live on your disk.

## What it does

- **Session orchestration** — launch a crew (agents × counts) into a
  workspace, brief them on boot, watch every session's live state (working /
  needs-you / error / done) on one board (Overview, `Ctrl+Shift+M`).
- **Seducia** — an AI orchestrator that drives your *already logged-in* agent
  CLIs over stdin (no API key to paste). Ask her to build a team, prompt one
  session, review another's output, or rename a workspace.
- **Multi-account rotation** — hold several logins per CLI and hop to the
  next one when a session hits its limit; Usage Guard (Pro+) can warn, hand
  off, or block before the limit stops you.
- **Cross-model handoff** — when an agent hits its cap mid-task, Sush
  summarizes the session and relaunches it on your next available model.
- **Multi-user identities** — per-user config-dir isolation so two people's
  CLI logins never bleed into each other on a shared machine.
- **Find in terminal** — press `Ctrl+F` and type to search the current session.
  Toggle match case or whole words. Use `Enter` or `F3` to advance, hold
  `Shift` to go back, and press `Esc` to close.
- **Hunt** — search the output of every open session (and the saved
  scrollback of ones you've closed) at once, live as you type
  (`Ctrl+Shift+F`) or via the `hunt` command.
- **Replay** — scrub back through a Claude, Codex or Gemini session and watch
  every prompt, command and edit happen again, with each file's changes on its
  own track (`Ctrl+Shift+Y`).
- **Workspace digest** — one action summarizes a whole crew's session output
  into a Markdown report via your logged-in CLI.
- **Voice** — Whisper dictation (cloud with your own key, or fully offline via
  local whisper.cpp).
- **A real shell toolkit** — `hunt`, `doctor`, `snippet`, `jwt`,
  `regex`, `dns`, `headers`, `case`, `color`, `base`, and more, all built in.
- **Battery-honest** — focus-gated polling, idle sleep, auto power-saver, and
  a reduce-motion mode; every ornament has an off-switch.

See [`docs/SUSH_GUIDE.md`](docs/SUSH_GUIDE.md) for the full walkthrough,
tips, and an honest pros/cons list.

## Sush Terminal: Sush, quietly in your terminal

[`term/`](term/README.md) is Sush as a TUI: no Electron, no window, just your
terminal. It has a pink block-letter home screen, picks an agent (Claude Code,
Codex, Gemini, OpenCode) and a model from the same catalog the app uses,
launches it right there, and brings you back home when it exits. Zero
dependencies; run it with `node term/bin/sush.mjs` or link it as `sush`.

(Sush Air, the earlier "terminal and nothing else" app, was retired in Nov
2026 in favour of Sush Terminal. Its last state is on `main` before that
change: `git checkout 41598db -- air`.)

## Stack

Electron 43 (main + preload + renderer) · React 18 · a hand-rolled CSS design
system (no UI framework) · xterm.js · node-pty · Vitest.

## Getting started

```bash
npm install
npm run dev       # electron-vite dev — hot-reloading renderer
```

Other scripts:

```bash
npm test          # vitest — unit tests over the pure renderer/main libs
npm run build      # electron-vite build → out/
npm run package    # electron-builder → dist/ (NSIS / dmg / AppImage)
npm run usage       # tools/claude-usage.mjs — CLI usage probe
```

Requires Node 22.12+. Packaging targets NSIS (Windows), dmg (macOS), and
AppImage (Linux) via `electron-builder`.

## Builds

`main` is the only source branch; work lands there through reviewed pull
requests. The app has one interface, the Nightly shell.

`npm run package` builds the regular app. `npm run package:nightly` builds a
side-by-side copy with a separate app ID, installer name and `Sush Nightly`
user-data directory, so its settings and identities stay apart from the
regular app's. External CLI tools may still share their own settings or
credentials. The GitHub Actions Nightly packaging workflow uploads platform
artifacts; it does not publish a release or sign installers.

## Documentation

| File | What it covers |
|---|---|
| [`docs/SUSH_GUIDE.md`](docs/SUSH_GUIDE.md) | The master use case, tips & tricks, honest pros/cons |
| [`PRODUCT.md`](PRODUCT.md) | Users, purpose, brand personality, design principles |
| [`DESIGN.md`](DESIGN.md) | The visual system — color, type, spacing, motion, components |
| [`PUBLIC.md`](PUBLIC.md) | User-facing "What's New" — the latest release highlights |
| [`docs/learning.md`](docs/learning.md) | Engineering lessons carried across cycles |
| [`term/README.md`](term/README.md) | Sush Terminal: the TUI |

## License

Proprietary — all rights reserved.
