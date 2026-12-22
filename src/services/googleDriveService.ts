import { isBackupDue, isBackupStale, shouldRetryAutomaticBackup, backupFilesToPrune } from '../core/backupPolicy'
import type { Settings } from '../core/domain'
import { SnapshotValidationError, validateSnapshot, type Snapshot } from '../core/snapshot'
import { db } from '../db/db'
import { exportDatabaseSnapshot } from '../db/snapshotRepository'
import { decryptDriveBackup, encryptDriveBackup } from './backupEncryption'
import { clearCachedDriveToken, getDriveAccessToken } from './googleDriveAuth'
import { GoogleDriveError } from './googleDriveErrors'
import { googleDriveTransport, type DriveFile, type DriveFileMetadata, type GoogleDriveTransport } from './googleDriveTransport'

const DRIVE_FOLDER_NAME = 'LedgerFlow'
const CURRENT_BACKUP_NAME = 'ledgerflow_backup.json'
const BACKUP_MIME_TYPE = 'application/json'
const OWNERSHIP_PROPERTY = 'cashTrackBackup'
const BACKUP_KIND_PROPERTY = 'backupKind'

export interface BackupResult {
  syncedAt: number
  transactionCount: number
}

export interface DriveServiceDependencies {
  auth: (clientId: string, interactive: boolean) => Promise<string>
  clearToken: () => void
  transport: GoogleDriveTransport
  exportSnapshot: () => Promise<Snapshot>
  loadSettings?: () => Promise<Settings | undefined>
  saveSettings: (patch: Partial<Settings>) => Promise<unknown>
  now: () => number
}

interface BackupOptions {
  interactive: boolean
  skipEmpty: boolean
  expectedRemoteModifiedTime?: string | null
}

type BackupSettings = Pick<Settings, 'googleClientId'>
  & Partial<Pick<Settings, 'driveEncryptionKey' | 'lastBackupRemoteModifiedTime' | 'backupDeviceId'>>

interface LoadedBackup {
  snapshot: Snapshot
  modifiedTime: string | null
  currentModifiedTime: string | null
  name: string
}

function isRestorableBackup(file: DriveFile): boolean {
  if (file.name === CURRENT_BACKUP_NAME) return file.appProperties?.[OWNERSHIP_PROPERTY] !== 'false'
  return file.appProperties?.[OWNERSHIP_PROPERTY] === 'true'
    && ['daily', 'monthly', 'conflict'].includes(file.appProperties[BACKUP_KIND_PROPERTY])
}

function newestFirst(left: DriveFile, right: DriveFile): number {
  return (right.modifiedTime ?? '').localeCompare(left.modifiedTime ?? '')
}

