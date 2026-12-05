# Zero 05 — stream boundaries and historical regressions

Base: Zero 04 ([PR #26](https://github.com/Foxxed909/Sush/pull/26)), 385b5ad4d4d57a59f4097203c3f687c9162cf44e.

## New counterexamples and repairs

- Original OSC7 regex matches only within one onData callback. Splitting ESC ] 7 ; file:///tmp/ + sush ESC + backslash produces [null,null,null] against the original parser; the replacement returns [null,null,"/tmp/sush"] on Linux. This could leave current-directory state stale, or leave PowerShell boot waiting for its fallback timeout.
- A composer paste schedules Enter after 40 ms with no check that its xterm still exists. The trace keep/keep/close submits after the original terminal has disappeared. Same-ID replacement can target a different mounted terminal. Guard the callback by the exact original terminal object. Also correct the original example test's cleanup to unregister that same object.

## Invariant ledger

OSC7: each PTY owns a separate parser closure. It preserves prefix, payload and terminator state across chunks. Text runs skip to the next ESC; payload runs consume up to BEL/ESC; over-limit payloads are discarded until completion/resynchronization. The 16,384 UTF-16 code-unit limit bounds logical retained payload, not actual heap allocation. Last decodable complete cwd per callback follows the old decode policy; valid sequences at ordinary path lengths remain compatible. The final valid cwd is independent of partition for the tested stream language; intermediate cwd events can naturally differ when multiple sequences share a callback. This is not a full VT grammar, nor a new path-authorization boundary. Closing a PTY now also clears its pending boot timer and prompt callback.

Composer: submit only if the registry still maps the tab ID to the terminal object that received the paste. Assumes unmount unregisters the terminal, replacement creates a distinct instance, and ordinary browser single-thread callback semantics. It does not guarantee delivery of a prompt if the terminal was replaced or establish that an agent actually processed it.

## Reproduced checks

Linux x64, Node 22.16.0: fetched exact baseline helper blobs verified by git hash-object. Ran the actual new source and seven property groups with only the test runner import substituted (node:test for Vitest). All passed. No claim of full suite, Electron integration, or desktop platform verification before CI.

- OSC7: all two-way splits of eight URL/terminator combinations, single-code-unit partitions, 512 seeded stream partitions, malformed/oversize recovery, per-instance separation.
- Composer: all 64 three-action traces over keep, close, replace and stale cleanup.
- Historical git porcelain/staging fix: 4,000 generated records, including names with whitespace, newline, rename/copy source records that resemble status lines, and exact staged-column classification.
- Historical command-history privacy fix: 512 seeded case and whitespace variants of secret and JWT commands, with exact redaction and ordinary-command controls. Tests target the helper; existing persistence example tests remain.

Six explicit mutation checks rejected: reset OSC7 state on each callback, omit payload cap, ignore ST completion, treat rename source as a new record, inspect the working-tree staging column, case-sensitive secret matching. The original unguarded composer is an additional reproduced negative control. Mutants were local only.

## Critiques and limits

Correctness: keep the parser per PTY, cap accumulation, recover on malformed sequences, preserve original decoding and do not change raw terminal data. Keep delayed submission guard at the registry boundary rather than a timer tied to a component. Full integration remains to be checked by CI and an actual desktop prompt/identity lifecycle smoke.

Maintainability: no dependencies, no data migrations, no extra polling. This slice adds a bounded parser rather than pretending a stateless regex can recognize arbitrary chunk boundaries. The historical test inventory is still incomplete; no claim that all past defects have been generalized. No merge.
