import { describe, expect, it, vi } from 'vitest'
import { appendUndoEntry, expireUndoEntries, takeLatestUndo, type UndoEntry } from './undoStack'

function entry(key: number, expiresAt = 10_000): UndoEntry {
  return { key, label: `Action ${key}`, operation: 'edit', action: vi.fn(async () => undefined), expiresAt }
}

describe('undo stack', () => {
  it('retains rapid actions in LIFO order within the stack limit', () => {
    let stack: UndoEntry[] = []
    stack = appendUndoEntry(stack, entry(1))
    stack = appendUndoEntry(stack, entry(2))

    const latest = takeLatestUndo(stack)
    expect(latest?.entry.key).toBe(2)
    expect(latest?.remaining.map(item => item.key)).toEqual([1])
  })

  it('expires entries independently and keeps only the newest bounded set', () => {
    let stack: UndoEntry[] = []
    for (let key = 1; key <= 7; key += 1) stack = appendUndoEntry(stack, entry(key, key === 7 ? 20 : 5))

    expect(stack.map(item => item.key)).toEqual([3, 4, 5, 6, 7])
    expect(expireUndoEntries(stack, 10).map(item => item.key)).toEqual([7])
  })
})
