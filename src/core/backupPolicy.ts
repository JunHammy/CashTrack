export const BACKUP_DUE_AFTER_MS = 24 * 60 * 60 * 1000
export const BACKUP_STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000
export const AUTOMATIC_RETRY_AFTER_MS = 60 * 60 * 1000

export interface RetainableBackup {
  id: string
  name: string
  modifiedTime?: string
  mimeType?: string
  appProperties?: Record<string, string>
}

export function isBackupDue(lastSyncedAt: number | null, now: number): boolean {
  return lastSyncedAt === null || now - lastSyncedAt >= BACKUP_DUE_AFTER_MS
}

export function isBackupStale(lastSyncedAt: number | null, now: number): boolean {
  return lastSyncedAt === null || now - lastSyncedAt >= BACKUP_STALE_AFTER_MS
}

export function shouldRetryAutomaticBackup(lastAttemptAt: number | null, now: number): boolean {
  return lastAttemptAt === null || now - lastAttemptAt >= AUTOMATIC_RETRY_AFTER_MS
}

function isOwnedBackup(file: RetainableBackup, kind: 'daily' | 'monthly'): boolean {
  if (file.appProperties?.cashTrackBackup !== 'true' || file.appProperties.backupKind !== kind) return false
  return kind === 'daily'
    ? /^LedgerFlow_Snapshot_Daily_\d{4}-\d{2}-\d{2}\.json$/.test(file.name)
    : /^LedgerFlow_Snapshot_Monthly_\d{4}-\d{2}\.json$/.test(file.name)
}

function isOwnedCurrent(file: RetainableBackup): boolean {
  return file.name === 'ledgerflow_backup.json'
    && (file.appProperties?.cashTrackBackup === 'true' || !file.appProperties || Object.keys(file.appProperties).length === 0)
}

function newestFirst(left: RetainableBackup, right: RetainableBackup): number {
  const byName = right.name.localeCompare(left.name)
  if (byName !== 0) return byName
  return (right.modifiedTime ?? '').localeCompare(left.modifiedTime ?? '')
}

export function backupFilesToPrune(files: readonly RetainableBackup[]): string[] {
  const current = files.filter(isOwnedCurrent).sort(newestFirst)
  const daily = files.filter(file => isOwnedBackup(file, 'daily')).sort(newestFirst)
  const monthly = files.filter(file => isOwnedBackup(file, 'monthly')).sort(newestFirst)
  const obsoleteSpreadsheets = files.filter(file => file.mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    && /^LedgerFlow_Snapshot_\d{4}-\d{2}-\d{2}\.xlsx$/.test(file.name)
    && (file.appProperties?.cashTrackBackup === 'true' || !file.appProperties || Object.keys(file.appProperties).length === 0))
  return [
    ...current.slice(1),
    ...daily.slice(7),
    ...monthly.slice(12),
    ...obsoleteSpreadsheets,
  ].map(file => file.id)
}
