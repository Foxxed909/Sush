# Zero 03 — sleep/visibility scheduling

Base: [Zero 02 / PR #24](https://github.com/Foxxed909/Sush/pull/24), 0bac2e7c3d6ebd3a8f90f5c964551af2ccc6099d. Its [CI run](https://github.com/Foxxed909/Sush/actions/runs/47579929443) passed the Ubuntu, Windows and macOS jobs before this commit.

## Evidence and scope

On the pinned source, usePolling has focus and visibility listeners, but checks body.dataset.sleeping only on its interval callback. The timer remains armed when App changes the sleep attribute without a focus/visibility transition. Office's frame loop re-arms a timeout even on its hidden path, and never checks sleep. On a focused sleeping window, its visible frame path continues doing scene updates and ambient rendering. These are source-confirmed scheduling issues, not a measured whole-process CPU bottleneck.

Use a filtered MutationObserver for the existing data-sleeping flag and focus/visibility events. Only emit activity transitions; polling cancels its interval when inactive and takes one immediate read on activation. Preserve the per-tick activity guard against delayed event delivery. Each mounted poll has one observer, with no periodic observer callback; cleanup disconnects it and removes listeners. Office uses the same activity predicate without focus gating, so an unfocused but visible awake Office still animates. Its scheduler allows at most one pending timeout or RAF, cancels both on pause, and wakes on input/scene change while active. Resume resets the frame time base, marks the scene dirty and refreshes monitors. The hover card uses the existing polling hook instead of its independent interval.

No change to agent classification/notifications, crew publishing, terminal output, account state, GPU rendering quality, or user data. Background agents are deliberately not suspended. Office world rebuilds and React updates can still occur from state changes while asleep; this only suspends scheduled frame/poll work.

## Reproducible evidence

Test: npm test -- tests/zero-activity.test.mjs

Local Node 22.16.0, Linux x64. Actual helper and test bodies executed using node:test (only Vitest import substituted; full clone and npm install unavailable in this environment). Syntax checked the helper and test. Git blob hashes matched the locally tested versions. Five groups passed, including 512 exhaustive sequences (eight possible actions, three steps) for focus/sleep/visibility transitions, duplicate events and timer ticks. Three deliberate local mutations (remove observer registration, omit frame cancellation, remove transition deduplication) were rejected. The final helper uses browser-global wrappers for timer and RAF methods.

Controlled workload: seven representative polling periods 1000, 2000, 5000, 5000, 10000, 30000 and 120000 ms, awake initial mount then 60 seconds asleep. Source-derived original callback count is the sum of floor(60000/period), 122 (each callback would skip its read). Candidate fake-clock run observed zero callbacks, zero Office frame updates and zero pending schedules. On wake it reads immediately and requests a frame. This is a scheduler event-count test, not a CPU/GPU/RSS or battery benchmark, not a claim that all seven panels are simultaneously mounted in production. Browser background throttling and timer delivery affect actual baseline counts.

## Invariant ledger

| Invariant | Evidence |
|---|---|
| Polling arms at most one interval while active, none while inactive after transition delivery | By induction: initial state unknown emits once, transition to active creates one interval, duplicate state emits nothing, transition inactive cancels; unwatch and stop clean up. 512 traces checked. Assumes normal single-threaded browser scheduling. |
| Read on activation, not on repeated focus/visibility/sleep events | Deduplicated Boolean predicate; immediate read once per transition. Exhaustive finite trace and mutation tests. In-flight asynchronous probes are not canceled or serialized by this change. |
| Office has at most one continuation | kick checks active/disposed and current RAF, cancels pending timeout before requesting RAF; tick clears RAF and schedules one continuation unless another has already been requested. Pause and dispose clear both. Tested idle interruption and pause during queued RAF. Assumes standard asynchronous, cancellable browser RAF/timer APIs. |
| No Office scheduled frame callback while inactive after transition delivery | Cancellation on activity loss; kick and tick guard inactive/disposed state; frame also checks hidden/sleep before updating scene. Test covers hidden, sleep, unfocused-visible, wake and disposal. |
| No listener, observer or scheduled handle remains after cleanup | Fake event targets count handlers, observer registrations and timers. All tests assert cleanup. Real React Strict Mode/Chromium integration still needs CI and live smoke. |

## Two critique passes

Correctness: do not gate background agent notifications or terminate PTYs. Keep Office visible/unfocused behavior, guard delayed visibility events, use attribute filter and preserve active-frame timing. A wake redraw is intentional. Existing app-wide idle detection, quiet-hours timers and crew bridge remain; async reads started before pause can still settle. The scene can update from React state independently of the animation scheduler.

Necessity: centralize activity predicate and scheduling rather than scatter new sleep checks or introduce a new global state store. The event-driven watcher adds an observer per active hook and event handling only on state changes; measure real overhead before further consolidation. No dependency, feature removal or claim of source-size reduction. Do not optimize 3D scene quality or agent attention behavior without a representative desktop trace.

Rollback: revert this single commit. Full CI and desktop visibility, sleep/wake, repeated Office open/close and input smoke remain release gates. No branch merge.
