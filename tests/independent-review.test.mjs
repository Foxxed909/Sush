// Regressions from an independent review: each case failed before its fix.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOsc7Parser } from '../src/main/osc7.js'
import { sensitiveWritePath } from '../src/main/fs-guard.js'
import { dayKey, priceFor, summarize } from '../src/main/finance-core.mjs'
import { size } from '../src/main/commands/fs.js'
import { ShellContext } from '../src/main/shell/context.js'
import { resetSushUserData } from '../src/main/factory-reset.js'
import { isAppChord } from '../src/renderer/src/lib/keymap.js'
import { classify } from '../src/renderer/src/lib/agentActivity.js'
import { parseIntent } from '../src/renderer/src/lib/seducia.js'
import { serializeEnv, unquoteEnvValue } from '../src/renderer/src/lib/env.js'
import { clearThreadMarks } from '../src/renderer/src/lib/threadMarks.js'
import { stripAnsi, truncate, width } from '../term/src/ansi.mjs'
import { keyName, reduce } from '../term/src/app.mjs'
import { listTerminal } from '../term/src/crew.mjs'
import { launchAgent } from '../term/src/launch.mjs'
import { codexItems, findCodexTranscript } from '../term/src/transcripts.mjs'
import { planCrew, psEncoded } from '../term/src/crewcmd.mjs'
import { resolveWinShim, winCommandLine, winQuoteArg } from '../term/src/winquote.mjs'

const posix = process.platform !== 'win32'
let dir
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sush-review-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }); vi.unstubAllGlobals(); vi.resetModules() })

describe('main process', () => {
  it.runIf(posix)('reads the cwd shells report as file://HOSTNAME/path', () => {
    const cwd = url => createOsc7Parser()(`\x1b]7;${url}\x07`)
    expect(cwd(`file://${hostname()}/home/me/my%20app`)).toBe('/home/me/my app')
    expect(cwd('file://some-other-box/home/me')).toBeNull()
    expect(cwd('file:///home/me')).toBe('/home/me')
  })

  it('guards PowerShell profiles whatever their case', () => {
    const guard = p => sensitiveWritePath(p, '/home/me', 'win32')
    expect(guard('/home/me/Documents/PowerShell/Microsoft.PowerShell_profile.ps1')).toBe(true)
    expect(guard('/home/me/Documents/WindowsPowerShell/profile.ps1')).toBe(true)
    expect(guard('/home/me/OneDrive/Documents/PowerShell/Microsoft.VSCode_profile.ps1')).toBe(true)
    expect(guard('/home/me/Documents/notes.md')).toBe(false)
  })

  it('prices the current Opus and Sonnet', () => {
    expect(priceFor('claude-opus-5-6')).toEqual({ input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 })
    expect(priceFor('claude-sonnet-5-6')).toEqual({ input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 })
  })

  it('does not price an unknown version as its older sibling', () => {
    expect(priceFor('claude-opus-5-9')).toBeNull()
    expect(priceFor('claude-opus-5-20260101')).toEqual(priceFor('claude-opus-5'))
    expect(priceFor('claude-opus-5-5-20260101')).toEqual(priceFor('claude-opus-5-5'))
    expect(priceFor('claude-opus-5[1m]')).toEqual(priceFor('claude-opus-5'))
    expect(priceFor('claude-opus-5-9', { 'claude-opus-5-9': { input: 1, output: 2 } })).toMatchObject({ input: 1, output: 2 })
  })

  it('names the previous calendar day as yesterday across a DST change', () => {
    const tz = process.env.TZ
    process.env.TZ = 'America/New_York'
    try {
      // 00:30 on the day after the 23-hour day.
      const now = new Date(2026, 2, 9, 0, 30).getTime()
      expect(dayKey(now)).toBe('2026-03-09')
      expect(summarize([], {}, now).yesterdayKey).toBe('2026-03-08')
    } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz }
  })

  it.runIf(posix)('sizes a folder past an unreadable entry, and reports a missing one', async () => {
    symlinkSync(join(dir, 'nowhere'), join(dir, 'a-dangling'))
    writeFileSync(join(dir, 'b.txt'), 'x'.repeat(500))
    expect((await size.run([dir], { cwd: dir })).output).toContain('500 B')
    expect((await size.run(['missing'], { cwd: dir })).output).toContain('cannot read')
  })

  it('expands only real aliases', () => {
    const ctx = new ShellContext({ cwd: '/' })
    ctx.aliases = { gs: 'git status' }
    expect(ctx.expandAliases('constructor x')).toBe('constructor x')
    expect(ctx.expandAliases('gs -s')).toBe('git status -s')
  })

  it('factory reset also clears thread events and the capability cache', () => {
    mkdirSync(join(dir, 'thread-bridge', 'events'), { recursive: true })
    writeFileSync(join(dir, 'provider-capabilities.json'), '{}')
    expect(resetSushUserData({ userData: dir, confirmation: 'RESET SUSH' }).ok).toBe(true)
    expect(existsSync(join(dir, 'thread-bridge'))).toBe(false)
    expect(existsSync(join(dir, 'provider-capabilities.json'))).toBe(false)
  })
})

