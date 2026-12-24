import { useEffect, useState } from 'react'
import { Check, Download, Eye, EyeOff, Moon, Pencil, Sun, Trash2, Upload, X } from 'lucide-react'
import { db, type Settings as SettingsType } from '../db/db'
import {
    addSettingsOption,
    hasDuplicateOptionName,
    normalizeOptionName,
    removeSettingsOption,
    renameSettingsOption,
    restoreSettingsOption,
} from '../db/settingsOptions'
import { useLedger } from '../hooks/useLedger'
import {
    authorizeDrive,
    backupToDrive,
    findCurrentBackup,
    findLatestBackupEntry,
    hasRemoteBackup,
    isBackupStale,
    overwriteRemoteAfterConflict,
} from '../services/googleDriveService'
import { hasStoredDriveAuthorization } from '../services/googleDriveAuth'
import { hashPin } from '../services/securityService'
import { generateBackupRecoveryKey, importBackupRecoveryKey } from '../services/backupEncryption'
import { importSnapshot, validateSnapshot, type ImportMode } from '../core/snapshot'
import { exportDatabaseSnapshot, snapshotRepository } from '../db/snapshotRepository'
import { downloadBlob } from '../utils/format'
import { undoSnapshotChange, undoTransactionReplacement } from '../db/undoActions'
import type { UndoOperation } from '../core/undoStack'

interface Props {
    settings: SettingsType
    dark: boolean
    onDark: (value: boolean) => void
    onToast: (message: string) => void
    onUndo: (action: () => Promise<void>, label: string, operation: UndoOperation) => void
    onBackupStateChange: (state: 'idle' | 'pending' | 'syncing' | 'failed') => void
}

const INITIAL_STATUS_TIME = Date.now()

