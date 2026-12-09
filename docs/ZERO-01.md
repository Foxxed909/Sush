# Sush Zero — pass 1 evidence ledger

Base: PR [#22](https://github.com/Foxxed909/Sush/pull/22), head 308deb46d8d59ace4666ded5743880dbdb40d43b. This branch is stacked on that PR, not an alternative to it. No upstream branch or feature was removed.

## Baseline and measured results

The pinned upstream contains 238 production .js/.jsx/.mjs/.css/.html files under src/ and term/{src,bin}/, totaling 2,096,846 bytes. This count excludes tests, tooling, docs, generated files and lockfiles. The source manifest came from GitHub's recursive tree. Full LOC, Electron cold start, CPU, RAM, GPU, installer size and IPC throughput have not been measured.

The upstream [build run](https://github.com/Foxxed909/Sush/actions/runs/45887703517) passed Ubuntu and macOS and failed Windows: 354 passed / 1 failed in tests/term.test.mjs ("parses CLI arguments", SyntaxError). The parser is now an independent pure module, still re-exported by the executable, with its original implementation unchanged. The old parser assertions remain; a new native Node subprocess runs the actual executable with --version. This addresses test isolation, not a confirmed root cause of the Windows failure. The next Windows CI run must confirm it.

Reproducible search microbenchmark:

    git show 308deb46d8d59ace4666ded5743880dbdb40d43b:src/main/shell/scrollback.js > /tmp/sush-base.mjs
    git show 2d01130:tools/zero-bench.mjs > tools/zero-bench.mjs   # removed from the tree; restore to run
    node tools/zero-bench.mjs /tmp/sush-base.mjs

Local Node 22.16.0, Linux x64; 20 live sessions, 60,000 UTF-16 code units per session; warmups, seven alternating-order rounds; median ms per query. Before/after results are deep-compared before timing.

| Workload | Baseline (ms) | Candidate (ms) | Ratio |
|---|---:|---:|---:|
| Dense early hits, 100 queries/round | 7.133414 | 0.012716 | 560.99x |
| Absent term, 30 queries/round | 9.870021 | 6.416277 | 1.54x |
| Late hit, 30 queries/round | 12.463140 | 9.098645 | 1.37x |

This is a deliberately dense short-line workload and not app-wide acceleration. A separate local append check (40 repetitions per chunk, 2,000 appends per round, seven rounds) found plain-text append 1.07x faster and complete ANSI-rich append 0.97x as fast; slight regression in that isolated workload, no claim of general ingestion speedup. Measure real PTY streaming and packaged Electron before expanding the change.

The original scrollback file shrank from 5,876 to 5,712 bytes but grew from 146 to 170 lines due to the streaming state machine. The parser extraction is a move, not a deletion. No claim of 50% codebase reduction. Two redundant snapshot-writing paths now share one implementation; no dependency removed.

## Invariant ledger

| ID | Property | Status / argument |
|---|---|---|
| S1 | At most 40 saved histories, each at most 60,000 UTF-16 code units | Original falsified: close more than 40 distinct nonempty workspaces and the in-memory map grows. Candidate proved under class-owned mutations: constructor starts empty and loads only the last 40; _remember deletes the old key, adds at most one key, and if over cap removes the oldest. Induction on calls. Bound is logical text, not total process heap or transient allocation. |
| S2 | Tail is independent of chunk boundaries | Original falsified by splitting hello + ESC + [31mred + ESC[0m + newline at offset 6. Candidate: stripChunk carries a finite parser mode; for each code unit its transition/output depends only on mode and current code unit. Its text fast path is equivalent to consuming a run of ordinary code units. Therefore concatenated transition output is independent of partition. The suffix operation commutes with successive suffix truncation: suffix_N(suffix_N(a) + b) = suffix_N(a + b). Scope: recognized ESC-based sequences and the implemented malformed-sequence policy; not a complete VT emulator or proof of every possible terminal control protocol. |
| S3 | Lazy scan returns same hits as splitting on newline, with the same line numbers and cap | Proof by induction over line starts: indexOf yields the first remaining newline or string end, which is exactly the next split element; both use the same lowercase/includes and trim/slice transforms and stop at the same cap. Trailing empty line is included. Applies to the same retained text; older evicted workspaces intentionally differ. |
| S4 | Saved history honors the 40 most recently persisted keys, including re-persisted ones | Tested against independent array model over 600 seeded steps, snapshot flush and reload. Deliberately removing the delete-before-set operation fails the test. Assumes restore keys have the normal non-integer identity/workspace format. |
| S5 | Live result supersedes saved result for the same key, and different non-null owner prefixes do not mix | Tested for scoped live/saved search; unkeyed live behavior is unchanged. End-to-end identity lifecycle and malicious caller isolation are not proved. |
| P1 | Reservations plus live sessions cannot exceed the PTY cap | Conditional induction: initially union size <= cap; a new id can reserve only below cap, existing id cannot increase the union; a permitted start converts reservation to live id, and cancellation/finalization/close remove entries. Assumes all insertions use the gate and start rechecks its token immediately before the synchronous insertion. |
| P2 | Cancellation/identity switch invalidates stale launches; old finally cannot erase a replacement | Token equality guards the launch and the finally deletion. Identity transition must cancelAll, including switch-away-and-back; integration does so in stopIdentityRuntime. Exhaustively checked 6^4 = 1,296 traces in a model with two IDs, one slot, FIFO completion, close/switch teardown, and deferred start. Not an exhaustive check of arbitrary process scheduling or external effects. |
| A1 | Custom-agent successful add implies stored ID; capacity <= 12; valid colors survive, invalid colors fall back | Independent Map model, 1,500 seeded steps with add/remove, duplicate IDs and simulated writes failing. Capacity mutant (remove guard) fails. Assumes single renderer storage operation, no concurrent external writers. |
| C1 | Independent CLI options commute and preserve positional tokens | Exhaustive 120 permutations of five non-conflicting option groups; alias equivalence examples. Pure parser passes locally; executable smoke pending cross-platform CI. |

## Historical defect inventory (initial, not complete)

The sources below are PR bodies plus current code/test inspection, not every reachable commit or issue. "Covered" means new property or bounded model in this pass; "queued" means no new generalized test yet. Existing examples are retained. Reverted/retired functionality should be checked for applicability before porting tests. Do not report a coverage percentage without complete defect enumeration.

| Source | Defect families / intended property | Pass 1 status |
|---|---|---|
| [#1](https://github.com/Foxxed909/Sush/pull/1) | Stale voice callbacks; deliberate mic-off; dead PTY input; cleanup exceptions; NDJSON reparse; OAuth ticket expiry; timer/Claude cache bounds | queued |
| [#2](https://github.com/Foxxed909/Sush/pull/2) | Timer emits exactly once; no unsupported Seducia engine fallback; command registry uniqueness | queued |
| [#3](https://github.com/Foxxed909/Sush/pull/3) (open) | Env tab parsing; native PTY missing/mismatched degrades safely | queued / check applicability |
| [#4](https://github.com/Foxxed909/Sush/pull/4) | Packaged voice availability and cleanup; markdown ordered-list numbering and tables; intent parser | queued |
| [#5](https://github.com/Foxxed909/Sush/pull/5) | Non-JSON output not blank; safe executable resolution; key routing and macOS chords; grid cap labels; plan wording | queued |
| [#6](https://github.com/Foxxed909/Sush/pull/6) | Saved-history LRU and search; zero-credit local voice; path resolution; alias factory parity; recent-command recency; credits footer | LRU/search covered; remaining queued |
| [#8](https://github.com/Foxxed909/Sush/pull/8) | Signed entitlements; untrusted project startup; per-identity credentials/files/Hunt; atomic migration; secure storage backend; path isolation; late callbacks; sensitive history; renderer sandbox/CSP; stale cwd data; NUL Git parsing; restored IDs; locked shortcuts; volatile output; process lifecycle; shell/platform behavior | keyed Hunt scoped examples and PTY lifecycle partially covered; remaining queued |
| [#13](https://github.com/Foxxed909/Sush/pull/13) | Multiple abort controllers; bounded file read; PTY cap; tray teardown; download URL lifetime; drag cleanup; retired Air defects | PTY cap covered; remaining queued / retired Air applicability |
| [#18](https://github.com/Foxxed909/Sush/pull/18) | Pending PTY reservation and ownership races; OAuth exchange/refresh; default-slot probe; rejected PIN edit; truncated names; session drafts/IME; stale Thread and JSONL; path keys; slot ceiling; palette Escape | PTY gate covered; remaining queued |
| [#20](https://github.com/Foxxed909/Sush/pull/20) | 13th agent false success, storage failures, remove/add, invalid color | covered |
| [#22](https://github.com/Foxxed909/Sush/pull/22) (upstream, open) | Monogram prefix misrouting; provider HOME overlay; IPC pool handler; stale key shortcuts; rename; dictation save errors; approval focus; overview totals; reduced motion | queued |
| Upstream CI | CLI argument test fails on Windows import | pure parser covered, real native executable smoke added, Windows CI unresolved |
| Zero source audit | ANSI splitting and memory retention | reproduced on upstream; candidate tests pass |

## Verification and negative controls

- Exact upstream source blobs for scrollback, PTY gate and custom agents were fetched, copied to the offline sandbox, and verified by Git blob hash. All 9 new property test bodies passed with Node's built-in test runner (only the test-runner import substituted because Vitest/npm installation and Git clone are unavailable in this environment). Candidate and uploaded property files were checked by blob hash.
- Six scrollback/PTY groups were also run against exact upstream code: three passed and three failed (ANSI partition, bounded recency, legacy snapshot cap).
- Deliberate mutants were rejected: remove LRU refresh, remove capacity check, remove stale PTY token check, remove custom-agent cap. These were local isolated tests, never pushed.
- No complete checkout or desktop runtime verification, no full Vitest/lint/build claim. GitHub CI is the integration gate. No live agents or credentials were used.
- The native executable smoke is new and pending CI, not covered by the isolated Node property run.

## Two critiques

1. Correctness/failure behavior: streaming parsing must handle delimiters across chunks, incomplete sequences, malformed escape resets and independent tab parser state. Tests exercise complete/incomplete CSI and OSC, DCS and text partitioning. Keep volatile histories nonpersistent and preserve scoped result order. Bound load as well as writes. Maintain the executable bit and original CLI parser API; replace an entry-point import with a pure parser test plus native entry-point smoke, not simply removing the failing test. Physical RAM and broader ANSI/C1 semantics remain unresolved.
2. Necessity/performance: avoid new dependencies, unreviewed renderer rewrites or feature deletion to reach a quota. Use lazy scanning rather than caching a second copy of every tail; measure dense, absent, late matches and append behavior. Shared snapshot code reduces duplication; state machine is necessary for partition invariance. The retention change aligns in-memory and on-disk limits: histories older than 40 can no longer be searched until restart merely because they were retained accidentally. This is an intentional behavior change to review, not perfect backwards equivalence. Disk writes remain synchronous. Stable/Nightly consolidation and full source inventory require a real checkout and behavior coverage.

Rollback: revert the focused commits or close the stacked draft PR. No data-format migration. Upstream #22 should be reviewed/merged independently, and this PR should be retargeted to main only after its upstream is incorporated. Do not merge before full CI, Windows smoke and desktop checks.
