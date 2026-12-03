import { SIGNATURE_LENGTH, verifyLicenseSignature } from './license-keys.mjs'

const PAID_TIERS = new Set(['plus', 'dev', 'pro', 'ultra', 'max', 'enterprise'])

function freeLicense() {
  return { tier: 'free' }
}

function normalizedCode(raw) {
  return String(raw || '').trim().toUpperCase()
}

function validCalendarDate(value) {
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(4, 6))
  const day = Number(value.slice(6, 8))
  const date = new Date(Date.UTC(year, month - 1, day, 23, 59, 59))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) return null
  return date
}

const TIER_RE = 'PLUS|DEV|PRO|ULTRA|MAX|ENTERPRISE'
const SIG = `[0-9A-Z]{${SIGNATURE_LENGTH}}`
const PLAIN_RE = new RegExp(`^SUSH-(${TIER_RE})-([0-9A-Z]{8})-(${SIG})$`)
const DATED_RE = new RegExp(`^SUSH-(${TIER_RE})-(\\d{8})-([0-9A-Z]{8})-(${SIG})$`)
// The retired HMAC format (10-char signature). Its secret was public, so these
// can be forged by anyone and are refused with a clear message.
const LEGACY_RE = new RegExp(`^SUSH-(${TIER_RE})-(\\d{8}-)?[0-9A-Z]{8}-[0-9A-Z]{10}$`)

// Pure verifier used by both the Electron-backed license store and unit tests.
// `now` and `publicKey` are injectable so tests are deterministic and can sign
// with a throwaway key.
export function verifySignedCode(raw, now = Date.now(), publicKey) {
  const code = normalizedCode(raw).replace(/\s+/g, '')
  const plain = code.match(PLAIN_RE)
  const dated = code.match(DATED_RE)
  let tier, nonce, signature, expiry = null
  if (plain) { ;[, tier, nonce, signature] = plain }
  else if (dated) { ;[, tier, expiry, nonce, signature] = dated }
  else if (LEGACY_RE.test(code)) return { ok: false, error: 'This is an old-style code that is no longer accepted. Ask for a new one.' }
  else return { ok: false, error: 'That code doesn’t look right.' }

  tier = tier.toLowerCase()
  if (!PAID_TIERS.has(tier) || !verifyLicenseSignature(tier, nonce, expiry, signature, publicKey)) {
    return { ok: false, error: 'That code isn’t valid.' }
  }
  if (expiry) {
    const expiryDate = validCalendarDate(expiry)
    if (!expiryDate) return { ok: false, error: 'That code has an invalid expiry date.' }
    if (Number(now) > expiryDate.getTime()) return { ok: false, error: 'This code has expired.' }
  }
  return { ok: true, tier, expiry, code }
}

// Resolve an untrusted JSON record from disk. Tier and expiry are always derived
// from a verified code; fields such as { tier: 'max' } can never grant access.
export function resolveStoredLicense(data, now = Date.now(), publicKey) {
  if (!data || typeof data !== 'object') return freeLicense()

  const current = verifySignedCode(data.code, now, publicKey)
  if (current.ok) {
    const resolved = { tier: current.tier, code: current.code }
    if (current.expiry) resolved.expiry = current.expiry
    if (Number.isFinite(data.redeemedAt)) resolved.redeemedAt = data.redeemedAt

    // Preserve a valid permanent fallback for an active trial, but never trust
    // or surface an unverified previous code.
    if (current.expiry) {
      const previous = verifySignedCode(data.previousCode, now, publicKey)
      if (previous.ok && !previous.expiry) resolved.previousCode = previous.code
    }
    return resolved
  }

  const previous = verifySignedCode(data.previousCode, now, publicKey)
  if (previous.ok && !previous.expiry) {
    return { tier: previous.tier, code: previous.code }
  }
  return freeLicense()
}
