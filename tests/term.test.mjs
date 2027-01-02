import { describe, it, expect } from 'vitest'

describe('Sush Terminal', () => {
  it('builds safe agent commands with model, prompt and resume', async () => {
    const { commandFor } = await import('../term/src/agents.mjs')
    expect(commandFor('claude', { model: 'claude-opus-5-5', prompt: 'fix the bug' })).toEqual(['claude', '--model', 'claude-opus-5-5', 'fix the bug'])
    expect(commandFor('opencode', { model: 'opencode/big-pickle', prompt: 'hi' })).toEqual(['opencode', '-m', 'opencode/big-pickle', '--prompt', 'hi'])
    expect(commandFor('codex', { resume: true })).toEqual(['codex', 'resume', '--last'])
    expect(commandFor('gemini', { prompt: 'x' })).toEqual(['gemini', '-i', 'x'])
    // A flag-shaped "model" is dropped, never passed through.
    expect(commandFor('claude', { model: '--dangerously-skip-permissions' })).toEqual(['claude'])
    expect(commandFor('nope', {})).toBeNull()
  })

  it('shares the desktop model catalog', async () => {
    const { modelsFor } = await import('../term/src/agents.mjs')
    const { MODEL_OPTIONS } = await import('../src/renderer/src/lib/modelCatalog.mjs')
    expect(modelsFor('claude').map(m => m.label)).toEqual(MODEL_OPTIONS.claude.map(o => o.label))
    expect(modelsFor('opencode').some(m => m.badge === 'Free')).toBe(true)
  })

  it('renders the pink home screen inside the terminal size', async () => {
    const { render, TAGLINE } = await import('../term/src/app.mjs')
    const { stripAnsi, width } = await import('../term/src/ansi.mjs')
    const st = { agent: 'claude', models: {}, input: 'refactor auth', installed: { claude: { installed: true } }, cwd: '/tmp/x' }
    for (const [cols, rows] of [[80, 24], [120, 40], [50, 20]]) {
      const lines = render(st, cols, rows).split('\n')
      expect(lines.length).toBeLessThanOrEqual(rows)
      expect(Math.max(...lines.map(l => width(l)))).toBeLessThanOrEqual(cols)
      const text = stripAnsi(lines.join('\n'))
      expect(text).toContain(TAGLINE)
      expect(text).toContain('refactor auth')
      expect(text).toContain('Claude Code')
    }
  })

  it('handles keys: tab cycles agents, ctrl+t picks a model, history recalls', async () => {
    const { reduce, keyName } = await import('../term/src/app.mjs')
    let st = { agent: 'claude', models: {}, input: '', history: ['old prompt'], histIdx: -1, overlay: null, cursor: 0 }
    st = reduce(st, 'tab'); expect(st.agent).toBe('codex')
    st = reduce(st, 'shift+tab'); expect(st.agent).toBe('claude')
    st = reduce(st, 'ctrl+t'); expect(st.overlay).toBe('models')
    st = reduce(st, 'down'); st = reduce(st, 'enter')
    expect(st.models.claude).toBe('claude-opus-5-5')
    st = reduce(st, 'up'); expect(st.input).toBe('old prompt')
    st = reduce(st, 'ctrl+u'); expect(st.input).toBe('')
    expect(keyName('\x1b[Z')).toBe('shift+tab')
    expect(keyName('hello\nworld')).toBe('hello world')
  })

  it('parses CLI arguments', async () => {
    const { parseArgs } = await import('../term/src/args.mjs')
    expect(parseArgs(['run', 'claude', '--model', 'opus', 'do', 'it'])).toMatchObject({ cmd: 'run', rest: ['claude', 'do', 'it'], model: 'opus' })
    expect(parseArgs(['--version'])).toMatchObject({ cmd: null, version: true })
    expect(parseArgs([])).toMatchObject({ cmd: null })
  })

  it('runs the real CLI entry point with native Node', async () => {
    const { execFileSync } = await import('node:child_process')
    const { fileURLToPath } = await import('node:url')
    const entry = fileURLToPath(new URL('../term/bin/sush.mjs', import.meta.url))
    const stdout = execFileSync(process.execPath, [entry, '--version'], { encoding: 'utf8', timeout: 5000 })
    expect(stdout).toMatch(/^sush \d+\.\d+\.\d+/)
  })
})

