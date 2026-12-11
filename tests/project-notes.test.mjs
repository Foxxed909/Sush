import { describe, expect, it } from 'vitest'
import { addToTasks, describeNote, noteName, parseTasks, patchTasks, removeFromTasks, serializeTasks } from '../src/main/project-notes.mjs'

describe('project notes and tasks', () => {
  it('keeps note names out of other folders', () => {
    expect(noteName('../a/b')).toBe('..ab')
    expect(noteName('', 'note')).toBe('note')
  })

  it('describes a note', () => {
    expect(describeNote('plan.md', '# Plan\nSee [[ideas]] and [[ todo ]]')).toEqual({
      name: 'plan', file: 'plan.md', title: 'Plan', links: ['ideas', 'todo'], excerpt: 'See [[ideas]] and [[ todo ]]'
    })
  })

  it('adds, patches and removes tasks, keeping roles and statuses valid', () => {
    let tasks = addToTasks([], { title: 'Ship', files: 'a.js, b.js' })
    expect(tasks[0]).toMatchObject({ title: 'Ship', status: 'todo', role: 'Builder', files: ['a.js', 'b.js'] })
    const id = tasks[0].id
    tasks = patchTasks(tasks, id, { status: 'done', role: 'Wizard', id: 'stolen' })
    expect(tasks[0]).toMatchObject({ id, status: 'done', role: 'Builder' })
    expect(removeFromTasks(tasks, id)).toEqual([])
  })

  it('round-trips tasks.json and reads the old bare list', () => {
    const tasks = addToTasks([], { title: 'A' })
    expect(parseTasks(serializeTasks(tasks))).toEqual(tasks)
    expect(parseTasks('[{"title":"Old"}]')[0].title).toBe('Old')
  })
})
