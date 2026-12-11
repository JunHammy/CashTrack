const ENVELOPE_FORMAT = 'cashtrack-encrypted-backup'
const ENVELOPE_VERSION = 1
const ADDITIONAL_DATA = new TextEncoder().encode('CashTrack encrypted backup v1')

export interface EncryptedBackupEnvelope {
  format: typeof ENVELOPE_FORMAT
  version: typeof ENVELOPE_VERSION
  algorithm: 'AES-GCM'
  iv: string
  ciphertext: string
}

function isEncryptedBackupEnvelope(value: unknown): value is EncryptedBackupEnvelope {
  return typeof value === 'object' && value !== null
    && 'format' in value && value.format === ENVELOPE_FORMAT
    && 'version' in value && value.version === ENVELOPE_VERSION
    && 'algorithm' in value && value.algorithm === 'AES-GCM'
    && 'iv' in value && typeof value.iv === 'string'
    && 'ciphertext' in value && typeof value.ciphertext === 'string'
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  bytes.forEach(byte => { binary += String.fromCharCode(byte) })
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function fromBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Recovery key has an invalid format')
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
  try {
    return Uint8Array.from(atob(padded), character => character.charCodeAt(0))
  } catch (error) {
    throw new Error('Recovery key has an invalid format', { cause: error })
  }
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return buffer
}

async function importAesKey(rawKey: Uint8Array): Promise<CryptoKey> {
  if (rawKey.byteLength !== 32) throw new Error('Recovery key must contain 32 bytes')
  const keyBytes = new Uint8Array(rawKey.byteLength)
  keyBytes.set(rawKey)
  return crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

export async function generateBackupRecoveryKey(): Promise<{ key: CryptoKey; recoveryKey: string }> {
  const rawKey = crypto.getRandomValues(new Uint8Array(32))
  return { key: await importAesKey(rawKey), recoveryKey: toBase64Url(rawKey) }
}

export function importBackupRecoveryKey(recoveryKey: string): Promise<CryptoKey> {
  return importAesKey(fromBase64Url(recoveryKey.trim()))
}

export async function encryptDriveBackup(snapshot: unknown, key: CryptoKey): Promise<EncryptedBackupEnvelope> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plaintext = new TextEncoder().encode(JSON.stringify(snapshot))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: ADDITIONAL_DATA },
    key,
    plaintext,
  )
  return {
    format: ENVELOPE_FORMAT,
    version: ENVELOPE_VERSION,
    algorithm: 'AES-GCM',
    iv: toBase64Url(iv),
    ciphertext: toBase64Url(new Uint8Array(ciphertext)),
  }
}

export async function decryptDriveBackup(input: unknown, key: CryptoKey | null): Promise<unknown> {
  if (typeof input !== 'object' || input === null || !('format' in input)
    || input.format !== ENVELOPE_FORMAT) return input

  if (!isEncryptedBackupEnvelope(input)) {
    throw new Error('The encrypted Drive backup has an unsupported format')
  }
  if (!key) throw new Error('This Drive backup is encrypted. Enter its recovery key in Settings to restore it.')

  try {
    const plaintext = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(fromBase64Url(input.iv)),
        additionalData: ADDITIONAL_DATA,
      },
      key,
      toArrayBuffer(fromBase64Url(input.ciphertext)),
    )
    return JSON.parse(new TextDecoder().decode(plaintext)) as unknown
  } catch (error) {
    throw new Error('Could not decrypt the Drive backup. Check that the recovery key is correct.', { cause: error })
  }
}
