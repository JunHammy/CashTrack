export type TransactionType = 'out' | 'in' | 'transfer'

export interface Transaction {
  id: string
  date: string
  time: string
  type: TransactionType
  amountMinor: number
  category: string
  account: string
  toAccount: string | null
  note: string
  tags: string[]
  createdAt: number
  updatedAt: number
}

export interface Settings {
  id: 'default'
  currencySymbol: string
  categories: string[]
  accounts: string[]
  quickAmountsMinor: number[]
  privacyBlur: boolean
  lockEnabled: boolean
  pinHash: string | null
  webauthnCredId: string | null
  driveEncryptionKey: CryptoKey | null
  googleClientId: string | null
  lastSyncedAt: number | null
  lastBackupRemoteModifiedTime: string | null
  backupConflictRemoteModifiedTime: string | null
  backupDeviceId: string | null
  lastBackupCount: number | null
  lastBackupAttemptAt: number | null
  backupError: 'auth' | 'network' | 'quota' | 'other' | 'conflict' | null
  backupErrorMessage: string | null
  driveAuthRequired: boolean
}
