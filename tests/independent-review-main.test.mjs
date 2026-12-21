// Regressions from an independent review that need the main process mocked.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const state = vi.hoisted(() => ({ bins: {}, vault: null, userData: '', events: [] }))
vi.mock('electron', () => ({ app: { getPath: () => state.userData }, shell: {}, safeStorage: {} }))
vi.mock('../src/main/users.js', () => ({
  getActiveUser: () => ({ id: 'u1' }), activeUserEnv: () => ({}), userHomeDir: () => state.userData,
  linkProvider: vi.fn(), activateUserViaProvider: vi.fn()
}))
vi.mock('../src/main/exec.js', () => ({ resolveExecutable: n => state.bins[n] || null, shimSpawnSpec: (file, args) => ({ file, args }) }))
vi.mock('../src/main/oauth/tokenStore.js', () => ({ getToken: () => state.vault, saveToken: vi.fn(), encryptionAvailable: () => true }))
vi.mock('../src/main/oauth/config.js', () => ({ getOauthConfig: () => ({ github: { clientId: 'client' }, google: {} }) }))
vi.mock('../src/main/oauth/events.js', () => ({ emitOauthEvent: e => state.events.push(e) }))
vi.mock('../src/main/oauth/github-cli-auth.js', () => ({ syncGitHubCliToken: async () => ({ ok: false }) }))

import { setClaudePanelSender, startClaudePanelRun, stopClaudePanelRun } from '../src/main/claudePanel.js'
import { clearGitHubCache, getGitHubStatus } from '../src/main/github-api.js'
import { cancelGitHubFlow, startGitHubFlow } from '../src/main/oauth/github.js'
import { addAccount, peekNextAccount, setAccountUsage, switchAccount } from '../src/main/accounts.js'

state.userData = mkdtempSync(join(tmpdir(), 'sush-review-main-'))
afterAll(() => rmSync(state.userData, { recursive: true, force: true }))
const script = (name, body) => {
  const file = join(state.userData, name)
  writeFileSync(file, `#!${process.execPath}\n${body}`)
  chmodSync(file, 0o755)
  state.bins[name] = file
}
const until = async check => { for (let i = 0; i < 200 && !check(); i++) await new Promise(r => setTimeout(r, 25)) }
afterEach(() => { vi.unstubAllGlobals(); state.vault = null; state.events.length = 0; clearGitHubCache() })

describe.runIf(process.platform !== 'win32')('Claude panel runs', () => {
  let events
  beforeEach(() => { events = []; setClaudePanelSender(e => events.push(e)) })

  it('a stopped run cannot end or speak for the one that replaced it', async () => {
    script('claude', `
      const say = o => console.log(JSON.stringify(o))
      let p = ''
      process.stdin.on('data', d => { p += d }).on('end', () => {
        if (p === 'first') {
          process.on('SIGTERM', () => setTimeout(() => { say({ type: 'assistant', message: { content: [{ type: 'text', text: 'STALE' }] } }); process.exit(1) }, 100))
          say({ type: 'system', subtype: 'init', session_id: 'a' })
          setInterval(() => {}, 1000)
        } else setTimeout(() => say({ type: 'result', subtype: 'success', session_id: 'b' }), 600)
      })`)
    expect(startClaudePanelRun({ panelId: 'p', prompt: 'first' }).ok).toBe(true)
    await until(() => events.some(e => e.kind === 'init'))
    stopClaudePanelRun({ panelId: 'p' })
    events.length = 0
    expect(startClaudePanelRun({ panelId: 'p', prompt: 'second' }).ok).toBe(true)
    await until(() => events.some(e => e.kind === 'done'))
    expect(events).toEqual([expect.objectContaining({ kind: 'done', ok: true, sessionId: 'b' })])
  })

  it('survives a CLI that exits without reading a large prompt', async () => {
    script('claude', 'process.stderr.write("not signed in"); process.exit(3)')
    expect(startClaudePanelRun({ panelId: 'q', prompt: 'x'.repeat(4_000_000) }).ok).toBe(true)
    await until(() => events.length)
    expect(events).toEqual([expect.objectContaining({ kind: 'done', ok: false, error: 'not signed in' })])
  })
})

describe('account rotation', () => {
  it('prefers a never-checked account to one known to be used up', () => {
    const user = 'a1b2c3d4'
    const spent = addAccount(user, 'claude', 'Spent').slotId
    const unchecked = addAccount(user, 'claude', 'Unchecked').slotId
    expect(setAccountUsage(user, 'claude', spent, { sessionPct: 100, weekPct: 40 }).ok).toBe(true)
    switchAccount(user, 'claude', 'default')
    expect(peekNextAccount(user, 'claude')?.id).toBe(unchecked)
  })
})

describe('GitHub', () => {
  it.runIf(process.platform !== 'win32')('falls back to the stored token when the gh login is revoked', async () => {
    script('gh', 'console.log("revoked")')
    state.vault = 'good'
    vi.stubGlobal('fetch', vi.fn(async (url, { headers }) => headers.Authorization === 'Bearer good'
      ? new Response('{"login":"me"}', { status: 200 }) : new Response('{}', { status: 401 })))
    expect(await getGitHubStatus()).toMatchObject({ connected: false })
    expect(await getGitHubStatus()).toMatchObject({ connected: true, source: 'device', login: 'me' })
  })

  it('honours a cancel while the device code is still being fetched', async () => {
    let reply
    vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { reply = resolve })))
    const started = startGitHubFlow({ mode: 'link', userId: 'u1' })
    cancelGitHubFlow()
    reply({ json: async () => ({ device_code: 'd', user_code: 'U', verification_uri: 'v', interval: 5 }) })
    const result = await started
    cancelGitHubFlow()
    expect(result.ok).toBe(false)
    expect(state.events.some(e => e.phase === 'device-code')).toBe(false)
  })
})
