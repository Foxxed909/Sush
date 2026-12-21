import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPromptQueue } from '../src/renderer/src/lib/promptQueue.js'
import { findAgentProcess, hasAgentProcess, processAlive } from '../src/main/agent-process.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function setup() {
  const tab = { id: 'a', agentId: 'codex', status: 'new' }
  const shell = { id: 's', agentId: 'shell', status: 'running' }
  const ready = vi.fn(async () => false)
  const send = vi.fn()
  const hold = vi.fn()
  const queue = createPromptQueue({ lookup: id => id === tab.id ? tab : shell, ready, send, hold })
  return { queue, tab, shell, ready, send, hold }
}

it('holds prompts after PTY startup until the agent is live, then sends each in order', async () => {
  const { queue, tab, shell, ready, send } = setup()
  queue.enqueue(tab, 'first')
  queue.enqueue(tab, 'second')
  queue.enqueue(shell, 'pwd')
  await vi.advanceTimersByTimeAsync(500)
  expect(send.mock.calls).toEqual([['s', { text: 'pwd', submit: true }]])
  expect(ready).not.toHaveBeenCalled()
  tab.status = 'running'
  queue.enqueue(tab, 'third', false)
  await vi.advanceTimersByTimeAsync(8000)
  expect(send).toHaveBeenCalledTimes(1)
  ready.mockResolvedValue(true)
  await vi.advanceTimersByTimeAsync(1500)
  expect(send.mock.calls.slice(1)).toEqual([
    ['a', { text: 'first', submit: true }],
    ['a', { text: 'second', submit: true }],
    ['a', { text: 'third', submit: false }]
  ])
  expect(vi.getTimerCount()).toBe(0)
})

it('recovers unsent messages on timeout even with an outstanding probe', async () => {
  const { queue, tab, ready, send, hold } = setup()
  tab.status = 'running'
  const probe = Promise.withResolvers()
  ready.mockReturnValue(probe.promise)
  queue.enqueue(tab, 'one')
  queue.enqueue(tab, 'two')
  await vi.advanceTimersByTimeAsync(20001)
  expect(hold).toHaveBeenCalledWith(tab.id, ['one', 'two'])
  probe.resolve(true)
  await vi.advanceTimersByTimeAsync(1)
  expect(send).not.toHaveBeenCalled()
})

it('cancels pending probes and rejects late replies after close or identity change', async () => {
  const { queue, tab, ready, send, hold } = setup()
  tab.status = 'running'
  const probe = Promise.withResolvers()
  ready.mockReturnValue(probe.promise)
  queue.enqueue(tab, 'old')
  await vi.advanceTimersByTimeAsync(1)
  queue.cancel(tab.id)
  queue.enqueue(tab, 'new')
  queue.clear()
  probe.resolve(true)
  await vi.advanceTimersByTimeAsync(21000)
  expect(send).not.toHaveBeenCalled()
  expect(hold).not.toHaveBeenCalled()
})

it('checks provider and ancestry across wrappers and ignores unrelated startup commands', () => {
  const session = { agentId: 'codex', pid: 7 }
  const wrapper = { pid: 8, parentPid: 7, name: 'cmd.exe' }
  const other = { pid: 9, parentPid: 23, name: 'codex.exe' }
  const init = { pid: 10, parentPid: 8, name: 'node.exe', command: 'node.exe init.js --title codex' }
  expect(hasAgentProcess(session, [wrapper, other, init])).toBe(false)
  expect(hasAgentProcess(session, [wrapper, { ...init, command: 'node /projects/codex/setup.js' }])).toBe(false)
  expect(hasAgentProcess(session, [wrapper, { ...other, parentPid: 8 }])).toBe(true)
  expect(hasAgentProcess(session, [wrapper, { ...init, command: 'node.exe C:\\npm\\@openai\\codex\\bin\\codex.js' }])).toBe(true)
  expect(hasAgentProcess({ ...session, agentId: 'custom-test', bootCommand: 'mytool --continue' },
    [{ pid: 8, parentPid: 7, name: 'mytool' }])).toBe(true)
})

it('requires an explicit true and retains the whole queue if delivery fails', async () => {
  const { queue, tab, ready, send, hold } = setup()
  tab.status = 'running'
  ready.mockResolvedValueOnce({ ok: true }).mockResolvedValue(true)
  send.mockRejectedValue(new Error('disconnected'))
  queue.enqueue(tab, 'keep')
  queue.enqueue(tab, 'both')
  await vi.advanceTimersByTimeAsync(1)
  expect(send).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(800)
  expect(hold).toHaveBeenCalledWith('a', ['keep', 'both'])
  expect(vi.getTimerCount()).toBe(0)
})