describe('renderer', () => {
  it('leaves an AltGr backslash to the terminal', () => {
    const e = { key: '\\', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }
    expect(isAppChord(e)).toBe(true)
    expect(isAppChord({ ...e, altKey: true })).toBe(false)
  })

  it('recognises bracketed confirmations and failure glyphs', () => {
    const state = tail => classify({ tail, lastDataAt: 1, startedAt: 1, isAgent: true }, 60_000)
    for (const tail of ['Apply this change [y/N]', 'Apply this change (y/n)', 'Apply this change [Y/n]: ', 'Overwrite (yes/no)']) expect(state(tail)).toBe('waiting')
    expect(state('✗ build')).toBe('error')
    expect(state('All done.')).toBe('idle')
  })

  it('does not launch agents from one-letter matches in a command', () => {
    expect(parseIntent('ls -c', '/p')).toEqual({ type: 'run', input: 'ls -c' })
    expect(parseIntent('cd C:\\foo', '/p').type).toBe('run')
    expect(parseIntent('3 claude here', '/p')).toMatchObject({ type: 'launch', agents: [{ id: 'claude', count: 3 }] })
  })

  it('keeps .env quoting when saving', () => {
    const raw = ['# keep', 'A="one two # three"', "B='x'", 'C=plain', 'D=gone', '']
    const pairs = raw.filter(l => /=/.test(l)).map(l => ({ key: l[0], value: unquoteEnvValue(l.slice(2)) })).filter(p => p.key !== 'D')
    expect(serializeEnv(raw, pairs)).toBe('# keep\nA="one two # three"\nB=\'x\'\nC=plain\n')
    pairs[1].value = 'y z'
    pairs[2].value = 'now spaced'
    expect(serializeEnv(raw, [...pairs, { key: 'E', value: 'a#b' }])).toBe('# keep\nA="one two # three"\nB=\'y z\'\nC="now spaced"\nE="a#b"\n')
  })

  it('forgets marks when a thread key is reused', () => {
    const store = new Map([
      ['sush-shell-pinned-threads', '["sess-1","sess-2"]'],
      ['sush-shell-snoozed-threads', '{"sess-2":0}']
    ])
    vi.stubGlobal('localStorage', { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) })
    const dispatchEvent = vi.fn()
    vi.stubGlobal('window', { dispatchEvent })
    clearThreadMarks('sess-2')
    expect(store.get('sush-shell-pinned-threads')).toBe('["sess-1"]')
    expect(store.get('sush-shell-snoozed-threads')).toBe('{}')
    clearThreadMarks('sess-9')
    expect(dispatchEvent).toHaveBeenCalledTimes(1)
  })

  describe('microphone', () => {
    const setup = async ({ recorderThrows = false } = {}) => {
      const tracks = []
      const waiting = []
      const getUserMedia = () => new Promise(resolve => waiting.push(() => {
        const track = { stop: vi.fn() }
        tracks.push(track)
        resolve({ getTracks: () => [track] })
      }))
      class MediaRecorder {
        static isTypeSupported() { return true }
        constructor() { if (recorderThrows) throw new Error('no encoder') }
        start() { this.state = 'recording' }
        stop() { this.state = 'inactive' }
      }
      vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
      vi.stubGlobal('window', { MediaRecorder })
      vi.stubGlobal('MediaRecorder', MediaRecorder)
      vi.resetModules()
      const voice = await import('../src/renderer/src/lib/voice.js')
      const dictation = await import('../src/renderer/src/lib/dictation.js')
      return { ...voice, ...dictation, tracks, waiting }
    }

    it('opens once on a double tap and closes if destroyed while opening', async () => {
      const { VoiceEngine, tracks, waiting } = await setup()
      const engine = new VoiceEngine()
      const taps = [engine.listenOnce(), engine.listenOnce()]
      expect(waiting).toHaveLength(1)
      engine.destroy()
      waiting.forEach(open => open())
      await Promise.all(taps)
      expect(tracks[0].stop).toHaveBeenCalled()
      expect(engine.state).toBe('idle')
    })

    it('is released when recording cannot start', async () => {
      const { DictationRecorder, tracks, waiting } = await setup({ recorderThrows: true })
      const start = new DictationRecorder().start()
      waiting[0]()
      await expect(start).rejects.toThrow('no encoder')
      expect(tracks[0].stop).toHaveBeenCalled()
    })

    it('returns to idle after a reply with nothing to say', async () => {
      const { VoiceEngine } = await setup()
      const engine = new VoiceEngine()
      engine.setThinking(true)
      engine.speak('ACTION: {"type":"status"}')
      expect(engine.state).toBe('idle')
    })
  })
})

