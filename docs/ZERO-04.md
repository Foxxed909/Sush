# Zero 04 — subtract duplicated voice credential handling

Base: [Zero 03 / PR #25](https://github.com/Foxxed909/Sush/pull/25), dddca239134e56ab457b245aec4cfbf4e8ae0bdf. Its [CI run](https://github.com/Foxxed909/Sush/actions/runs/47580425192) passed all three operating systems.

## Why consolidate

STT and TTS duplicated identity resolution, per-target cache, legacy migration ownership, key protection, decryption, atomic save and failure reporting. A source scan of 28 main/terminal modules found this as the largest exact repeated-block pair in the inspected sample. This is not proof that every duplicate in the repository was found. Preserve separate provider defaults, normalization, public response shape, configuration filenames and migration marker namespaces; one factory instance per family with its own cache. Neither renderer IPC contract nor actual transcription/synthesis is changed. No new dependencies.

| Production files | Before (bytes) | After (bytes) |
|---|---:|---:|
| stt.js | 14,407 | 11,557 |
| tts.js | 8,592 | 5,864 |
| voice-config.js | 0 | 3,427 |
| Total | 22,999 | 20,848 |

Net 2,151 bytes (9.35% of these files) and 76 physical lines removed, including the shared module. Not 50% of the application. Prior optimization helpers increased source size; aggregate reductions must be reported against the pinned source manifest, not summed selectively.

## Evidence and invariants

- Four local test groups, using exact source blobs and real temporary filesystem, passed with Node 22.16.0/Linux x64 after changing only the Vitest runner import to node:test. The fake keyring validates state transitions, not OS encryption.
- Generated 240 operations across three identities and two families, comparing keys, models, disk state and cache with a separate model.
- Real failed atomic rename (target is a directory), legacy ownership and source preservation, keyring failure, corrupt data, and fallback-to-protection transitions.
- Three local negative controls rejected: collapse cache keys, ignore migration ownership, cache new values before failed atomic write. Never pushed.
- Current secure-storage helper and all new property source blobs hash checked. Existing integration tests remain; full Vitest/lint/build and packaged voice workflows require CI/desktop verification.

Isolation argument: the factory creates a fresh Map per instance. Within each Map, only resolveIdentityStorage's validated target path indexes the cache. All synchronous public callers load the current identity and save to its resolved target; no successful write updates the cache until atomicWriteJson returns. Distinct family filenames and migration markers preserve separate storage, even for the same identity. The existing marker helper exclusively claims legacy migration and prevents a second claimant. These are conditional invariants under the existing trusted main-process storage model; this is not a proof of filesystem/symlink security, external concurrent changes, or all asynchronous provider calls.

## Two critiques

1. Correctness: preserve the existing plaintext fallback on insecure storage, failure codes, encrypted-key verification, separate legacy claims, empty config defaults, key clearing and public responses. No data migration or new disk format is introduced. Do not conflate the fake keyring tests with OS keychain behavior. Full wrapper tests and actual local/cloud voice operation remain unverified here.
2. Necessity: one small shared boundary replaces the duplicated logic; provider-specific config normalization and synthesis/transcription stay separate. There is no reason to add a general storage framework or unify unrelated OAuth stores in this patch. Cache lifetime and existing credential policy remain unchanged; avoid changing those semantics as part of subtraction.

Rollback: revert this commit; existing files retain their formats. Draft until full CI and desktop smoke. No merge.
