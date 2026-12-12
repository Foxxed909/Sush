import React, { useCallback, useEffect, useMemo, useState } from 'react'
import Icon from './Icons'
import { rgba } from '../lib/ui'
import { usePolling } from '../hooks/usePolling'

// Sush Finance, as a full page: what this identity's agent sessions cost at
// API rates, day by day and model by model. Numbers come from local
// transcripts (see main/finance-core.mjs) and are estimates, not a bill.

const UP = '#ffcb6b'      // spend went up: worth a look
const DOWN = '#5fd3a8'    // spend went down
const WINDOW_DAYS = 30

const usd = (n) => (n == null ? '—' : `$${n >= 1000 ? Math.round(n).toLocaleString() : n.toFixed(2)}`)
const tokens = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n || 0))
const pad = (n) => String(n).padStart(2, '0')

// Local calendar day keys, matching main/finance-core.mjs dayKey().
function keyFromDate(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
function dateFromKey(key) {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(y, m - 1, d, 12)
}
function shiftKey(key, days) {
  const d = dateFromKey(key)
  d.setDate(d.getDate() + days)
  return keyFromDate(d)
}
function shortDate(key) {
  return dateFromKey(key).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

// Change from `prev` to `now`. null means there is no earlier spend to compare.
function change(now, prev) {
  if (!(prev > 0)) return now > 0 ? 'new' : null
  return ((now - prev) / prev) * 100
}

function ChangeChip({ value }) {
  if (value == null) return <span style={{ color: 'var(--text-4)', fontSize: 12, fontWeight: 700 }}>—</span>
  if (value === 'new') return <span style={chipStyle(UP)}>new</span>
  const up = value > 0
  const flat = Math.abs(value) < 0.5
  const color = flat ? 'var(--text-3)' : up ? UP : DOWN
  const arrow = flat ? '•' : up ? '▲' : '▼'
  return <span style={chipStyle(color)}>{arrow} {Math.abs(value).toFixed(Math.abs(value) >= 100 ? 0 : 1)}%</span>
}
function chipStyle(color) {
  return {
    display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 8px', borderRadius: 999,
    fontSize: 12, fontWeight: 800, color, background: rgba(color, 0.12), border: `1px solid ${rgba(color, 0.28)}`,
    fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap'
  }
}

function Card({ children, style, accent }) {
  return (
    <div style={{
      border: '1px solid var(--border-1)', borderRadius: 14, padding: 16, minWidth: 0,
      background: `linear-gradient(160deg, ${rgba(accent, 0.07)}, var(--surface-1) 55%)`,
      boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.04)', ...style
    }}>{children}</div>
  )
}

function Stat({ label, value, sub, footer, accent }) {
  return (
    <Card accent={accent} style={{ padding: '14px 16px' }}>
      <div style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: 0.7, textTransform: 'uppercase', color: 'var(--text-3)' }}>{label}</div>
      <div style={{ fontSize: 28, fontWeight: 900, color: 'var(--text-1)', letterSpacing: -0.6, marginTop: 6, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 6, minHeight: 22 }}>
        <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{sub}</span>
        {footer}
      </div>
    </Card>
  )
}

function SpendChart({ days, todayKey, accent }) {
  const [hover, setHover] = useState(null)
  const max = Math.max(1, ...days.map(d => d.usd))
  const W = 600, H = 170, gap = 5
  const bw = (W - gap * (days.length - 1)) / days.length
  const hovered = hover != null ? days[hover] : null
  return (
    <div>
      <div style={{ height: 20, marginBottom: 8, fontSize: 12, color: 'var(--text-3)', fontVariantNumeric: 'tabular-nums' }}>
        {hovered
          ? <><strong style={{ color: 'var(--text-1)' }}>{shortDate(hovered.key)}</strong>{` · ${usd(hovered.usd)} · ${tokens(hovered.tokens)} tokens`}</>
          : 'Hover a bar for the exact figure'}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" width="100%" height={H} role="img" aria-label={`Daily API-equivalent spend, last ${days.length} days`} onMouseLeave={() => setHover(null)} style={{ display: 'block', overflow: 'visible' }}>
        <line x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} stroke="var(--border-2)" />
        {days.map((d, i) => {
          const h = d.usd > 0 ? Math.max(3, (d.usd / max) * (H - 8)) : 1.5
          const isToday = d.key === todayKey
          const x = i * (bw + gap)
          return (
            <g key={d.key}>
              <rect x={x} y={0} width={bw} height={H} fill="transparent" onMouseEnter={() => setHover(i)} />
              <rect
                x={x} y={H - h} width={bw} height={h} rx={Math.min(3, bw / 2)}
                fill={isToday ? accent : rgba(accent, hover === i ? 0.7 : 0.32)}
                style={{ transition: 'fill 120ms ease' }}
              />
            </g>
          )
        })}
      </svg>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6, fontSize: 11, color: 'var(--text-4)', fontWeight: 600 }}>
        <span>{shortDate(days[0].key)}</span>
        <span>Today</span>
      </div>
    </div>
  )
}

