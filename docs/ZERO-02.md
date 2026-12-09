# Zero 02 — bounded terminal output dispatch

Base: [Zero 01 / PR #23](https://github.com/Foxxed909/Sush/pull/23), commit 2299ca9ce300441461f849ffe0c7b2a4154c06d4. Its [CI run](https://github.com/Foxxed909/Sush/actions/runs/47578903010) completed successfully on Ubuntu, Windows and macOS, including the native CLI smoke and Ubuntu visual smoke. Keep that revision reviewable; this is a separate stacked change.

## Scope

Previously src/main/ipc.js sent one sush:pty-data message per node-pty onData callback, with each listener filtering by tab ID. Dense streaming output therefore triggers many IPC sends and renderer callbacks. The change targets that boundary. It does not modify PTY input, scrollback ingestion, OSC7 parsing, xterm configuration, renderer/preload API, or dependencies.

Each running session has one bounded output batcher. The first nonempty chunk after an idle interval sends immediately, without a timer. Subsequent chunks coalesce until the fixed 8 ms dispatch deadline or 32,768 UTF-16 code-unit cap. An original oversized chunk is sent intact after pending output; the limit bounds the queue rather than the original PTY input. No extra timers for isolated chunks. Maximum one pending timer per batcher.

Integration boundaries:
- CWD state change: flush prior chunks before state; dispatch the current OSC7 chunk immediately, before boot commands.
- Normal exit: flush before exit state and exit notification, while the exact session is still registered.
- Existing PTY restore: flush before replay/banner to preserve prior send order; existing scrollback replay behavior otherwise unchanged.
- Explicit close and identity teardown: discard queued renderer output and cancel its timer; every raw chunk was already appended to scrollback. The intended terminal is being removed.
- Window replacement: discard the old renderer's queue before rebinding the window. The existing volatile scrollback restore remains available to the new renderer.
- At delayed send, verify the session is still the exact current map entry and that the window exists.

## Controlled dispatch-count workload

Run: `git show 2d01130:tools/zero-pty-output-bench.mjs > tools/zero-pty-output-bench.mjs && node tools/zero-pty-output-bench.mjs` (the script was removed from the tree; this restores it).

Node v22.16.0, Linux x64; deterministic scheduler, 1,000 chunks of 80 UTF-16 code units per session, 1/5/10/20 interleaved sessions. Compare baseline one message per chunk to the actual batcher; assert reconstructed output exactly equals input per session. No live agent calls or OS load generation.

| Sessions | Dense original / candidate | 1 ms original / candidate | 16 ms original / candidate |
|---:|---:|---:|---:|
| 1 | 1,000 / 4 | 1,000 / 126 | 1,000 / 1,000 |
| 5 | 5,000 / 20 | 5,000 / 630 | 5,000 / 5,000 |
| 10 | 10,000 / 40 | 10,000 / 1,260 | 10,000 / 10,000 |
| 20 | 20,000 / 80 | 20,000 / 2,520 | 20,000 / 20,000 |

Dense case: 99.6% fewer dispatches (250x count ratio). 1 ms case: 87.4% fewer (7.94x). 16 ms case: unchanged; no added simulated latency. Maximum simulated delay was 8 ms for dense and 1 ms spacing; 0 ms for 16 ms spacing. This is not an Electron IPC throughput or wall-clock CPU/RAM benchmark. OS timer granularity and event-loop stalls may delay actual delivery beyond the scheduling interval. A single-turn synthetic burst is deliberately favorable; real PTY chunk sizes and cadence vary.

## Properties, evidence and limitations

| Invariant | Evidence / argument |
|---|---|
| Output string order and completeness at normal flush | Inductively, delivered prefix concatenated with queued suffix equals all accepted chunks since creation or discard. Push appends or flushes an existing prefix before sending the new chunk; flush delivers and empties suffix. Verified over 300 x 200 seeded operations, Unicode surrogate splits, ANSI, long chunks, and barriers. Assumes successful sends, live destination and no reentrant send callback. |
| Bounded pending queue | Before appending, flush if sum exceeds limit; chunks at/above limit are sent intact; queue therefore remains below limit after public calls. With existing 64-session cap, pending text is bounded by 2,097,152 UTF-16 code units, excluding original inputs, JS representation overhead, and Electron/xterm's own queues. |
| One non-sliding timer | Only create a timer when queued data exists and timer is null. A flush clears it; pushes inside a window do not reschedule it. Tested at exact 8 ms fake-clock deadline. |
| Explicit teardown drops pending renderer output | Discard clears timer/queue and resets cadence. Test interleaves same-tab-ID reuse with another session. Delayed send is additionally guarded by current session identity in ipc.js; actual Electron integration requires smoke. |
| Terminal exit ordering | Helper barrier test and source inspection: flush before state/exit. Test does not launch a real PTY or assert xterm painting. |

Five new test groups passed locally (Vitest import substituted with node:test only; complete clone/dependency installation unavailable). JS syntax checked for helper, test and benchmark. Exact source blob hashes checked for all three local files. Three deliberate local mutations failed tests: remove overflow guard, stop cancelling timer, replace fixed deadline with sliding debounce. Mutants never pushed.

## Two review passes

Correctness: avoid combining identity-owned queues; flush normal-exit and prompt boundaries; clear timers before explicit close and replacement. Preserve original oversized chunks. The restore path already had raw-output/replay overlap when listeners attach before start; this change preserves ordering, not a new guarantee of replay deduplication. Old renderer output intentionally discarded on window replacement is subject to the existing 6,000-character restore tail. No change to historical scrollback partition fixes. A remaining unrelated defect candidate is OSC7 parsing across original PTY chunks; this change does not address it.

Necessity: no renderer-side rewrite or new IPC protocol. First chunk immediate; sparse workload unchanged. A batcher adds a small queue and timer per busy session in exchange for fewer IPC sends. The benchmark establishes dispatch counts, not a measured user-facing latency/CPU win; packaged desktop with 1/5/10/20 actual terminals, input-to-echo delay, event-loop lag, CPU and peak RSS must still be measured. No claim of production-code reduction or 100x app-wide acceleration.

Rollback: revert this single commit; no persistence/schema change. Keep #23 independently reviewable and retarget only after its upstream lands. Do not merge until this revision's CI and live desktop PTY/identity/window-recreation smoke are checked.
