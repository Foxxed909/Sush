import { existsSync } from 'fs'
import { join } from 'path'
import {
  atomicWriteJson, migrateLegacyOnce, migrationMarkerPath, protectConfigKey,
  readJsonObject, resolveIdentityStorage, safeStorageState
} from './secure-storage.js'

// One implementation of the voice credential boundary, with a distinct cache
// and migration namespace for each provider family (STT and TTS).
export function createVoiceConfigStore({ storage, getContext, fileName, migrationName, emptyConfig, normalizeConfig }) {
  const caches = new Map()

  function secureLoadedConfig(scope, config) {
    const status = safeStorageState(storage)
    const protectedConfig = protectConfigKey(config, storage, status)
    if (!protectedConfig.ok) return { ok: false, error: protectedConfig.error }
    try {
      if (protectedConfig.changed) atomicWriteJson(scope.target, protectedConfig.config)
    } catch {
      return { ok: false, error: 'persist-failed' }
    }
    caches.set(scope.target, protectedConfig.config)
    return { ok: true, config: protectedConfig.config, target: scope.target, security: status }
  }

  function load() {
    const context = getContext()
    const scope = resolveIdentityStorage({ ...context, fileName, legacyPath: join(context.userData, fileName) })
    if (!scope.ok) return scope
    if (caches.has(scope.target)) return secureLoadedConfig(scope, caches.get(scope.target))
    if (existsSync(scope.target)) {
      try { return secureLoadedConfig(scope, normalizeConfig(readJsonObject(scope.target))) }
      catch { return { ok: false, error: 'config-invalid' } }
    }
    if (scope.kind !== 'identity' || !scope.ownsLegacy || !existsSync(scope.legacyPath)) {
      return secureLoadedConfig(scope, emptyConfig())
    }
    const status = safeStorageState(storage)
    const migrated = migrateLegacyOnce({
      marker: migrationMarkerPath(context.userData, migrationName),
      identityId: scope.identityId,
      target: scope.target,
      transform: () => {
        const protectedConfig = protectConfigKey(normalizeConfig(readJsonObject(scope.legacyPath)), storage, status)
        if (!protectedConfig.ok) throw new Error(protectedConfig.error)
        return protectedConfig.config
      }
    })
    if (!migrated.ok && migrated.error === 'legacy-claimed') return secureLoadedConfig(scope, emptyConfig())
    if (!migrated.ok) return { ok: false, error: migrated.cause?.message || migrated.error }
    caches.set(scope.target, migrated.value)
    return { ok: true, config: migrated.value, target: scope.target, security: status }
  }

  function save(loaded, config, apiKey) {
    if (apiKey !== undefined) {
      const key = String(apiKey || '')
      if (!key) { config.key = ''; config.keyEnc = false }
      else if (loaded.security.secure) {
        try { config.key = storage.encryptString(key).toString('base64'); config.keyEnc = true }
        catch { return { ok: false, error: 'key-encryption-failed' } }
      } else { config.key = key; config.keyEnc = false }
    }
    try { atomicWriteJson(loaded.target, config) }
    catch { return { ok: false, error: 'persist-failed' } }
    caches.set(loaded.target, config)
    return { ok: true }
  }

  function decryptKey(config) {
    if (!config.key) return ''
    if (!config.keyEnc) return config.key
    try { return storage.decryptString(Buffer.from(config.key, 'base64')) } catch { return '' }
  }

  return { load, save, decryptKey }
}

// A failed request's body, for error messages; '' if it cannot be read.
export async function safeText(res) { try { return await res.text() } catch { return '' } }
