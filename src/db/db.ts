import Dexie, { type EntityTable } from 'dexie'
import type { Settings, Transaction } from '../core/domain'

export type { Settings, Transaction, TransactionType } from '../core/domain'

class LedgerFlowDB extends Dexie {
  transactions!: EntityTable<Transaction, 'id'>
  settings!: EntityTable<Settings, 'id'>

  constructor() {
    super('LedgerFlow')
    this.version(11).stores({
      transactions: 'id, date, category, account, type, createdAt',
      settings: 'id',
    }).upgrade(async transaction => {
      await transaction.table('transactions').clear()
      await transaction.table('settings').clear()
    })
    this.version(12).stores({
      transactions: 'id, date, category, account, type, createdAt',
      settings: 'id',
    }).upgrade(async transaction => {
      await transaction.table('settings').toCollection().modify({
        lastBackupCount: null,
        lastBackupAttemptAt: null,
        backupError: null,
        driveAuthRequired: false,
      })
    })
    this.version(13).stores({
      transactions: 'id, date, category, account, type, createdAt',
      settings: 'id',
    }).upgrade(async transaction => {
      await transaction.table('settings').toCollection().modify({
        driveEncryptionKey: null,
        lastBackupRemoteModifiedTime: null,
        backupConflictRemoteModifiedTime: null,
        backupDeviceId: null,
      })
    })
    this.version(14).stores({
      transactions: 'id, date, category, account, type, createdAt',
      settings: 'id',
    }).upgrade(async transaction => {
      await transaction.table('settings').toCollection().modify({
        backupErrorMessage: null,
      })
    })
  }
}

export const db = new LedgerFlowDB()

export const DEFAULT_SETTINGS: Settings = {
  id: 'default',
  currencySymbol: '$',
  categories: [],
  accounts: [],
  quickAmountsMinor: [500, 1000, 2000, 5000],
  privacyBlur: false,
  lockEnabled: false,
  pinHash: null,
  webauthnCredId: null,
  driveEncryptionKey: null,
  googleClientId: null,
  lastSyncedAt: null,
  lastBackupRemoteModifiedTime: null,
  backupConflictRemoteModifiedTime: null,
  backupDeviceId: null,
  lastBackupCount: null,
  lastBackupAttemptAt: null,
  backupError: null,
  backupErrorMessage: null,
  driveAuthRequired: false,
}

export async function ensureSettings(): Promise<Settings> {
  const existing = await db.settings.get('default')
  if (existing) return existing
  await db.settings.put(DEFAULT_SETTINGS)
  return DEFAULT_SETTINGS
}
