/**
 * Post-quantum resistant local vault encryption using Node.js `node:crypto` (OpenSSL 3).
 *
 * Security model (NIST CNSA 2.0 compliant symmetric + KDF stack, zero RSA/ECC):
 * - Password KDF      : scrypt (N=131072, r=8, p=1, 256-bit salt -> 256-bit KEK)
 * - Master key wrap   : AES-256-GCM (256-bit VMK, 96-bit IV, AAD bound to KDF params)
 * - Per-file key KDF  : HKDF-SHA-512 (256-bit VMK + 256-bit fresh salt -> 256-bit DEK)
 * - File encryption   : AES-256-GCM (256-bit DEK, fresh 96-bit IV, full header AAD)
 *
 * Binary file envelope (0% base64 bloat):
 *   [0..7]             Magic bytes: "PIFPRIV\x01" (8 bytes)
 *   [8..11]            uint32BE headerLen (<= 65536)
 *   [12..12+L)         UTF-8 JSON header { v: 1, alg: "aes-256-gcm", hkdf: "sha512", salt, iv }
 *   [12+L..28+L)       16-byte GCM auth tag
 *   [28+L..EOF)        Raw ciphertext bytes (length === plaintext length)
 */

import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  scryptSync
} from 'node:crypto'

export const ENVELOPE_MAGIC = Buffer.from([0x50, 0x49, 0x46, 0x50, 0x52, 0x49, 0x56, 0x01]) // "PIFPRIV\x01"
export const MAX_HEADER_BYTES = 65_536
export const GCM_TAG_BYTES = 16
export const GCM_IV_BYTES = 12
export const KEY_BYTES = 32
export const SALT_BYTES = 32
export const FILE_HKDF_INFO = Buffer.from('piframe-private:file:v1', 'utf8')

export const ALGORITHM_SUMMARY = 'scrypt (256-bit) + HKDF-SHA-512 + AES-256-GCM (PQ-safe)'

export interface ScryptParams {
  N: number
  r: number
  p: number
  dkLen: number
}

export const DEFAULT_SCRYPT_PARAMS: ScryptParams = {
  N: 131_072, // 2^17 (~128 MiB memory-hard)
  r: 8,
  p: 1,
  dkLen: KEY_BYTES
}

const MAX_ALLOWED_SCRYPT_N = 1 << 20
const MAX_ALLOWED_SCRYPT_R = 32
const MAX_ALLOWED_SCRYPT_P = 8

export interface VaultKeyHeader {
  format: 'piframe-private-vault'
  version: 1
  kdf: {
    alg: 'scrypt'
    N: number
    r: number
    p: number
    dkLen: number
    salt: string
  }
  keyWrap: {
    alg: 'aes-256-gcm'
    iv: string
    ciphertext: string
    tag: string
  }
}

export interface FileEnvelopeHeader {
  v: 1
  alg: 'aes-256-gcm'
  hkdf: 'sha512'
  salt: string
  iv: string
}

export class InvalidPasswordError extends Error {
  constructor(message = 'Incorrect vault password.') {
    super(message)
    this.name = 'InvalidPasswordError'
  }
}

export class CorruptEnvelopeError extends Error {
  constructor(message = 'Encrypted file envelope is corrupt or unsupported.') {
    super(message)
    this.name = 'CorruptEnvelopeError'
  }
}

/** Overwrites a Buffer or Uint8Array with zeros to clear sensitive key material from memory. */
export function zeroBuffer(buf: Uint8Array | null | undefined): void {
  if (!buf) return
  buf.fill(0)
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n >= 1024 && (n & (n - 1)) === 0
}

