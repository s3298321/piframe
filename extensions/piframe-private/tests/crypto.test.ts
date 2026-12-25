import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  CorruptEnvelopeError,
  createVaultKeyHeader,
  decryptFileEnvelope,
  encryptFileEnvelope,
  ENVELOPE_MAGIC,
  InvalidPasswordError,
  parseVaultKeyHeader,
  rewrapVaultKeyHeader,
  type ScryptParams,
  unwrapVaultKeyHeader,
  zeroBuffer
} from '../src/main/crypto'

const FAST_SCRYPT: ScryptParams = {
  N: 16_384,
  r: 8,
  p: 1,
  dkLen: 32
}

describe('piframe-private PQ crypto', () => {
  it('creates, serializes, parses, and unwraps a vault key header', () => {
    const { header, vmk } = createVaultKeyHeader('correct-horse-battery-staple', FAST_SCRYPT)
    expect(vmk.byteLength).toBe(32)

    const parsed = parseVaultKeyHeader(JSON.stringify(header))
    const unwrapped = unwrapVaultKeyHeader(parsed, 'correct-horse-battery-staple')
    expect(unwrapped.equals(vmk)).toBe(true)

    zeroBuffer(vmk)
    zeroBuffer(unwrapped)
    expect(vmk.every((b) => b === 0)).toBe(true)
  })

  it('rejects incorrect passwords and tampered vault headers', () => {
    const { header, vmk } = createVaultKeyHeader('secret-pass', FAST_SCRYPT)
    zeroBuffer(vmk)

    expect(() => unwrapVaultKeyHeader(header, 'wrong-pass')).toThrow(InvalidPasswordError)

    // Tamper with KDF parameter N -> must fail AAD authentication
    const tamperedN = structuredClone(header)
    tamperedN.kdf.N = 32_768
    expect(() => unwrapVaultKeyHeader(tamperedN, 'secret-pass')).toThrow(InvalidPasswordError)

    // Tamper with ciphertext byte
    const tamperedCt = structuredClone(header)
    const ctBytes = Buffer.from(tamperedCt.keyWrap.ciphertext, 'base64')
    ctBytes[0] = (ctBytes[0]! ^ 0xff) & 0xff
    tamperedCt.keyWrap.ciphertext = ctBytes.toString('base64')
    expect(() => unwrapVaultKeyHeader(tamperedCt, 'secret-pass')).toThrow(InvalidPasswordError)
  })

  it('rewraps the VMK under a new password without re-encrypting existing files', () => {
    const { vmk } = createVaultKeyHeader('old-password', FAST_SCRYPT)
    const plaintext = Buffer.from('Top secret private markdown note #1', 'utf8')
    const envelope = encryptFileEnvelope(vmk, plaintext)

    const rewrappedHeader = rewrapVaultKeyHeader(vmk, 'new-password-2026', FAST_SCRYPT)
    zeroBuffer(vmk)

    expect(() => unwrapVaultKeyHeader(rewrappedHeader, 'old-password')).toThrow(
      InvalidPasswordError
    )
    const newVmk = unwrapVaultKeyHeader(rewrappedHeader, 'new-password-2026')
    const decrypted = decryptFileEnvelope(newVmk, envelope)
    expect(decrypted.toString('utf8')).toBe('Top secret private markdown note #1')
    zeroBuffer(newVmk)
  })

  it('encrypts and decrypts empty, UTF-8, and multi-MB binary files with zero base64 bloat', () => {
    const { vmk } = createVaultKeyHeader('vault-pw', FAST_SCRYPT)
    try {
      for (const sample of [
        Buffer.alloc(0),
        Buffer.from('Hello 🌍 private note\nLine 2', 'utf8'),
        randomBytes(2 * 1024 * 1024 + 137)
      ]) {
        const envelope = encryptFileEnvelope(vmk, sample)
        expect(envelope.subarray(0, ENVELOPE_MAGIC.byteLength).equals(ENVELOPE_MAGIC)).toBe(true)
        // Overhead is only magic + len + JSON header + 16-byte GCM tag (< 300 bytes)
        expect(envelope.byteLength - sample.byteLength).toBeLessThan(300)

        const decrypted = decryptFileEnvelope(vmk, envelope)
        expect(decrypted.equals(sample)).toBe(true)
      }
    } finally {
      zeroBuffer(vmk)
    }
  })

  it('produces unique ciphertexts on repeated encryptions of identical plaintext', () => {
    const { vmk } = createVaultKeyHeader('vault-pw', FAST_SCRYPT)
    try {
      const sample = Buffer.from('identical content', 'utf8')
      const a = encryptFileEnvelope(vmk, sample)
      const b = encryptFileEnvelope(vmk, sample)
      expect(a.equals(b)).toBe(false)
      expect(decryptFileEnvelope(vmk, a).equals(sample)).toBe(true)
      expect(decryptFileEnvelope(vmk, b).equals(sample)).toBe(true)
    } finally {
      zeroBuffer(vmk)
    }
  })

  it('detects tampering in header, tag, or ciphertext and rejects wrong vault key', () => {
    const { vmk: vmk1 } = createVaultKeyHeader('pw-one', FAST_SCRYPT)
    const { vmk: vmk2 } = createVaultKeyHeader('pw-two', FAST_SCRYPT)
    try {
      const env = encryptFileEnvelope(vmk1, Buffer.from('integrity test', 'utf8'))

      // Wrong vault key
      expect(() => decryptFileEnvelope(vmk2, env)).toThrow(CorruptEnvelopeError)

      // Flip a bit in ciphertext
      const flippedCt = Buffer.from(env)
      flippedCt[flippedCt.byteLength - 1] = flippedCt[flippedCt.byteLength - 1]! ^ 0x01
      expect(() => decryptFileEnvelope(vmk1, flippedCt)).toThrow(CorruptEnvelopeError)

      // Flip a bit in JSON header
      const flippedHdr = Buffer.from(env)
      flippedHdr[20] = flippedHdr[20]! ^ 0x01
      expect(() => decryptFileEnvelope(vmk1, flippedHdr)).toThrow(CorruptEnvelopeError)

      // Truncated file
      expect(() => decryptFileEnvelope(vmk1, env.subarray(0, 10))).toThrow(CorruptEnvelopeError)
    } finally {
      zeroBuffer(vmk1)
      zeroBuffer(vmk2)
    }
  })

  it('binds optional extra AAD into envelope authentication without breaking legacy envelopes', () => {
    const { vmk } = createVaultKeyHeader('aad-pw', FAST_SCRYPT)
    try {
      const payload = Buffer.from('domain-separated secret', 'utf8')
      const legacyEnv = encryptFileEnvelope(vmk, payload)
      expect(decryptFileEnvelope(vmk, legacyEnv).equals(payload)).toBe(true)
      expect(() => decryptFileEnvelope(vmk, legacyEnv, '')).toThrow(CorruptEnvelopeError)
      expect(() => decryptFileEnvelope(vmk, legacyEnv, 'scope:a')).toThrow(CorruptEnvelopeError)

      const boundEnv = encryptFileEnvelope(vmk, payload, 'scope:a')
      expect(decryptFileEnvelope(vmk, boundEnv, 'scope:a').equals(payload)).toBe(true)
      expect(() => decryptFileEnvelope(vmk, boundEnv)).toThrow(CorruptEnvelopeError)
      expect(() => decryptFileEnvelope(vmk, boundEnv, 'scope:b')).toThrow(CorruptEnvelopeError)
    } finally {
      zeroBuffer(vmk)
    }
  })
})
