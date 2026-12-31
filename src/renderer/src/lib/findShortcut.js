// Enter on a focused button must retain native click behaviour.
export function findShortcut(event, inInput) {
  if (event.nativeEvent?.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
  if (event.key === 'Escape') return 'close'
  if (event.key === 'F3' || (inInput && event.key === 'Enter')) {
    return event.shiftKey ? 'previous' : 'next'
  }
}
