import React, { useCallback, useEffect, useState } from 'react'
import Icon from './Icons'
import Seducia from './Seducia'
import Browser from './Browser'
import GitHubTab from './GitHubTab'
import ClaudePanel from './ClaudePanel'
import { rgba, accentVars } from '../lib/ui'
import ChangesTab from './panel/ChangesTab'
import FilesTab from './panel/FilesTab'
import TasksTab from './panel/TasksTab'
import MemoryTab from './panel/MemoryTab'
import ScriptsTab from './panel/ScriptsTab'
import HistoryTab from './panel/HistoryTab'
import SnippetsTab from './panel/SnippetsTab'
import PortsTab from './panel/PortsTab'
import DockerTab from './panel/DockerTab'
import EnvManagerTab from './panel/EnvTab'
import SshTab from './panel/SshTab'
import MarkdownTab from './panel/MarkdownTab'
import ContextTab from './panel/ContextTab'
import ThreadTab from './panel/ThreadTab'
import ShellDiffPanel from './shell/ShellDiffPanel'
import NightlyContextMenu from './NightlyContextMenu'
import { TABS, DEFAULT_HIDDEN_TABS } from '../lib/panelTabs'
import { threadCentered } from '../lib/shellModes'

// The right panel SHELL: tab strip + routing only. Every tab body lives in
// ./panel/<Tab>.jsx (shared bits in ./panel/shared.jsx) — this file was a
// 1,878-line pile of thirteen unrelated tools before the split. The tab
// catalog (groups, default-hidden) lives in lib/panelTabs so Settings can
// list tabs without importing the whole panel.

export default function RightPanel({
  accent,
  tab,
  onTab,
  activeCwd,
  activeTab,
  providerMeta,
  tabs,
  recentSessions,
  seduciaScope,
  seduciaControls,
  onLaunch,
  onRun,
  onPrompt,
  onFocus,
  onOpenLauncher,
  onClose,
  onNewTab,
  sshShellId,
  settings = {},
  commandHistory = [],
  onManageUsers,
  dock = 'right',
  style = {}
}) {
  const [mdPath, setMdPath] = useState(null)
  // Nightly: the diff panel is the default Changes view; Commit… swaps in the
  // stage/commit tools and back.
  const [commitView, setCommitView] = useState(false)

  const handleOpenFile = useCallback((p) => {
    if (p.toLowerCase().endsWith('.md')) {
      setMdPath(p)
      onTab('markdown')
    } else {
      onRun(`edit "${p}"`)
    }
  }, [onRun, onTab])

  // Which tabs the user has hidden (defaults hide History/Snippets → palette).
  const hiddenTabs = Array.isArray(settings.hiddenPanelTabs) ? settings.hiddenPanelTabs : DEFAULT_HIDDEN_TABS
  const threadSupported = threadCentered(activeTab)
  const effectiveHiddenTabs = threadSupported
    ? hiddenTabs
    : [...new Set([...hiddenTabs, 'thread'])]

  // Thread is session-scoped: switching from a bridged Claude PTY to another
  // provider must not leave an unusable Thread tab selected. Unknown ids also
  // land on Agent.
  const known = TABS.some(t => t.id === tab) && (tab !== 'thread' || threadSupported)
  const safeTab = known ? tab : 'agent'
  useEffect(() => {
    if (safeTab !== tab) onTab(safeTab)
  }, [safeTab, tab, onTab])

  return (
    <aside
      data-nightly-dock={dock}
      className={`shrink-0 flex flex-col nightly-inspector${dock === 'bottom' ? ' is-bottom' : ''}`}
      style={{
        ...accentVars(accent),
        width: dock === 'bottom' ? '100%' : (style.width ?? 360),
        minWidth: dock === 'bottom' ? 0 : 280,
        maxWidth: dock === 'bottom' ? 'none' : '55vw',
        height: dock === 'bottom' ? (style.height ?? 300) : undefined,
        minHeight: dock === 'bottom' ? 180 : undefined,
        maxHeight: dock === 'bottom' ? '58vh' : undefined,
        background: 'transparent',
        borderLeft: dock === 'bottom' ? 'none' : `1px solid ${rgba(accent, 0.1)}`,
        borderTop: dock === 'bottom' ? `1px solid ${rgba(accent, 0.1)}` : 'none'
      }}
    >
      {/* Tab header — grouped horizontal strip with hairline dividers */}
      <T3TabStrip tab={safeTab} onTab={onTab} onClose={onClose} hiddenTabs={effectiveHiddenTabs} />

      {/* Tab body */}
      <div className="flex-1 min-h-0" style={{ position: 'relative' }}>
        {safeTab === 'context' && (
          <ContextTab
            accent={accent}
            cwd={activeCwd}
            activeTab={activeTab}
            tabs={tabs}
            providerMeta={providerMeta}
            onOpenFile={handleOpenFile}
          />
        )}
        {safeTab === 'thread' && (
          <ThreadTab
            accent={accent}
            activeTab={activeTab}
          />
        )}
        {safeTab === 'agent' && (
          <Seducia
            docked
            accent={accent}
            tabs={tabs}
            recentSessions={recentSessions}
            activeCwd={activeCwd}
            scope={seduciaScope}
            controls={seduciaControls}
            onLaunch={onLaunch}
            onRun={onRun}
            onPrompt={onPrompt}
            onFocus={onFocus}
            onOpenLauncher={onOpenLauncher}
            onClose={onClose}
            settings={settings}
          />
        )}
        {/* Kept mounted so a running Claude turn isn't killed by a tab switch. */}
        <div style={{ position: 'absolute', inset: 0, display: safeTab === 'claude' ? 'block' : 'none' }}>
          <ClaudePanel accent={accent} activeCwd={activeCwd} visible={safeTab === 'claude'} />
        </div>
        {/* Kept mounted so the page (and your scroll/login state) survives tab switches. */}
        <div style={{ position: 'absolute', inset: 0, display: safeTab === 'browser' ? 'block' : 'none' }}>
          <Browser accent={accent} />
        </div>
        {safeTab === 'changes' && !commitView && (
          <ShellDiffPanel cwd={activeCwd} activeTab={activeTab} onCommit={() => setCommitView(true)} />
        )}
        {safeTab === 'changes' && commitView && (
          <div className="flex flex-col" style={{ height: '100%' }}>
            <button className="sd-back" onClick={() => setCommitView(false)}>
              <Icon name="arrowLeft" size={12} /> Back to diff
            </button>
            <div className="flex-1 min-h-0" style={{ position: 'relative' }}>
              <ChangesTab accent={accent} cwd={activeCwd} onOpenFile={handleOpenFile} settings={settings} />
            </div>
          </div>
        )}
        {safeTab === 'github' && <GitHubTab accent={accent} onRun={onRun} onConnect={onManageUsers} />}
        {safeTab === 'files' && <FilesTab accent={accent} cwd={activeCwd} onOpenFile={handleOpenFile} />}
        {safeTab === 'tasks' && <TasksTab accent={accent} cwd={activeCwd} onRun={onRun} />}
        {safeTab === 'memory' && <MemoryTab accent={accent} cwd={activeCwd} />}
        {safeTab === 'scripts' && <ScriptsTab accent={accent} cwd={activeCwd} onRun={onRun} />}
        {safeTab === 'history' && <HistoryTab accent={accent} history={commandHistory} onRun={onRun} settings={settings} />}
        {safeTab === 'snippets' && <SnippetsTab accent={accent} onRun={onRun} />}
        {safeTab === 'ports' && <PortsTab accent={accent} onRun={onRun} />}
        {safeTab === 'docker' && <DockerTab accent={accent} onRun={onRun} />}
        {safeTab === 'env' && <EnvManagerTab accent={accent} cwd={activeCwd} />}
        {safeTab === 'ssh' && <SshTab accent={accent} onNewTab={onNewTab} onRun={onRun} shellId={sshShellId} />}
        {safeTab === 'markdown' && <MarkdownTab accent={accent} cwd={activeCwd} initialPath={mdPath} />}
      </div>
    </aside>
  )
}

