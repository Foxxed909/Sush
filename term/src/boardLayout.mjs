import { homedir } from 'node:os'
import { basename, sep } from 'node:path'
import { background, bold, padEnd, paint, truncate, width } from './ansi.mjs'
import { ACCENT, logoLines } from './logo.mjs'
import { agentById, modelLabel, AGENTS } from './agents.mjs'
import { clean, filters, initialBoard, boardView } from './boardView.mjs'
import { runwayLabel } from '../../src/renderer/src/lib/usageRunway.mjs'

const ink = '#f8eef5', soft = '#cebcca', dim = '#af96ac', line = '#60354e'
const pink = '#ff99c3', gold = '#ffd084', mint = '#72dcbc'
const tones = {
  waiting: [gold, 'Needs you'], limit: ['#ffab79', 'Limit'], error: ['#ff7d91', 'Stopped'],
  working: [pink, 'Working'], running: ['#b7bbff', 'Running'], idle: [dim, 'Idle'], done: [mint, 'Done']
}
const tint = s => paint(dim, s)
const rule = size => paint(line, '─'.repeat(Math.max(0, size)))
const fit = (s, n) => padEnd(truncate(s, n), n)
const pathLabel = p => {
  const home = homedir()
  return clean(p && (p === home || p.startsWith(home + sep)) ? '~' + p.slice(home.length) : p)
}
const origin = r => r.source === 'desktop' ? 'Desktop' : r.pane ? 'tmux ' + clean(r.pane.id) : 'Terminal'
const model = r => clean(r.model ? modelLabel(r.agent, r.model) : 'Default')
const age = (r, now) => {
  const s = Math.max(0, Math.round((now - (r.since || now)) / 1000))
  return s < 60 ? s + 's' : s < 3600 ? Math.floor(s / 60) + 'm' : Math.floor(s / 3600) + 'h'
}
const pair = (left, right, size) => width(right) + 2 >= size ? truncate(left, size)
  : fit(left, size - width(right) - 1) + ' ' + right

// One row per agent. Only expand the header and session details when the
// remaining viewport can still show a useful slice of the crew.
export function layout({ cols, rows: h, state }, accounts) {
  const side = cols >= 100 && h >= 19 ? Math.min(46, Math.floor(cols * 0.34)) : 0
  const logo = h >= 25 && cols >= 80
  const header = h < 4 ? 0 : (logo ? 3 : 1) + Number(h >= 8) + Number(h >= 25) + Number(h >= 10)
  const footer = Number(h >= 2) + Number(h >= 25) + Number(h >= 5 && !!(state.edit || state.message || state.query))
  const detail = side || h < 11 ? 0 : (h >= 16 ? 3 : 1) + Number(accounts > 0 && h >= 16)
  return { side, logo, detail, capacity: Math.max(1, h - header - footer - detail) }
}

function tabs(counts, filter, cols) {
  const tab = (name, compact) => {
    const text = ' ' + name + ' ' + counts[name] + ' '
    if (filter === name) return background(ACCENT, paint('#190d18', bold('[' + text.trim() + ']')))
    return paint(name === 'Attention' && counts[name] ? gold : soft, compact ? text.trim() : text)
  }
  for (const short of [false, true]) {
    const bar = filters.map(name => tab(name, short)).join(short ? ' ' : '  ')
    if (width(bar) <= cols) return bar
  }
  return tab(filter) + tint('  Tab cycle')
}

function tableLine(row, size, selected, now, all) {
  const header = !row
  const [colour, status] = tones[row?.state] || tones.idle
  if (size < 25) {
    if (header) return tint('  SESSION    STATE')
    return (selected ? '› ' : '  ') + fit(clean(row.label), Math.max(1, size - 12)) + ' ' + paint(colour, status)
  }
  const a = agentById(row?.agent)
  const where = header ? '' : all ? basename(row.cwd || '') : model(row)
  const ageSize = size >= 38 ? 6 : 0
  const sourceSize = size >= 49 ? 10 : 0
  const middle = size >= 62 ? Math.min(21, size - 48) : 0
  const labelSize = size - ageSize - sourceSize - middle - 13
  const marker = selected ? paint(ACCENT, '› ') : '  '
  const icon = row?.pinned ? paint(gold, '★') : paint(a?.colour || dim, a?.glyph || '·')
  let s = header ? tint(fit('    SESSION', labelSize)) :
    marker + icon + ' ' + paint(selected ? pink : ink, fit(clean(row.label), labelSize - 5)) + ' '
  s += header ? tint(fit('STATUS', 13)) : paint(colour, fit('● ' + status, 13))
  if (middle) s += header ? tint(fit(all ? 'PROJECT' : 'MODEL', middle)) : paint(soft, fit(clean(where), middle - 1)) + ' '
  if (sourceSize) s += tint(header ? fit('SOURCE', sourceSize) : fit(origin(row), sourceSize))
  if (ageSize) s += tint((header ? 'AGE' : age(row, now)).padStart(ageSize - 1) + ' ')
  return selected ? background('#432037', s) : s
}

