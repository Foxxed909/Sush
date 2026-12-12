import { normalizePathKey } from './workspaces'

export function findSessionByCwd(tabs, cwd, { shell, profileId } = {}) {
  if (!cwd) return undefined
  const key = normalizePathKey(cwd)
  return tabs.find(tab => normalizePathKey(tab.cwd) === key &&
    (!shell || tab.shell === shell) && (!profileId || tab.profileId === profileId))
}

// A renderer reload keeps the main process and its PTYs alive. Preserve
// their IDs even when earlier tabs have been closed or reordered.
export function savedTab(tab) {
  return {
    id: tab.id,
    label: tab.label,
    profileId: tab.profileId,
    profileLabel: tab.profileLabel,
    shell: tab.shell,
    shellLabel: tab.shellLabel,
    cwd: tab.cwd,
    workspaceCwd: tab.workspaceCwd || tab.cwd,
    sessionRootCwd: tab.sessionRootCwd || tab.cwd,
    bootCommand: tab.bootCommand,
    agentId: tab.agentId,
    model: tab.model,
    effort: tab.effort,
    permission: tab.permission || null,
    worktree: tab.worktree || null,
    tag: tab.tag,
    groupId: tab.groupId,
    groupLabel: tab.groupLabel,
    sideOf: tab.sideOf || null,
    startedAt: tab.startedAt,
    lastActiveAt: tab.lastActiveAt
  }
}
