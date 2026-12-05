import { test } from 'vitest'
import assert from 'node:assert/strict'
import { addCustomAgent, loadCustomAgents, removeCustomAgent } from '../src/renderer/src/lib/agents.js'

test('custom agents: success agrees with storage, unique IDs and the 12-slot cap across generated actions', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const storage = new Map()
  let failWrite = false
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => { if (failWrite) throw new Error('storage unavailable'); storage.set(key, String(value)) }
  } })
  try {
    let seed = 0x2037
    const next = max => { seed = (Math.imul(1664525, seed) + 1013904223) >>> 0; return (seed >>> 8) % max }
    const colors = ['#abc', '#abcd', '#a1b2c3', '#a1b2c3d4', '#12345', '#1234567', '#zzzzzz', 'red']
    const model = new Map()
    for (let step = 0; step < 1500; step++) {
      const number = next(30)
      const id = `custom-agent-${number}`
      if (next(5) === 0) {
        failWrite = false
        removeCustomAgent(id)
        model.delete(id)
      } else {
        failWrite = next(9) === 0
        const color = colors[next(colors.length)]
        const shouldAdd = !failWrite && model.size < 12 && !model.has(id)
        const result = addCustomAgent({ label: `Agent ${number}`, command: `agent-${number}`, color })
        assert.equal(result.ok, shouldAdd, `seed 0x2037 step ${step}`)
        if (shouldAdd) {
          assert.equal(result.id, id)
          const valid = [4, 5, 7, 9].includes(color.length) && color[0] === '#' && [...color.slice(1)].every(c => '0123456789abcdefABCDEF'.includes(c))
          model.set(id, valid ? color : '#8b9bb0')
        }
      }
      assert.deepEqual(loadCustomAgents().map(agent => [agent.id, agent.color]), [...model], `seed 0x2037 step ${step}`)
    }
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  }
})
