import { useEffect, useRef } from 'react'
import { startActivePolling } from '../lib/activityScheduling'

// Poll only while focused, visible and awake. Stop the timer itself during
// idle sleep; a single immediate read refreshes the dashboard on activation.
export function usePolling(fn, interval, enabled = true) {
  const fnRef = useRef(fn)
  useEffect(() => { fnRef.current = fn }, [fn])

  useEffect(() => {
    if (!enabled) return
    return startActivePolling(() => fnRef.current?.(), interval)
  }, [interval, enabled])
}