it('returns the matching agent PID and treats only missing processes as gone', () => {
  const session = { agentId: 'claude', pid: 7 }
  expect(findAgentProcess(session, [{ pid: 8, parentPid: 7, name: 'claude.exe' }])).toBe(8)
  expect(findAgentProcess(session, [{ pid: 8, parentPid: 99, name: 'claude.exe' }])).toBeNull()
  const fail = code => () => { throw Object.assign(new Error(code), { code }) }
  expect(processAlive(8, () => true)).toBe(true)
  expect(processAlive(8, fail('EPERM'))).toBe(true)
  expect(processAlive(8, fail('ESRCH'))).toBe(false)
  expect(processAlive(null, () => true)).toBe(false)
})

it('rejects unrelated Node projects and script arguments even under the right shell', () => {
  const session = { pid: 7, agentId: 'codex' }
  const node = { pid: 8, parentPid: 7, name: 'node' }
  for (const command of [
    'node /projects/codex/index.js',
    'node /projects/codex/bin/cli.js',
    'node /projects/codex.js',
    'node /projects/@openai/codex/index.js',
    'node app.js --input /npm/@openai/codex/bin/codex.js'
  ]) expect(findAgentProcess(session, [{ ...node, command }]), command).toBeNull()
})

it.each([
  ['codex', 'C:\\Program Files\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'],
  ['claude', '/opt/node_modules/@anthropic-ai/claude-code/cli.js'],
  ['gemini', '/opt/node_modules/@google/gemini-cli/dist/index.js'],
  ['opencode', '/opt/node_modules/opencode-ai/bin/opencode']
])('recognizes the %s package entry point in split process arguments', (agentId, script) => {
  const node = { pid: 8, parentPid: 7, name: 'node.exe', command: 'node.exe', params: '"' + script + '" --resume' }
  expect(findAgentProcess({ pid: 7, agentId }, [node])).toBe(8)
})

it('keeps queued text for manual recovery on restart and ignores the old readiness reply', async () => {
  const { tab, queue, ready, send, hold } = setup()
  tab.status = 'running'
  tab.unsent = ['earlier']
  const probe = Promise.withResolvers()
  ready.mockReturnValue(probe.promise)
  queue.enqueue(tab, 'first')
  queue.enqueue(tab, 'second', false)
  await vi.advanceTimersByTimeAsync(1)
  expect(queue.restartDrafts(tab)).toEqual(['earlier', 'first', 'second'])
  probe.resolve(true)
  await vi.advanceTimersByTimeAsync(21000)
  expect(send).not.toHaveBeenCalled()
  expect(hold).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('only recovers the unsent remainder of a partially drained queue', async () => {
  const { tab, queue, ready, send } = setup()
  tab.status = 'running'
  ready.mockResolvedValue(true)
  queue.enqueue(tab, 'sent')
  queue.enqueue(tab, 'pending')
  await vi.advanceTimersByTimeAsync(1)
  expect(send).toHaveBeenCalledTimes(1)
  expect(queue.restartDrafts(tab)).toEqual(['pending'])
  expect(queue.restartDrafts(tab)).toEqual([])
})

it('agent match skips runtime options before the package entry point', () => {
  const session = { agentId: 'codex', pid: 7 }
  const proc = command => [{ pid: 8, parentPid: 7, name: 'node', command }]
  expect(findAgentProcess(session, proc('/usr/bin/node --no-warnings /usr/lib/node_modules/@openai/codex/bin/codex.js'))).toBe(8)
  expect(findAgentProcess(session, proc('/usr/bin/node --max-old-space-size=8192 /usr/lib/node_modules/@openai/codex/bin/codex.js --model x'))).toBe(8)
  expect(findAgentProcess(session, proc('/usr/bin/node --no-warnings /projects/codex/index.js'))).toBeNull()
})

it('agent match skips options whose value is the next argument (#46)', () => {
  const session = { agentId: 'codex', pid: 7 }
  const script = '/usr/lib/node_modules/@openai/codex/bin/codex.js'
  const run = params => findAgentProcess(session, [{ pid: 8, parentPid: 7, name: 'node', command: 'node', params }])
  expect(run('-r dotenv/config ' + script)).toBe(8)
  expect(run('--import tsx --enable-source-maps ' + script)).toBe(8)
  expect(run('--require="C:/x y/hook.js" ' + script)).toBe(8)
  expect(run(`--require "/x y/hook.js" "${script}"`)).toBe(8)
  expect(run('/project/index.js ' + script)).toBeNull()
  expect(run('-r ' + script)).toBeNull()
})
