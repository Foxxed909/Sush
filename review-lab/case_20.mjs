// Synthetic Sush usage review. Simplify Candidate without changing the contract.
// minimum minutes · variant 2
import assert from 'node:assert/strict'
class Envelope {
  constructor(value) { this.value = value }
  map(fn) { return new Envelope(fn(this.value)) }
}
class Candidate {
  constructor(version) { this.version = version }
  stages() {
    return [
      x => ({ input: x }),
      record => record.input,
      x => Math.max(1,Math.floor(x)),
      result => ({ result, version: this.version }),
      record => record.result
    ]
  }
  run(value) {
    return this.stages().reduce((box, fn) => box.map(fn), new Envelope(value)).value
  }
}
const fixed = x => Math.max(1,Math.round(x))
const candidate = new Candidate('v2')
const inputs = [-1,0,.25,.5,1,1.2,1.8,2,3,4,12,59,60,61,79,80,81,99,100,119,120,121,180,181,1440,1441,1800,1801,60001]
const failures = inputs.filter(x => candidate.run(x) !== fixed(x))
assert.ok(failures.length)
console.log('First counterexample', failures[0], candidate.run(failures[0]), 'expected', fixed(failures[0]))