function wrap(value, size, limit) {
  const result = []
  let rest = clean(value).replace(/ +/g, ' ')
  while (rest && result.length < limit) {
    if (width(rest) <= size || result.length === limit - 1) { result.push(truncate(rest, size)); break }
    const head = truncate(rest, size + 1).slice(0, -1)
    const cut = head.lastIndexOf(' ') > 0 ? head.lastIndexOf(' ') : head.length
    result.push(rest.slice(0, cut))
    rest = rest.slice(cut).trimStart()
  }
  return result
}

function usageLine(u, size) {
  const pct = u.pct ?? '—'
  const guard = u.guardPct ?? 80
  const count = size > 44 ? 15 : 9
  const meter = Array.from({ length: count }, (_, i) => i === Math.floor(count * guard / 100)
    ? paint(gold, '┃') : i < Math.round(count * pct / 100) ? paint(ACCENT, '█') : paint(line, '░')).join('')
  const label = clean(u.providerLabel || u.provider || '') + ' ' + clean(u.label)
  return pair(paint(soft, truncate(label.trim(), Math.max(3, size - count - 9))), meter + ' ' + paint(ink, (pct + '%').padStart(4)), size)
}
function forecast(u) {
  const eta = runwayLabel(u.runway, u.guardPct ?? 80)
  if (u.runway == null || u.runway > 15) return tint(eta)
  const other = AGENTS.find(a => a.id !== u.provider)?.id || 'codex'
  return paint(gold, eta) + paint(pink, '  sush handoff ' + other)
}

function panel(row, usage, size, height, now) {
  if (!row) return []
  const a = agentById(row.agent)
  const [colour, status] = tones[row.state] || tones.idle
  const out = [paint(pink, bold(truncate(clean(row.label), size))),
    paint(colour, '● ' + status) + tint('  ·  ' + age(row, now)), '',
    tint('Agent    ') + paint(ink, clean(a?.label || row.agent)),
    tint('Model    ') + paint(soft, model(row)),
    tint('Source   ') + paint(soft, origin(row)),
    tint('Folder   ') + paint(soft, pathLabel(row.cwd))]
  const meters = []
  if (usage.length) {
    meters.push(rule(size), tint('USAGE'))
    for (const u of usage) {
      if (meters.length >= height - 10) break
      meters.push(usageLine(u, size))
      if (u.runway != null) meters.push(forecast(u))
    }
  }
  if (height >= 12) {
    out.push('', tint('LAST OUTPUT'))
    if (row.last) out.push(...wrap(row.last, size, Math.max(1, height - meters.length - out.length - 1)).map(s => paint(ink, s)))
    else out.push(tint(row.ended ? 'Session ended.' : 'No output available.'))
  }
  if (meters.length <= 2) meters.length = 0
  while (out.length + meters.length < height) out.push('')
  return out.concat(meters)
}

const help = [
  '↑ ↓ / k j     Move selection', 'PgUp PgDn     Move one page', 'Home End      First or last',
  'Enter         Focus tmux pane', 'Tab ⇧Tab      Cycle filters', 'n             Attention / all',
  '/             Search', 'Esc           Clear search', 'p             Pin or unpin',
  'e             Rename here', 'Ctrl+U        Clear edit', 'a             Switch folders',
  'r             Refresh', 'q             Quit board'
]
function hints(cols, state) {
  if (state.help) return paint(pink, '  ↑↓ scroll   Esc back')
  if (state.edit) return tint(cols < 40 ? '  ↵ apply  Esc cancel' : '  Enter apply  Esc cancel  Ctrl+U clear')
  const items = ['↑↓ move', 'Enter jump', '/ search', 'p pin', 'n attention', 'Tab filter', 'e name', 'a scope']
  const end = cols < 31 ? 'q quit' : '? keys  q quit'
  while (items.length && width(items.join('  ') + end) + 6 > cols) items.pop()
  return '  ' + [...items, ...end.split('  ')].map(h => {
    const [key, label] = h.split(' ')
    return paint(pink, key) + tint(' ' + label)
  }).join('  ')
}

