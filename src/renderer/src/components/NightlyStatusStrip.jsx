import React, { useCallback, useState } from 'react'
import Icon from './Icons'
import { usePolling } from '../hooks/usePolling'

// What the classic status bar used to say and Nightly stopped saying: the
// machine is offline, rendering is being throttled (and why), the battery is
// draining. Renders nothing while everything is normal, so the rail stays
// quiet; CPU/memory are opt-in (Settings > System) because polling has a cost.

const MODE = {
  eco: { label: 'Eco', title: 'Eco mode: fewest features, most battery. Settings > Power to change.' },
  saver: { label: 'Saver', title: 'Power saver is on. Ctrl+Shift+E toggles it.' },
  quiet: { label: 'Quiet hours', title: 'Power saver is on for quiet hours.' },
  battery: { label: 'Low battery', title: 'Power saver switched on automatically because the battery is low.' }
}

function Stats() {
  const [stats, setStats] = useState(null)
  const read = useCallback(() => {
    window.sush?.getSystemStatsLite?.()
      .then(s => { if (s && !s.error) setStats(s) })
      .catch(() => {})
  }, [])
  usePolling(read, 5000)
  const cpu = stats ? Math.round(stats.cpu?.load ?? 0) : null
  const mem = stats?.memory?.total ? Math.round((stats.memory.used / stats.memory.total) * 100) : null
  if (cpu == null && mem == null) return null
  const hot = v => (v >= 85 ? 'is-hot' : v >= 60 ? 'is-warm' : '')
  return (
    <>
      <span className={`nightly-status-item ${hot(cpu)}`} title="CPU load"><Icon name="cpu" size={12} />{cpu ?? '—'}%</span>
      <span className={`nightly-status-item ${hot(mem)}`} title="Memory used"><Icon name="activity" size={12} />{mem ?? '—'}%</span>
    </>
  )
}

// Warnings worth an agent pause: the machine is saturated, memory is nearly
// gone, or the disk is close to full (builds and worktrees fail there first).
export function healthWarnings(h) {
  if (!h) return []
  const out = []
  if (h.loadPerCore != null && h.loadPerCore >= 1.5) out.push({ id: 'load', label: 'Busy', title: `System load is ${h.loadPerCore}× the core count. Agents and builds will run slowly.` })
  if (h.memFreePct != null && h.memFreePct <= 6) out.push({ id: 'mem', label: 'Low memory', title: `Only ${h.memFreePct}% of memory is free.` })
  if (h.disk && (h.disk.freeGB < 5 || (h.disk.freePct != null && h.disk.freePct <= 5))) out.push({ id: 'disk', label: `${h.disk.freeGB} GB free`, title: 'The home disk is nearly full. Builds, installs and new worktrees may fail.' })
  return out
}

function useMachineHealth() {
  const [health, setHealth] = useState(null)
  const read = useCallback(() => {
    window.sush?.machineHealth?.().then(setHealth).catch(() => {})
  }, [])
  usePolling(read, 30000)
  return health
}

export default function NightlyStatusStrip({ online = true, saverReason = null, battery = null, showStats = false }) {
  const onBattery = battery?.hasBattery && !battery.charging
  const health = useMachineHealth()
  const items = healthWarnings(health).map(w => (
    <span key={w.id} className="nightly-status-item is-hot" title={w.title}>
      <Icon name={w.id === 'disk' ? 'download' : w.id === 'mem' ? 'activity' : 'cpu'} size={12} />{w.label}
    </span>
  ))
  if (!online) {
    items.push(
      <span key="offline" className="nightly-status-item is-warn" title="Network polls are paused until the connection comes back.">
        <Icon name="wifi" size={12} />Offline
      </span>
    )
  }
  if (saverReason && MODE[saverReason]) {
    items.push(
      <span key="mode" className="nightly-status-item is-ok" title={MODE[saverReason].title}>
        <Icon name="leaf" size={12} />{MODE[saverReason].label}
      </span>
    )
  }
  if (onBattery) {
    const low = battery.percent <= 15
    items.push(
      <span key="battery" className={`nightly-status-item${low ? ' is-hot' : battery.percent <= 30 ? ' is-warm' : ''}`} title={`Battery ${battery.percent}%, not charging`}>
        <Icon name="battery" size={13} />{battery.percent}%
      </span>
    )
  }
  if (!items.length && !showStats) return null
  return (
    <div className="nightly-status" role="status" aria-label="System status">
      {items}
      {showStats && <Stats />}
    </div>
  )
}
