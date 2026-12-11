import { DEFAULT_SETTINGS, db } from './db'
import type { Settings } from '../core/domain'
import {
  exportSnapshot,
  type Snapshot,
  type SnapshotCurrency,
  type SnapshotRepository,
  type SnapshotSettings,
} from '../core/snapshot'

export const snapshotRepository: SnapshotRepository = {
  transaction: operation => db.transaction('rw', db.transactions, db.settings, () => operation({
    getTransactions: () => db.transactions.toArray(),
    clearTransactions: async () => { await db.transactions.clear() },
    putTransactions: async transactions => { await db.transactions.bulkPut([...transactions]) },
    putSettings: async (preferences: SnapshotSettings, currency?: SnapshotCurrency) => {
      const existing: Settings = await db.settings.get('default') ?? DEFAULT_SETTINGS
      await db.settings.put({
        ...existing,
        ...preferences,
        ...(currency ? { currencySymbol: currency.symbol } : {}),
      })
    },
  })),
}

export async function exportDatabaseSnapshot(): Promise<Snapshot> {
  const [transactions, settings] = await Promise.all([
    db.transactions.toArray(),
    db.settings.get('default'),
  ])
  return exportSnapshot(transactions, settings)
}
