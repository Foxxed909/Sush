import { describe, expect, it } from 'vitest'
import { mintCodes, parseMintRequest } from '../src/main/license-mint.mjs'
import { generateKeyPairSync } from 'crypto'
import { verifySignedCode as verifyWith } from '../src/main/license-core.mjs'
import { SIGNATURE_LENGTH, decodeB32, encodeB32 } from '../src/main/license-keys.mjs'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const verifySignedCode = code => verifyWith(code, Date.now(), publicKey)
import { TIER_FEATURES } from '../src/main/license.js'
import { allowanceFor } from '../src/main/credits.js'

describe('offline license mint arguments', () => {
  it('rejects impossible calendar dates instead of minting unusable codes', () => {
    expect(parseMintRequest(['pro', '1', '2026-02-31'])).toMatchObject({
      ok: false,
      error: expect.stringContaining('valid calendar date')
    })
  })

  it('normalizes bounded integer counts and valid expiry dates', () => {
    expect(parseMintRequest(['max', '2.9', '2026-12-31'])).toEqual({
      ok: true,
      tier: 'max',
      count: 2,
      expiry: '20261231'
    })
    expect(parseMintRequest(['pro', '999'])).toMatchObject({ ok: true, count: 100 })
  })

  it('mints Enterprise codes that the app verifies as Enterprise', () => {
    const request = parseMintRequest(['enterprise', '1'])
    expect(request).toMatchObject({ ok: true, tier: 'enterprise', count: 1, expiry: null })
    const [code] = mintCodes(request, privateKey, () => Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]))
    expect(code).toMatch(new RegExp(`^SUSH-ENTERPRISE-[0-9A-Z]{8}-[0-9A-Z]{${SIGNATURE_LENGTH}}$`))
    expect(verifySignedCode(code)).toMatchObject({ ok: true, tier: 'enterprise' })
  })

  it('mints Dev codes for the developer-workflow tier', () => {
    const request = parseMintRequest(['dev', '1'])
    expect(request).toMatchObject({ ok: true, tier: 'dev', count: 1, expiry: null })
    const [code] = mintCodes(request, privateKey, () => Buffer.from([8, 7, 6, 5, 4, 3, 2, 1]))
    expect(code).toMatch(new RegExp(`^SUSH-DEV-[0-9A-Z]{8}-[0-9A-Z]{${SIGNATURE_LENGTH}}$`))
    expect(verifySignedCode(code)).toMatchObject({ ok: true, tier: 'dev' })
  })

  it('refuses to mint without the signing key', () => {
    expect(() => mintCodes(parseMintRequest(['plus']))).toThrow(/signing key/)
  })

  it('round-trips signatures through base32 with one spelling each', () => {
    const bytes = Buffer.from(Array.from({ length: 64 }, (_, i) => (i * 37) & 255))
    const text = encodeB32(bytes)
    expect(text).toHaveLength(SIGNATURE_LENGTH)
    expect(decodeB32(text, 64)).toEqual(bytes)
    const last = text.at(-1)
    expect(decodeB32(text.slice(0, -1) + (last === '1' ? '2' : '1'), 64)).toBeNull()
  })

  it('reserves developer workflows for Dev, Max, and Enterprise', () => {
    expect(TIER_FEATURES.dev).toMatchObject({
      slots: 5,
      gridCap: 10,
      developerWorkflows: true
    })
    expect(allowanceFor('dev')).toBe(90 * 60)
    for (const tier of ['free', 'plus', 'pro', 'ultra']) {
      expect(TIER_FEATURES[tier].developerWorkflows).toBe(false)
    }
    for (const tier of ['dev', 'max', 'enterprise']) {
      expect(TIER_FEATURES[tier].developerWorkflows).toBe(true)
    }
  })
})