describe('Sush Terminal', () => {
  it('truncates by display width', () => {
    for (const s of ['日本語のとても長いプロンプト', '🙂🙂🙂🙂🙂🙂🙂🙂', 'plain text that is long']) expect(width(truncate(s, 9))).toBeLessThanOrEqual(9)
    expect(stripAnsi(truncate('abcdef', 4))).toBe('abc…')
  })

  it('types pasted text that spells a key name', () => {
    const type = (data, input = '') => reduce({ agent: 'claude', input, history: [], overlay: null }, keyName(data))
    for (const word of ['quit', 'up', 'enter', 'ctrl+t', 'text:x']) expect(type(word).input).toBe(word)
    expect(keyName('\x03')).toBe('quit')
    expect(type('\x7f', 'a🙂').input).toBe('a')
  })

  it('writes down when a crashed agent ended, so it is swept a day later', () => {
    const env = { SUSH_CREW_DIR: dir }
    const file = join(dir, 't-1.json')
    writeFileSync(file, JSON.stringify({ id: 't-1', pid: 999999, startedAt: 1 }))
    const opts = { env, alive: () => false }
    expect(listTerminal({ ...opts, now: 1000 })).toHaveLength(1)
    expect(JSON.parse(readFileSync(file, 'utf8')).endedAt).toBe(1000)
    expect(listTerminal({ ...opts, now: 1000 + 25 * 3600e3 })).toEqual([])
    expect(existsSync(file)).toBe(false)
  })

  it.runIf(posix)('reports a signalled agent as failed, and runs without a writable registry', async () => {
    const bin = join(dir, 'claude')
    writeFileSync(bin, '#!/bin/sh\nkill -TERM $$\n')
    chmodSync(bin, 0o755)
    writeFileSync(join(dir, 'blocked'), '')
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, SUSH_CREW_DIR: join(dir, 'blocked', 'crew') }
    expect(await launchAgent({ agent: 'claude', cwd: dir, env })).toMatchObject({ code: 143 })
  })

  it('reads Codex sessions with a long first line and ignores developer messages', () => {
    const day = join(dir, 'sessions', '2026', '01', '02')
    mkdirSync(day, { recursive: true })
    const meta = { type: 'session_meta', payload: { cwd: dir, base_instructions: 'x'.repeat(200_000) } }
    writeFileSync(join(day, 'rollout-1.jsonl'), JSON.stringify(meta) + '\n{}\n')
    expect(findCodexTranscript(dir, { env: { CODEX_HOME: dir } })?.file).toBe(join(day, 'rollout-1.jsonl'))
    const msg = (role, text) => ({ type: 'response_item', payload: { type: 'message', role, content: [{ text }] } })
    expect(codexItems([msg('developer', 'rules'), msg('user', 'hi'), msg('assistant', 'yo')]).map(i => i.role)).toEqual(['user', 'assistant'])
  })

  it('refuses a hand-off to an unknown agent with a message', () => {
    const run = spawnSync(process.execPath, [join(process.cwd(), 'term/bin/sush.mjs'), 'handoff', 'nobody'], { encoding: 'utf8', cwd: dir, env: { ...process.env, HOME: dir } })
    expect(run.stdout).toContain('unknown agent: nobody')
    expect(run.stderr).toBe('')
    expect(run.status).toBe(1)
  })

  it('quotes Windows command lines so a prompt is one literal argument', () => {
    expect(winQuoteArg('fix it')).toBe('^"fix^ it^"')
    expect(winQuoteArg('a "b" & %PATH%')).toBe('^"a^ \\^"b\\^"^ ^&^ ^%PATH^%^"')
    expect(winQuoteArg('a\nb')).toBe('^"a^ b^"')
    expect(winCommandLine(['claude', 'x&y'], true)).toBe('claude ^^^"x^^^&y^^^"')
  })

  // The real thing, on the Windows CI runner: what did the program receive?
  const hostile = ['fix the bug', 'say "hi" & echo pwned', '%PATH% ^ (a) | b > c', "it's; $env:PATH `n", 'ends with \\', 'C:\\dir\\', 'say "x\\" y\\\\', '!x!, *?']
  const echoArgs = () => {
    const js = join(dir, 'echo.js')
    writeFileSync(js, 'console.log(JSON.stringify(process.argv.slice(2)))')
    return js
  }

  it.runIf(!posix)('delivers hostile prompts intact through cmd.exe, to an exe and an npm shim', () => {
    const js = echoArgs()
    writeFileSync(join(dir, 'fakeagent.cmd'), `@ECHO off\r\n"${process.execPath}" "${js}" %*\r\n`)
    const env = { ...process.env }
    const pathKey = Object.keys(env).find(k => k.toUpperCase() === 'PATH')
    env[pathKey] = `${dir};${env[pathKey]}`
    expect(resolveWinShim('fakeagent', env)).toBe(true)
    expect(resolveWinShim('node', env)).toBe(false)
    const shim = spawnSync(winCommandLine(['fakeagent', ...hostile], true), { env, shell: true, encoding: 'utf8' })
    expect(JSON.parse(shim.stdout)).toEqual(hostile)
    const exe = spawnSync(winCommandLine(['node', js, ...hostile]), { env, shell: true, encoding: 'utf8' })
    expect(JSON.parse(exe.stdout)).toEqual(hostile)
  })

  it.runIf(!posix)('delivers hostile prompts intact through an encoded PowerShell pane', () => {
    const js = echoArgs()
    for (const prompt of hostile) {
      const pane = planCrew({ agents: ['claude'], models: {}, prompt }, { env: {}, platform: 'win32', have: b => b === 'wt' }).panes[0]
      // Same quoting, but aimed at the echo script instead of sush.
      const cmd = pane.replace(/^& '.*?' '.*?'/, () => `& '${process.execPath}' '${js}'`)
      const [bin, , ...args] = psEncoded(cmd)
      expect(JSON.parse(execFileSync(bin, ['-NoProfile', ...args], { encoding: 'utf8' })).at(-1)).toBe(prompt)
    }
  }, 60_000)

  it('plans Windows panes in PowerShell, encoded past wt', () => {
    const spec = { agents: ['claude'], models: {}, prompt: `it's; "ok"` }
    const plan = planCrew(spec, { env: {}, platform: 'win32', have: b => b === 'wt' })
    expect(plan.kind).toBe('wt')
    expect(plan.panes[0]).toMatch(/^& '/)
    expect(plan.panes[0]).toContain(`'it''s; \\"ok\\"'`)
    expect(Buffer.from(psEncoded(plan.panes[0]).at(-1), 'base64').toString('utf16le')).toBe(plan.panes[0])
    // PowerShell adds quotes only around arguments with spaces.
    const pane = prompt => planCrew({ ...spec, prompt }, { env: {}, platform: 'win32', have: () => false }).panes[0]
    expect(pane('ends with \\').endsWith("'ends with \\\\'")).toBe(true)
    expect(pane('C:\\dir\\').endsWith("'C:\\dir\\'")).toBe(true)
  })
})
