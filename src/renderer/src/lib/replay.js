// Replay: turn a session's structured Thread items into a timeline you can
// play, scrub and step through. Everything here is pure and derived from what
// the agent's own transcript records. Nothing is inferred from terminal text,
// and an edit only counts once its result says it went through.

const COMMAND_TOOLS = new Set(['Bash'])
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Patch'])
const LOOK_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch', 'NotebookRead'])

const CONTEXT_LINES = 3
const MAX_DIFF_CELLS = 160_000
const MAX_ROWS = 400
const MAX_OUTPUT_LINES = 120
const MAX_TEXT = 6000

export const SPEEDS = [1, 2, 4, 8, 16]
// Every step finishes revealing by this fraction of its time, then holds.
export const REVEALED_AT = 0.85

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

export function toLines(text) {
  const value = String(text ?? '').replace(/\r\n/g, '\n')
  if (!value) return []
  const lines = value.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

// Long unchanged runs fold into one "N unchanged lines" row.
function foldContext(rows) {
  const out = []
  for (let i = 0; i < rows.length;) {
    if (rows[i].kind !== 'ctx') { out.push(rows[i++]); continue }
    let end = i
    while (end < rows.length && rows[end].kind === 'ctx') end++
    const head = i === 0 ? 0 : CONTEXT_LINES
    const tail = end === rows.length ? 0 : CONTEXT_LINES
    const hidden = end - i - head - tail
    if (hidden > 1) {
      out.push(...rows.slice(i, i + head), { kind: 'gap', count: hidden }, ...rows.slice(end - tail, end))
    } else out.push(...rows.slice(i, end))
    i = end
  }
  return out
}

// Line diff of two snippets. Shared head and tail are trimmed first; the middle
// uses a plain LCS, or a whole-block swap when it is too large to be worth it.
export function diffLines(before, after) {
  const a = toLines(before)
  const b = toLines(after)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const x = a.slice(head, a.length - tail)
  const y = b.slice(head, b.length - tail)
  const rows = a.slice(0, head).map(text => ({ kind: 'ctx', text }))

  if (x.length * y.length > MAX_DIFF_CELLS) {
    rows.push(...x.map(text => ({ kind: 'del', text })), ...y.map(text => ({ kind: 'add', text })))
  } else {
    const width = y.length + 1
    const table = new Uint32Array((x.length + 1) * width)
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) {
        table[i * width + j] = x[i] === y[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { rows.push({ kind: 'ctx', text: x[i] }); i++; j++ }
      else if (i < x.length && (j >= y.length || table[(i + 1) * width + j] >= table[i * width + j + 1])) rows.push({ kind: 'del', text: x[i++] })
      else rows.push({ kind: 'add', text: y[j++] })
    }
  }
  rows.push(...a.slice(a.length - tail).map(text => ({ kind: 'ctx', text })))
  return foldContext(rows)
}

function change(path, rows, extra = {}) {
  return {
    path,
    added: rows.filter(row => row.kind === 'add').length,
    removed: rows.filter(row => row.kind === 'del').length,
    rows: rows.slice(0, MAX_ROWS),
    hiddenRows: Math.max(0, rows.length - MAX_ROWS),
    ...extra
  }
}

// A Codex apply_patch envelope: one change per file, in the patch's own lines.
export function patchChanges(patch = '') {
  const files = []
  let current = null
  for (const line of String(patch).replace(/\r\n/g, '\n').split('\n')) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line)
    if (header) {
      current = { path: header[2].trim(), rows: [], deleted: header[1] === 'Delete' }
      files.push(current)
      continue
    }
    if (!current || line.startsWith('***') || line.startsWith('@@')) continue
    if (line.startsWith('+')) current.rows.push({ kind: 'add', text: line.slice(1) })
    else if (line.startsWith('-')) current.rows.push({ kind: 'del', text: line.slice(1) })
    else if (line.startsWith(' ')) current.rows.push({ kind: 'ctx', text: line.slice(1) })
  }
  return files.map(file => change(file.path, file.rows, file.deleted ? { deleted: true } : {}))
}

// Apply one string edit to content we know in full, or null when it no longer
// matches. slice/join rather than String.replace, which would expand `$&`.
function applyEdit(content, edit) {
  const from = String(edit?.old_string ?? '')
  const to = String(edit?.new_string ?? '')
  if (!from) return to
  const at = content.indexOf(from)
  if (at < 0) return null
  return edit.replace_all ? content.split(from).join(to) : content.slice(0, at) + to + content.slice(at + from.length)
}