export function renderBoard(data, opts = {}) {
  const { cols = 100, rows: h = 30, cwd = process.cwd(), all = false, now = Date.now(), snapshot = false } = opts
  const state = opts.state || { ...initialBoard(), selectedId: opts.selectedId, filter: opts.attention ? 'Attention' : 'All' }
  const { rows, index, counts, selected } = data.counts ? data : boardView(data.rows, state)
  const usage = [...(data.usage || [])].sort((a, b) => (a.runway ?? Infinity) - (b.runway ?? Infinity))
  const { side, logo, detail, capacity } = layout({ cols, rows: h, state }, usage.length)
  const size = cols - side - 4
  const lines = []
  const scope = all ? 'All folders' : pathLabel(cwd)
  if (snapshot) {
    lines.push('  Crew board  ·  ' + scope, '  ' + tableLine(null, cols - 4, false, now, all))
    for (const row of rows) {
      lines.push('  ' + tableLine(row, cols - 4, false, now, all))
      if (row.last) lines.push('      ' + clean(row.last))
    }
    if (!rows.length) lines.push('  No agents here yet.')
    for (const u of usage) {
      lines.push('  ' + usageLine(u, cols - 4))
      if (u.runway != null) lines.push('  ' + forecast(u))
    }
    return lines.map(s => truncate(s, cols)).join('\n')
  }
  const offset = Math.max(0, Math.min(Math.floor(index / capacity) * capacity, rows.length - capacity))
  const range = rows.length > capacity && cols >= 68 ? (offset + 1) + '–' + Math.min(offset + capacity, rows.length) + ' of ' + rows.length + '  ·  ' : ''
  const pos = rows.length ? range + (index + 1) + '/' + rows.length : '0/0'
  const live = data.desktopOn ? 'Desktop connected' : 'Terminal'
  if (logo) {
    const mark = logoLines()
    lines.push('  ' + mark[0],
      pair('  ' + mark[1] + '    ' + paint(ink, bold('Crew board')) + tint('   ' + scope), paint(mint, '● ') + tint(live), cols - 2),
      '  ' + mark[2])
  } else if (h >= 4) lines.push('  ' + pair(paint(pink, bold('SUSH')) + paint(ink, '  Crew board') + tint('  ' + scope), tint(pos), cols - 4))
  if (h >= 8) {
    const barWidth = cols - 4 - (logo ? width(pos) + 1 : 0)
    lines.push('  ' + pair(tabs(counts, state.filter, barWidth), logo ? tint(pos) : '', cols - 4))
  }
  if (h >= 25) lines.push('  ' + rule(cols - 4))
  const right = side ? panel(selected, usage, side - 4, capacity, now) : []
  const join = (left, extra) => '  ' + fit(left, size) + (side ? paint(line, '│') + '  ' + truncate(extra || '', side - 4) : '')
  if (h >= 10) lines.push(join(tableLine(null, size, false, now, all), tint('SESSION DETAILS')))
  const page = rows.slice(offset, offset + capacity)
  const extra = page.length * 2 <= capacity && rows.length === page.length && page.some(r => r.last)
  const list = []
  for (const row of page) {
    list.push(tableLine(row, size, row === selected, now, all))
    if (extra) {
      list.push('    ' + tint(truncate(clean(row.last) || pathLabel(row.cwd), size - 5)))
      if (page.length * 3 <= capacity) list.push('')
    }
  }
  if (!rows.length) {
    list.push(paint(pink, state.query ? 'No matching sessions' : state.filter === 'All' ? 'No agents here yet' : 'No sessions in this filter'))
    list.push(tint(state.query ? 'Esc clears search' : state.filter === 'All' ? 'Try sush crew claude codex --board' : 'Tab changes the filter'))
  }
  for (let i = 0; i < capacity; i++) lines.push(join(list[i] || '', right[i]))
  if (detail) {
    if (detail >= 3) lines.push('  ' + rule(cols - 4))
    lines.push(selected ? '  ' + paint(pink, clean(selected.label)) + tint('  ·  ' + origin(selected) + '  ·  ' + model(selected) + '  ·  ' + pathLabel(selected.cwd)) : '')
    if (detail >= 3) lines.push(selected?.last ? '  ' + paint(soft, clean(selected.last)) : '')
    if (detail === 4) {
      const u = usage[0]
      const forecastHint = forecast(u)
      const free = cols - 6 - width(forecastHint)
      lines.push('  ' + (free >= 23 ? usageLine(u, Math.min(36, free)) + '  ' + forecastHint
        : tint(clean(u.providerLabel || u.provider)) + ' ' + paint(pink, (u.pct ?? '—') + '%') + '  ' + paint(gold, runwayLabel(u.runway, u.guardPct ?? 80))))
    }
  }
  if (h >= 25) lines.push('  ' + rule(cols - 4))
  if (h >= 5 && (state.edit || state.message || state.query)) {
    const prompt = state.edit?.id ? 'Name' : 'Search'
    const input = state.edit?.value ?? state.query
    const space = cols - prompt.length - 6
    const tail = [...truncate([...input].reverse().join(''), space)].reverse().join('')
    lines.push('  ' + (state.message ? paint(gold, state.message) : paint(pink, prompt + '  ') + paint(ink, tail) + (state.edit ? paint(ACCENT, '▏') : tint('  Esc clear'))))
  }
  if (state.help) {
    lines.length = 0
    const top = Math.min(state.helpOffset, Math.max(0, help.length - h + 3))
    lines.push(paint(pink, '  SUSH   /   Board keys'), '  ' + rule(cols - 4), ...help.slice(top).map(s => '  ' + s), '', tint('  Pins and names last until you close the board.'))
    lines.length = Math.min(lines.length, Math.max(0, h - 1))
    while (lines.length < h - 1) lines.push('')
  }
  if (h >= 2) lines.push(hints(cols, state))
  return lines.map(s => fit(s, cols)).join('\n')
}