// Nightly tab strip, after T3 Code's RightPanelTabs (MIT, (c) 2026 T3 Tools
// Inc.): only the panels you opened, a "+" to open another, and a close.
const T3_OPEN_KEY = 'sush-shell-open-panels'
const T3_LABEL = { changes: 'Diff' }

function loadOpenPanels() {
  try {
    const value = JSON.parse(localStorage.getItem(T3_OPEN_KEY) || '[]')
    return Array.isArray(value) && value.length ? value : ['changes']
  } catch {
    return ['changes']
  }
}

function T3TabStrip({ tab, onTab, onClose, hiddenTabs = [] }) {
  const [open, setOpen] = useState(loadOpenPanels)
  const [menu, setMenu] = useState(null)
  const all = TABS.filter(t => !hiddenTabs.includes(t.id) || t.id === tab)
  const save = next => { try { localStorage.setItem(T3_OPEN_KEY, JSON.stringify(next)) } catch {} ; return next }
  useEffect(() => {
    if (tab && !open.includes(tab)) setOpen(prev => save([...prev, tab]))
  }, [tab, open])
  const shown = open.map(id => TABS.find(t => t.id === id)).filter(Boolean).filter(t => all.includes(t))
  const closeTab = (id) => {
    const next = open.filter(x => x !== id)
    setOpen(save(next.length ? next : ['changes']))
    if (id === tab) onTab(next[next.length - 1] || 'changes')
  }
  const openMenu = (event) => {
    const r = event.currentTarget.getBoundingClientRect()
    setMenu({
      x: r.left,
      y: r.bottom + 6,
      items: all.map(t => ({ label: T3_LABEL[t.id] || t.label, icon: t.icon, hint: open.includes(t.id) ? 'open' : undefined, onSelect: () => onTab(t.id) }))
    })
  }
  return (
    <div className="t3-tabs">
      <div className="t3-tabs-list" role="tablist">
        {shown.map(t => (
          <div key={t.id} className={`t3-tab${t.id === tab ? ' is-active' : ''}`} data-tab={t.id}>
            <button role="tab" aria-selected={t.id === tab} onClick={() => onTab(t.id)}>
              <Icon name={t.icon} size={12} />
              <span>{T3_LABEL[t.id] || t.label}</span>
            </button>
            {shown.length > 1 && (
              <button className="t3-tab-close" onClick={() => closeTab(t.id)} aria-label={`Close ${T3_LABEL[t.id] || t.label}`}>
                <Icon name="x" size={10} />
              </button>
            )}
          </div>
        ))}
        <button className="t3-tab-add" onClick={openMenu} title="Open a panel" aria-label="Open a panel">
          <Icon name="plus" size={13} />
        </button>
      </div>
      <button className="t3-tab-icon" onClick={onClose} title="Close panel" aria-label="Close panel">
        <Icon name="panel" size={14} />
      </button>
      {menu && <NightlyContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  )
}
