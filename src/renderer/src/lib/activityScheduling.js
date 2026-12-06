// Observe the actual activity boundary instead of polling it. The body sleep
// flag is set by App; visibility/focus can change independently of that flag.
export function watchActivity(onChange, {
  requireFocus = true,
  win = window,
  doc = document,
  Observer = MutationObserver
} = {}) {
  let previous
  let disposed = false
  const sync = () => {
    if (disposed) return
    const active = (!requireFocus || doc.hasFocus()) && !doc.hidden && !doc.body.dataset.sleeping
    if (active === previous) return
    previous = active
    onChange(active)
  }
  const observer = new Observer(sync)
  observer.observe(doc.body, { attributes: true, attributeFilter: ['data-sleeping'] })
  if (requireFocus) {
    win.addEventListener('focus', sync)
    win.addEventListener('blur', sync)
  }
  doc.addEventListener('visibilitychange', sync)
  sync()
  return () => {
    disposed = true
    observer.disconnect()
    if (requireFocus) {
      win.removeEventListener('focus', sync)
      win.removeEventListener('blur', sync)
    }
    doc.removeEventListener('visibilitychange', sync)
  }
}

export function startActivePolling(read, interval, {
  schedule = (fn, delay) => setInterval(fn, delay), cancel = id => clearInterval(id), ...activity
} = {}) {
  let timer = null
  const stop = () => {
    if (timer !== null) cancel(timer)
    timer = null
  }
  const unwatch = watchActivity(active => {
    if (!active) { stop(); return }
    // Keep the per-tick guard for events that have not been delivered yet.
    const doc = activity.doc ?? document
    timer = schedule(() => {
      if (doc.hasFocus() && !doc.hidden && !doc.body.dataset.sleeping) read()
    }, interval)
    read()
  }, { ...activity, requireFocus: true })
  return () => { unwatch(); stop() }
}

// One scheduled continuation at a time. A frame returns its preferred delay
// until the next frame; kick interrupts the delay for input or scene changes.
export function createActiveFrameLoop(frame, {
  request = fn => requestAnimationFrame(fn), cancelFrame = id => cancelAnimationFrame(id),
  schedule = (fn, delay) => setTimeout(fn, delay), cancelTimer = id => clearTimeout(id)
} = {}) {
  let active = false
  let disposed = false
  let raf = null
  let timer = null
  const clear = () => {
    if (raf !== null) cancelFrame(raf)
    if (timer !== null) cancelTimer(timer)
    raf = timer = null
  }
  const kick = () => {
    if (!active || disposed || raf !== null) return
    if (timer !== null) cancelTimer(timer)
    timer = null
    raf = request(tick)
  }
  function tick(now) {
    raf = null
    if (!active || disposed) return
    const wait = frame(now)
    if (!active || disposed || raf !== null || timer !== null) return
    if (!wait) kick()
    else timer = schedule(() => { timer = null; kick() }, wait)
  }
  return {
    kick,
    setActive(value) {
      if (disposed || active === value) return
      active = value
      if (active) kick()
      else clear()
    },
    dispose() { disposed = true; active = false; clear() }
  }
}
