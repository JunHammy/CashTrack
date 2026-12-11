import { describe, expect, it } from 'vitest'
import {
  AUTOMATIC_RETRY_AFTER_MS,
  BACKUP_DUE_AFTER_MS,
  BACKUP_STALE_AFTER_MS,
  backupFilesToPrune,
  isBackupDue,
  isBackupStale,
  shouldRetryAutomaticBackup,
} from './backupPolicy'

describe('backup policy', () => {
  it('distinguishes due, stale, and retry windows', () => {
    const now = 1_000_000_000
    expect(isBackupDue(now - BACKUP_DUE_AFTER_MS, now)).toBe(true)
    expect(isBackupDue(now - 1, now)).toBe(false)
    expect(isBackupStale(now - BACKUP_STALE_AFTER_MS, now)).toBe(true)
    expect(shouldRetryAutomaticBackup(now - AUTOMATIC_RETRY_AFTER_MS, now)).toBe(true)
  })

  it('prunes only app-owned copies beyond daily and monthly retention', () => {
    const files = [
      ...Array.from({ length: 9 }, (_, index) => {
        const day = String(9 - index).padStart(2, '0')
        return {
          id: `daily-${day}`,
          name: `LedgerFlow_Snapshot_Daily_2025-01-${day}.json`,
          appProperties: { cashTrackBackup: 'true', backupKind: 'daily' },
        }
      }),
      ...Array.from({ length: 14 }, (_, index) => {
        const date = new Date(Date.UTC(2025, 1 - index, 1))
        const month = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
        return {
          id: `monthly-${month}`,
          name: `LedgerFlow_Snapshot_Monthly_${month}.json`,
          appProperties: { cashTrackBackup: 'true', backupKind: 'monthly' },
        }
      }),
      {
        id: 'foreign',
        name: 'LedgerFlow_Snapshot_Daily_2024-01-01.json',
        appProperties: { cashTrackBackup: 'false', backupKind: 'daily' },
      },
      {
        id: 'current-new',
        name: 'ledgerflow_backup.json',
        modifiedTime: '2025-03-04T00:00:00.000Z',
        appProperties: { cashTrackBackup: 'true', backupKind: 'current' },
      },
      {
        id: 'current-old',
        name: 'ledgerflow_backup.json',
        modifiedTime: '2025-03-03T00:00:00.000Z',
      },
      {
        id: 'legacy-xlsx',
        name: 'LedgerFlow_Snapshot_2025-03-03.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      },
    ]

    expect(backupFilesToPrune(files)).toEqual([
      'current-old',
      'daily-02',
      'daily-01',
      'monthly-2024-02',
      'monthly-2024-01',
      'legacy-xlsx',
    ])
  })
})