function ModelTable({ rows, accent }) {
  const th = { textAlign: 'left', fontSize: 10.5, fontWeight: 800, letterSpacing: 0.6, textTransform: 'uppercase', color: 'var(--text-3)', padding: '0 10px 8px' }
  const td = { padding: '11px 10px', borderTop: '1px solid var(--border-1)', fontSize: 13, color: 'var(--text-2)', fontVariantNumeric: 'tabular-nums', verticalAlign: 'middle' }
  const num = { textAlign: 'right' }
  if (!rows.length) return <div style={{ fontSize: 13, color: 'var(--text-3)', padding: '10px 2px' }}>No model usage this month yet.</div>
  const totalUsd = rows.reduce((a, r) => a + r.usd, 0)
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 620 }}>
        <thead>
          <tr>
            <th style={th}>Model</th>
            <th style={{ ...th, ...num }}>Yesterday</th>
            <th style={{ ...th, ...num }}>Today</th>
            <th style={{ ...th, ...num }}>Change</th>
            <th style={{ ...th, ...num }}>Tokens · month</th>
            <th style={{ ...th, ...num }}>Spend · month</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => {
            const share = totalUsd > 0 ? (r.usd / totalUsd) * 100 : 0
            return (
              <tr key={r.model}>
                <td style={{ ...td, maxWidth: 260 }}>
                  <code style={{ fontSize: 12.5, color: 'var(--text-1)', wordBreak: 'break-all' }}>{r.model}</code>
                  {r.unpriced && <span style={{ marginLeft: 8, fontSize: 10.5, color: 'var(--text-4)' }}>no price</span>}
                  <div style={{ marginTop: 6, height: 3, borderRadius: 2, background: 'var(--surface-3)', overflow: 'hidden' }}>
                    <div style={{ width: `${share}%`, height: '100%', background: accent, opacity: 0.85 }} />
                  </div>
                </td>
                <td style={{ ...td, ...num }}>
                  <div style={{ color: 'var(--text-1)', fontWeight: 700 }}>{usd(r.yUsd)}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-4)' }}>{tokens(r.yTokens)}</div>
                </td>
                <td style={{ ...td, ...num }}>
                  <div style={{ color: 'var(--text-1)', fontWeight: 700 }}>{usd(r.tUsd)}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-4)' }}>{tokens(r.tTokens)}</div>
                </td>
                <td style={{ ...td, ...num }}><ChangeChip value={r.change} /></td>
                <td style={{ ...td, ...num }}>{tokens(r.tokens)}</td>
                <td style={{ ...td, ...num, color: 'var(--text-1)', fontWeight: 800 }}>{usd(r.usd)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function Accounts({ accounts, accent }) {
  const total = accounts.reduce((a, r) => a + r.usd, 0)
  if (!accounts.length) return <div style={{ fontSize: 13, color: 'var(--text-3)' }}>No connected accounts yet.</div>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {accounts.map(a => {
        const share = total > 0 ? (a.usd / total) * 100 : 0
        return (
          <div key={a.key}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 13, color: 'var(--text-2)' }}>
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.label}</span>
              <strong style={{ color: 'var(--text-1)', fontVariantNumeric: 'tabular-nums' }}>{usd(a.usd)}</strong>
            </div>
            <div style={{ marginTop: 6, height: 4, borderRadius: 2, background: 'var(--surface-3)', overflow: 'hidden' }}>
              <div style={{ width: `${share}%`, height: '100%', background: accent }} />
            </div>
            <div style={{ marginTop: 4, fontSize: 11, color: 'var(--text-4)' }}>
              {tokens(a.tokens)} tokens{a.planUsd > 0 ? ` · plan ${usd(a.planUsd)}/mo` : ''}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function Advice({ items, accent }) {
  if (!items?.length) return <div style={{ fontSize: 13, color: 'var(--text-3)' }}>Nothing to flag. Spend looks in line with use.</div>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {items.map((it, i) => {
        const tone = it.severity === 'save' ? DOWN : it.severity === 'warn' ? UP : accent
        return (
          <div key={`${it.kind}-${i}`} style={{ borderLeft: `2px solid ${tone}`, paddingLeft: 11 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-1)', lineHeight: 1.35 }}>{it.title}</div>
            <div style={{ fontSize: 12, color: 'var(--text-3)', lineHeight: 1.5, marginTop: 3 }}>{it.detail}</div>
          </div>
        )
      })}
    </div>
  )
}

export default function FinancePage({ accent, onDismiss }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)

  const load = useCallback(async () => {
    try {
      const r = await window.sush?.financeSummary?.()
      if (!r) { setError('Finance is not available in this build.'); return }
      if (r.ok === false) { setError(r.error || 'Could not read agent transcripts.'); return }
      setError(null)
      setData(r)
    } catch (e) {
      setError(e?.message || 'Could not read agent transcripts.')
    }
  }, [])

  useEffect(() => { load() }, [load])
  usePolling(load, 60000, true)

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); onDismiss?.() } }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onDismiss])

  const view = useMemo(() => {
    if (!data) return null
    const today = data.todayKey
    const yesterday = data.yesterdayKey
    const byKey = new Map((data.daily || []).map(d => [d.key, d]))
    const empty = { usd: 0, tokens: 0, requests: 0, models: [] }
    const t = byKey.get(today) || empty
    const y = byKey.get(yesterday) || empty
    const days = Array.from({ length: WINDOW_DAYS }, (_, i) => {
      const key = shiftKey(today, i - (WINDOW_DAYS - 1))
      const d = byKey.get(key) || empty
      return { key, usd: d.usd, tokens: d.tokens }
    })
    const yModels = new Map(y.models.map(m => [m.model, m]))
    const tModels = new Map(t.models.map(m => [m.model, m]))
    const rows = (data.models || []).map(m => {
      const tm = tModels.get(m.key) || { usd: 0, tokens: 0 }
      const ym = yModels.get(m.key) || { usd: 0, tokens: 0 }
      return {
        model: m.key,
        usd: m.usd,
        tokens: m.tokens,
        unpriced: m.usd === 0 && m.unpricedTokens > 0,
        tUsd: tm.usd, tTokens: tm.tokens,
        yUsd: ym.usd, yTokens: ym.tokens,
        // Dollar change when both days are priced; token change otherwise.
        change: change(tm.usd, ym.usd)
      }
    })
    return { t, y, days, rows, todayChange: change(t.usd, y.usd), tokenChange: change(t.tokens, y.tokens) }
  }, [data])

  const shell = (body) => (
    <div className="sush-page-in" style={{ position: 'fixed', inset: 0, zIndex: 1950, display: 'flex', flexDirection: 'column', background: 'var(--surface-0)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '18px 26px', borderBottom: '1px solid var(--border-1)', flexShrink: 0 }}>
        <div className="flex items-center" style={{ gap: 13 }}>
          <span className="flex items-center justify-center" style={{ width: 38, height: 38, borderRadius: 11, background: `linear-gradient(150deg, ${rgba(accent, 0.3)}, ${rgba(accent, 0.06)})`, border: `1px solid ${rgba(accent, 0.4)}`, boxShadow: `0 8px 22px ${rgba(accent, 0.2)}, inset 0 1px 0 rgba(255,255,255,0.1)`, color: accent }}>
            <Icon name="activity" size={18} strokeWidth={2} />
          </span>
          <div>
            <div style={{ color: 'var(--text-1)', fontWeight: 900, fontSize: 19, letterSpacing: -0.4, lineHeight: 1.1 }}>Finance</div>
            <div style={{ color: 'var(--text-3)', fontSize: 'var(--fs-xs)', fontWeight: 600, marginTop: 1 }}>What your agent sessions cost at API rates</div>
          </div>
        </div>
        <button onClick={onDismiss} title="Close (Esc)" className="flex items-center" style={{ gap: 7, height: 32, padding: '0 13px', borderRadius: 9, border: '1px solid var(--border-2)', background: 'var(--surface-1)', color: 'var(--text-2)', cursor: 'pointer', fontSize: 12, fontWeight: 700 }}>
          <Icon name="x" size={13} /> Close
        </button>
      </div>
      <div className="sush-scroll" style={{ flex: 1, overflowY: 'auto', padding: '26px 30px' }}>
        <div style={{ maxWidth: 1040, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {body}
        </div>
      </div>
    </div>
  )

  if (error && !data) return shell(<Card accent={accent}><div style={{ fontSize: 13, color: 'var(--text-2)' }}>{error}</div></Card>)
  if (!view) return shell(<div style={{ fontSize: 13, color: 'var(--text-3)' }}>Reading your transcripts…</div>)

  const { t, y, days, rows, todayChange, tokenChange } = view
  const monthUsd = data.usd
  const hasData = data.tokens > 0 || (data.daily || []).length > 0

  return shell(<>
    {!hasData ? (
      <Card accent={accent}>
        <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--text-1)' }}>No agent sessions found yet</div>
        <div style={{ fontSize: 13, color: 'var(--text-3)', marginTop: 6, lineHeight: 1.55 }}>
          Finance reads the transcripts Claude Code and Codex write to your config folders. Run a session and it will appear here.
        </div>
      </Card>
    ) : null}

    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
      <Stat accent={accent} label="Today" value={usd(t.usd)}
        sub={`${tokens(t.tokens)} tokens · yesterday ${usd(y.usd)}`}
        footer={<ChangeChip value={todayChange} />} />
      <Stat accent={accent} label="Yesterday" value={usd(y.usd)}
        sub={`${tokens(y.tokens)} tokens · ${y.requests} requests`} />
      <Stat accent={accent} label="This month" value={usd(monthUsd)}
        sub={data.forecastUsd ? `Forecast ${usd(data.forecastUsd)} by month end` : 'Month to date'} />
      <Stat accent={accent} label="Tokens · this month" value={tokens(data.tokens)}
        sub={`Token change today: ${tokenChange == null ? '—' : tokenChange === 'new' ? 'new' : `${tokenChange > 0 ? '+' : ''}${Math.round(tokenChange)}%`} vs yesterday`} />
    </div>

    <Card accent={accent}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, marginBottom: 12 }}>
        <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text-1)' }}>Daily spend · last {WINDOW_DAYS} days</div>
        <div style={{ fontSize: 12, color: 'var(--text-3)' }}>API-equivalent dollars per day</div>
      </div>
      <SpendChart days={days} todayKey={data.todayKey} accent={accent} />
    </Card>

    <Card accent={accent}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, marginBottom: 12 }}>
        <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text-1)' }}>Models</div>
        <div style={{ fontSize: 12, color: 'var(--text-3)' }}>Change compares today with yesterday</div>
      </div>
      <ModelTable rows={rows} accent={accent} />
    </Card>

    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
      <Card accent={accent}>
        <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text-1)', marginBottom: 12 }}>Accounts · this month</div>
        <Accounts accounts={data.accounts || []} accent={accent} />
      </Card>
      <Card accent={accent}>
        <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--text-1)', marginBottom: 12 }}>Where to save</div>
        <Advice items={data.advice} accent={accent} />
      </Card>
    </div>

    <div style={{ fontSize: 11.5, color: 'var(--text-4)', lineHeight: 1.6 }}>
      Estimates from local transcripts at published API prices (as of {data.pricesAsOf}). Your subscription is what you pay; this shows what the same tokens would cost at API rates. Nothing leaves this machine.
      {data.unpricedModels?.length ? ` No price for: ${data.unpricedModels.join(', ')}.` : ''}
    </div>
  </>)
}
