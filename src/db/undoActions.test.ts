import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { db } from './db'
import { snapshotRepository } from './snapshotRepository'
import { exportSnapshot, importSnapshot } from '../core/snapshot'
import type { Transaction } from '../core/domain'
import { undoDeletedTransaction, undoEditedTransaction, undoSnapshotChange } from './undoActions'
import { appendUndoEntry, takeLatestUndo, type UndoEntry } from '../core/undoStack'

const original: Transaction = {
  id: 'undo-test',
  date: '2025-01-10',
  time: '10:00',
  type: 'out',
  amountMinor: 2500,
  category: 'Food',
  account: 'Card',
  toAccount: null,
  note: 'Original',
  tags: ['tag'],
  createdAt: 1,
  updatedAt: 1,
}

describe('operation-specific undo actions', () => {
  beforeEach(async () => {
    db.close()
    await Dexie.delete('LedgerFlow')
    await db.open()
  })

  afterEach(async () => {
    db.close()
    await Dexie.delete('LedgerFlow')
  })

  it('reverses rapid consecutive edits in order', async () => {
    await db.transactions.put(original)
    let stack: UndoEntry[] = []
    stack = appendUndoEntry(stack, { key: 1, label: 'Edit 1', operation: 'edit', action: undoEditedTransaction(original), expiresAt: Number.MAX_SAFE_INTEGER })
    const firstEdit = { ...original, note: 'First edit', updatedAt: 2 }
    await db.transactions.put(firstEdit)
    stack = appendUndoEntry(stack, { key: 2, label: 'Edit 2', operation: 'edit', action: undoEditedTransaction(firstEdit), expiresAt: Number.MAX_SAFE_INTEGER })
    await db.transactions.put({ ...firstEdit, note: 'Second edit', updatedAt: 3 })

    const newest = takeLatestUndo(stack)
    expect(newest?.entry.key).toBe(2)
    await newest?.entry.action()
    expect((await db.transactions.get(original.id))?.note).toBe('First edit')
    stack = newest?.remaining ?? []
    await takeLatestUndo(stack)?.entry.action()
    expect(await db.transactions.get(original.id)).toEqual(original)
  })

  it('restores a deleted transaction exactly', async () => {
    await db.transactions.put(original)
    const undo = undoDeletedTransaction(original)
    await db.transactions.delete(original.id)
    await undo()

    expect(await db.transactions.get(original.id)).toEqual(original)
  })

  it('restores pre-import data after a replace import', async () => {
    await db.transactions.put(original)
    const previous = exportSnapshot([original], undefined, '2025-01-10T00:00:00.000Z')
    const imported = { ...original, id: 'imported', note: 'Imported', updatedAt: 2 }
    await importSnapshot(exportSnapshot([imported], undefined, '2025-01-11T00:00:00.000Z'), 'replace', snapshotRepository)
    await undoSnapshotChange(previous)()

    expect(await db.transactions.toArray()).toEqual([original])
  })
})
