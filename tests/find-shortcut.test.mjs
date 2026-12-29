import { expect, it } from 'vitest'
import { findShortcut } from '../src/renderer/src/lib/findShortcut.js'

it.each(['Enter', 'F3'])('navigates in both directions with %s', key => {
  expect(findShortcut({ key }, true)).toBe('next')
  expect(findShortcut({ key, shiftKey: true }, true)).toBe('previous')
})

it('leaves button activation and input composition alone', () => {
  expect(findShortcut({ key: 'Enter' }, false)).toBeUndefined()
  expect(findShortcut({ key: 'Enter', nativeEvent: { isComposing: true } }, true)).toBeUndefined()
  expect(findShortcut({ key: 'F3', ctrlKey: true }, true)).toBeUndefined()
  expect(findShortcut({ key: 'Escape' }, false)).toBe('close')
})
