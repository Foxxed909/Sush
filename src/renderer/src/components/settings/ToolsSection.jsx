import React, { useCallback, useEffect, useState } from 'react'
import Icon from '../Icons'
import { rgba } from '../../lib/ui'
import { Section, Row, Label, Hint, Segment, inputStyle } from './primitives'

const PROVIDERS = [['claude', 'Claude Code'], ['codex', 'Codex']]
const blank = { name: '', target: '' }

// Split "npx -y @scope/server --flag" into command + args. Quoted pieces stay
// whole; a URL is an http server.
export function parseServerTarget(text) {
  const value = String(text || '').trim()
  if (/^https?:\/\//i.test(value)) return { url: value }
  const parts = [...value.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3])
  return { command: parts[0] || '', args: parts.slice(1) }
}

// Tools: the MCP servers each agent CLI loads, read from its own config and
// changed through its own `mcp add` / `mcp remove`.
export default function ToolsSection({ accent }) {
  const [data, setData] = useState(null)
  const [provider, setProvider] = useState('claude')
  const [form, setForm] = useState(blank)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const refresh = useCallback(() => {
    window.sush?.mcpList?.().then(r => setData(r?.providers || {})).catch(() => setData({}))
  }, [])
  useEffect(() => { refresh() }, [refresh])

  const run = async (fn) => {
    setBusy(true); setErr('')
    try {
      const r = await fn()
      if (!r?.ok) setErr(r?.error || 'That did not work')
      else setForm(blank)
    } catch (e) { setErr(e.message) }
    setBusy(false)
    refresh()
  }
  const add = () => run(() => window.sush.mcpAdd({ provider, server: { name: form.name.trim(), ...parseServerTarget(form.target) } }))
  const remove = (name) => run(() => window.sush.mcpRemove({ provider, name }))
  // Copy a server from the other CLI, so both agents can use it.
  const other = provider === 'claude' ? 'codex' : 'claude'
  const importable = (data?.[other]?.servers || []).filter(s => !(data?.[provider]?.servers || []).some(x => x.name === s.name) && (s.command || s.url))
  const copyFrom = (s) => run(() => window.sush.mcpAdd({ provider, server: { name: s.name, command: s.command, args: s.args, url: s.url } }))

  const current = data?.[provider]
  const valid = form.name.trim() && form.target.trim()
  return (
    <Section id="Tools" icon="network" label="Tools" accent={accent}>
      <Row>
        <Label>MCP servers</Label>
        <Segment value={provider} options={PROVIDERS} onChange={v => { setProvider(v); setErr('') }} />
        <Hint>The tool servers each agent loads in every new session. They live in the agent’s own config; Sush adds and removes them with the agent’s own command. Servers with secrets in their environment are best added in the CLI.</Hint>
        {!data ? (
          <div className="mcp-empty">Reading config…</div>
        ) : !current?.installed ? (
          <div className="mcp-empty">{PROVIDERS.find(p => p[0] === provider)[1]} is not installed.</div>
        ) : (
          <ul className="mcp-list">
            {!current.servers.length && <li className="mcp-empty">No MCP servers yet.</li>}
            {current.servers.map(s => (
              <li key={s.name} className="mcp-row">
                <Icon name={s.url ? 'globe' : 'terminal'} size={13} />
                <span className="mcp-name">{s.name}</span>
                <span className="mcp-target sush-mono" title={s.url || [s.command, ...s.args].join(' ')}>{s.url || [s.command, ...s.args].join(' ')}</span>
                {s.envKeys.length > 0 && <span className="mcp-env" title={s.envKeys.join(', ')}>{s.envKeys.length} env</span>}
                <button type="button" className="mcp-remove" disabled={busy} onClick={() => remove(s.name)} aria-label={`Remove ${s.name}`} title="Remove"><Icon name="trash" size={12} /></button>
              </li>
            ))}
          </ul>
        )}
      </Row>

      {current?.installed && (
        <Row>
          <Label>Add a server</Label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input placeholder="Name" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} style={{ ...inputStyle, flex: '0 0 140px' }} />
            <input className="sush-mono" placeholder="npx -y @modelcontextprotocol/server-github  or  https://…" value={form.target} onChange={e => setForm({ ...form, target: e.target.value })} onKeyDown={e => { if (e.key === 'Enter' && valid && !busy) add() }} style={inputStyle} />
            <button
              type="button"
              onClick={add}
              disabled={!valid || busy}
              style={{ flexShrink: 0, fontSize: 11.5, fontWeight: 800, color: valid ? accent : 'var(--text-4)', background: rgba(accent, valid ? 0.1 : 0.03), border: `1px solid ${rgba(accent, 0.3)}`, borderRadius: 999, padding: '6px 14px', cursor: 'pointer' }}
            >
              {busy ? 'Working…' : 'Add'}
            </button>
          </div>
          {importable.length > 0 && (
            <div className="mcp-import">
              <span>From {PROVIDERS.find(p => p[0] === other)[1]}:</span>
              {importable.map(s => <button key={s.name} type="button" disabled={busy} onClick={() => copyFrom(s)}>+ {s.name}</button>)}
            </div>
          )}
          {importable.some(s => s.envKeys.length > 0) && (
            <Hint>Copying never reads secret values: a server that needs environment variables must have them set again in this agent.</Hint>
          )}
          {err && <Hint warn>{err}</Hint>}
        </Row>
      )}
    </Section>
  )
}
