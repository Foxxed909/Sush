// localStorage JSON readers: never throw, and fall back on missing or
// malformed data, so callers only need their own validation.
export function readStoredArray(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(value) ? value : []
  } catch {
    return []
  }
}

export function parseStoredObject(raw, fallback = {}) {
  try {
    const value = JSON.parse(raw ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value : fallback
  } catch {
    return fallback
  }
}
