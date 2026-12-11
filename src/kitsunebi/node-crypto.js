// The one piece of Node's crypto that shared main-process modules use
// (license-secret.mjs signs codes with createHmac), over @noble/hashes. The
// Kitsunebi build aliases `crypto` to this file.
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'

const bytes = value => (typeof value === 'string' ? new TextEncoder().encode(value) : value)

export function createHmac(algorithm, key) {
  if (algorithm !== 'sha256') throw new Error(`createHmac: only sha256 is available, not ${algorithm}`)
  const mac = hmac.create(sha256, bytes(key))
  return {
    update(data) { mac.update(bytes(data)); return this },
    digest() { return mac.digest() }
  }
}
