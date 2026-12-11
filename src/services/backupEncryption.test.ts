import { describe, expect, it } from 'vitest'
import {
  decryptDriveBackup,
  encryptDriveBackup,
  generateBackupRecoveryKey,
  importBackupRecoveryKey,
} from './backupEncryption'

describe('encrypted Drive backups', () => {
  it('encrypts and decrypts with a recovery key imported on another device', async () => {
    const original = { app: 'CashTrack', transactionCount: 0, transactions: [] }
    const generated = await generateBackupRecoveryKey()
    const envelope = await encryptDriveBackup(original, generated.key)
    const importedKey = await importBackupRecoveryKey(generated.recoveryKey)

    await expect(decryptDriveBackup(envelope, importedKey)).resolves.toEqual(original)
    expect(envelope).not.toHaveProperty('transactions')
  })

  it('rejects a wrong recovery key and accepts legacy plaintext snapshots', async () => {
    const generated = await generateBackupRecoveryKey()
    const other = await generateBackupRecoveryKey()
    const envelope = await encryptDriveBackup({ secret: 'value' }, generated.key)

    await expect(decryptDriveBackup(envelope, other.key)).rejects.toThrow('Check that the recovery key is correct')
    await expect(decryptDriveBackup({ schemaVersion: 1 }, null)).resolves.toEqual({ schemaVersion: 1 })
  })

  it('rejects malformed encrypted envelopes instead of treating them as plaintext', async () => {
    await expect(decryptDriveBackup({ format: 'cashtrack-encrypted-backup' }, null))
      .rejects.toThrow('unsupported format')
  })
})
