export const UNDO_WINDOW_MS = 4_000
export const UNDO_STACK_LIMIT = 5

export type UndoOperation = 'add' | 'edit' | 'delete' | 'import' | 'restore'

export interface UndoEntry {
  key: number
  label: string
  operation: UndoOperation
  action: () => Promise<void>
  expiresAt: number
}

export function appendUndoEntry(entries: readonly UndoEntry[], entry: UndoEntry): UndoEntry[] {
  return [...entries, entry].slice(-UNDO_STACK_LIMIT)
}

export function expireUndoEntries(entries: readonly UndoEntry[], now: number): UndoEntry[] {
  return entries.filter(entry => entry.expiresAt > now)
}

export function takeLatestUndo(entries: readonly UndoEntry[]): { entry: UndoEntry; remaining: UndoEntry[] } | null {
  const entry = entries[entries.length - 1]
  return entry ? { entry, remaining: entries.slice(0, -1) } : null
}
