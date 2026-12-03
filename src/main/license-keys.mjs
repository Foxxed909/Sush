// Unlock-code signatures: Ed25519, not a shared secret.
//
// The app ships only the PUBLIC key below, which can verify codes but not make
// them. The private key never enters this repository: the offline minter
// (tools/mint-code.mjs) reads it from SUSH_LICENSE_KEY_FILE or
// ~/.sush/license-signing-key.pem. Before this, an HMAC secret was compiled
// into the app and committed to a public repo, so anyone could mint any tier.
//
// Kept PURE (no electron import) so the main process, the minter (plain node)
// and the tests share one implementation.
import { createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from 'crypto'

// Raw 32-byte Ed25519 public key, base64. Replace it (and redistribute codes)
// only if the private key is lost or leaked: every code minted with the old
// key stops verifying.
export const PUBLIC_KEY_B64 = 'NQKmsVLWQl22PfYNCBPQJ1GNwGER7J+QI5kef0T/dcc='

export const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ' // Crockford-ish: no I/L/O/U
export const TIERS = ['plus', 'dev', 'pro', 'ultra', 'max', 'enterprise']
export const SIGNATURE_LENGTH = 103 // 64 bytes in 5-bit symbols

// DER prefix that wraps a raw Ed25519 key as SubjectPublicKeyInfo.
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

export function publicKeyFromRaw(b64) {
  const raw = Buffer.from(String(b64), 'base64')
  if (raw.length !== 32) throw new Error('Ed25519 public key must be 32 bytes')
  return createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' })
}

export function rawPublicKey(publicKey) {
  return publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64')
}

export function loadPrivateKey(pem) {
  const key = createPrivateKey(pem)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('license signing key must be Ed25519')
  return key
}

let defaultKey = null
export function defaultPublicKey() {
  if (!defaultKey) defaultKey = publicKeyFromRaw(PUBLIC_KEY_B64)
  return defaultKey
}

// The exact bytes a code's signature covers. Versioned and tier/expiry-bound,
// so neither can be edited without invalidating the signature.
export function licenseMessage(tier, nonce, expiry) {
  return Buffer.from(`sush-license-v2|${tier}|${expiry || ''}|${nonce}`, 'utf8')
}

export function encodeB32(bytes) {
  let bits = 0, value = 0, out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
    value &= (1 << bits) - 1
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31]
  return out
}

export function decodeB32(text, byteLength) {
  let bits = 0, value = 0
  const out = []
  for (const ch of String(text)) {
    const n = B32.indexOf(ch)
    if (n < 0) return null
    value = (value << 5) | n
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255)
      bits -= 8
    }
    value &= (1 << bits) - 1
  }
  // Leftover padding bits must be zero, so every signature has one spelling.
  if (out.length !== byteLength || value !== 0) return null
  return Buffer.from(out)
}

export function signLicense(privateKey, tier, nonce, expiry) {
  return encodeB32(edSign(null, licenseMessage(tier, nonce, expiry), privateKey))
}

export function verifyLicenseSignature(tier, nonce, expiry, signature, publicKey = defaultPublicKey()) {
  const sig = decodeB32(signature, 64)
  if (!sig) return false
  try {
    return edVerify(null, licenseMessage(tier, nonce, expiry), publicKey, sig)
  } catch {
    return false
  }
}

// Random base32 string of length n (for nonces in the minter).
export function rand32(n, randomBytes) {
  const b = randomBytes(n)
  let o = ''
  for (let i = 0; i < n; i++) o += B32[b[i] % 32]
  return o
}
