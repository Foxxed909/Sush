#!/usr/bin/env node
// Offline unlock-code minter. Codes are Ed25519-signed: the app ships only the
// public key (src/main/license-keys.mjs), so only whoever holds the private key
// can mint. Keep that key OUT of the repository.
//
//   node tools/mint-code.mjs plus               → one Plus code
//   node tools/mint-code.mjs pro 5              → five Pro codes
//   node tools/mint-code.mjs plus 3 2026-12-31  → three Plus trial codes that
//                                                 stop working after that date
//   node tools/mint-code.mjs --keygen           → make a new key pair (writes the
//                                                 private key, prints the public
//                                                 key for license-keys.mjs)
//
// The private key is read from $SUSH_LICENSE_KEY_FILE, else
// ~/.sush/license-signing-key.pem.
import { generateKeyPairSync } from 'crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'
import { mintCodes, parseMintRequest } from '../src/main/license-mint.mjs'
import { PUBLIC_KEY_B64, loadPrivateKey, rawPublicKey } from '../src/main/license-keys.mjs'
import { createPublicKey } from 'crypto'

const keyFile = process.env.SUSH_LICENSE_KEY_FILE || join(homedir(), '.sush', 'license-signing-key.pem')
const args = process.argv.slice(2)

if (args[0] === '--keygen') {
  if (existsSync(keyFile)) {
    console.error(`${keyFile} already exists; move it away first (every code it signed depends on it).`)
    process.exit(1)
  }
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  mkdirSync(dirname(keyFile), { recursive: true })
  writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  console.log(`Private key written to ${keyFile} (keep it secret, back it up).`)
  console.log(`Set PUBLIC_KEY_B64 in src/main/license-keys.mjs to:\n${rawPublicKey(publicKey)}`)
  process.exit(0)
}

const request = parseMintRequest(args)
if (!request.ok) {
  console.error(request.error)
  process.exit(1)
}
let privateKey
try {
  privateKey = loadPrivateKey(readFileSync(keyFile, 'utf8'))
} catch (e) {
  console.error(`Can't read the signing key at ${keyFile}: ${e.message}\nSet SUSH_LICENSE_KEY_FILE or run --keygen.`)
  process.exit(1)
}
if (rawPublicKey(createPublicKey(privateKey)) !== PUBLIC_KEY_B64) {
  console.error('This signing key does not match PUBLIC_KEY_B64 in src/main/license-keys.mjs; its codes would not verify.')
  process.exit(1)
}
for (const code of mintCodes(request, privateKey)) console.log(code)