export default function Settings({ settings, dark, onDark, onToast, onUndo, onBackupStateChange }: Props) {
    const { transactions } = useLedger()
    const [currency, setCurrency] = useState(settings.currencySymbol)
    const [category, setCategory] = useState('')
    const [account, setAccount] = useState('')
    const [editingCategory, setEditingCategory] = useState<{ name: string; value: string } | null>(null)
    const [editingAccount, setEditingAccount] = useState<{ name: string; value: string } | null>(null)
    const [clientId, setClientId] = useState(settings.googleClientId ?? '')
    const [showClientId, setShowClientId] = useState(false)
    const [pin, setPin] = useState('')
    const [snapshotMode, setSnapshotMode] = useState<ImportMode>('merge')
    const [pendingEncryption, setPendingEncryption] = useState<{ key: CryptoKey; recoveryKey: string } | null>(null)
    const [recoveryKeyInput, setRecoveryKeyInput] = useState('')
    const [showPendingRecoveryKey, setShowPendingRecoveryKey] = useState(false)
    const [showRecoveryKeyInput, setShowRecoveryKeyInput] = useState(false)
    const [driveBackupState, setDriveBackupState] = useState<{ clientId: string | null; exists: boolean | null }>(() => ({
        clientId: settings.googleClientId,
        exists: null,
    }))
    const driveBackupExists = driveBackupState.clientId === settings.googleClientId ? driveBackupState.exists : null
    const [statusTime, setStatusTime] = useState(INITIAL_STATUS_TIME)
    const editableCategories = settings.categories.filter(value => value.toLocaleLowerCase() !== 'income')
    const save = async (patch: Partial<SettingsType>) => db.settings.update('default', patch)
    useEffect(() => {
        let active = true
        const clientId = settings.googleClientId
        if (!clientId) return () => { active = false }
        void hasRemoteBackup({ googleClientId: clientId }, false).then(exists => {
            if (active) setDriveBackupState({ clientId, exists })
        }).catch(() => {
            if (active) setDriveBackupState({ clientId, exists: false })
        })
        return () => { active = false }
    }, [settings.googleClientId])
    useEffect(() => {
        const timer = window.setInterval(() => setStatusTime(Date.now()), 60_000)
        return () => window.clearInterval(timer)
    }, [])
    const optionError = (action: string, error: unknown) => {
        console.error(`${action} failed`, error)
        onToast(`Could not ${action.toLowerCase()}`)
    }
    const addCategory = async () => {
        const name = normalizeOptionName(category)
        if (!name) { onToast('Enter a category name'); return }
        if (name.toLocaleLowerCase() === 'income') { onToast('Income is a built-in transaction type'); return }
        if (hasDuplicateOptionName(settings.categories, name)) { onToast('That category already exists'); return }
        try {
            await addSettingsOption('categories', name)
            setCategory('')
            onUndo(() => removeSettingsOption('categories', name), `Added category: ${name}`, 'add')
        } catch (error) {
            optionError('Add category', error)
        }
    }
    const addAccount = async () => {
        const name = normalizeOptionName(account)
        if (!name) { onToast('Enter an account name'); return }
        if (hasDuplicateOptionName(settings.accounts, name)) { onToast('That account already exists'); return }
        try {
            await addSettingsOption('accounts', name)
            setAccount('')
            onUndo(() => removeSettingsOption('accounts', name), `Added account: ${name}`, 'add')
        } catch (error) {
            optionError('Add account', error)
        }
    }
    const renameCategory = async (oldName: string, rawName: string) => {
        const name = normalizeOptionName(rawName)
        if (!name) { onToast('Enter a category name'); return }
        if (name.toLocaleLowerCase() === 'income') { onToast('Income is a built-in transaction type'); return }
        if (hasDuplicateOptionName(settings.categories, name, oldName)) { onToast('That category already exists'); return }
        try {
            await renameSettingsOption('categories', oldName, name)
            setEditingCategory(null)
            onUndo(() => renameSettingsOption('categories', name, oldName), `Renamed category: ${name}`, 'edit')
        } catch (error) {
            optionError('Rename category', error)
        }
    }
    const renameAccount = async (oldName: string, rawName: string) => {
        const name = normalizeOptionName(rawName)
        if (!name) { onToast('Enter an account name'); return }
        if (hasDuplicateOptionName(settings.accounts, name, oldName)) { onToast('That account already exists'); return }
        try {
            await renameSettingsOption('accounts', oldName, name)
            setEditingAccount(null)
            onUndo(() => renameSettingsOption('accounts', name, oldName), `Renamed account: ${name}`, 'edit')
        } catch (error) {
            optionError('Rename account', error)
        }
    }
    const removeCategory = async (name: string) => {
        const index = settings.categories.indexOf(name)
        try {
            await removeSettingsOption('categories', name)
            onUndo(() => restoreSettingsOption('categories', name, index), `Removed category: ${name}`, 'delete')
        } catch (error) {
            optionError('Remove category', error)
        }
    }
    const removeAccount = async (name: string) => {
        const index = settings.accounts.indexOf(name)
        try {
            await removeSettingsOption('accounts', name)
            onUndo(() => restoreSettingsOption('accounts', name, index), `Removed account: ${name}`, 'delete')
        } catch (error) {
            optionError('Remove account', error)
        }
    }
    const saveCurrency = async () => {
        const symbol = currency.trim()
        if (!symbol) { onToast('Enter a currency symbol'); return }
        try {
            await save({ currencySymbol: symbol })
            setCurrency(symbol)
            onToast('Currency display updated')
        } catch (error) {
            console.error('Currency update failed', error)
            onToast('Could not update currency display')
        }
    }
    const importFile = async (file?: File) => {
        if (!file) return
        try {
            const { previewImport } = await import('../services/excelService')
            const preview = await previewImport(file)
            if (preview.rejected.length) {
                const reasonCounts = new Map<string, number>()
                preview.rejected.forEach(row => row.reasons.forEach(reason => reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1)))
                const details = [...reasonCounts].map(([reason, count]) => `${count} row(s): ${reason}`).join('\n')
                const examples = preview.rejected.slice(0, 8).map(row => `Row ${row.rowNumber}: ${row.reasons.join('; ')}`).join('\n')
                alert(`${preview.rejected.length} row(s) rejected:\n${details}\n\n${examples}`)
            }
            if (preview.valid === 0) { onToast('No valid rows to import'); return }
            const replace = confirm(`${preview.valid} valid rows. Replace all existing transactions? Choose Cancel to merge.`)
            const previous = await db.transactions.toArray()
            await db.transaction('rw', db.transactions, async () => {
                if (replace) await db.transactions.clear()
                await db.transactions.bulkPut(preview.rows)
            })
            onUndo(undoTransactionReplacement(previous), 'Spreadsheet import', 'import')
            onToast(`Imported ${preview.valid} transactions`)
        } catch (error) {
            console.error('Import failed', error)
            onToast(error instanceof Error ? error.message : 'Import failed')
        }
    }
    const exportData = async (format: 'xlsx' | 'csv') => {
        try {
            const { exportCsv, exportXlsx } = await import('../services/excelService')
            if (format === 'xlsx') exportXlsx(transactions)
            else exportCsv(transactions)
            onToast('Export downloaded')
        } catch (error) {
            console.error('Export failed', error)
            onToast('Something went wrong')
        }
    }
    const exportSnapshotFile = async () => {
        try {
            const snapshot = await exportDatabaseSnapshot()
            const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' })
            downloadBlob(blob, `CashTrack_Snapshot_${new Date().toISOString().slice(0, 10)}.json`)
            onToast('JSON snapshot exported')
        } catch (error) {
            console.error('Snapshot export failed', error)
            onToast(error instanceof Error ? error.message : 'Snapshot export failed')
        }
    }
    const importSnapshotFile = async (file?: File) => {
        if (!file) return
        try {
            const input: unknown = JSON.parse(await file.text())
            const validation = validateSnapshot(input)
            if (!validation.valid) {
                const details = validation.problems.map(problem => `${problem.path}: ${problem.message}`).join('\n')
                alert(`Snapshot rejected:\n${details}`)
                onToast('Snapshot rejected; local data was not changed')
                return
            }
            if (!confirm(`Import ${validation.snapshot.transactionCount} transactions in ${snapshotMode} mode?`)) return
            const previous = await exportDatabaseSnapshot()
            const result = await importSnapshot(validation.snapshot, snapshotMode, snapshotRepository)
            onUndo(undoSnapshotChange(previous), 'JSON snapshot import', 'import')
            onToast(`Snapshot imported: ${result.inserted} new, ${result.updated} updated`)
        } catch (error) {
            console.error('Snapshot import failed', error)
            onToast(error instanceof Error ? error.message : 'Snapshot import failed')
        }
    }
    const backup = async () => {
        const googleClientId = clientId.trim() || null
        const backupSettings = { ...settings, googleClientId }
        onBackupStateChange('syncing')
        try {
            if (googleClientId && (settings.driveAuthRequired || !hasStoredDriveAuthorization(googleClientId))) {
                await authorizeDrive({ googleClientId })
            }
            await save({ googleClientId: backupSettings.googleClientId })
            const result = await backupToDrive(backupSettings, { interactive: false, skipEmpty: false })
            onBackupStateChange('idle')
            onToast(result ? 'Backup uploaded and verified' : 'Backup skipped because local data is empty')
        } catch (error) {
            onBackupStateChange('failed')
            console.error('Backup failed', error)
            onToast(error instanceof Error ? error.message : 'Backup failed')
        }
    }
    const generateEncryptionKey = async () => {
        try {
            setPendingEncryption(await generateBackupRecoveryKey())
        } catch (error) {
            console.error('Backup encryption setup failed', error)
            onToast(error instanceof Error ? error.message : 'Backup encryption setup failed')
        }
    }
    const confirmEncryptionKeySaved = async () => {
        if (!pendingEncryption) return
        try {
            await save({ driveEncryptionKey: pendingEncryption.key })
            setPendingEncryption(null)
            onToast('Encryption enabled; tap Backup now to encrypt the current Drive snapshot')
        } catch (error) {
            console.error('Saving backup encryption key failed', error)
            onToast(error instanceof Error ? error.message : 'Could not save encryption key')
        }
    }
    const importRecoveryKeyToDevice = async () => {
        try {
            const key = await importBackupRecoveryKey(recoveryKeyInput)
            await save({ driveEncryptionKey: key })
            setRecoveryKeyInput('')
            onToast('Recovery key added on this device')
        } catch (error) {
            console.error('Recovery key import failed', error)
            onToast(error instanceof Error ? error.message : 'Recovery key is invalid')
        }
    }
    const copyRecoveryKey = async () => {
        if (!pendingEncryption) return
        try {
            await navigator.clipboard.writeText(pendingEncryption.recoveryKey)
            onToast('Recovery key copied; store it somewhere safe offline')
        } catch (error) {
            console.error('Copying recovery key failed', error)
            onToast('Copy failed; select the recovery key and copy it manually')
        }
    }
    const restore = async () => {
        try {
            const googleClientId = clientId.trim()
            const interactive = Boolean(googleClientId && (settings.driveAuthRequired || !hasStoredDriveAuthorization(googleClientId)))
            const backupEntry = await findLatestBackupEntry({
                googleClientId: googleClientId || null,
                driveEncryptionKey: settings.driveEncryptionKey,
                lastBackupRemoteModifiedTime: settings.lastBackupRemoteModifiedTime,
                backupDeviceId: settings.backupDeviceId,
            }, interactive)
            if (!backupEntry) { onToast('No Drive backup found'); return }
            const backup = backupEntry.snapshot
            const dates = backup.transactions.map(transaction => transaction.date).sort()
            const dateRange = dates.length ? `${dates[0]} to ${dates[dates.length - 1]}` : 'no transactions'
            const preview = `Restore ${backup.transactionCount} transactions (${dateRange}) exported ${new Date(backup.exportedAt).toLocaleString()}? This replaces current transactions.`
            if (!confirm(preview)) return
            const previous = await exportDatabaseSnapshot()
            const result = await importSnapshot(backup, 'replace', snapshotRepository)
            const restoredCurrent = backupEntry.name === 'ledgerflow_backup.json'
            await save({
                lastBackupRemoteModifiedTime: restoredCurrent ? backupEntry.currentModifiedTime : null,
                backupConflictRemoteModifiedTime: null,
                backupError: null,
                backupErrorMessage: null,
                driveAuthRequired: false,
                ...(restoredCurrent && backupEntry.currentModifiedTime ? {
                    lastSyncedAt: Date.parse(backupEntry.currentModifiedTime),
                    lastBackupCount: backup.transactionCount,
                } : {}),
            })
            onUndo(undoSnapshotChange(previous), 'Drive restore', 'restore')
            onToast(`Restored ${result.inserted} transactions`)
        } catch (error) {
            console.error('Restore failed', error)
            onToast(error instanceof Error ? error.message : 'Restore failed')
        }
    }
    const restoreCurrentDriveCopy = async () => {
        try {
            const googleClientId = clientId.trim()
            const interactive = Boolean(googleClientId && (settings.driveAuthRequired || !hasStoredDriveAuthorization(googleClientId)))
            const backup = await findCurrentBackup({
                googleClientId: googleClientId || null,
                driveEncryptionKey: settings.driveEncryptionKey,
                lastBackupRemoteModifiedTime: settings.lastBackupRemoteModifiedTime,
                backupDeviceId: settings.backupDeviceId,
            }, interactive)
            if (!backup) { onToast('No current Drive backup found'); return }
            if (!backup.modifiedTime) throw new Error('Drive did not return a version time for the current backup')
            const dates = backup.snapshot.transactions.map(transaction => transaction.date).sort()
            const dateRange = dates.length ? `${dates[0]} to ${dates[dates.length - 1]}` : 'no transactions'
            if (!confirm(`Use the Drive copy (${backup.snapshot.transactionCount} transactions, ${dateRange}) and replace local transactions? Your local conflict copy remains in Drive.`)) return
            const previous = await exportDatabaseSnapshot()
            const result = await importSnapshot(backup.snapshot, 'replace', snapshotRepository)
            await save({
                lastSyncedAt: Date.parse(backup.modifiedTime),
                lastBackupRemoteModifiedTime: backup.modifiedTime,
                lastBackupCount: backup.snapshot.transactionCount,
                backupConflictRemoteModifiedTime: null,
                backupError: null,
                backupErrorMessage: null,
                driveAuthRequired: false,
            })
            onUndo(undoSnapshotChange(previous), 'Drive conflict restore', 'restore')
            onToast(`Restored ${result.inserted} transactions from Drive`)
        } catch (error) {
            console.error('Conflict restore failed', error)
            onToast(error instanceof Error ? error.message : 'Could not restore the Drive copy')
        }
    }
    const keepLocalAfterConflict = async () => {
        if (settings.backupError !== 'conflict') return
        if (!confirm('Replace the current Drive backup with this device’s transactions? The previous Drive copy and this device’s conflict snapshot will remain available.')) return
        onBackupStateChange('syncing')
        try {
            const googleClientId = clientId.trim()
            if (googleClientId && (settings.driveAuthRequired || !hasStoredDriveAuthorization(googleClientId))) {
                await authorizeDrive({ googleClientId })
            }
            const result = await overwriteRemoteAfterConflict({
                googleClientId: googleClientId || null,
                driveEncryptionKey: settings.driveEncryptionKey,
                lastBackupRemoteModifiedTime: settings.lastBackupRemoteModifiedTime,
                backupDeviceId: settings.backupDeviceId,
            }, settings.backupConflictRemoteModifiedTime)
            onBackupStateChange('idle')
            onToast(result ? 'This device is now the current Drive backup' : 'No local transactions to back up')
        } catch (error) {
            onBackupStateChange('failed')
            console.error('Conflict resolution failed', error)
            onToast(error instanceof Error ? error.message : 'Could not resolve the Drive conflict')
        }
    }
    const enablePin = async () => { if (!/^\d{4,6}$/.test(pin)) { onToast('PIN must be 4–6 digits'); return } await save({ lockEnabled: true, pinHash: await hashPin(pin) }); setPin(''); onToast('PIN lock enabled') }

    return <main className="page settings-page">
        <header className="page-heading"><div><span className="eyebrow">PREFERENCES</span><h1>Settings</h1></div></header>

        <section className="settings-card">
            <h3>Appearance</h3>
            <button className="theme-button" onClick={() => onDark(!dark)} aria-pressed={dark}>
                {dark ? <Moon size={16} /> : <Sun size={16} />} {dark ? 'Dark mode' : 'Light mode'}
            </button>
        </section>

        <section className="settings-card">
            <h3>Currency</h3>
            <p className="settings-help">Display symbol only; transactions are not converted and amounts use two decimal places.</p>
            <div className="inline">
                <input value={currency} maxLength={4} onChange={e => setCurrency(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void saveCurrency() }} aria-label="Currency display symbol" />
                <button onClick={() => void saveCurrency()}>Save</button>
            </div>
        </section>

        <section className="settings-card">
            <h3>Expense categories</h3>
            <p className="settings-help">Income is built in. Renaming updates past entries; removing a category keeps its history.</p>
            <div className="settings-options" aria-label="Expense categories">
                {editableCategories.length === 0 && <p className="settings-empty">No categories yet. Add one to start tracking expenses.</p>}
                {editableCategories.map(name => <div className="settings-option" key={name}>
                    {editingCategory?.name === name ? <form className="settings-option-edit" onSubmit={event => { event.preventDefault(); void renameCategory(name, editingCategory.value) }}>
                        <input autoFocus value={editingCategory.value} onChange={event => setEditingCategory({ name, value: event.target.value })} aria-label={`Rename ${name} category`} />
                        <button type="submit" className="option-action" disabled={!editingCategory.value.trim()} aria-label={`Save ${name} category name`}><Check size={15} /></button>
                        <button type="button" className="option-action" onClick={() => setEditingCategory(null)} aria-label="Cancel category rename"><X size={15} /></button>
                    </form> : <>
                        <span>{name}</span>
                        <div className="settings-option-actions">
                            <button type="button" className="option-action" onClick={() => setEditingCategory({ name, value: name })} aria-label={`Rename ${name} category`}><Pencil size={15} /></button>
                            <button type="button" className="option-action danger" onClick={() => void removeCategory(name)} aria-label={`Remove ${name} category`}><Trash2 size={15} /></button>
                        </div>
                    </>}
                </div>)}
            </div>
            <div className="inline">
                <input value={category} onChange={e => setCategory(e.target.value)} placeholder="New category" aria-label="New category" onKeyDown={e => { if (e.key === 'Enter') void addCategory() }} />
                <button onClick={() => void addCategory()}>Add</button>
            </div>
        </section>

        <section className="settings-card">
            <h3>Accounts</h3>
            <p className="settings-help">Renaming updates past entries; removing an account only removes it from future choices.</p>
            <div className="settings-options" aria-label="Accounts">
                {settings.accounts.length === 0 && <p className="settings-empty">No accounts yet. Add one before saving transactions.</p>}
                {settings.accounts.map(name => <div className="settings-option" key={name}>
                    {editingAccount?.name === name ? <form className="settings-option-edit" onSubmit={event => { event.preventDefault(); void renameAccount(name, editingAccount.value) }}>
                        <input autoFocus value={editingAccount.value} onChange={event => setEditingAccount({ name, value: event.target.value })} aria-label={`Rename ${name} account`} />
                        <button type="submit" className="option-action" disabled={!editingAccount.value.trim()} aria-label={`Save ${name} account name`}><Check size={15} /></button>
                        <button type="button" className="option-action" onClick={() => setEditingAccount(null)} aria-label="Cancel account rename"><X size={15} /></button>
                    </form> : <>
                        <span>{name}</span>
                        <div className="settings-option-actions">
                            <button type="button" className="option-action" onClick={() => setEditingAccount({ name, value: name })} aria-label={`Rename ${name} account`}><Pencil size={15} /></button>
                            <button type="button" className="option-action danger" onClick={() => void removeAccount(name)} aria-label={`Remove ${name} account`}><Trash2 size={15} /></button>
                        </div>
                    </>}
                </div>)}
            </div>
            <div className="inline">
                <input value={account} onChange={e => setAccount(e.target.value)} placeholder="New account" aria-label="New account" onKeyDown={e => { if (e.key === 'Enter') void addAccount() }} />
                <button onClick={() => void addAccount()}>Add</button>
            </div>
        </section>

        <section className="settings-card">
            <h3>Data exchange</h3>
            <p className="exchange-note">JSON snapshots are versioned backups. XLSX and CSV are lossy exchange formats and do not preserve full transaction metadata.</p>
            <div className="inline data-actions">
                <button onClick={() => void exportSnapshotFile()}><Download size={15} /> JSON snapshot</button>
                <button onClick={() => void exportData('xlsx')}><Download size={15} /> XLSX</button>
                <button onClick={() => void exportData('csv')}><Download size={15} /> CSV</button>
            </div>
            <div className="inline snapshot-import">
                <select value={snapshotMode} onChange={e => setSnapshotMode(e.target.value === 'replace' ? 'replace' : 'merge')} aria-label="JSON snapshot import mode">
                    <option value="merge">Merge snapshot</option>
                    <option value="replace">Replace all data</option>
                </select>
                <label className="file-label">
                    <Upload size={15} /> Import JSON snapshot
                    <input type="file" accept=".json,application/json" onChange={e => { void importSnapshotFile(e.target.files?.[0]); e.currentTarget.value = '' }} />
                </label>
            </div>
            <label className="file-label">
                <Upload size={15} /> Import XLSX / CSV
                <input type="file" accept=".xlsx,.xls,.csv" onChange={e => void importFile(e.target.files?.[0])} />
            </label>
        </section>

        <section className="settings-card">
            <h3>Google Drive</h3>
            <div className="inline">
                <input type={showClientId ? 'text' : 'password'} autoComplete="off" value={clientId} onChange={e => setClientId(e.target.value)} placeholder="OAuth Client ID" aria-label="Google OAuth client ID" />
                <button type="button" className="visibility-toggle" aria-label={`${showClientId ? 'Hide' : 'Show'} Google OAuth client ID`} aria-pressed={showClientId} onClick={() => setShowClientId(value => !value)}>
                    {showClientId ? <EyeOff size={17} /> : <Eye size={17} />}
                </button>
                <button onClick={() => void save({ googleClientId: clientId || null })}>Save</button>
            </div>
            <div className="inline data-actions">
                <button onClick={() => void backup()}>{settings.driveAuthRequired ? 'Reconnect Google' : 'Backup now'}</button>
                <button onClick={() => void restore()}>Restore</button>
            </div>
            <div className={`backup-status ${isBackupStale(settings.lastSyncedAt, statusTime) ? 'stale' : 'fresh'}`} role="status">
                <strong>{isBackupStale(settings.lastSyncedAt, statusTime) ? 'STALE' : 'CURRENT'}</strong>
                <span>Local transactions: {transactions.length}</span>
                <span>Last successful backup: {settings.lastSyncedAt ? new Date(settings.lastSyncedAt).toLocaleString() : 'Never'}</span>
                <span>Transactions in last backup: {settings.lastBackupCount ?? '—'}</span>
            </div>
            {settings.backupError && <p className="backup-error">
                {settings.backupError === 'auth'
                    ? 'Google authorization is required. Reconnect Google to resume backups.'
                    : settings.backupError === 'quota'
                        ? 'Google Drive quota or rate limit was reached. Try again later.'
                        : settings.backupError === 'network'
                            ? 'Google Drive could not be reached. Check your connection and retry.'
                            : settings.backupError === 'conflict'
                                ? 'Drive changed since the last backup. Both copies are preserved; choose which one to keep below.'
                                : 'The Google Drive operation failed. Retry or reconnect Google.'}
                            {settings.backupErrorMessage && <span className="backup-error-detail">{settings.backupErrorMessage}</span>}
            </p>}
            {settings.backupError === 'conflict' && <div className="backup-conflict-actions">
                <button onClick={() => void restoreCurrentDriveCopy()}>Use Drive copy</button>
                <button onClick={() => void keepLocalAfterConflict()}>Keep this device&apos;s copy</button>
            </div>}
            <div className="backup-encryption">
                <h4>Encrypt Drive backups</h4>
                <p className="exchange-note">New Drive snapshots use AES-GCM encryption. Older snapshots may remain plaintext until rotated out or replaced; conflict copies are retained. Local app data and manual JSON exports remain unencrypted. Keep the recovery key offline; losing it means encrypted Drive backups cannot be restored.</p>
                {settings.driveEncryptionKey
                    ? <p className="backup-encryption-enabled" role="status">New Drive uploads are encrypted. Tap Backup now to encrypt the current snapshot. Enter the same recovery key on each other device.</p>
                    : pendingEncryption
                        ? <div className="recovery-key-setup">
                            <label htmlFor="backup-recovery-key">Save this recovery key offline before enabling encryption</label>
                            <div className="inline">
                                <input id="backup-recovery-key" type={showPendingRecoveryKey ? 'text' : 'password'} readOnly value={pendingEncryption.recoveryKey} onFocus={event => event.currentTarget.select()} />
                                <button type="button" className="visibility-toggle" aria-label={`${showPendingRecoveryKey ? 'Hide' : 'Show'} recovery key`} aria-pressed={showPendingRecoveryKey} onClick={() => setShowPendingRecoveryKey(value => !value)}>
                                    {showPendingRecoveryKey ? <EyeOff size={17} /> : <Eye size={17} />}
                                </button>
                            </div>
                            <div className="inline">
                                <button onClick={() => void copyRecoveryKey()}>Copy key</button>
                                <button onClick={() => void confirmEncryptionKeySaved()}>I saved the key — enable</button>
                                <button onClick={() => setPendingEncryption(null)}>Cancel</button>
                            </div>
                        </div>
                        : <div className="recovery-key-setup">
                            <button onClick={() => void generateEncryptionKey()}>Generate recovery key</button>
                            <label htmlFor="recovery-key-import">Already have a recovery key?</label>
                            <div className="inline">
                                <input id="recovery-key-import" type={showRecoveryKeyInput ? 'text' : 'password'} value={recoveryKeyInput} onChange={event => setRecoveryKeyInput(event.target.value)} autoComplete="off" spellCheck={false} />
                                <button type="button" className="visibility-toggle" aria-label={`${showRecoveryKeyInput ? 'Hide' : 'Show'} recovery key`} aria-pressed={showRecoveryKeyInput} onClick={() => setShowRecoveryKeyInput(value => !value)}>
                                    {showRecoveryKeyInput ? <EyeOff size={17} /> : <Eye size={17} />}
                                </button>
                            </div>
                            <button disabled={!recoveryKeyInput.trim()} onClick={() => void importRecoveryKeyToDevice()}>Use recovery key on this device</button>
                        </div>}
            </div>
            {driveBackupExists === null && settings.googleClientId && <p className="exchange-note">Checking for a Drive backup…</p>}
            {transactions.length === 0 && driveBackupExists && <p className="backup-warning">The local database is empty, but a Drive backup exists. Restore before adding data.</p>}
        </section>

        <section className="settings-card">
            <h3>App screen lock</h3>
            <p className="lock-disclaimer">This only gates access to the app screen. It does not encrypt local data or manual JSON exports. Drive backup encryption can be enabled separately.</p>
            <div className="inline">
                <input inputMode="numeric" type="password" maxLength={6} value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} placeholder="4–6 digit PIN" aria-label="PIN" />
                <button onClick={() => void enablePin()}>Set PIN</button>
            </div>
            <p className="exchange-note">Passkey / Face ID screen locking is temporarily unavailable. PIN locking remains available.</p>
        </section>

    </main>
}
