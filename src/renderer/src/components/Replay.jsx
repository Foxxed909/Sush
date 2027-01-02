import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Icon from './Icons'
import { useThreadFeed } from '../hooks/useThreadFeed'
import { renderMarkdown } from '../lib/markdown'
import { formatWorkedFor } from '../lib/threadTurns'
import {
  SPEEDS, buildReplay, fileName, fileTotals, folderOf, formatClock, locate, pickSpeed, reanchor, revealed, settledAt, waveform, withinProject
} from '../lib/replay'

// Replay (Ctrl+Shift+Y): play a session back from the agent's own transcript.
// The position on the timeline decides everything on screen, so scrubbing
// backwards un-types a command exactly the way playing typed it.

const FRAME_MS = 33
const LONG_GAP_MS = 60_000
const MAX_MARKS = 60   // past this, prompt dividers would hide the waveform
const TRAIL = 3   // finished steps kept in view above the current one

const KINDS = {
  prompt: { label: 'You asked', icon: 'user' },
  reply: { label: 'Replied', icon: 'message' },
  command: { label: 'Ran a command', icon: 'terminal' },
  edit: { label: 'Edited', icon: 'edit' },
  look: { label: 'Looked', icon: 'eye' },
  tool: { label: 'Used a tool', icon: 'command' }
}

const LOOKS = { Grep: 'Searched for', Glob: 'Found files', LS: 'Listed', WebFetch: 'Fetched', WebSearch: 'Searched the web' }

function labelOf(event) {
  if (event.kind === 'look') return LOOKS[event.tool] || 'Read'
  return event.kind === 'tool' && event.tool ? event.tool : KINDS[event.kind].label
}

function statusOf(event) {
  if (event.kind === 'reply') return event.error ? 'Error' : ''
  if (event.status === 'failed') return event.kind === 'edit' ? 'Not applied' : 'Failed'
  return event.status === 'pending' ? 'No result yet' : ''
}

const titleOf = (event, root) => (event.kind === 'look' ? withinProject(event.title, root) : event.title)
const sinceStart = ms => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : formatWorkedFor(ms))

const motionReduced = () => document.documentElement.classList.contains('sush-motion-reduced')

