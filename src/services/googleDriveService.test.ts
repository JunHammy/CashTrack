import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, db, type Settings } from '../db/db'
import { exportSnapshot, SnapshotValidationError } from '../core/snapshot'
import type { Transaction } from '../core/domain'
import { createDriveService } from './googleDriveService'
import { GoogleDriveError } from './googleDriveErrors'
import { createGoogleDriveTransport, type DriveFile, type DriveFileMetadata, type GoogleDriveTransport } from './googleDriveTransport'
import { decryptDriveBackup, generateBackupRecoveryKey } from './backupEncryption'

const transaction: Transaction = {
  id: 'drive-test',
  date: '2025-03-04',
  time: '10:15',
  type: 'out',
  amountMinor: 1200,
  category: 'Food',
  account: 'Cash',
  toAccount: null,
  note: '',
  tags: [],
  createdAt: 1,
  updatedAt: 1,
}

const settings: Settings = { ...DEFAULT_SETTINGS, googleClientId: 'client-id' }

function makeTransport() {
  const files = new Map<string, DriveFile>()
  const contents = new Map<string, string>()
  const folderFiles: DriveFile[] = []
  let nextId = 0
  const createFolder = vi.fn(async () => ({ id: 'folder-id', name: 'LedgerFlow' }))
  const createFile = vi.fn(async (_token: string, metadata: DriveFileMetadata, content: string) => {
    const id = `file-${++nextId}`
    const file = {
      id,
      name: metadata.name,
      mimeType: metadata.mimeType,
      modifiedTime: '2025-03-04T10:00:00.000Z',
      size: String(new TextEncoder().encode(content).byteLength),
      appProperties: metadata.appProperties,
    }
    files.set(id, file)
    contents.set(id, content)
    folderFiles.push(file)
    return file
  })
  const updateFile = vi.fn(async (_token: string, id: string, metadata: DriveFileMetadata, content: string) => {
    const file = {
      id,
      name: metadata.name,
      mimeType: metadata.mimeType,
      modifiedTime: '2025-03-04T10:00:00.000Z',
      size: String(new TextEncoder().encode(content).byteLength),
      appProperties: metadata.appProperties,
    }
    files.set(id, file)
    contents.set(id, content)
    const index = folderFiles.findIndex(existing => existing.id === id)
    if (index >= 0) folderFiles[index] = file
    else folderFiles.push(file)
    return file
  })
  const getFile = vi.fn(async (_token: string, id: string) => {
    const file = files.get(id)
    if (!file) throw new Error('test file not found')
    return file
  })
  const listFiles = vi.fn(async (_token: string, query: string) => query.includes('mimeType') ? [] : [...folderFiles])
  const transport: GoogleDriveTransport = {
    listFiles,
    createFolder,
    createFile,
    updateFile,
    getFile,
    downloadFile: vi.fn(async (_token: string, id: string) => JSON.parse(contents.get(id) ?? 'null') as unknown),
    trashFile: vi.fn(async () => undefined),
  }
  return { transport, files, contents, folderFiles, createFolder, createFile, updateFile, getFile, listFiles }
}

function makeService(overrides: {
  transport?: GoogleDriveTransport
  auth?: (clientId: string, interactive: boolean) => Promise<string>
  saveSettings?: (patch: Partial<Settings>) => Promise<unknown>
  loadSettings?: () => Promise<Settings | undefined>
  exportSnapshot?: () => Promise<ReturnType<typeof exportSnapshot>>
  now?: () => number
} = {}) {
  let currentSettings: Settings = { ...settings }
  const saveSettings = overrides.saveSettings ?? vi.fn(async () => undefined)
  const persistSettings = async (patch: Partial<Settings>) => {
    currentSettings = { ...currentSettings, ...patch }
    return saveSettings(patch)
  }
  const service = createDriveService({
    auth: overrides.auth ?? vi.fn(async () => 'access-token'),
    clearToken: vi.fn(),
    transport: overrides.transport ?? makeTransport().transport,
    exportSnapshot: overrides.exportSnapshot ?? vi.fn(async () => exportSnapshot([transaction], settings, '2025-03-04T10:00:00.000Z')),
    loadSettings: overrides.loadSettings ?? (async () => currentSettings),
    saveSettings: persistSettings,
    now: overrides.now ?? (() => Date.UTC(2025, 2, 4, 10)),
  })
  return { service, saveSettings }
}

