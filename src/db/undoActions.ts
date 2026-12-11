import type { Snapshot } from '../core/snapshot'
import { importSnapshot } from '../core/snapshot'
import type { Transaction } from '../core/domain'
import { db } from './db'
import { snapshotRepository } from './snapshotRepository'

export function undoAddedTransaction(id: string): () => Promise<void> {
  return async () => { await db.transactions.delete(id) }
}

export function undoEditedTransaction(previous: Transaction): () => Promise<void> {
  return async () => { await db.transactions.put(previous) }
}

export function undoDeletedTransaction(previous: Transaction): () => Promise<void> {
  return async () => { await db.transactions.put(previous) }
}

export function undoTransactionReplacement(previous: readonly Transaction[]): () => Promise<void> {
  return async () => {
    await db.transaction('rw', db.transactions, async () => {
      await db.transactions.clear()
      if (previous.length) await db.transactions.bulkPut([...previous])
    })
  }
}

export function undoSnapshotChange(previous: Snapshot): () => Promise<void> {
  return async () => { await importSnapshot(previous, 'replace', snapshotRepository) }
}
