# Sush Terminal

**Sush, quietly in your terminal.**

A TUI for running AI coding agents without the desktop app: no Electron, no
window, no dependencies. Pink, always.

```
▄█▀▀▀▀▀  █▌   ▐█  ▄█▀▀▀▀▀  █▌   ▐█
▀█▄▄▄▄▖  █▌   ▐█  ▀█▄▄▄▄▖  █▙▄▄▄▟█
     ▐█  █▌   ▐█       ▐█  █▌   ▐█
▀▀▀▀▀▀▘  ▝▀▀▀▀▀▘  ▀▀▀▀▀▀▘  ▀▘   ▝▀
       quietly in your terminal
```

## Run it

```bash
node term/bin/sush.mjs            # home screen
npm run term                      # same, from the repo root
cd term && npm link               # puts `sush` on your PATH
```

## Home screen

- **Home screen**: the pink block wordmark (true colour, with a 256-colour fallback),
  a prompt box, the current agent and model, and your folder.
- **Agents**: Claude Code, Codex, Gemini and OpenCode, detected on PATH. `tab` cycles them, and one that isn't
  installed shows its install command.
- **Models**: `ctrl+t` opens the same catalog the desktop app uses
  (`src/renderer/src/lib/modelCatalog.mjs`), including OpenCode's free models.
  Your choice is remembered per agent.
- **Launch**: type a prompt and press `enter`. The agent starts right there, with
  your prompt, and returns you home when it exits ("Claude Code finished · 4m 12s").
- **Resume**: `ctrl+r` continues the last conversation in this folder.
- **History**: `↑` / `↓` recall earlier prompts.
- **Scriptable**: `sush run <agent> [--model id] [--resume] [prompt]`,
  `sush agents`, `sush models [agent]`, `sush logo`, `sush --version`.
- Respects `NO_COLOR`, never colours pipes, survives `| head`, and redraws on resize.
  State lives in `~/.config/sush-terminal/state.json`
  (`%APPDATA%\sush-terminal` on Windows) and never leaves the machine.

## Crew board

Open the board with **Ctrl+G** from home or run `sush board`. To start two
agents with a board alongside them, try this in a repo with both CLIs installed.

```sh
sush crew claude codex --board "Review the current diff independently. Report issues without editing files."
```

| Key | Action |
| --- | --- |
| ↑ / ↓ or j / k | Move through sessions. The selection follows the same session as the board reorders. |
| Page Up / Page Down, Home / End | Move a page or jump to the first or last session. |
| Tab / Shift+Tab | Cycle All, Attention, Active, Idle and Done. |
| / | Search by name, provider, model, folder, source or pane ID. All words must match. Enter applies, Esc cancels or clears an applied search. |
| p | Pin or unpin the selected session at the top of the current results. |
| e | Give the session a temporary name. Ctrl+U clears the field. Enter on an empty name restores the original. |
| ? | Show shortcuts. Use the arrow keys to scroll on short screens. |
| n | Show only sessions marked Needs you, Limit or Stopped. Press again to clear. |
| Enter | Focus a live agent pane in this tmux session. |
| a | Switch between this folder and every folder. |
| r | Refresh now. |
| q or Esc | Close the board. An unsent home prompt stays intact. |

Pins and names last until you close the board. They stay attached to the session
as its status changes. Search narrows the counts on each tab. At 100 columns
and 19 rows, details move to the right. Smaller terminals put them under
the list. The board prioritizes accounts closest to a usage guard. The
`--once` snapshot includes every account.

Pane switching works for agents launched through this version of Sush inside
tmux. Desktop sessions and other terminals remain visible. Enter explains
where to find them. Use `sush board --all --once` for a plain snapshot.

## Crew commands

- **`sush crew claude codex opencode "fix the flaky test"`** opens one pane per agent, side by side, all started on the
  same prompt. It uses tmux (splitting the current window, or a new tiled session with pink borders) or Windows
  Terminal split panes. `--model codex=gpt-6.1-sol` sets a model per agent, and `--board` adds a live board pane.
- **`sush board [--all]`** shows every agent in this folder (or every folder), live, from the terminal and the desktop app:
  - sessions needing a reply first, with the selected agent’s latest text when available
  - a usage meter with a forecast when the desktop app supplies usage samples
  - "hand off before it does: `sush handoff codex`" when the limit is close.
- **Notifications**: the bell plus OSC 9/777 (desktop notifications in iTerm2, Windows Terminal, Ghostty, WezTerm,
  kitty and foot, wrapped for tmux) when an agent starts needing you, finishes, stops or hits a limit.
- **`sush handoff codex [--from claude]`** writes a brief from the latest conversation here (what was asked, where it
  got to, files touched), then starts the next agent with a pointer to the brief. Each transfer gets a unique
  file in the project’s `.sush/handoffs/` directory, with `~/.sush/handoffs/` as a fallback.
  Add `--dry-run` to write and preview the brief without launching the agent.
- **Desktop bridge**: both sides read and write `~/.sush/crew/`. The terminal's agents appear on the desktop's Agents
  board ("In your terminal"), and the desktop's sessions and usage samples appear on `sush board`.

The board infers Claude Code and Codex activity from local transcripts. Multiple
live terminal instances of the same provider in one folder show Running
because the latest transcript cannot reliably identify the pane. Pane
navigation uses the recorded tmux pane ID.

## Roadmap

1. Focus a desktop session from the board.
2. Status for Gemini and OpenCode from their own logs (they show "Running" today).
3. Themes: the wordmark and borders follow the app's accent (pink stays the default).