function validateScryptParams(params: ScryptParams): void {
  if (!isPowerOfTwo(params.N) || params.N > MAX_ALLOWED_SCRYPT_N) {
    throw new CorruptEnvelopeError(`Invalid scrypt N parameter: ${String(params.N)}`)
  }
  if (!Number.isInteger(params.r) || params.r < 1 || params.r > MAX_ALLOWED_SCRYPT_R) {
    throw new CorruptEnvelopeError(`Invalid scrypt r parameter: ${String(params.r)}`)
  }
  if (!Number.isInteger(params.p) || params.p < 1 || params.p > MAX_ALLOWED_SCRYPT_P) {
    throw new CorruptEnvelopeError(`Invalid scrypt p parameter: ${String(params.p)}`)
  }
  if (params.dkLen !== KEY_BYTES) {
    throw new CorruptEnvelopeError(`Invalid scrypt dkLen parameter: ${String(params.dkLen)}`)
  }
}

function derivePasswordKek(password: string, salt: Buffer, params: ScryptParams): Buffer {
  validateScryptParams(params)
  if (typeof password !== 'string' || password.length === 0) {
    throw new InvalidPasswordError('Password must not be empty.')
  }
  const requiredMem = 128 * params.N * params.r
  const maxmem = Math.max(256 * 1024 * 1024, requiredMem * 2)
  return scryptSync(Buffer.from(password, 'utf8'), salt, params.dkLen, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem
  })
}

function buildKeyWrapAad(params: ScryptParams, saltBase64: string): Buffer {
  return Buffer.from(
    `piframe-private-vault:v1:scrypt:${params.N}:${params.r}:${params.p}:${saltBase64}`,
    'utf8'
  )
}

