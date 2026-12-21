import { execFileSync } from 'node:child_process'
import { pidAlive } from './crew.mjs'

// Pane numbers are local to one tmux server. Never connect to a socket
// supplied by the registry, or follow a pane into another session.
export function paneRef(env = process.env) {
  const match = env.TMUX?.match(/,(\d+),(\d+)$/)
  return match && /^%\d+$/.test(env.TMUX_PANE)
    ? { server: match[1], session: '$' + match[2], id: env.TMUX_PANE } : null
}

export function focusPane(row, { env = process.env, run = execFileSync, alive = pidAlive } = {}) {
  if (!row) return 'No session selected.'
  if (row.source === 'desktop') return 'Open this session in the Sush desktop app.'
  if (row.ended) return 'This session has ended.'
  const here = paneRef(env)
  if (!here) return 'Open the board inside tmux to jump to a pane.'
  const pane = row.pane
  if (!pane || !/^%\d+$/.test(pane.id) || pane.server !== here.server) return 'No linked pane on this tmux server.'
  if (pane.id === here.id || !Number.isSafeInteger(row.wrapperPid) || row.wrapperPid <= 0 || !alive(row.wrapperPid)) return 'This session is no longer available.'
  const tmux = args => run('tmux', args, { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] })
  try {
    const list = tmux(['list-panes', '-s', '-t', here.session, '-F', '#{pane_id} #{window_id} #{pane_dead}'])
    const target = list.split('\n').map(line => line.split(' ')).find(([id, , dead]) => id === pane.id && dead === '0')
    if (!target) return 'Pane closed or outside this tmux session.'
    tmux(['select-window', '-t', here.session + ':' + target[1], ';', 'select-pane', '-t', pane.id])
    return ''
  } catch {
    return 'Could not focus that tmux pane. Refresh and try again.'
  }
}