// `known` holds files whose whole content the transcript has shown us (written
// in full earlier), so rewriting one diffs against what was there before.
function editChanges(use, known, applied) {
  const input = use.input || {}
  if (use.name === 'Patch') {
    const changes = patchChanges(typeof input.patch === 'string' ? input.patch : '')
    if (applied) for (const item of changes) known.delete(item.path)
    return changes
  }
  const path = input.file_path || input.notebook_path || input.path
  if (!path) return []
  if (use.name === 'Write') {
    const content = String(input.content ?? '')
    const rows = diffLines(known.get(path) ?? '', content)
    if (applied) known.set(path, content)
    return [change(path, rows)]
  }
  if (use.name === 'NotebookEdit') return [change(path, diffLines('', input.new_source))]

  const edits = use.name === 'MultiEdit' && Array.isArray(input.edits) ? input.edits : [input]
  const rows = []
  for (const edit of edits) {
    if (rows.length) rows.push({ kind: 'gap', count: 0 })
    rows.push(...diffLines(edit?.old_string, edit?.new_string))
  }
  if (applied && known.has(path)) {
    let content = known.get(path)
    for (const edit of edits) if (content != null) content = applyEdit(content, edit)
    if (content == null) known.delete(path)
    else known.set(path, content)
  }
  return [change(path, rows)]
}

function clipLines(text) {
  const lines = toLines(text)
  return { lines: lines.slice(0, MAX_OUTPUT_LINES).map(line => line.slice(0, 600)), hidden: Math.max(0, lines.length - MAX_OUTPUT_LINES) }
}

