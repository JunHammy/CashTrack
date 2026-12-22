import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, db, ensureSettings } from './db'
import { generateBackupRecoveryKey } from '../services/backupEncryption'

describe('database schema upgrade', () => {
  beforeEach(async () => {
    db.close()
    await Dexie.delete('LedgerFlow')
    const previous = new Dexie('LedgerFlow')
    previous.version(10).stores({
      transactions: 'id, date, category, account, type, createdAt',
      settings: 'id',
    })
    await previous.table('transactions').put({
      id: 'test-transaction',
      date: '2025-01-01',
      time: '12:00',
      type: 'out',
      amount: 12.34,
      category: 'Test',
      account: 'Cash',
      toAccount: null,
      note: '',
      tags: [],
      createdAt: 1,
      updatedAt: 1,
    })
    await previous.table('settings').put({ id: 'default', quickAmounts: [5, 10] })
    previous.close()
  })

  afterEach(async () => {
    db.close()
    await Dexie.delete('LedgerFlow')
  })

  it('clears only the approved development data and seeds new defaults', async () => {
    await db.open()
    expect(await db.transactions.count()).toBe(0)
    expect(await db.settings.count()).toBe(0)

    const settings = await ensureSettings()
    expect(settings.quickAmountsMinor).toEqual([500, 1000, 2000, 5000])
    expect(settings.categories).toEqual([])
    expect(settings.accounts).toEqual([])
  })

  it('adds backup status defaults when upgrading version 11 without losing transactions', async () => {
    db.close()
    await Dexie.delete('LedgerFlow')
    const previous = new Dexie('LedgerFlow')
    previous.version(11).stores({
      transactions: 'id, date, category, account, type, createdAt',
      settings: 'id',
    })
    await previous.table('transactions').put({
      id: 'preserved',
      date: '2025-01-01',
      time: '12:00',
      type: 'out',
      amountMinor: 123,
      category: 'Test',
      account: 'Cash',
      toAccount: null,
      note: '',
      tags: [],
      createdAt: 1,
      updatedAt: 1,
    })
    await previous.table('settings').put({ id: 'default', googleClientId: null, lastSyncedAt: null })
    previous.close()

    await db.open()
    expect(await db.transactions.get('preserved')).toMatchObject({ amountMinor: 123 })
    expect(await db.settings.get('default')).toMatchObject({
      lastBackupCount: null,
      lastBackupAttemptAt: null,
      backupError: null,
      driveAuthRequired: false,
    })
  })

  it('adds encrypted-backup and conflict metadata when upgrading version 12', async () => {
    db.close()
    await Dexie.delete('LedgerFlow')
    const previous = new Dexie('LedgerFlow')
    previous.version(12).stores({
      transactions: 'id, date, category, account, type, createdAt',
      settings: 'id',
    })
    await previous.table('transactions').put({
      id: 'preserved-v12',
      date: '2025-01-01',
      time: '12:00',
      type: 'out',
      amountMinor: 123,
      category: 'Test',
      account: 'Cash',
      toAccount: null,
      note: '',
      tags: [],
      createdAt: 1,
      updatedAt: 1,
    })
    await previous.table('settings').put({ id: 'default', googleClientId: null, lastSyncedAt: null })
    previous.close()

    await db.open()
    expect(await db.transactions.get('preserved-v12')).toMatchObject({ amountMinor: 123 })
    expect(await db.settings.get('default')).toMatchObject({
      driveEncryptionKey: null,
      lastBackupRemoteModifiedTime: null,
      backupConflictRemoteModifiedTime: null,
      backupDeviceId: null,
    })
  })

  it('adds persistent backup error details when upgrading version 13', async () => {
    db.close()
    await Dexie.delete('LedgerFlow')
    const previous = new Dexie('LedgerFlow')
    previous.version(13).stores({
      transactions: 'id, date, category, account, type, createdAt',
      settings: 'id',
    })
    await previous.table('transactions').put({
      id: 'preserved-v13',
      date: '2025-01-01',
      time: '12:00',
      type: 'out',
      amountMinor: 123,
      category: 'Test',
      account: 'Cash',
      toAccount: null,
      note: '',
      tags: [],
      createdAt: 1,
      updatedAt: 1,
    })
    await previous.table('settings').put({
      id: 'default',
      googleClientId: 'client-id',
      backupError: 'auth',
      driveAuthRequired: true,
    })
    previous.close()

    await db.open()
    expect(await db.transactions.get('preserved-v13')).toMatchObject({ amountMinor: 123 })
    expect(await db.settings.get('default')).toMatchObject({
      backupError: 'auth',
      backupErrorMessage: null,
      driveAuthRequired: true,
    })
  })

  it('persists the non-extractable Drive encryption key in IndexedDB', async () => {
    await db.open()
    const { key } = await generateBackupRecoveryKey()
    await db.settings.put({ ...DEFAULT_SETTINGS, driveEncryptionKey: key })

    const storedKey = (await db.settings.get('default'))?.driveEncryptionKey
    expect(storedKey).toMatchObject({ type: 'secret', extractable: false })
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: crypto.getRandomValues(new Uint8Array(12)) },
      storedKey!,
      new TextEncoder().encode('test'),
    )
    expect(ciphertext.byteLength).toBeGreaterThan(0)
  })
})
