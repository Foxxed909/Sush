import { test } from 'vitest'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createVoiceConfigStore } from '../src/main/voice-config.js'

const ids = ['a1b2c3d4', 'b1c2d3e4', 'c1d2e3f4']
const emptyConfig = () => ({ provider: 'default', model: '', key: '', keyEnc: false })
const normalizeConfig = value => ({ ...emptyConfig(), ...value })

function fixture(fn) {
  const userData = mkdtempSync(join(tmpdir(), 'sush-zero-voice-'))
  const state = { userData, users: ids.map(id => ({ id })), activeUser: { id: ids[0] }, legacyOwnerId: ids[0], legacyOwnershipEstablished: true, available: true, failEncrypt: false, failDecrypt: false }
  // A fake keyring tests state transitions, not the cryptography of Electron.
  const storage = {
    isEncryptionAvailable: () => state.available,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString(value) {
      if (state.failEncrypt) throw new Error('encryption unavailable')
      return Buffer.from('test-keyring:' + value)
    },
    decryptString(value) {
      const text = value.toString('utf8')
      if (state.failDecrypt || !text.startsWith('test-keyring:')) throw new Error('bad ciphertext')
      return text.slice('test-keyring:'.length)
    }
  }
  const make = family => createVoiceConfigStore({ storage, getContext: () => state, fileName: `sush-${family}.json`, migrationName: `${family}-config`, emptyConfig, normalizeConfig })
  const path = (family, id) => id ? join(userData, 'identities', id, `sush-${family}.json`) : join(userData, `sush-${family}.json`)
  const write = (file, value) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value)) }
  try { return fn({ state, make, path, write, userData }) }
  finally { rmSync(userData, { recursive: true, force: true }) }
}

function update(store, model, apiKey) {
  const loaded = store.load()
  if (!loaded.ok) return loaded
  return store.save(loaded, { ...loaded.config, model }, apiKey)
}

test('voice config: generated switches, writes, clears, reloads and encryption failures preserve family and identity boundaries', () => fixture(({ state, make, path }) => {
  let seed = 0x904
  const random = max => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % max }
  const families = ['stt', 'tts']
  let stores = Object.fromEntries(families.map(f => [f, make(f)]))
  const expected = new Map()
  for (let step = 0; step < 240; step++) {
    const family = families[random(families.length)]
    const id = ids[random(ids.length)]
    const slot = `${family}:${id}`
    const previous = expected.get(slot) || { model: '', key: '' }
    const action = random(6)
    state.activeUser = { id }
    state.failEncrypt = false
    if (action === 0) { state.activeUser = null; assert.deepEqual(stores[family].load(), { ok: false, error: 'no-user' }); continue }
    if (action === 1) stores = Object.fromEntries(families.map(f => [f, make(f)]))
    if (action >= 2) {
      const model = `model-${step}`
      const key = action === 2 ? undefined : action === 3 ? '' : `synthetic-key-${step}`
      state.failEncrypt = action === 5
      assert.deepEqual(update(stores[family], model, key), action === 5 ? { ok: false, error: 'key-encryption-failed' } : { ok: true })
      if (action !== 5) expected.set(slot, { model, key: key === undefined ? previous.key : key })
    }
    state.failEncrypt = false
    for (const checkFamily of families) for (const checkId of ids) {
      state.activeUser = { id: checkId }
      const loaded = stores[checkFamily].load()
      assert.equal(loaded.ok, true, `step ${step}`)
      const wanted = expected.get(`${checkFamily}:${checkId}`) || { model: '', key: '' }
      assert.equal(loaded.config.model, wanted.model)
      assert.equal(stores[checkFamily].decryptKey(loaded.config), wanted.key)
      const target = path(checkFamily, checkId)
      if (existsSync(target)) {
        const disk = JSON.parse(readFileSync(target, 'utf8'))
        assert.equal(disk.model, wanted.model)
        assert.equal(disk.keyEnc, Boolean(wanted.key))
        if (wanted.key) assert.notEqual(disk.key, wanted.key)
      }
    }
  }
}), 30_000)

test('voice config: each legacy migration is exclusive, independent and never rewrites its source', () => fixture(({ state, make, path, write, userData }) => {
  for (const family of ['stt', 'tts']) {
    const legacy = { ...emptyConfig(), model: `${family}-legacy`, key: `${family}-legacy-key` }
    write(path(family), legacy)
    state.activeUser = { id: ids[1] }
    const store = make(family)
    assert.deepEqual(store.load().config, emptyConfig())
    state.activeUser = { id: ids[0] }
    const migrated = store.load()
    assert.equal(migrated.ok, true)
    assert.equal(migrated.config.keyEnc, true)
    assert.equal(store.decryptKey(migrated.config), legacy.key)
    assert.deepEqual(JSON.parse(readFileSync(path(family), 'utf8')), legacy)
    const marker = JSON.parse(readFileSync(join(userData, '.legacy-migrations', `${family}-config.json`), 'utf8'))
    assert.equal(marker.claimedBy, ids[0]); assert.equal(marker.state, 'complete')
    // Even if the recorded legacy owner changes, the completed marker denies a second migration.
    state.activeUser = { id: ids[2] }; state.legacyOwnerId = ids[2]
    assert.deepEqual(make(family).load().config, emptyConfig())
    assert.equal(existsSync(path(family, ids[2])), false)
    state.legacyOwnerId = ids[0]
  }
}))

test('voice config: failed disk write does not commit new values to cache', () => fixture(({ make, path }) => {
  for (const family of ['stt', 'tts']) {
    const store = make(family)
    const target = path(family, ids[0])
    assert.equal(store.load().ok, true)
    mkdirSync(target, { recursive: true }) // rename of a JSON file onto this directory fails
    assert.deepEqual(update(store, 'not-committed', 'not-committed'), { ok: false, error: 'persist-failed' })
    assert.deepEqual(store.load().config, emptyConfig())
    rmSync(target, { recursive: true })
    assert.deepEqual(update(store, 'committed', 'synthetic'), { ok: true })
    assert.equal(make(family).load().config.model, 'committed')
  }
}))

test('voice config: insecure fallback, later protection, unavailable keyring and corrupt data are explicit', () => fixture(({ state, make, path, write }) => {
  for (const family of ['stt', 'tts']) {
    state.available = false
    const store = make(family)
    assert.deepEqual(update(store, 'one', 'synthetic'), { ok: true })
    assert.equal(store.load().config.keyEnc, false)
    assert.equal(store.load().security.secure, false)
    state.available = true
    assert.equal(store.load().config.keyEnc, true)
    state.failDecrypt = true
    assert.deepEqual(store.load(), { ok: false, error: 'key-decryption-failed' })
    state.failDecrypt = false; state.available = false
    assert.deepEqual(store.load(), { ok: false, error: 'secure-storage-unavailable' })
    state.available = true
    write(path(family, ids[0]), ['invalid'])
    assert.deepEqual(make(family).load(), { ok: false, error: 'config-invalid' })
  }
}))
