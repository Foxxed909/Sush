import React, { useRef, useState } from 'react'
import Icon from '../Icons'
import { rgba } from '../../lib/ui'
import { loadCustomAgents, saveCustomAgents } from '../../lib/agents'
import { Section, Row, Label, Hint } from './primitives'

// Profile: release notes and a preferences backup. Everything in Sush is
// unlocked, so there is no plan or unlock-code surface here.

function BackupRow({ accent, settings, onChange }) {
  const fileRef = useRef(null)
  const [msg, setMsg] = useState('')

  const btn = (primary) => ({ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7, padding: '8px 12px', borderRadius: 8, background: primary ? rgba(accent, 0.1) : 'var(--surface-2)', border: `1px solid ${primary ? rgba(accent, 0.35) : 'var(--border-2)'}`, color: primary ? accent : 'var(--text-2)', cursor: 'pointer', fontSize: 12, fontWeight: 700 })

  const doExport = () => {
    try {
      const data = { app: 'sush', kind: 'preferences', version: 1, exportedAt: new Date().toISOString(), settings: settings || {}, customAgents: loadCustomAgents() }
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
      const a = document.createElement('a')
      a.href = url; a.download = 'sush-preferences.json'; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      setMsg('Exported sush-preferences.json')
    } catch { setMsg('Export failed.') }
  }

  const onPick = (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const data = JSON.parse(String(reader.result || '{}'))
        if (data.app !== 'sush' || !data.settings) { setMsg('That isn’t a Sush backup file.'); return }
        if (Array.isArray(data.customAgents)) saveCustomAgents(data.customAgents)
        onChange({ ...settings, ...data.settings })
        setMsg('Restored. A few changes apply on next launch.')
      } catch { setMsg('Could not read that file.') }
    }
    reader.readAsText(file)
  }

  return (
    <Row>
      <Label>Preferences backup</Label>
      <div style={{ display: 'flex', gap: 8 }}>
        <button onClick={doExport} style={btn(true)}><Icon name="download" size={13} strokeWidth={2} /> Export</button>
        <button onClick={() => fileRef.current?.click()} style={btn(false)}><Icon name="upload" size={13} strokeWidth={2} /> Import</button>
        <input ref={fileRef} type="file" accept="application/json,.json" onChange={onPick} style={{ display: 'none' }} />
      </div>
      <Hint>Saves your settings and custom agents to a file. No API keys or account logins are included.</Hint>
      {msg && <div style={{ fontSize: 11, fontWeight: 700, color: accent, marginTop: 6 }}>{msg}</div>}
    </Row>
  )
}

export default function ProfileSection({ accent, settings, onChange }) {
  return (
    <Section id="Profile" icon="star" label="Profile" accent={accent}>
      <Row>
        <Label>What’s new</Label>
        <button
          onClick={() => window.dispatchEvent(new CustomEvent('sush:open-changelog'))}
          className="flex items-center"
          style={{ gap: 9, padding: '9px 12px', borderRadius: 9, background: 'var(--surface-2)', border: `1px solid ${rgba(accent, 0.3)}`, color: 'var(--text-2)', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, width: '100%' }}
        >
          <Icon name="sparkles" size={14} color={accent} strokeWidth={2} />
          See what changed in this release
          <Icon name="arrowRight" size={13} color="var(--text-4)" style={{ marginLeft: 'auto' }} />
        </button>
      </Row>
      <BackupRow accent={accent} settings={settings} onChange={onChange} />
    </Section>
  )
}
