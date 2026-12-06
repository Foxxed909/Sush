// Compare the real scrollback implementations under equivalent workloads.
// Usage: git show <base>:src/main/shell/scrollback.js > /tmp/base.mjs
//        node tools/zero-bench.mjs /tmp/base.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'
import { ScrollbackStore as Candidate } from '../src/main/shell/scrollback.js'

if (!process.argv[2]) throw new Error('Pass the baseline scrollback module path')
const { ScrollbackStore: Baseline } = await import(pathToFileURL(resolve(process.argv[2])).href)
const dir = mkdtempSync(join(tmpdir(), 'sush-zero-bench-'))
const baseline = new Baseline(join(dir, 'baseline'))
const candidate = new Candidate(join(dir, 'candidate'))
const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
let sink = 0
function time(fn, repeats) {
  const start = performance.now()
  for (let i = 0; i < repeats; i++) sink += fn().length
  return (performance.now() - start) / repeats
}
function measure(name, query, repeats) {
  assert.deepEqual(candidate.search(query), baseline.search(query), name)
  const fns = [() => baseline.search(query), () => candidate.search(query)]
  for (const fn of fns) time(fn, 20)
  const samples = [[], []]
  for (let run = 0; run < 7; run++) for (const index of [run % 2, 1 - run % 2]) samples[index].push(time(fns[index], repeats))
  const [before, after] = samples.map(median)
  return { name, query, repeats, rounds: 7, beforeMs: +before.toFixed(6), afterMs: +after.toFixed(6), speedup: +(before / after).toFixed(2), beforeSamplesMs: samples[0], afterSamplesMs: samples[1] }
}
try {
  // 20 live tails, each exactly 60,000 UTF-16 code units, no disk IO in timings.
  // Dense early hits stress search's result-cap behavior; absent and late hits
  // protect against a misleading best-case-only benchmark.
  const text = ('hit\n'.repeat(14_999) + 'end\n').slice(-60_000)
  for (const store of [baseline, candidate]) for (let i = 0; i < 20; i++) {
    store.attach(`tab-${i}`, null, { persist: false })
    store.append(`tab-${i}`, text)
  }
  const results = [measure('dense early matches', 'hit', 100), measure('absent term', 'missing', 30), measure('late match', 'end', 30)]
  console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, sessions: 20, charsPerSession: 60_000, results, sink }, null, 2))
} finally {
  baseline.flush(); candidate.flush(); rmSync(dir, { recursive: true, force: true })
}
