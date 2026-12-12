// Cancel both the debounce and any outstanding reply on query change.
export function scheduleHunt(query, search, publish) {
  const term = query.trim()
  if (term.length < 2) return
  let cancelled = false
  const timer = setTimeout(async () => {
    let results = []
    try {
      const response = await search(term)
      if (response?.ok) results = response.results || []
    } catch { /* Show an empty result for a failed search. */ }
    if (!cancelled) publish(results)
  }, 180)
  return () => { cancelled = true; clearTimeout(timer) }
}
