import { expect, it } from 'vitest'
import { findSessionByCwd, savedTab } from '../src/renderer/src/lib/sessionTabs.js'
import { countersAfterTabs, restoreTabIds } from '../src/renderer/src/lib/sessionIds.js'

it('selects one matching session without pruning agents sharing the folder', () => {
  const tabs = Object.freeze(['bash', 'pwsh', 'bash'].map((shell, i) => Object.freeze({
    id: `tab-${i + 1}`, tag: `sess-${i + 1}`, cwd: '/project', profileId: 'dev', shell
  })))
  expect(findSessionByCwd(tabs, '/project/')).toBe(tabs[0])
  expect(findSessionByCwd(tabs, '/project', { shell: 'pwsh' })).toBe(tabs[1])
  expect(findSessionByCwd(tabs, '/project', { profileId: 'other' })).toBeUndefined()
  expect(tabs.map(tab => tab.id)).toEqual(['tab-1', 'tab-2', 'tab-3'])
})

it('reattaches surviving tabs by their original PTY IDs after closing the first and reordering', () => {
  const live = new Map([['tab-2', '/B'], ['tab-3', '/C']])
  const tabs = [...live].map(([id, cwd]) => ({ id, cwd })).reverse()
  const saved = JSON.stringify(tabs.map(savedTab))
  const restored = restoreTabIds(JSON.parse(saved))
  expect(restored.map(tab => live.get(tab.id))).toEqual(['/C', '/B'])
  expect(countersAfterTabs(restored).tab).toBe(4)
})

it('assigns fresh IDs to legacy, invalid and duplicate rows without taking a surviving ID', () => {
  const restored = restoreTabIds([{}, { id: 'tab-1' }, { id: 'tab-1' }, { id: 'invalid' }, { id: 'tab-3' }])
  expect(restored.map(tab => tab.id)).toEqual(['tab-2', 'tab-1', 'tab-4', 'tab-5', 'tab-3'])
  expect(countersAfterTabs(restored).tab).toBe(6)
})

it('keeps separate untagged terminals that report the same cwd after boot', () => {
  const tabs = ['tab-2', 'tab-7'].map(id => ({ id, shell: 'bash', profileId: 'dev', cwd: '/home' }))
  expect(restoreTabIds(tabs.map(savedTab)).map(t => t.id)).toEqual(['tab-2', 'tab-7'])
})