function wrapVmk(vmk: Buffer, password: string, params: ScryptParams): VaultKeyHeader {
  const salt = randomBytes(SALT_BYTES)
  const saltBase64 = salt.toString('base64')
  const iv = randomBytes(GCM_IV_BYTES)
  const kek = derivePasswordKek(password, salt, params)
  try {
    const cipher = createCipheriv('aes-256-gcm', kek, iv)
    cipher.setAAD(buildKeyWrapAad(params, saltBase64))
    const ciphertext = Buffer.concat([cipher.update(vmk), cipher.final()])
    const tag = cipher.getAuthTag()
    return {
      format: 'piframe-private-vault',
      version: 1,
      kdf: {
        alg: 'scrypt',
        N: params.N,
        r: params.r,
        p: params.p,
        dkLen: params.dkLen,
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
    zeroBuffer(kek)
  }
}

/** Generates a brand-new 256-bit Vault Master Key and wraps it with `password`. */
export function createVaultKeyHeader(
  password: string,
  params: ScryptParams = DEFAULT_SCRYPT_PARAMS
): { header: VaultKeyHeader; vmk: Buffer } {
  const vmk = randomBytes(KEY_BYTES)
  try {
    const header = wrapVmk(vmk, password, params)
    return { header, vmk }
  } catch (err) {
    zeroBuffer(vmk)
    throw err
  }
}

/** Re-wraps an existing 256-bit Vault Master Key under a new password (fresh salt + IV). */
export function rewrapVaultKeyHeader(
  vmk: Buffer,
  newPassword: string,
  params: ScryptParams = DEFAULT_SCRYPT_PARAMS
): VaultKeyHeader {
  if (vmk.byteLength !== KEY_BYTES) {
    throw new Error('Vault Master Key must be 32 bytes.')
  }
  return wrapVmk(vmk, newPassword, params)
}

/** Parses and validates a `.piflock-vault` JSON document. */
export function parseVaultKeyHeader(rawText: string): VaultKeyHeader {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new CorruptEnvelopeError('Vault key file (.piflock-vault) is not valid JSON.')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new CorruptEnvelopeError('Vault key file (.piflock-vault) must be a JSON object.')
  }
  const obj = parsed as Record<string, unknown>
  if (obj.format !== 'piframe-private-vault' || obj.version !== 1) {
    throw new CorruptEnvelopeError('Unsupported vault key file format or version.')
  }
  const kdf = obj.kdf as Record<string, unknown> | undefined
  const keyWrap = obj.keyWrap as Record<string, unknown> | undefined
  if (!kdf || typeof kdf !== 'object' || kdf.alg !== 'scrypt') {
    throw new CorruptEnvelopeError('Unsupported vault KDF configuration.')
  }
  if (!keyWrap || typeof keyWrap !== 'object' || keyWrap.alg !== 'aes-256-gcm') {
    throw new CorruptEnvelopeError('Unsupported vault key-wrap algorithm.')
  }
  const scryptParams: ScryptParams = {
    N: Number(kdf.N),
    r: Number(kdf.r),
    p: Number(kdf.p),
    dkLen: Number(kdf.dkLen)
  }
  validateScryptParams(scryptParams)
  if (
    typeof kdf.salt !== 'string' ||
    typeof keyWrap.iv !== 'string' ||
    typeof keyWrap.ciphertext !== 'string' ||
    typeof keyWrap.tag !== 'string'
  ) {
    throw new CorruptEnvelopeError('Vault key file is missing required cryptographic fields.')
  }
  const saltBuf = Buffer.from(kdf.salt, 'base64')
  const ivBuf = Buffer.from(keyWrap.iv, 'base64')
  const ctBuf = Buffer.from(keyWrap.ciphertext, 'base64')
  const tagBuf = Buffer.from(keyWrap.tag, 'base64')
  if (
    saltBuf.byteLength !== SALT_BYTES ||
    ivBuf.byteLength !== GCM_IV_BYTES ||
    ctBuf.byteLength !== KEY_BYTES ||
    tagBuf.byteLength !== GCM_TAG_BYTES
  ) {
    throw new CorruptEnvelopeError('Vault key file contains malformed key-wrap parameters.')
  }
  return {
    format: 'piframe-private-vault',
    version: 1,
    kdf: {
      alg: 'scrypt',
      ...scryptParams,
      salt: kdf.salt
    },
    keyWrap: {
      alg: 'aes-256-gcm',
      iv: keyWrap.iv,
      ciphertext: keyWrap.ciphertext,
      tag: keyWrap.tag
    }
  }
}

/** Verifies `password` and unwraps the 256-bit Vault Master Key. */
export function unwrapVaultKeyHeader(header: VaultKeyHeader, password: string): Buffer {
  const salt = Buffer.from(header.kdf.salt, 'base64')
  const iv = Buffer.from(header.keyWrap.iv, 'base64')
  const ciphertext = Buffer.from(header.keyWrap.ciphertext, 'base64')
  const tag = Buffer.from(header.keyWrap.tag, 'base64')
  const kek = derivePasswordKek(password, salt, header.kdf)
  try {
    const decipher = createDecipheriv('aes-256-gcm', kek, iv)
    decipher.setAAD(buildKeyWrapAad(header.kdf, header.kdf.salt))
    decipher.setAuthTag(tag)
    const vmk = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    if (vmk.byteLength !== KEY_BYTES) {
      zeroBuffer(vmk)
      throw new CorruptEnvelopeError('Unwrapped Vault Master Key has unexpected length.')
    }
    return vmk
  } catch (err) {
    if (err instanceof CorruptEnvelopeError || err instanceof InvalidPasswordError) {
      throw err
    }
    throw new InvalidPasswordError('Incorrect vault password.')
  } finally {
    zeroBuffer(kek)
  }
}

function deriveFileKey(vmk: Buffer, salt: Buffer): Buffer {
  const derived = hkdfSync('sha512', vmk, salt, FILE_HKDF_INFO, KEY_BYTES)
  return Buffer.from(derived)
}

function buildEnvelopeAad(headerAad: Buffer, extraAad?: string | Uint8Array): Buffer {
  if (extraAad === undefined) {
    return headerAad
  }
  const extraBytes =
    typeof extraAad === 'string'
      ? Buffer.from(extraAad, 'utf8')
      : Buffer.from(extraAad.buffer, extraAad.byteOffset, extraAad.byteLength)
  return Buffer.concat([headerAad, Buffer.from([0x00]), extraBytes])
}

/** Encrypts raw file bytes into the compact `PIFPRIV\x01` binary envelope (0% base64 bloat). */
export function encryptFileEnvelope(
  vmk: Buffer,
  plaintext: Uint8Array,
  extraAad?: string | Uint8Array
): Buffer {
  if (vmk.byteLength !== KEY_BYTES) {
    throw new Error('Vault Master Key must be 32 bytes.')
  }
  const salt = randomBytes(SALT_BYTES)
  const iv = randomBytes(GCM_IV_BYTES)
  const headerObj: FileEnvelopeHeader = {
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
  const aad = buildEnvelopeAad(headerAad, extraAad)

  const fileKey = deriveFileKey(vmk, salt)
  try {
    const cipher = createCipheriv('aes-256-gcm', fileKey, iv)
    cipher.setAAD(aad)
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
    const tag = cipher.getAuthTag()
    return Buffer.concat([headerAad, tag, ciphertext])
  } finally {
    zeroBuffer(fileKey)
  }
}

/** Authenticates and decrypts a `PIFPRIV\x01` binary envelope into plaintext bytes. */
export function decryptFileEnvelope(
  vmk: Buffer,
  envelope: Uint8Array,
  extraAad?: string | Uint8Array
): Buffer {
  if (vmk.byteLength !== KEY_BYTES) {
    throw new Error('Vault Master Key must be 32 bytes.')
  }
  const buf = Buffer.isBuffer(envelope)
    ? envelope
    : Buffer.from(envelope.buffer, envelope.byteOffset, envelope.byteLength)

  const minPrefix = ENVELOPE_MAGIC.byteLength + 4 + GCM_TAG_BYTES
  if (buf.byteLength < minPrefix) {
    throw new CorruptEnvelopeError('Encrypted file is truncated.')
  }
  if (!buf.subarray(0, ENVELOPE_MAGIC.byteLength).equals(ENVELOPE_MAGIC)) {
    throw new CorruptEnvelopeError('Encrypted file has invalid magic header.')
  }

  const headerLen = buf.readUInt32BE(ENVELOPE_MAGIC.byteLength)
  if (headerLen === 0 || headerLen > MAX_HEADER_BYTES) {
    throw new CorruptEnvelopeError('Encrypted file header length is out of bounds.')
  }

  const headerStart = ENVELOPE_MAGIC.byteLength + 4
  const headerEnd = headerStart + headerLen
  const tagEnd = headerEnd + GCM_TAG_BYTES
  if (buf.byteLength < tagEnd) {
    throw new CorruptEnvelopeError('Encrypted file header or auth tag is truncated.')
  }

  let header: FileEnvelopeHeader
  try {
    const parsed = JSON.parse(buf.subarray(headerStart, headerEnd).toString('utf8')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Header must be object')
    }
    const rec = parsed as Record<string, unknown>
    if (
      rec.v !== 1 ||
      rec.alg !== 'aes-256-gcm' ||
      rec.hkdf !== 'sha512' ||
      typeof rec.salt !== 'string' ||
      typeof rec.iv !== 'string'
    ) {
      throw new Error('Unsupported header fields')
    }
    header = {
      v: 1,
      alg: 'aes-256-gcm',
      hkdf: 'sha512',
      salt: rec.salt,
      iv: rec.iv
    }
  } catch {
    throw new CorruptEnvelopeError('Encrypted file header is malformed or unsupported.')
  }

  const salt = Buffer.from(header.salt, 'base64')
  const iv = Buffer.from(header.iv, 'base64')
  if (salt.byteLength !== SALT_BYTES || iv.byteLength !== GCM_IV_BYTES) {
    throw new CorruptEnvelopeError('Encrypted file salt or IV has invalid length.')
  }

  const aad = buildEnvelopeAad(buf.subarray(0, headerEnd), extraAad)
  const tag = buf.subarray(headerEnd, tagEnd)
  const ciphertext = buf.subarray(tagEnd)

  const fileKey = deriveFileKey(vmk, salt)
  try {
    const decipher = createDecipheriv('aes-256-gcm', fileKey, iv)
    decipher.setAAD(aad)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch {
    throw new CorruptEnvelopeError('Failed to decrypt private file (corrupt data or wrong vault key).')
  } finally {
    zeroBuffer(fileKey)
  }
}
