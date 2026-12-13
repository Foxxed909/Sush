import { afterEach, expect, it, vi } from 'vitest'
import { splitActions } from '../src/renderer/src/lib/seduciaSafety.js'
import { streamAgentCli } from '../src/renderer/src/lib/ai.js'
import { applyAction } from '../src/renderer/src/lib/seduciaActions.js'
import { activeThread, claimApproval, __resetSeduciaThreads } from '../src/renderer/src/lib/seduciaThreads.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('holds the dependent tail in order', () => {
  const actions = ['status', 'run', 'read-output', 'launch'].map(type => ({ type }))
  expect(splitActions(actions)).toEqual({ immediate: actions.slice(0, 1), gated: actions.slice(1) })
})

it('reports unsupported actions', async () => {
  expect((await applyAction({ type: 'bogus' }, {})).text).toContain('bogus')
})

it('cancels only the matching request and prevents provider fallback', async () => {
  const pending = new Map()
  const seduciaCli = vi.fn(({ requestId }) => new Promise(resolve => pending.set(requestId, resolve)))
  const cancelSeducia = vi.fn(id => pending.get(id)({ ok: false }))
  vi.stubGlobal('window', { sush: { seduciaCli, cancelSeducia } })
  const a = new AbortController()
  const first = streamAgentCli([], { tabs: [], signal: a.signal }).next()
  const second = streamAgentCli([], { tabs: [] }).next()
  expect(pending.size).toBe(2)
  a.abort()
  expect((await first).done).toBe(true)
  pending.get([...pending.keys()][1])({ ok: true, text: 'second' })
  expect((await second).value).toBe('second')
  expect(seduciaCli).toHaveBeenCalledTimes(2)
})

function setup() {
  vi.useFakeTimers()
  let data
  vi.stubGlobal('localStorage', { getItem: () => data, setItem: (_, v) => { data = v } })
  const entry = { id: 1, context: 'workspace', text: 'Run', approvals: [{ status: null }] }
  __resetSeduciaThreads({ activeId: 'a', threads: [{ id: 'a', log: [entry], ai: [] }] })
  return entry
}

it('rejects stale requests, duplicate clicks and replay after immediate reload', () => {
  const entry = setup()
  expect(claimApproval('a', entry, true, 'other')).toBe(false)
  expect(claimApproval('a', { ...entry }, true, 'workspace')).toBe(false)
  expect(claimApproval('a', entry, true, 'workspace')).toBe(true)
  expect(claimApproval('a', entry, true, 'workspace')).toBe(false)
  __resetSeduciaThreads()
  const recovered = activeThread().log[0]
  expect(recovered.approvals[0].status).toBe('unknown')
  expect(claimApproval('a', recovered, true, 'workspace')).toBe(false)
})

it('fails closed when the decision cannot be saved', () => {
  const entry = setup()
  localStorage.setItem = () => { throw new Error('quota') }
  expect(() => claimApproval('a', entry, true, 'workspace')).toThrow('quota')
  expect(activeThread().log[0].approvals[0].status).toBeNull()
})

it('rejects a bad command before dispatch and names the argument', async () => {
  const onRun = vi.fn()
  expect((await applyAction({ type: 'run', input: [] }, { onRun })).text).toContain('run.input')
  expect(onRun).not.toHaveBeenCalled()
})
