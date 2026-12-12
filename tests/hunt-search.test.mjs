import { afterEach, expect, it, vi } from 'vitest'
import { scheduleHunt } from '../src/renderer/src/lib/huntSearch.js'

afterEach(() => { vi.useRealTimers() })

it.each(['', 'x', 'next'])('discards in-flight results when the query changes to "%s"', async next => {
  vi.useFakeTimers()
  const old = Promise.withResolvers()
  const publish = vi.fn()
  const search = vi.fn(term => term === 'first' ? old.promise : { ok: true, results: ['current'] })
  const cancel = scheduleHunt('first', search, publish)
  await vi.advanceTimersByTimeAsync(180)
  expect(search).toHaveBeenCalledWith('first')
  cancel()
  scheduleHunt(next, search, publish)
  old.resolve({ ok: true, results: ['stale'] })
  await vi.advanceTimersByTimeAsync(180)
  expect(publish.mock.calls).toEqual(next === 'next' ? [[['current']]] : [])
})
