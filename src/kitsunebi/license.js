// Offline unlock codes, as in src/main/license.js: the same signed codes, the
// same sush-license.json in userData, the same tier table.
import { resolveStoredLicense, verifySignedCode } from '../main/license-core.mjs'
import { TIER_FEATURES } from '../main/license-tiers.mjs'
import { env, fs, join } from './kb'

const file = () => join(env.userData, 'sush-license.json')
const listeners = new Set()

// Read once at boot and after each change, so can() stays synchronous.
let current = { tier: 'free' }

export async function initLicense() {
  current = resolveStoredLicense(await fs.readJson(file(), null))
}

// Re-verified on each read, so a trial that lapses mid-session falls back to
// the permanent code kept beside it (or to free). It is one HMAC.
const live = () => resolveStoredLicense(current.code ? current : null)

export const featuresOf = (tier = live().tier) => TIER_FEATURES[tier] || TIER_FEATURES.free
export const can = feature => !!featuresOf()[feature]

export function licensePublic() {
  const lic = live()
  const fallback = lic.expiry && lic.previousCode ? verifySignedCode(lic.previousCode) : null
  return {
    tier: lic.tier,
    expiry: lic.expiry || null,
    fallbackTier: fallback?.ok && !fallback.expiry ? fallback.tier : null,
    features: featuresOf(lic.tier),
    tiers: TIER_FEATURES
  }
}

function changed() {
  const pub = licensePublic()
  for (const fn of listeners) { try { fn(pub) } catch {} }
}

export function onLicenseChanged(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export async function redeemCode(raw) {
  const v = verifySignedCode(raw)
  if (!v.ok) return v
  const data = { tier: v.tier, code: String(raw).trim().toUpperCase(), redeemedAt: Date.now() }
  if (v.expiry) {
    data.expiry = v.expiry
    // A trial keeps the permanent code the user already owns.
    const keeper = current.code && !current.expiry && verifySignedCode(current.code).ok ? current.code : current.previousCode
    if (keeper) data.previousCode = keeper
  }
  try { await fs.writeJson(file(), data) } catch (err) { return { ok: false, error: String(err?.message || err) } }
  current = resolveStoredLicense(data)
  changed()
  return { ok: true, tier: v.tier, features: TIER_FEATURES[v.tier], ...licensePublic() }
}

export async function clearLicense() {
  try {
    if (await fs.exists(file())) await fs.remove(file())
  } catch (err) {
    return { ok: false, error: String(err?.message || 'Could not remove the saved license.'), ...licensePublic() }
  }
  current = { tier: 'free' }
  changed()
  return { ok: true, tier: 'free', features: TIER_FEATURES.free, ...licensePublic() }
}
