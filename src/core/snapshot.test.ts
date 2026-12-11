import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../db/db'
import { snapshotRepository } from '../db/snapshotRepository'
import {
  exportSnapshot,
  importSnapshot,
  SnapshotValidationError,
  validateSnapshot,
} from './snapshot'
import type { Transaction } from './domain'

const transaction: Transaction = {
  id: 'tx-1',
  date: '2025-01-15',
  time: '12:30',
  type: 'out',
  amountMinor: 1234,
  category: 'Food',
  account: 'Card',
  toAccount: null,
  note: 'Lunch',
  tags: ['meal'],
  createdAt: 100,
  updatedAt: 100,
}

const snapshot = () => exportSnapshot([transaction], undefined, '2025-01-16T00:00:00.000Z')

describe('versioned snapshots', () => {
  beforeEach(async () => {
    db.close()
    await Dexie.delete('LedgerFlow')
    await db.open()
  })

  afterEach(async () => {
    db.close()
    await Dexie.delete('LedgerFlow')
  })

  it('exports and validates the versioned format with stable IDs and timestamps', () => {
    const exported = snapshot()
    const result = validateSnapshot(exported)
    expect(result.valid).toBe(true)
    if (!result.valid) return
    expect(result.snapshot.schemaVersion).toBe(1)
    expect(result.snapshot.transactionCount).toBe(1)
    expect(result.snapshot.transactions[0]).toMatchObject({ id: 'tx-1', updatedAt: 100, amountMinor: 1234 })
  })

  it('rejects invalid dates, missing required data, count mismatches, and other versions', () => {
    const invalidCases: unknown[] = [
      { ...snapshot(), schemaVersion: 2 },
      { ...snapshot(), transactions: [{ ...transaction, date: '2025-02-30' }] },
      { ...snapshot(), transactionCount: 2 },
      { ...snapshot(), transactions: [{ ...transaction, id: '' }] },
    ]
    invalidCases.forEach(input => expect(validateSnapshot(input).valid).toBe(false))
  })

  it('merges idempotently and lets a newer updatedAt replace an existing record', async () => {
    await importSnapshot(snapshot(), 'merge', snapshotRepository)
    const repeated = await importSnapshot(snapshot(), 'merge', snapshotRepository)
    expect(repeated).toMatchObject({ inserted: 0, updated: 0, unchanged: 1 })
    expect(await db.transactions.count()).toBe(1)

    const newer = { ...transaction, note: 'Updated lunch', updatedAt: 200 }
    const result = await importSnapshot(exportSnapshot([newer], undefined, '2025-01-17T00:00:00.000Z'), 'merge', snapshotRepository)
    expect(result.updated).toBe(1)
    expect((await db.transactions.get('tx-1'))?.note).toBe('Updated lunch')
  })

  it('rejects corrupt snapshots without changing local records', async () => {
    const existing = { ...transaction, id: 'local' }
    await db.transactions.put(existing)

    for (const invalid of [
      { ...snapshot(), schemaVersion: 9 },
      { ...snapshot(), transactions: [{ ...transaction, date: '2025-02-30' }] },
      { ...snapshot(), transactions: [{ ...transaction, amountMinor: 1.5 }] },
    ]) {
      await expect(importSnapshot(invalid, 'replace', snapshotRepository)).rejects.toBeInstanceOf(SnapshotValidationError)
      expect(await db.transactions.toArray()).toEqual([existing])
    }
  })

  it('rolls back a replace if writing the replacement fails', async () => {
    const existing = { ...transaction, id: 'local' }
    await db.transactions.put(existing)
    const write = vi.spyOn(db.transactions, 'bulkPut').mockRejectedValue(new Error('simulated write failure'))

    try {
      await expect(importSnapshot(snapshot(), 'replace', snapshotRepository)).rejects.toThrow('simulated write failure')
    } finally {
      write.mockRestore()
    }

    expect(await db.transactions.toArray()).toEqual([existing])
  })
})
