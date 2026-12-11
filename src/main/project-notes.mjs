// Project tasks (<cwd>/.sush/tasks.json) and memory notes (<cwd>/.sushmemory),
// the parts with no file I/O: shared by the Electron main process and the
// Kitsunebi build.

export const TASK_STATUSES = new Set(['todo', 'doing', 'review', 'blocked', 'done'])
export const TASK_ROLES = new Set(['Scout', 'Builder', 'Reviewer', 'Tester', 'Docs', 'Security'])

function taskId() {
  return `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function cleanList(value) {
  if (Array.isArray(value)) {
    return value.map(v => String(v || '').trim()).filter(Boolean).slice(0, 40)
  }
  return String(value || '')
    .split(/[\n,]+/)
    .map(v => v.trim())
    .filter(Boolean)
    .slice(0, 40)
}

export function normalizeTask(task, fallback = {}, { touch = false } = {}) {
  const now = new Date().toISOString()
  const title = String(task?.title ?? fallback.title ?? '').trim().slice(0, 180)
  const status = TASK_STATUSES.has(task?.status) ? task.status : (TASK_STATUSES.has(fallback.status) ? fallback.status : 'todo')
  const role = TASK_ROLES.has(task?.role) ? task.role : (TASK_ROLES.has(fallback.role) ? fallback.role : 'Builder')
  const evidence = cleanList(task?.evidence ?? fallback.evidence)
  return {
    id: String(task?.id || fallback.id || taskId()),
    title: title || 'Untitled task',
    status,
    role,
    owner: String(task?.owner ?? fallback.owner ?? '').trim().slice(0, 80),
    files: cleanList(task?.files ?? fallback.files),
    gate: String(task?.gate ?? fallback.gate ?? '').trim().slice(0, 240),
    evidence,
    createdAt: String(task?.createdAt || fallback.createdAt || now),
    updatedAt: touch ? now : String(task?.updatedAt || fallback.updatedAt || now)
  }
}

// tasks.json holds { version, updatedAt, tasks } (or, from old builds, a bare list).
export function parseTasks(text) {
  const parsed = JSON.parse(text)
  const raw = Array.isArray(parsed) ? parsed : Array.isArray(parsed.tasks) ? parsed.tasks : []
  return raw.map(t => normalizeTask(t))
}

export const serializeTasks = tasks =>
  JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), tasks }, null, 2)

export const addToTasks = (tasks, task) => [normalizeTask(task, {}, { touch: true }), ...tasks]

export function patchTasks(tasks, id, patch) {
  const wanted = String(id || '')
  return tasks.map(task => task.id === wanted
    ? normalizeTask({ ...task, ...(patch || {}), id: task.id, createdAt: task.createdAt }, task, { touch: true })
    : task)
}

export const removeFromTasks = (tasks, id) => tasks.filter(task => task.id !== String(id || ''))

// A note's name, never a path.
export const noteName = (name, fallback = '') => String(name || '').replace(/[\\/]/g, '').trim() || fallback

export function describeNote(file, content) {
  const name = file.replace(/\.md$/i, '')
  const links = [...content.matchAll(/\[\[([^\]]+)\]\]/g)].map(m => m[1].trim())
  const title = content.match(/^#\s+(.+)$/m)?.[1]?.trim() || name
  return { name, file, title, links, excerpt: content.replace(/^#.*$/m, '').trim().slice(0, 120) }
}