describe('Google Drive backup use cases', () => {
  beforeEach(async () => {
    db.close()
    await Dexie.delete('LedgerFlow')
    await db.open()
  })

  afterEach(async () => {
    db.close()
    await Dexie.delete('LedgerFlow')
  })

  it('starts interactive authorization immediately when explicitly requested', async () => {
    const auth = vi.fn(async () => 'access-token')
    const { service } = makeService({ auth })

    const authorization = service.authorizeDrive({ googleClientId: 'client-id' })

    expect(auth).toHaveBeenCalledWith('client-id', true)
    await expect(authorization).resolves.toBe('access-token')
  })

  it('clears a stale authorization warning after interactive sign-in succeeds', async () => {
    const saveSettings = vi.fn(async () => undefined)
    const loadSettings = async () => ({
      ...settings,
      backupError: 'auth' as const,
      backupErrorMessage: 'Google Drive needs a one-time sign-in',
      driveAuthRequired: true,
    })
    const { service } = makeService({ loadSettings, saveSettings })

    await expect(service.authorizeDrive({ googleClientId: 'client-id' })).resolves.toBe('access-token')

    expect(saveSettings).toHaveBeenCalledWith({
      backupError: null,
      backupErrorMessage: null,
      driveAuthRequired: false,
    })
  })

  it('does not record a successful sync after a non-OK Drive response', async () => {
    const savedPatches: Partial<Settings>[] = []
    const saveSettings = vi.fn(async (patch: Partial<Settings>) => { savedPatches.push(patch) })
    const transport = makeTransport().transport
    vi.mocked(transport.listFiles).mockRejectedValue(new GoogleDriveError('auth', 'Unauthorized', 401))
    const { service } = makeService({ transport, saveSettings })

    await expect(service.backupToDrive(settings)).rejects.toMatchObject({ kind: 'auth' })
    expect(savedPatches).toContainEqual(expect.objectContaining({
      backupError: 'auth',
      backupErrorMessage: 'Unauthorized',
      driveAuthRequired: true,
    }))
    expect(savedPatches.some(patch => 'lastSyncedAt' in patch)).toBe(false)
  })

  it('serializes overlapping backup requests into one upload operation', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const mock = makeTransport()
    mock.createFolder.mockImplementation(async () => {
      await gate
      return { id: 'folder-id', name: 'LedgerFlow' }
    })
    const { service, saveSettings } = makeService({ transport: mock.transport })

    const first = service.backupToDrive(settings)
    const second = service.backupToDrive(settings)
    expect(second).toBe(first)
    release()
    await expect(first).resolves.toMatchObject({ transactionCount: 1 })
    expect(mock.createFolder).toHaveBeenCalledOnce()
    expect(mock.createFile).toHaveBeenCalledTimes(3)
    expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({ lastBackupCount: 1, lastSyncedAt: Date.UTC(2025, 2, 4, 10) }))
  })

  it('runs a queued edit backup after an in-flight snapshot finishes', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const mock = makeTransport()
    mock.createFolder.mockImplementation(async () => {
      await gate
      return { id: 'folder-id', name: 'LedgerFlow' }
    })
    const snapshots = [
      exportSnapshot([transaction], settings, '2025-03-04T10:00:00.000Z'),
      exportSnapshot([transaction, { ...transaction, id: 'newer', updatedAt: 2 }], settings, '2025-03-04T10:01:00.000Z'),
    ]
    const exportSnapshotMock = vi.fn(async () => snapshots.shift()!)
    const { service, saveSettings } = makeService({
      transport: mock.transport,
      exportSnapshot: exportSnapshotMock,
    })

    const first = service.backupAfterEdit(settings)
    const queued = service.backupAfterEdit(settings)
    expect(queued).toBe(first)
    release()

    await expect(first).resolves.toMatchObject({ transactionCount: 2 })
    expect(exportSnapshotMock).toHaveBeenCalledTimes(2)
    expect(mock.updateFile).toHaveBeenCalledTimes(3)
    expect(saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ lastBackupCount: 2 }))
  })

  it('encrypts uploaded snapshots when a device recovery key is configured', async () => {
    const mock = makeTransport()
    const { key } = await generateBackupRecoveryKey()
    const { service } = makeService({ transport: mock.transport })

    await service.backupToDrive({ ...settings, driveEncryptionKey: key })

    const current = mock.folderFiles.find(file => file.name === 'ledgerflow_backup.json')
    expect(current).toBeDefined()
    const stored = JSON.parse(mock.contents.get(current!.id)!)
    expect(stored.format).toBe('cashtrack-encrypted-backup')
    const decoded = await decryptDriveBackup(stored, key)
    expect(decoded).toMatchObject({ app: 'CashTrack', transactionCount: 1 })
  })

  it('preserves local data as a conflict file instead of overwriting a changed remote backup', async () => {
    const mock = makeTransport()
    const remoteCurrent: DriveFile = {
      id: 'remote-current',
      name: 'ledgerflow_backup.json',
      modifiedTime: '2025-03-04T11:00:00.000Z',
      appProperties: { cashTrackBackup: 'true', backupKind: 'current' },
    }
    mock.files.set(remoteCurrent.id, remoteCurrent)
    mock.contents.set(remoteCurrent.id, JSON.stringify({ remote: 'current' }))
    mock.folderFiles.push(remoteCurrent)
    const savedPatches: Partial<Settings>[] = []
    const { service } = makeService({
      transport: mock.transport,
      saveSettings: vi.fn(async patch => { savedPatches.push(patch) }),
    })

    await expect(service.backupToDrive({
      ...settings,
      lastBackupRemoteModifiedTime: '2025-03-04T10:00:00.000Z',
    })).rejects.toMatchObject({ kind: 'conflict' })

    expect(mock.updateFile).not.toHaveBeenCalled()
    expect(mock.createFile).toHaveBeenCalledTimes(2)
    expect(mock.folderFiles.some(file => file.name.startsWith('LedgerFlow_Conflict_'))).toBe(true)
    expect(mock.folderFiles.some(file => file.name.startsWith('LedgerFlow_Conflict_Remote_'))).toBe(true)
    const remoteCopy = mock.folderFiles.find(file => file.name.startsWith('LedgerFlow_Conflict_Remote_'))
    expect(JSON.parse(mock.contents.get(remoteCopy!.id)!)).toEqual({ remote: 'current' })
    expect(savedPatches).toContainEqual(expect.objectContaining({
      backupError: 'conflict',
      backupConflictRemoteModifiedTime: remoteCurrent.modifiedTime,
    }))
  })

  it('allows an explicit local choice only if Drive has not changed again', async () => {
    const mock = makeTransport()
    const remoteCurrent: DriveFile = {
      id: 'remote-current',
      name: 'ledgerflow_backup.json',
      modifiedTime: '2025-03-04T11:00:00.000Z',
      appProperties: { cashTrackBackup: 'true', backupKind: 'current' },
    }
    mock.files.set(remoteCurrent.id, remoteCurrent)
    mock.folderFiles.push(remoteCurrent)
    const { service } = makeService({ transport: mock.transport })

    await expect(service.overwriteRemoteAfterConflict(
      { ...settings, lastBackupRemoteModifiedTime: '2025-03-04T10:00:00.000Z' },
      remoteCurrent.modifiedTime!,
    )).resolves.toMatchObject({ transactionCount: 1 })
    expect(mock.updateFile).toHaveBeenCalledWith(
      'access-token',
      remoteCurrent.id,
      expect.objectContaining({ name: 'ledgerflow_backup.json' }),
      expect.any(String),
    )
  })

  it('rotates daily and monthly copies while leaving foreign files untouched', async () => {
    const mock = makeTransport()
    const dayFiles = Array.from({ length: 8 }, (_, index) => {
      const date = new Date(Date.UTC(2025, 2, 3 - index))
      const day = date.toISOString().slice(0, 10)
      return {
        id: `daily-${day}`,
        name: `LedgerFlow_Snapshot_Daily_${day}.json`,
        appProperties: { cashTrackBackup: 'true', backupKind: 'daily' },
      }
    })
    const monthFiles = Array.from({ length: 13 }, (_, index) => {
      const date = new Date(Date.UTC(2025, 1 - index, 1))
      const month = date.toISOString().slice(0, 7)
      return {
        id: `monthly-${month}`,
        name: `LedgerFlow_Snapshot_Monthly_${month}.json`,
        appProperties: { cashTrackBackup: 'true', backupKind: 'monthly' },
      }
    })
    mock.folderFiles.push(...dayFiles, ...monthFiles, {
      id: 'foreign',
      name: 'LedgerFlow_Snapshot_Daily_2024-01-01.json',
      appProperties: { cashTrackBackup: 'false', backupKind: 'daily' },
    })
    const { service } = makeService({ transport: mock.transport })

    await service.backupToDrive(settings)
    expect(mock.transport.trashFile).toHaveBeenCalledTimes(4)
    expect(mock.transport.trashFile).toHaveBeenCalledWith('access-token', 'daily-2025-02-24')
    expect(mock.transport.trashFile).toHaveBeenCalledWith('access-token', 'daily-2025-02-25')
    expect(mock.transport.trashFile).toHaveBeenCalledWith('access-token', 'monthly-2024-02')
    expect(mock.transport.trashFile).toHaveBeenCalledWith('access-token', 'monthly-2024-03')
    expect(mock.transport.trashFile).not.toHaveBeenCalledWith('access-token', 'foreign')
  })

  it('classifies HTTP auth and quota failures from checked transport responses', async () => {
    const unauthorized = createGoogleDriveTransport(async () => new Response('{"error":{"message":"Unauthorized"}}', { status: 401 }))
    const quota = createGoogleDriveTransport(async () => new Response('{"error":{"errors":[{"reason":"rateLimitExceeded"}]}}', { status: 403 }))

    await expect(unauthorized.listFiles('token', 'trashed=false')).rejects.toMatchObject({ kind: 'auth', status: 401 })
    await expect(quota.listFiles('token', 'trashed=false')).rejects.toMatchObject({ kind: 'quota', status: 403 })
  })

  it('rejects a corrupt Drive download without changing local transactions', async () => {
    await db.transactions.put({ ...transaction, id: 'local' })
    const transport = makeTransport().transport
    vi.mocked(transport.listFiles).mockImplementation(async (_token, query) => query.includes('mimeType')
      ? [{ id: 'folder-id', name: 'LedgerFlow', mimeType: 'application/vnd.google-apps.folder' }]
      : [{ id: 'corrupt', name: 'ledgerflow_backup.json', modifiedTime: '2025-03-04T10:00:00.000Z' }])
    vi.mocked(transport.downloadFile).mockResolvedValue({ schemaVersion: 999 })
    const { service } = makeService({ transport })

    await expect(service.findLatestBackup({ googleClientId: 'client-id' })).rejects.toBeInstanceOf(SnapshotValidationError)
    expect(await db.transactions.toArray()).toMatchObject([{ id: 'local', amountMinor: 1200 }])
  })

  it('limits restore candidates to the existing current file and owned rotated files', async () => {
    const transport = makeTransport().transport
    vi.mocked(transport.listFiles).mockImplementation(async (_token, query) => query.includes('mimeType')
      ? [{ id: 'folder-id', name: 'LedgerFlow', mimeType: 'application/vnd.google-apps.folder' }]
      : [
          { id: 'foreign', name: 'other.json', modifiedTime: '2025-03-05T00:00:00.000Z' },
          { id: 'conflict', name: 'LedgerFlow_Conflict_Remote_1740960000000.json', modifiedTime: '2025-03-06T00:00:00.000Z', appProperties: { cashTrackBackup: 'true', backupKind: 'conflict' } },
          { id: 'old', name: 'LedgerFlow_Snapshot_Daily_2025-03-03.json', modifiedTime: '2025-03-03T00:00:00.000Z', appProperties: { cashTrackBackup: 'true', backupKind: 'daily' } },
        ])
    vi.mocked(transport.downloadFile).mockResolvedValue(exportSnapshot([transaction], settings, '2025-03-03T00:00:00.000Z'))
    const { service } = makeService({ transport })

    await expect(service.findLatestBackup({ googleClientId: 'client-id' })).resolves.toMatchObject({ transactionCount: 1 })
    expect(transport.downloadFile).toHaveBeenCalledWith('access-token', 'old')
  })
})
