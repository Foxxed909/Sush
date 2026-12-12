function numericSuffix(value, prefix) {
  if (typeof value !== 'string' || !value.startsWith(prefix)) return null
  const suffix = value.slice(prefix.length)
  if (!/^\d+$/.test(suffix)) return null
  const parsed = Number(suffix)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

function nextValue(tabs, field, prefix) {
  let max = 0
  for (const tab of tabs) {
    const value = numericSuffix(tab?.[field], prefix)
    if (value !== null) max = Math.max(max, value)
  }
  return max + 1
}

// Session layouts persist tags and workspace IDs. Reseeding the module-level
// counters after restore prevents a fresh launch from reusing one of those IDs.
export function countersAfterTabs(tabs = []) {
  return {
    tab: nextValue(tabs, 'id', 'tab-'),
    sessionTag: nextValue(tabs, 'tag', 'sess-'),
    group: nextValue(tabs, 'groupId', 'grp-')
  }
}

// Reserve every saved ID before assigning IDs to legacy or duplicate rows.
// In particular a missing ID in row one must not steal a later tab's PTY.
export function restoreTabIds(items) {
  const ids = items.map(item => {
    const id = item?.id
    return typeof id === 'string' && /^tab-[1-9]\d{0,14}$/.test(id) ? id : null
  })
  const used = new Set()
  let next = 1
  const reserved = new Set(ids)
  return items.map((item, i) => {
    const id = ids[i]
    if (id && !used.has(id)) {
      used.add(id)
      return item
    }
    while (reserved.has(`tab-${next}`)) next++
    return { ...item, id: `tab-${next++}` }
  })
}