describe('Sush Terminal crew features', () => {
  it('reads a Claude log: working while fresh, needs-you when it spoke last, waiting on a stalled tool', async () => {
    const { claudeItems, stateFromItems, claudeSlug } = await import('../term/src/transcripts.mjs')
    expect(claudeSlug('/home/a/my.app')).toBe('-home-a-my-app')
    const rows = [
      { type: 'user', message: { content: 'fix it' } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' } }
    ]
    const now = 1_000_000
    expect(stateFromItems(claudeItems(rows), now - 2000, now)).toBe('working')
    expect(stateFromItems(claudeItems(rows), now - 60000, now)).toBe('waiting')
    const stalled = [...rows, { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: {} }] } }]
    expect(stateFromItems(claudeItems(stalled), now - 60000, now)).toBe('waiting')
  })

  it('writes a hand-off brief with the ask, progress and files', async () => {
    const { buildHandoffBrief } = await import('../src/renderer/src/lib/handoffBrief.mjs')
    const brief = buildHandoffBrief({ fromLabel: 'Claude Code', cwd: '/p', items: [
      { role: 'user', text: 'Add login' }, { role: 'tool', tool: 'Edit', file: '/p/a.js' }, { role: 'assistant', text: 'Login works.' }
    ] })
    expect(brief).toContain('from Claude Code in /p')
    expect(brief).toContain('## Latest ask\nAdd login')
    expect(brief).toContain('Login works.')
    expect(brief).toContain('- /p/a.js')
  })

  it('board merges terminal and desktop sessions, needs-you first, with a usage runway', async () => {
    const { gather, renderBoard, transitions } = await import('../term/src/board.mjs')
    const { stripAnsi } = await import('../term/src/ansi.mjs')
    const now = 10_000_000
    const data = gather({
      cwd: '/p', now,
      terminal: [{ id: 't1', agent: 'claude', label: 'Claude Code', cwd: '/p', startedAt: now - 60e3 }, { id: 't2', agent: 'opencode', cwd: '/elsewhere', startedAt: now }],
      desktop: { sessions: [{ id: 'd1', label: 'Codex Review', agentId: 'codex', cwd: '/p/sub', state: 'working' }], usage: [{ provider: 'claude', label: 'Work', pct: 70, guardPct: 80, samples: [0, 5, 10].map(m => ({ t: now - (10 - m) * 60e3, pct: 60 + m })) }] },
      insight: () => ({ state: 'waiting', lastText: 'Your turn' })
    })
    expect(data.rows.map(r => r.id)).toEqual(['t1', 'd:d1'])
    expect(data.usage[0].runway).toBe(10)
    const text = stripAnsi(renderBoard(data, { cols: 100, rows: 30, cwd: '/p', now }))
    expect(text).toContain('Needs you')
    expect(text).toContain('sush handoff')
    expect(transitions(new Map([['t1', 'working']]), data.rows).map(r => r.id)).toEqual(['t1'])
  })

  it('plans a crew: tmux inside, new tmux session, or nothing to split with', async () => {
    const { parseCrew, planCrew } = await import('../term/src/crewcmd.mjs')
    const spec = parseCrew(['claude', 'codex', '--model', 'codex=gpt-6.1-sol', 'fix', 'the', 'test', '--board', '--dry-run'])
    expect(spec).toMatchObject({ agents: ['claude', 'codex'], models: { codex: 'gpt-6.1-sol' }, prompt: 'fix the test', board: true })
    expect(planCrew(spec, { env: { TMUX: '1' } }).kind).toBe('tmux-inside')
    expect(planCrew(spec, { env: {}, have: () => true }).kind).toBe('tmux-new')
    const none = planCrew(spec, { env: {}, have: () => false, platform: 'linux' })
    expect(none.kind).toBe('none')
    expect(none.panes).toHaveLength(3)
    expect(none.panes[1]).toContain("--model 'gpt-6.1-sol'")
  })

  it.skipIf(process.platform === 'win32')('returns the tmux error when crew panes cannot start', async () => {
    const { spawnSync } = await import('node:child_process')
    const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const entry = fileURLToPath(new URL('../term/bin/sush.mjs', import.meta.url))
    const dir = mkdtempSync(join(tmpdir(), 'sush-tmux-'))
    try {
      writeFileSync(join(dir, 'tmux'), '#!/bin/sh\nprintf "tmux-fixture:%s\\n" "$1"\nexit 7\n', { mode: 0o755 })
      for (const [tmux, firstCommand] of [['fixture', 'split-window'], ['', 'new-session']]) {
        const result = spawnSync(process.execPath, [entry, 'crew', 'claude', 'codex', '--board'], {
          encoding: 'utf8', timeout: 5000, env: { ...process.env, PATH: dir + ':' + process.env.PATH, TMUX: tmux, NO_COLOR: '1' }
        })
        expect(result.error).toBeUndefined()
        expect(result.stdout.match(/^tmux-fixture:.*$/gm)).toEqual(['tmux-fixture:' + firstCommand])
        expect(result.status).toBe(7)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('notifications ring the bell and wrap OSC for tmux', async () => {
    const { notification } = await import('../term/src/notify.mjs')
    expect(notification('Sush', 'Claude needs you', {})).toMatch(/^\x07\x1b\]9;Sush: Claude needs you\x07/)
    expect(notification('Sush', 'x', { TMUX: '1' })).toContain('\x1bPtmux;')
  })
})

describe('Sush Terminal effort', () => {
  it('passes effort in each CLI\'s own form and drops unknown levels', async () => {
    const { commandFor } = await import('../term/src/agents.mjs')
    expect(commandFor('claude', { model: 'claude-opus-5-5', effort: 'max', prompt: 'go' })).toEqual(['claude', '--model', 'claude-opus-5-5', '--effort', 'max', 'go'])
    expect(commandFor('codex', { model: 'gpt-6.1-sol', effort: 'xhigh' })).toEqual(['codex', '--model', 'gpt-6.1-sol', '-c', "model_reasoning_effort='xhigh'"])
    expect(commandFor('claude', { effort: 'ludicrous' })).toEqual(['claude'])
    expect(commandFor('gemini', { effort: 'high' })).toEqual(['gemini'])
  })
  it('ctrl+e cycles effort per agent; crew takes --effort agent=level', async () => {
    const { reduce } = await import('../term/src/app.mjs')
    let st = { agent: 'claude', models: {}, efforts: {}, input: '', history: [], overlay: null }
    st = reduce(st, 'ctrl+e'); expect(st.efforts.claude).toBe('low')
    st = reduce(st, 'ctrl+e'); expect(st.efforts.claude).toBe('medium')
    const { parseCrew, planCrew } = await import('../term/src/crewcmd.mjs')
    const spec = parseCrew(['claude', 'codex', '--effort', 'claude=max', 'ship', 'it'])
    expect(spec.efforts).toEqual({ claude: 'max' })
    expect(planCrew(spec, { env: {}, have: () => false, platform: 'linux' }).panes[0]).toContain("--effort 'max'")
  })
})

describe('permission modes in the CLI', () => {
  it('puts the flag right after the command, never in the prompt', async () => {
    const { commandFor } = await import('../term/src/agents.mjs')
    expect(commandFor('claude', { permission: 'plan', prompt: 'hi' })).toEqual(['claude', '--permission-mode', 'plan', 'hi'])
    expect(commandFor('codex', { permission: 'full', resume: true })).toEqual(['codex', 'resume', '--last', '--dangerously-bypass-approvals-and-sandbox'])
    expect(commandFor('gemini', { permission: 'edits' })).toEqual(['gemini', '--approval-mode', 'auto_edit'])
    expect(commandFor('opencode', { permission: 'plan' })).toEqual(['opencode'])
    expect(commandFor('claude', { permission: '; rm -rf /' })).toEqual(['claude'])
  })
})

describe('unified hand-off', () => {
  it('keeps the latest ask and reply, then earlier asks newest-first, under budget', async () => {
    const { buildHandoffBrief } = await import('../src/renderer/src/lib/handoffBrief.mjs')
    const items = []
    for (let i = 1; i <= 30; i++) items.push({ role: 'user', text: `ask ${i} ` + 'x'.repeat(250) }, { role: 'assistant', text: `reply ${i}` })
    const brief = buildHandoffBrief({ fromLabel: 'Codex', cwd: '/p', items, git: { branch: 'main', dirty: 2 }, maxChars: 3000 })
    expect(brief.length).toBeLessThanOrEqual(3000)
    expect(brief).toContain('## Latest ask\nask 30')
    expect(brief).toContain('reply 30')
    expect(brief).toContain('on main, 2 changed files')
    expect(brief.indexOf('ask 29')).toBeLessThan(brief.indexOf('ask 28'))
    expect(brief).not.toContain('ask 1 ')
    expect(brief.endsWith('before making large changes.')).toBe(true)
  })

  it('falls back to the terminal tail and writes the brief inside the project', async () => {
    const { mkdtempSync, readFileSync, existsSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { prepareHandoff } = await import('../term/src/handoff.mjs')
    const cwd = mkdtempSync(join(tmpdir(), 'sush-ho-'))
    const env = { HOME: cwd }
    const prep = prepareHandoff({ to: 'claude', from: 'gemini', cwd, env, tail: 'npm test\n3 failing', git: null })
    expect(prep.ok).toBe(true)
    expect(prep.file.startsWith(join(cwd, '.sush', 'handoffs'))).toBe(true)
    expect(readFileSync(join(cwd, '.sush', 'handoffs', '.gitignore'), 'utf8')).toBe('*\n')
    expect(readFileSync(prep.file, 'utf8')).toContain('3 failing')
    expect(prep.pointer).toMatch(/^Read the hand-off brief at \.sush\/handoffs\/.+-gemini-to-claude\.md/)
    expect(existsSync(prep.file)).toBe(true)
    expect(prepareHandoff({ to: 'claude', cwd, env, git: null }).ok).toBe(false)
  })
})
