import { createCipheriv, createHash, hkdfSync, scryptSync } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

// Dev-fixture-only deterministic test passphrase and seed material.
// Documented in the dev vault's Welcome.md for testing piframe-private unlock/lock flows.
const DEV_TEST_PASSPHRASE = 'piframe-dev'
const ENVELOPE_MAGIC = Buffer.from([0x50, 0x49, 0x46, 0x50, 0x52, 0x49, 0x56, 0x01]) // "PIFPRIV\x01"
const FILE_HKDF_INFO = Buffer.from('piframe-private:file:v1', 'utf8')
const SCRYPT_PARAMS = { N: 131_072, r: 8, p: 1, dkLen: 32 }

function deterministicBytes(label, length) {
  return createHash('sha256').update(`piframe-private:dev-fixture:${label}`).digest().subarray(0, length)
}

function buildKeyWrapAad(params, saltBase64) {
  return Buffer.from(
    `piframe-private-vault:v1:scrypt:${params.N}:${params.r}:${params.p}:${saltBase64}`,
    'utf8'
  )
}

function createDeterministicVaultKeyHeader(password, vmk) {
  const salt = deterministicBytes('vault-salt', 32)
  const saltBase64 = salt.toString('base64')
  const iv = deterministicBytes('vault-iv', 12)
  const kek = scryptSync(Buffer.from(password, 'utf8'), salt, SCRYPT_PARAMS.dkLen, {
    N: SCRYPT_PARAMS.N,
    r: SCRYPT_PARAMS.r,
    p: SCRYPT_PARAMS.p,
    maxmem: 256 * 1024 * 1024
  })
  try {
    const cipher = createCipheriv('aes-256-gcm', kek, iv)
    cipher.setAAD(buildKeyWrapAad(SCRYPT_PARAMS, saltBase64))
    const ciphertext = Buffer.concat([cipher.update(vmk), cipher.final()])
    const tag = cipher.getAuthTag()
    return {
      format: 'piframe-private-vault',
      version: 1,
      kdf: {
        alg: 'scrypt',
        N: SCRYPT_PARAMS.N,
        r: SCRYPT_PARAMS.r,
        p: SCRYPT_PARAMS.p,
        dkLen: SCRYPT_PARAMS.dkLen,
        salt: saltBase64
      },
      keyWrap: {
        alg: 'aes-256-gcm',
        iv: iv.toString('base64'),
        ciphertext: ciphertext.toString('base64'),
        tag: tag.toString('base64')
      }
    }
  } finally {
    kek.fill(0)
  }
}

function encryptDeterministicEnvelope(vmk, plaintext, label) {
  const salt = deterministicBytes(`file-salt:${label}`, 32)
  const iv = deterministicBytes(`file-iv:${label}`, 12)
  const headerObj = {
    v: 1,
    alg: 'aes-256-gcm',
    hkdf: 'sha512',
    salt: salt.toString('base64'),
    iv: iv.toString('base64')
  }
  const headerBytes = Buffer.from(JSON.stringify(headerObj), 'utf8')
  const lenBytes = Buffer.allocUnsafe(4)
  lenBytes.writeUInt32BE(headerBytes.byteLength, 0)
  const headerAad = Buffer.concat([ENVELOPE_MAGIC, lenBytes, headerBytes])

  const fileKey = Buffer.from(hkdfSync('sha512', vmk, salt, FILE_HKDF_INFO, 32))
  try {
    const cipher = createCipheriv('aes-256-gcm', fileKey, iv)
    cipher.setAAD(headerAad)
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
    const tag = cipher.getAuthTag()
    return Buffer.concat([headerAad, tag, ciphertext])
  } finally {
    fileKey.fill(0)
  }
}

export async function seed({ vaultDir }) {
  const vmk = Buffer.from(deterministicBytes('vmk', 32))
  try {
    const header = createDeterministicVaultKeyHeader(DEV_TEST_PASSPHRASE, vmk)
    writeFileSync(
      path.join(vaultDir, '.piflock-vault'),
      `${JSON.stringify(header, null, 2)}\n`,
      'utf8'
    )

    const privateDir = path.join(vaultDir, 'private')
    mkdirSync(privateDir, { recursive: true })
    writeFileSync(
      path.join(privateDir, '.pifprivate'),
      `${JSON.stringify({ format: 'piframe-private-folder', version: 1 }, null, 2)}\n`,
      'utf8'
    )

    const secretMarkdown = [
      '# Private Notes',
      '',
      'This file is encrypted at rest with `piframe-private` (scrypt + HKDF-SHA-512 + AES-256-GCM).',
      '',
      '- Test passphrase: `piframe-dev`',
      '- Pi sessions and external apps cannot read this file on disk.',
      '- Try locking the vault, editing this note while unlocked, or marking another file private from the file tree context menu.',
      ''
    ].join('\n')

    const envelope = encryptDeterministicEnvelope(
      vmk,
      Buffer.from(secretMarkdown, 'utf8'),
      'private/secret-notes.md'
    )
    writeFileSync(path.join(privateDir, 'secret-notes.md.pifenc'), envelope)
  } finally {
    vmk.fill(0)
  }
}