function driveQueryLiteral(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

function makeError(error: unknown): GoogleDriveError {
  return error instanceof GoogleDriveError
    ? error
    : new GoogleDriveError('other', error instanceof Error ? error.message : 'Google Drive operation failed', undefined, { cause: error })
}

export function createDriveService(dependencies: DriveServiceDependencies) {
  let inFlightBackup: Promise<BackupResult | null> | null = null
  let queuedEditBackupSettings: Pick<Settings, 'googleClientId'> | null = null

  const findFolder = async (accessToken: string): Promise<string | null> => {
    const folders = await dependencies.transport.listFiles(
      accessToken,
      `name=${driveQueryLiteral(DRIVE_FOLDER_NAME)} and mimeType='application/vnd.google-apps.folder' and trashed=false`,
    )
    return folders.find(folder => folder.id)?.id ?? null
  }

  const ensureFolder = async (accessToken: string): Promise<string> => {
    const existing = await findFolder(accessToken)
    if (existing) return existing
    const created = await dependencies.transport.createFolder(accessToken, DRIVE_FOLDER_NAME)
    if (!created.id) throw new GoogleDriveError('other', 'Google Drive did not return a folder ID')
    return created.id
  }

  const listFolderFiles = (accessToken: string, folderId: string): Promise<DriveFile[]> =>
    dependencies.transport.listFiles(accessToken, `${driveQueryLiteral(folderId)} in parents and trashed=false`)

  const recordFailure = async (error: unknown): Promise<GoogleDriveError> => {
    const driveError = makeError(error)
    const message = driveError.message.replace(/\s+/g, ' ').trim().slice(0, 240)
    if (driveError.kind === 'auth') dependencies.clearToken()
    try {
      await dependencies.saveSettings({
        backupError: driveError.kind,
        backupErrorMessage: message || null,
        driveAuthRequired: driveError.kind === 'auth',
        lastBackupAttemptAt: dependencies.now(),
      })
    } catch (statusError) {
      throw new AggregateError([error, statusError], 'Google Drive failed and its status could not be saved', { cause: statusError })
    }
    return driveError
  }

  const authorizeDrive = async (settings: Pick<Settings, 'googleClientId'>): Promise<string> => {
    if (!settings.googleClientId) throw new GoogleDriveError('auth', 'Save a Google OAuth Client ID first')
    try {
      const accessToken = await dependencies.auth(settings.googleClientId, true)
      const currentSettings = await dependencies.loadSettings?.()
      if (currentSettings?.backupError === 'auth' || currentSettings?.driveAuthRequired) {
        await dependencies.saveSettings({
          backupError: null,
          backupErrorMessage: null,
          driveAuthRequired: false,
        })
      }
      return accessToken
    } catch (error) {
      await recordFailure(error)
      throw error
    }
  }

  const writeSnapshotFile = async (
    accessToken: string,
    folderId: string,
    files: DriveFile[],
    name: string,
    kind: 'current' | 'daily' | 'monthly' | 'conflict',
    content: string,
  ): Promise<DriveFile> => {
    const candidates = files.filter(file => file.name === name && (
      kind === 'current'
        ? file.appProperties?.[OWNERSHIP_PROPERTY] !== 'false'
        : file.appProperties?.[OWNERSHIP_PROPERTY] === 'true'
    )).sort(newestFirst)
    const existing = candidates[0]
    const appProperties = { [OWNERSHIP_PROPERTY]: 'true', [BACKUP_KIND_PROPERTY]: kind }
    const metadata: DriveFileMetadata = {
      name,
      mimeType: BACKUP_MIME_TYPE,
      ...(!existing ? { parents: [folderId] } : {}),
      appProperties,
    }
    const uploaded = existing
      ? await dependencies.transport.updateFile(accessToken, existing.id, metadata, content)
      : await dependencies.transport.createFile(accessToken, metadata, content)
    if (!uploaded.id) throw new GoogleDriveError('other', `Google Drive did not confirm writing ${name}`)

    const verified = await dependencies.transport.getFile(accessToken, uploaded.id)
    if (verified.id !== uploaded.id || verified.name !== name || !verified.modifiedTime) {
      throw new GoogleDriveError('other', `Google Drive did not verify writing ${name}`)
    }
    const expectedSize = new TextEncoder().encode(content).byteLength
    if (verified.size !== undefined && Number(verified.size) !== expectedSize) {
      throw new GoogleDriveError('other', `Google Drive returned an unexpected size for ${name}`)
    }
    return { ...verified, appProperties: verified.appProperties ?? appProperties }
  }

  const pruneOldSnapshots = async (accessToken: string, folderId: string): Promise<void> => {
    const files = await listFolderFiles(accessToken, folderId)
    for (const id of backupFilesToPrune(files)) {
      await dependencies.transport.trashFile(accessToken, id)
    }
  }

  const executeBackup = async (
    settings: BackupSettings,
    options: BackupOptions,
  ): Promise<BackupResult | null> => {
    if (!settings.googleClientId) throw new GoogleDriveError('auth', 'Save a Google OAuth Client ID first')
    try {
      const snapshot = await dependencies.exportSnapshot()
      if (options.skipEmpty && snapshot.transactionCount === 0) return null
      const validation = validateSnapshot(snapshot)
      if (!validation.valid) throw new SnapshotValidationError(validation.problems)

      const accessToken = await dependencies.auth(settings.googleClientId, options.interactive)
      const folderId = await ensureFolder(accessToken)
      const files = await listFolderFiles(accessToken, folderId)
      if (snapshot.transactionCount === 0 && files.some(isRestorableBackup)) {
        throw new GoogleDriveError('other', 'Local data is empty while a Drive backup exists; restore it before backing up')
      }

      const now = dependencies.now()
      const date = new Date(now).toISOString()
      const payload = settings.driveEncryptionKey
        ? await encryptDriveBackup(snapshot, settings.driveEncryptionKey)
        : snapshot
      const content = JSON.stringify(payload)
      const currentFile = files.filter(file => file.name === CURRENT_BACKUP_NAME
        && file.appProperties?.[OWNERSHIP_PROPERTY] !== 'false').sort(newestFirst)[0]
      const explicitlyResolvingConflict = options.expectedRemoteModifiedTime !== undefined
      const remoteMatchesExpected = currentFile
        ? currentFile.modifiedTime === options.expectedRemoteModifiedTime
        : options.expectedRemoteModifiedTime === null
      const matchesLastBackup = currentFile
        ? settings.lastBackupRemoteModifiedTime !== null
          && settings.lastBackupRemoteModifiedTime !== undefined
          && currentFile.modifiedTime === settings.lastBackupRemoteModifiedTime
        : !settings.lastBackupRemoteModifiedTime

      if (explicitlyResolvingConflict ? !remoteMatchesExpected : !matchesLastBackup) {
        const deviceId = settings.backupDeviceId ?? crypto.randomUUID()
        await writeSnapshotFile(
          accessToken,
          folderId,
          files,
          `LedgerFlow_Conflict_${deviceId}.json`,
          'conflict',
          content,
        )
        if (currentFile) {
          const remotePayload = await dependencies.transport.downloadFile(accessToken, currentFile.id)
          const remoteVersion = currentFile.modifiedTime ? Date.parse(currentFile.modifiedTime) : now
          await writeSnapshotFile(
            accessToken,
            folderId,
            files,
            `LedgerFlow_Conflict_Remote_${remoteVersion}.json`,
            'conflict',
            JSON.stringify(remotePayload),
          )
        }
        await dependencies.saveSettings({
          backupDeviceId: deviceId,
          backupConflictRemoteModifiedTime: currentFile?.modifiedTime ?? null,
          backupError: 'conflict',
          driveAuthRequired: false,
          lastBackupAttemptAt: now,
        })
        throw new GoogleDriveError(
          'conflict',
          'Google Drive changed since the last backup. The local snapshot was preserved separately; the existing Drive backup was not overwritten.',
        )
      }

      const writtenCurrent = await writeSnapshotFile(accessToken, folderId, files, CURRENT_BACKUP_NAME, 'current', content)
      await dependencies.saveSettings({
        lastBackupRemoteModifiedTime: writtenCurrent.modifiedTime ?? null,
        backupConflictRemoteModifiedTime: null,
        backupDeviceId: settings.backupDeviceId ?? crypto.randomUUID(),
      })
      await writeSnapshotFile(
        accessToken,
        folderId,
        files,
        `LedgerFlow_Snapshot_Daily_${date.slice(0, 10)}.json`,
        'daily',
        content,
      )
      await writeSnapshotFile(
        accessToken,
        folderId,
        files,
        `LedgerFlow_Snapshot_Monthly_${date.slice(0, 7)}.json`,
        'monthly',
        content,
      )
      await pruneOldSnapshots(accessToken, folderId)

      await dependencies.saveSettings({
        lastSyncedAt: now,
        lastBackupCount: snapshot.transactionCount,
        lastBackupAttemptAt: now,
        backupError: null,
        backupErrorMessage: null,
        driveAuthRequired: false,
        backupConflictRemoteModifiedTime: null,
      })
      return { syncedAt: now, transactionCount: snapshot.transactionCount }
    } catch (error) {
      await recordFailure(error)
      throw error
    }
  }

  const startBackup = (settings: Pick<Settings, 'googleClientId'>, options: BackupOptions): Promise<BackupResult | null> => {
    const operation = (async () => {
      try {
        let result = await executeBackup(settings, options)
        while (queuedEditBackupSettings) {
          const queuedSettings = queuedEditBackupSettings
          queuedEditBackupSettings = null
          const currentSettings = await dependencies.loadSettings?.()
          result = await executeBackup(
            currentSettings && currentSettings.googleClientId === queuedSettings.googleClientId ? currentSettings : queuedSettings,
            { interactive: false, skipEmpty: true },
          )
        }
        return result
      } catch (error) {
        queuedEditBackupSettings = null
        throw error
      }
    })()
    inFlightBackup = operation.finally(() => { inFlightBackup = null })
    return inFlightBackup
  }

  const backupToDrive = (
    settings: Settings,
    options: BackupOptions = { interactive: true, skipEmpty: false },
  ): Promise<BackupResult | null> => {
    if (inFlightBackup) return inFlightBackup
    return startBackup(settings, options)
  }

  const backupAfterEdit = (settings: BackupSettings): Promise<BackupResult | null> => {
    if (inFlightBackup) {
      queuedEditBackupSettings = settings
      return inFlightBackup
    }
    return startBackup(settings, { interactive: false, skipEmpty: true })
  }

  const overwriteRemoteAfterConflict = (
    settings: BackupSettings,
    expectedRemoteModifiedTime: string | null,
  ): Promise<BackupResult | null> => {
    if (inFlightBackup) {
      return Promise.reject(new GoogleDriveError('other', 'Wait for the current Google Drive backup to finish, then try again'))
    }
    return startBackup(settings, {
      interactive: false,
      skipEmpty: false,
      expectedRemoteModifiedTime,
    })
  }

  const loadBackup = async (
    settings: BackupSettings,
    interactive: boolean,
    currentOnly: boolean,
  ): Promise<LoadedBackup | null> => {
    if (!settings.googleClientId) throw new GoogleDriveError('auth', 'Save a Google OAuth Client ID first')
    const accessToken = await dependencies.auth(settings.googleClientId, interactive)
    const folderId = await findFolder(accessToken)
    if (!folderId) return null
    const files = await listFolderFiles(accessToken, folderId)
    const candidates = files
      .filter(file => currentOnly
        ? file.name === CURRENT_BACKUP_NAME && file.appProperties?.[OWNERSHIP_PROPERTY] !== 'false'
        : isRestorableBackup(file) && file.appProperties?.[BACKUP_KIND_PROPERTY] !== 'conflict')
      .sort(newestFirst)
    const latest = candidates[0]
    if (!latest) return null
    const input = await dependencies.transport.downloadFile(accessToken, latest.id)
    const decoded = await decryptDriveBackup(input, settings.driveEncryptionKey ?? null)
    const validation = validateSnapshot(decoded)
    if (!validation.valid) throw new SnapshotValidationError(validation.problems)
    const current = files.filter(file => file.name === CURRENT_BACKUP_NAME
      && file.appProperties?.[OWNERSHIP_PROPERTY] !== 'false').sort(newestFirst)[0]
    return {
      snapshot: validation.snapshot,
      modifiedTime: latest.modifiedTime ?? null,
      currentModifiedTime: current?.modifiedTime ?? null,
      name: latest.name,
    }
  }

  const readBackup = async (
    settings: BackupSettings,
    interactive: boolean,
    currentOnly: boolean,
  ): Promise<LoadedBackup | null> => {
    try {
      return await loadBackup(settings, interactive, currentOnly)
    } catch (error) {
      await recordFailure(error)
      throw error
    }
  }

  return {
    authorizeDrive,
    backupToDrive,
    backupAfterEdit,
    overwriteRemoteAfterConflict,
    backupIfDue(settings: Settings): Promise<BackupResult | null> {
      const now = dependencies.now()
      if (!settings.googleClientId || !isBackupDue(settings.lastSyncedAt, now)
        || !shouldRetryAutomaticBackup(settings.lastBackupAttemptAt, now)) return Promise.resolve(null)
      return backupToDrive(settings, { interactive: false, skipEmpty: true })
    },
    async hasRemoteBackup(settings: Pick<Settings, 'googleClientId'>, interactive = false): Promise<boolean> {
      if (!settings.googleClientId) return false
      try {
        const accessToken = await dependencies.auth(settings.googleClientId, interactive)
        const folderId = await findFolder(accessToken)
        if (!folderId) return false
        return (await listFolderFiles(accessToken, folderId)).some(isRestorableBackup)
      } catch (error) {
        await recordFailure(error)
        throw error
      }
    },
    async findLatestBackup(settings: BackupSettings, interactive = true): Promise<Snapshot | null> {
      const backup = await readBackup(settings, interactive, false)
      return backup?.snapshot ?? null
    },
    async findCurrentBackup(settings: BackupSettings, interactive = true): Promise<LoadedBackup | null> {
      return readBackup(settings, interactive, true)
    },
    async findLatestBackupEntry(settings: BackupSettings, interactive = true): Promise<LoadedBackup | null> {
      return readBackup(settings, interactive, false)
    },
  }
}

const defaultDriveService = createDriveService({
  auth: getDriveAccessToken,
  clearToken: clearCachedDriveToken,
  transport: googleDriveTransport,
  exportSnapshot: exportDatabaseSnapshot,
  loadSettings: () => db.settings.get('default'),
  saveSettings: patch => db.settings.update('default', patch),
  now: () => Date.now(),
})

export const backupToDrive = defaultDriveService.backupToDrive
export const authorizeDrive = defaultDriveService.authorizeDrive
export const backupAfterEdit = defaultDriveService.backupAfterEdit
export const overwriteRemoteAfterConflict = defaultDriveService.overwriteRemoteAfterConflict
export const backupIfDue = defaultDriveService.backupIfDue
export const hasRemoteBackup = defaultDriveService.hasRemoteBackup
export const findLatestBackup = defaultDriveService.findLatestBackup
export const findCurrentBackup = defaultDriveService.findCurrentBackup
export const findLatestBackupEntry = defaultDriveService.findLatestBackupEntry
export { isBackupStale }