export default function Replay({ accent, tab, startAt = null, onClose }) {
  const { state, error, items, supported } = useThreadFeed(tab)
  const replay = useMemo(() => buildReplay(items), [items])
  const { events, chapters, files, errors, total } = replay
  const [position, setPosition] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [speed, setSpeed] = useState(1)
  const sheetRef = useRef(null)
  const shownRef = useRef(null)

  const reduced = motionReduced()
  // The project, not wherever the agent has wandered to inside it.
  const root = tab?.workspaceCwd || state?.cwd
  const working = state?.state === 'working'
  const atEnd = total > 0 && position >= total
  const { index, progress } = locate(replay, position)
  const event = events[index] || null

  // First data: start at the asked-for turn (or the top) at a watchable speed.
  // Later data: the session is still running, so hold the same step in place,
  // or keep following when the viewer is already at the end.
  useLayoutEffect(() => {
    const before = shownRef.current
    if (!events.length || before === replay) return
    shownRef.current = replay
    if (!before) {
      const from = events.find(item => item.id === startAt)
      setPosition(from ? chapters[from.chapter].start : 0)
      setSpeed(pickSpeed(total))
      setPlaying(!motionReduced())
      return
    }
    setPosition(current => (
      current >= before.total && !playing ? total : reanchor(before, current, replay) ?? Math.min(current, total)
    ))
  }, [replay, events, chapters, total, startAt, playing])

  useEffect(() => {
    if (!playing || dragging || atEnd) return undefined
    let last = performance.now()
    let frame = requestAnimationFrame(function tick(now) {
      const elapsed = now - last
      if (elapsed >= FRAME_MS) {
        last = now
        // A hidden window stops frames; do not leap ahead when it comes back.
        setPosition(current => Math.min(total, current + Math.min(elapsed, 100) * speed))
      }
      frame = requestAnimationFrame(tick)
    })
    return () => cancelAnimationFrame(frame)
  }, [playing, dragging, atEnd, speed, total])

  // Reaching the end of a finished session stops; a live one waits for more.
  useEffect(() => { if (atEnd && !working) setPlaying(false) }, [atEnd, working])

  const toggle = useCallback(() => {
    if (atEnd && !playing) setPosition(0)
    setPlaying(!playing)
  }, [atEnd, playing])

  const goTo = useCallback(target => {
    const next = events[Math.max(0, Math.min(events.length - 1, target))]
    if (next) setPosition(playing ? next.start : settledAt(next))
  }, [events, playing])

  const goToPrompt = useCallback(direction => {
    if (!event) return
    const here = chapters[event.chapter]
    // Like a music player: back first returns to the start of this prompt.
    const target = direction < 0 && index > here.first ? here : chapters[here.index + direction]
    if (target) goTo(target.first)
  }, [chapters, event, goTo, index])

  const goToError = useCallback(() => {
    if (errors.length) goTo(errors.find(i => i > index) ?? errors[0])
  }, [errors, goTo, index])

  const goToFile = useCallback(file => goTo(file.steps.find(i => i > index) ?? file.steps[0]), [goTo, index])

  useEffect(() => {
    const previous = document.activeElement
    sheetRef.current?.focus()
    return () => previous?.focus?.()
  }, [])

  useEffect(() => {
    const onKey = e => {
      const handle = action => { e.preventDefault(); e.stopPropagation(); action() }
      if (e.key === 'Escape') return handle(onClose)
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'y') return handle(onClose)
      if (e.key === 'Tab') {
        // Keep focus in the sheet: a live terminal is right behind it.
        const stops = [...(sheetRef.current?.querySelectorAll('button:not(:disabled), [tabindex="0"]') || [])]
        const first = stops[0]
        const last = stops[stops.length - 1]
        const inside = stops.includes(document.activeElement)
        if (first && (!inside || document.activeElement === (e.shiftKey ? first : last))) handle(() => (e.shiftKey ? last : first).focus())
        return undefined
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return undefined
      // Space presses a button reached by keyboard; otherwise it plays/pauses.
      if (e.key === ' ') return e.target.matches?.('button:focus-visible') ? undefined : handle(toggle)
      if (e.key === 'ArrowLeft') return handle(() => (e.shiftKey ? goToPrompt(-1) : goTo(index - 1)))
      if (e.key === 'ArrowRight') return handle(() => (e.shiftKey ? goToPrompt(1) : goTo(index + 1)))
      if (e.key === 'Home') return handle(() => goTo(0))
      if (e.key === 'End') return handle(() => setPosition(total))
      if (e.key.toLowerCase() === 'e') return handle(goToError)
      return undefined
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [goTo, goToError, goToPrompt, index, onClose, toggle, total])

  // Clicking a control leaves focus on the sheet, so Space keeps meaning
  // play/pause instead of pressing whichever button was clicked last.
  const keepFocus = e => {
    if (!e.target.closest('button, .rp-timeline')) return
    e.preventDefault()
    sheetRef.current.focus()
  }

  const changed = files.length
  return (
    <div className="sush-backdrop sush-scrim rp-scrim" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div ref={sheetRef} className="sush-pop sush-sheet rp-sheet" role="dialog" aria-modal="true" aria-label="Replay" tabIndex={-1} onMouseDown={keepFocus} style={{ '--rp-accent': accent }}>
        <header className="rp-head">
          <Icon name="play" size={14} />
          <strong>Replay</strong>
          <span className="rp-head-session">{tab?.label}</span>
          {events.length > 0 && (
            <small>
              {events.length} step{events.length === 1 ? '' : 's'} · {changed} file{changed === 1 ? '' : 's'} changed
              {state?.transcriptTruncated ? ' · older steps not loaded' : ''}
            </small>
          )}
          <span className="rp-flex" />
          {event?.at != null && <Clock event={event} startedAt={replay.startedAt} />}
          <button className="rp-icon" onClick={onClose} title="Close (Esc)" aria-label="Close"><Icon name="x" size={14} /></button>
        </header>

        {event ? (
          <>
            <div className="rp-body">
              <Prompts chapters={chapters} current={event.chapter} onPick={goTo} />
              <section className={`rp-stage is-${event.kind}${event.error ? ' is-error' : ''}`}>
                <Trail events={events} from={Math.max(chapters[event.chapter].first, index - TRAIL)} to={index} root={root} onPick={goTo} />
                <Stage key={event.id} event={event} progress={reduced ? 1 : progress} accent={accent} root={root} live={working && atEnd} />
              </section>
              <Files replay={replay} index={index} root={root} onPick={goToFile} />
            </div>
            <Timeline replay={replay} root={root} position={position} index={index} onSeek={setPosition} onDrag={setDragging} />
            <footer className="rp-controls">
              <button className="rp-icon" onClick={() => goToPrompt(-1)} title="Previous prompt (Shift+←)" aria-label="Previous prompt"><Icon name="skipBack" size={15} /></button>
              <button className="rp-icon" onClick={() => goTo(index - 1)} disabled={index === 0} title="Previous step (←)" aria-label="Previous step"><Icon name="chevronLeft" size={16} /></button>
              <button className="rp-play" onClick={toggle} title={playing ? 'Pause (Space)' : 'Play (Space)'} aria-label={playing ? 'Pause' : 'Play'}>
                <Icon name={playing ? 'pause' : 'play'} size={16} />
              </button>
              <button className="rp-icon" onClick={() => goTo(index + 1)} disabled={index === events.length - 1} title="Next step (→)" aria-label="Next step"><Icon name="chevronRight" size={16} /></button>
              <button className="rp-icon" onClick={() => goToPrompt(1)} disabled={event.chapter === chapters.length - 1} title="Next prompt (Shift+→)" aria-label="Next prompt"><Icon name="skipForward" size={15} /></button>
              <span className="rp-count">Step {index + 1} of {events.length}</span>
              <span className="rp-left">{atEnd ? (working ? 'Live, waiting for the next step' : 'End') : `${formatClock((total - position) / speed)} left`}</span>
              <span className="rp-flex" />
              {errors.length > 0 && (
                <button className="rp-errors" onClick={goToError} title="Next failure (E)">
                  <Icon name="x" size={12} /> {errors.length} failed
                </button>
              )}
              <div className="rp-speeds" role="group" aria-label="Playback speed">
                {SPEEDS.map(value => (
                  <button key={value} className={value === speed ? 'is-active' : undefined} aria-pressed={value === speed} onClick={() => setSpeed(value)}>{value}×</button>
                ))}
              </div>
            </footer>
          </>
        ) : (
          <Empty supported={supported} error={error} loading={supported && !state && !error} />
        )}
      </div>
    </div>
  )
}

function Empty({ supported, error, loading }) {
  const [title, hint] = error
    ? ['This session could not be read', error]
    : !supported
        ? ['This session has nothing to replay', 'Replay works with Claude, Codex and Gemini sessions started in Sush. Open one from the sidebar, or press Ctrl+Shift+N to start one.']
        : loading
          ? ['Loading the session…', '']
          : ['No steps yet', 'Steps appear here as soon as the agent writes them to its transcript.']
  return <div className="rp-empty"><Icon name={error ? 'bell' : 'clock'} size={18} /><strong>{title}</strong><span>{hint}</span></div>
}

function Clock({ event, startedAt }) {
  return (
    <span className="rp-clock">
      <b>{new Date(event.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</b>
      {sinceStart(event.at - startedAt)} in
    </span>
  )
}

const Prompts = React.memo(function Prompts({ chapters, current, onPick }) {
  const activeRef = useRef(null)
  useEffect(() => { activeRef.current?.scrollIntoView({ block: 'nearest' }) }, [current])
  return (
    <nav className="rp-side sush-scroll" aria-label="Prompts">
      <h3>Prompts</h3>
      {chapters.map(chapter => (
        <button
          key={chapter.index}
          ref={chapter.index === current ? activeRef : null}
          className={`rp-prompt${chapter.index === current ? ' is-active' : ''}`}
          aria-current={chapter.index === current || undefined}
          onClick={() => onPick(chapter.first)}
        >
          <span>{chapter.title}</span>
          <small>
            {chapter.steps} step{chapter.steps === 1 ? '' : 's'}
            {chapter.files > 0 && ` · ${chapter.files} file${chapter.files === 1 ? '' : 's'}`}
            {chapter.errors > 0 && <em> · {chapter.errors} failed</em>}
          </small>
        </button>
      ))}
    </nav>
  )
})

// Every file the session changed, each with its own track of when it changed.
const Files = React.memo(function Files({ replay, index, root, onPick }) {
  const totals = useMemo(() => fileTotals(replay, index), [replay, index])
  const { files, events, total } = replay
  return (
    <aside className="rp-side is-files sush-scroll" aria-label="Files">
      <h3>Files <small>{totals.size} of {files.length} changed so far</small></h3>
      {files.length === 0 && <p>No files changed in this session.</p>}
      {files.map(file => {
        const sum = totals.get(file.path)
        const now = file.steps.includes(index)
        return (
          <button key={file.path} className={`rp-file${sum ? ' is-touched' : ''}${now ? ' is-now' : ''}`} title={`${file.path}\nClick for its next change`} onClick={() => onPick(file)}>
            <span className="rp-file-name">{fileName(file.path)}</span>
            {sum && (sum.deleted ? <em className="is-del">deleted</em> : <><em className="is-add">+{sum.added}</em><em className="is-del">−{sum.removed}</em></>)}
            <small>{folderOf(file.path, root) || 'project root'}</small>
            <i className="rp-track">
              {file.steps.map(step => <b key={step} className={step <= index ? 'is-past' : undefined} style={{ left: `${(events[step].start / total) * 100}%` }} />)}
            </i>
          </button>
        )
      })}
    </aside>
  )
})

// What just happened, one line per step, so the current step has context.
const Trail = React.memo(function Trail({ events, from, to, root, onPick }) {
  if (from >= to) return null
  return (
    <div className="rp-trail">
      {events.slice(from, to).map(event => (
        <button key={event.id} onClick={() => onPick(event.index)} className={event.error ? 'is-error' : undefined}>
          <Icon name={KINDS[event.kind].icon} size={12} />
          <b>{labelOf(event)}</b><span>{titleOf(event, root)}</span>
          {statusOf(event) && <em>{statusOf(event)}</em>}
        </button>
      ))}
    </div>
  )
})

function Stage({ event, progress, accent, root, live }) {
  const status = statusOf(event)
  const scrollRef = useRef(null)
  const typing = progress < 0.9
  // Follow the text while it is being revealed; leave a finished step alone.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && typing && event.kind !== 'look') el.scrollTop = el.scrollHeight
  }, [progress, typing, event.kind])

  return (
    <>
      <div className="rp-stage-head">
        <Icon name={KINDS[event.kind].icon} size={13} />
        <span>{labelOf(event)}</span>
        {status && <em className={event.error ? 'is-error' : undefined}>{status}</em>}
        {event.gap >= LONG_GAP_MS && <small>after {formatWorkedFor(event.gap)}</small>}
      </div>
      <div className="rp-stage-body sush-scroll" ref={scrollRef}>
        <StageBody event={event} progress={progress} accent={accent} root={root} />
        {live && <div className="rp-live"><span /> Live</div>}
      </div>
    </>
  )
}

function StageBody({ event, progress, accent, root }) {
  if (event.kind === 'prompt') {
    return <div className="rp-bubble"><Typed text={event.text} count={revealed(event.text.length, progress)} /></div>
  }
  if (event.kind === 'reply') return <Reply text={event.text} progress={progress} accent={accent} />
  if (event.kind === 'command') {
    const typed = revealed(event.command.length, progress, 0, 0.35)
    return (
      <div className="rp-term">
        <div className="rp-term-command"><i>$</i><Typed text={event.command} count={typed} /></div>
        <Output output={event.output} progress={progress} from={0.4} empty={event.status === 'done' ? '(no output)' : ''} />
      </div>
    )
  }
  if (event.kind === 'edit') return <Edits changes={event.changes} progress={progress} root={root} reason={event.error ? event.output : null} />
  return (
    <div className="rp-term">
      {event.target && <div className="rp-term-command">{withinProject(event.target, root)}</div>}
      <Output output={event.output} progress={1} empty="" />
    </div>
  )
}

// Untyped text still takes its space, so nothing reflows while it types.
function Typed({ text, count }) {
  if (count >= text.length) return text
  return <>{text.slice(0, count)}<span className="rp-untyped" aria-hidden>{text.slice(count)}</span></>
}

function Reply({ text, progress, accent }) {
  // Re-rendering Markdown every frame is waste; forty reveals look the same.
  const shown = revealed(40, progress)
  return useMemo(() => <div className="shell-msg-body rp-reply">{renderMarkdown(text.slice(0, Math.ceil((text.length * shown) / 40)), accent)}</div>, [text, shown, accent])
}

function Output({ output, progress, from = 0, empty }) {
  const count = revealed(output.lines.length, progress, from)
  if (!output.lines.length) return progress > from && empty ? <div className="rp-term-note">{empty}</div> : null
  return (
    <>
      <pre>{output.lines.slice(0, count).join('\n')}</pre>
      {output.hidden > 0 && count === output.lines.length && <div className="rp-term-note">{output.hidden} more lines not shown</div>}
    </>
  )
}

const MARKS = { add: '+', del: '−', ctx: '', gap: '' }

function Edits({ changes, progress, root, reason }) {
  let left = revealed(changes.reduce((n, item) => n + item.rows.length, 0), progress)
  return (
    <>
      {reason && reason.lines.length > 0 && <div className="rp-reason">{reason.lines.slice(0, 4).join('\n')}</div>}
      {changes.map((item, i) => {
        const rows = item.rows.slice(0, left)
        const complete = rows.length === item.rows.length
        left -= rows.length
        if (!rows.length && i > 0 && item.rows.length) return null
        return (
          <div className="rp-diff" key={`${item.path}:${i}`}>
            <div className="rp-diff-head" title={item.path}>
              <strong>{fileName(item.path)}</strong><span>{folderOf(item.path, root)}</span>
              {item.deleted ? <em className="is-del">deleted</em> : <><em className="is-add">+{item.added}</em><em className="is-del">−{item.removed}</em></>}
            </div>
            <div className="rp-diff-rows">
              {rows.map((row, n) => (
                <div key={n} className={`rp-row is-${row.kind}`}>
                  <i>{MARKS[row.kind]}</i>{row.kind === 'gap' ? (row.count ? `${row.count} unchanged lines` : '⋯') : row.text}
                </div>
              ))}
            </div>
            {complete && item.hiddenRows > 0 && <div className="rp-term-note">{item.hiddenRows} more lines not shown</div>}
          </div>
        )
      })}
    </>
  )
}

const bar = (i, height) => `M${i + 0.18} ${50 - height * 48}h.64v${height * 96}h-.64z`

const Wave = React.memo(function Wave({ bars }) {
  const path = failed => bars.map((item, i) => (item.error === failed ? bar(i, item.height) : '')).join('')
  return (
    <svg viewBox={`0 0 ${bars.length} 100`} preserveAspectRatio="none" aria-hidden>
      <path d={path(false)} /><path className="is-error" d={path(true)} />
    </svg>
  )
})

function Timeline({ replay, root, position, index, onSeek, onDrag }) {
  const ref = useRef(null)
  const draggingRef = useRef(false)
  const [hover, setHover] = useState(null)
  const bars = useMemo(() => waveform(replay), [replay])
  const { events, chapters, total } = replay
  const percent = (position / total) * 100
  const event = events[index]

  const fractionAt = e => {
    const box = ref.current.getBoundingClientRect()
    return Math.max(0, Math.min(1, (e.clientX - box.left) / box.width))
  }
  const down = e => {
    if (e.button !== 0) return
    draggingRef.current = true
    ref.current.setPointerCapture(e.pointerId)
    onDrag(true)
    onSeek(fractionAt(e) * total)
  }
  const move = e => {
    const fraction = fractionAt(e)
    setHover(fraction)
    if (draggingRef.current) onSeek(fraction * total)
  }
  const up = () => { if (draggingRef.current) { draggingRef.current = false; onDrag(false) } }
  const under = hover == null ? null : events[locate(replay, hover * total).index]

  return (
    <div
      ref={ref} className="rp-timeline" role="slider" tabIndex={0} aria-label="Replay position"
      aria-valuemin={1} aria-valuemax={events.length} aria-valuenow={index + 1}
      aria-valuetext={`Step ${index + 1} of ${events.length}: ${labelOf(event)}, ${titleOf(event, root)}`}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => setHover(null)}
    >
      <div className="rp-wave"><Wave bars={bars} /></div>
      <div className="rp-wave is-played" style={{ clipPath: `inset(0 ${100 - percent}% 0 0)` }}><Wave bars={bars} /></div>
      {chapters.length <= MAX_MARKS && chapters.slice(1).map(chapter => <span key={chapter.index} className="rp-mark" style={{ left: `${(chapter.start / total) * 100}%` }} />)}
      <span className="rp-playhead" style={{ left: `${percent}%` }} />
      {under && (
        <div className="rp-tip" style={{ left: `${hover * 100}%`, transform: `translateX(-${hover * 100}%)` }}>
          <b>{labelOf(under)}</b> {titleOf(under, root)}{under.error ? ' · failed' : ''}
        </div>
      )}
    </div>
  )
}
