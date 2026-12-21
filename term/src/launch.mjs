import { paneRef } from './pane.mjs'
import { spawn } from 'node:child_process'
import { constants } from 'node:os'
import { agentById, commandFor } from './agents.mjs'
import { newId, register, update } from './crew.mjs'
import { resolveWinShim, winCommandLine } from './winquote.mjs'

// Start an agent in this terminal and put it in the crew registry, so
// `sush board` and the desktop app can see it. Resolves with the exit code.
export function launchAgent({ agent, model = null, effort = null, permission = null, prompt = '', resume = false, cwd = process.cwd(), crewId = null, handoffFrom = null, env = process.env }) {
  const def = agentById(agent)
  const argv = commandFor(agent, { model, prompt, resume, effort, permission })
  if (!def || !argv) return Promise.resolve({ code: 1, error: `unknown agent: ${agent}` })
  return new Promise(resolve => {
    let child
    try {
      // npm shims are .cmd files, which need cmd.exe; its line is quoted here
      // because shell: true joins arguments with bare spaces.
      child = process.platform === 'win32'
        ? spawn(winCommandLine(argv, resolveWinShim(argv[0], env)), { stdio: 'inherit', cwd, env, shell: true })
        : spawn(argv[0], argv.slice(1), { stdio: 'inherit', cwd, env })
    } catch (e) {
      resolve({ code: 1, error: e.message }); return
    }
    const id = newId()
    const record = {
      id, agent, label: def.label, model: model || null, effort: effort || null, permission: permission || null, cwd, pid: child.pid, wrapperPid: process.pid, pane: paneRef(env),
      crewId, handoffFrom, resume, prompt: String(prompt || '').split('\n')[0].slice(0, 160)
    }
    // The registry is a convenience: the agent runs even if it can't be written.
    try { register(record, env) } catch {}
    const done = (code, error) => {
      update(id, { endedAt: Date.now(), exitCode: code ?? null }, env)
      resolve({ code: code ?? 0, error, id })
    }
    child.on('exit', (code, signal) => done(code ?? 128 + (constants.signals[signal] || 1)))
    child.on('error', e => done(1, e.message))
  })
}