function clipText(text) {
  const value = String(text ?? '')
  return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT).trimEnd()}…` : value
}

function oneLine(text, max = 140) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > max ? `${value.slice(0, max).trimEnd()}…` : value
}

function toolKind(name) {
  if (COMMAND_TOOLS.has(name)) return 'command'
  if (EDIT_TOOLS.has(name)) return 'edit'
  return LOOK_TOOLS.has(name) ? 'look' : 'tool'
}

// How long a step stays on stage at 1x. Paced by how much there is to read,
// never by the real wait, so an hour of idle time costs nothing to watch.
function dwell(event) {
  switch (event.kind) {
    case 'prompt': return clamp(900 + event.text.length * 18, 1400, 4200)
    case 'reply': return clamp(900 + event.text.length * 8, 1400, 6000)
    case 'command': return clamp(800 + event.command.length * 14 + event.output.lines.length * 30, 1400, 4800)
    case 'edit': return clamp(800 + event.changes.reduce((n, c) => n + c.rows.length, 0) * 60, 1400, 6000)
    default: return 800
  }
}

// The text a step reveals, line by line: this is what the waveform draws.
function shapeOf(event) {
  if (event.kind === 'prompt' || event.kind === 'reply') return event.text.match(/[^\n]{1,90}/g) || []
  if (event.kind === 'command') return [event.command, ...event.output.lines]
  if (event.kind === 'edit') return event.changes.flatMap(c => c.rows.map(row => row.text || ''))
  return [event.title]
}

export function buildReplay(items = []) {
  const results = new Map()
  for (const item of items) {
    if (item?.type === 'tool_result' && item.toolUseId && !results.has(item.toolUseId)) results.set(item.toolUseId, item)
  }

  const events = []
  const chapters = []
  const files = new Map()
  const known = new Map()
  const paired = new Set()
  let clock = null
  let cursor = 0

  // Transcripts can carry missing or slightly out-of-order stamps. Time only
  // moves forward here, and a step without one shares the previous step's.
  const readClock = item => {
    const t = Date.parse(item?.timestamp || '')
    if (Number.isFinite(t)) clock = clock == null ? t : Math.max(clock, t)
    return clock
  }

  const add = event => {
    const index = events.length
    if (event.kind === 'prompt' || !chapters.length) {
      chapters.push({
        index: chapters.length,
        title: event.kind === 'prompt' ? oneLine(event.text) : 'Earlier work',
        first: index, start: cursor, steps: 0, errors: 0, files: new Set()
      })
    }
    const chapter = chapters[chapters.length - 1]
    const before = events[index - 1]
    const dur = dwell(event)
    const full = {
      ...event, index, chapter: chapter.index, start: cursor, dur,
      gap: before && event.at != null && before.endAt != null ? Math.max(0, event.at - before.endAt) : 0
    }
    cursor += dur
    events.push(full)
    if (event.kind !== 'prompt') chapter.steps++
    if (event.error) chapter.errors++
    if (event.kind === 'edit' && event.status === 'done') {
      for (const item of event.changes) {
        chapter.files.add(item.path)
        if (!files.has(item.path)) files.set(item.path, { path: item.path, steps: [] })
        const steps = files.get(item.path).steps
        if (steps[steps.length - 1] !== index) steps.push(index)
      }
    }
  }

  for (const item of items) {
    if (!item) continue
    if (item.type === 'user' || item.type === 'assistant') {
      const at = readClock(item)
      add({
        id: item.id, kind: item.type === 'user' ? 'prompt' : 'reply', at, endAt: at,
        title: oneLine(item.text), text: clipText(item.text), error: !!item.error, status: 'done'
      })
      continue
    }
    if (item.type === 'tool_result') {
      if (paired.has(item.id)) continue
      const at = readClock(item)
      // Its call was cut off by the read cap; show the output on its own.
      add({ id: item.id, kind: 'tool', at, endAt: at, title: 'Result', output: clipLines(item.text), error: !!item.isError, status: 'done' })
      continue
    }
    if (item.type !== 'tool_use') continue

    const result = item.toolUseId ? results.get(item.toolUseId) : null
    if (result) paired.add(result.id)
    const at = readClock(item)
    const ended = Date.parse(result?.timestamp || '')
    const input = item.input || {}
    const kind = toolKind(item.name)
    const status = !result ? 'pending' : result.isError ? 'failed' : 'done'
    const event = {
      id: item.id, kind, at, tool: item.name,
      endAt: Number.isFinite(ended) && at != null ? Math.max(at, ended) : at,
      output: clipLines(result?.text), error: status === 'failed', status
    }
    if (kind === 'command') {
      event.command = clipText(input.command)
      event.title = oneLine(input.command) || 'Command'
    } else if (kind === 'edit') {
      event.changes = editChanges(item, known, status === 'done')
      event.title = event.changes.map(c => fileName(c.path)).join(', ') || item.name
    } else {
      // What was searched for says more than where, so the pattern comes first.
      event.target = oneLine(input.file_path || input.pattern || input.query || input.url || input.path || input.description || input.prompt)
      event.title = event.target || item.name
    }
    add(event)
  }

  return {
    events,
    chapters: chapters.map(chapter => ({ ...chapter, files: chapter.files.size })),
    files: [...files.values()],
    total: cursor,
    startedAt: events.find(event => event.at != null)?.at ?? null,
    errors: events.filter(event => event.error).map(event => event.index)
  }
}

export function fileName(path) {
  return String(path || '').split(/[\\/]/).pop() || String(path || '')
}

// Paths inside the project read better without the project in front.
export function withinProject(text, root = '') {
  const value = String(text ?? '')
  const base = String(root || '').replace(/[\\/]+$/, '')
  const inside = base && value.startsWith(base) && /[\\/]/.test(value[base.length] || '')
  return inside ? value.slice(base.length + 1) : value
}

// Where a file lives, relative to the project when it is inside it.
export function folderOf(path, root = '') {
  const clean = value => String(value || '').replace(/\\/g, '/')
  let dir = clean(path).split('/').slice(0, -1).join('/')
  const base = clean(root).replace(/\/+$/, '')
  if (base && dir === base) return ''
  if (base && dir.startsWith(`${base}/`)) dir = dir.slice(base.length + 1)
  return dir
}

// Which step is on stage at a position, and how far through it we are.
export function locate(replay, position) {
  const { events, total } = replay
  if (!events.length) return { index: -1, progress: 0 }
  if (position >= total) return { index: events.length - 1, progress: 1 }
  const p = Math.max(0, position)
  let low = 0
  let high = events.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (events[mid].start <= p) low = mid
    else high = mid - 1
  }
  return { index: low, progress: (p - events[low].start) / events[low].dur }
}

// A paused jump lands where the step is fully revealed, not on an empty stage.
export function settledAt(event) {
  return event.start + event.dur * 0.95
}

export function revealed(length, progress, from = 0, to = REVEALED_AT) {
  return Math.ceil(length * clamp((progress - from) / (to - from), 0, 1))
}

// The live transcript grew (or its oldest records fell off): keep showing the
// same step. Returns null when that step is no longer there.
export function reanchor(before, position, after) {
  const { index } = locate(before, position)
  const event = before.events[index]
  const match = event && after.events.find(item => item.id === event.id)
  return match ? match.start + Math.min(position - event.start, match.dur) : null
}

export function fileTotals(replay, index) {
  const totals = new Map()
  for (const event of replay.events.slice(0, index + 1)) {
    if (event.kind !== 'edit' || event.status !== 'done') continue
    for (const item of event.changes) {
      const entry = totals.get(item.path) || { added: 0, removed: 0, deleted: false }
      entry.added += item.added
      entry.removed += item.removed
      entry.deleted = item.deleted === true
      totals.set(item.path, entry)
    }
  }
  return totals
}

// One bar per slice of playback time: the length of the lines on stage then.
// A failure always colours at least one bar, however long the session is.
export function waveform(replay, bars = 180) {
  const { events, total } = replay
  if (!events.length || !total) return []
  const shapes = new Map()
  const wave = Array.from({ length: bars }, (_, bar) => {
    const { index, progress } = locate(replay, ((bar + 0.5) / bars) * total)
    const event = events[index]
    if (!shapes.has(index)) shapes.set(index, shapeOf(event))
    const lines = shapes.get(index)
    const line = lines[Math.min(lines.length - 1, Math.floor(progress * lines.length))] || ''
    return { height: 0.1 + 0.9 * Math.sqrt(Math.min(1, line.trim().length / 90)), error: event.error }
  })
  for (const failed of replay.errors) {
    const middle = events[failed].start + events[failed].dur / 2
    wave[Math.floor((middle / total) * bars)].error = true
  }
  return wave
}

// The slowest speed that still plays the whole session in about two minutes.
export function pickSpeed(total) {
  return SPEEDS.find(speed => total / speed <= 120_000) || SPEEDS[SPEEDS.length - 1]
}

export function formatClock(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}
