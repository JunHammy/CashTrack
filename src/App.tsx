import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, Cloud, CloudUpload, Eye, EyeOff, History as HistoryIcon, Moon, PlusCircle, RefreshCw, Settings as SettingsIcon, Sun } from 'lucide-react'
import { db } from './db/db'
import { requestPersistentStorage } from './core/storagePersistence'
import { backupAfterEdit, isBackupStale } from './services/googleDriveService'
import { appendUndoEntry, expireUndoEntries, takeLatestUndo, UNDO_WINDOW_MS, type UndoEntry, type UndoOperation } from './core/undoStack'
import { useLedger } from './hooks/useLedger'
import QuickAdd from './pages/QuickAdd'
import History from './pages/History'
import Settings from './pages/Settings'
import LockScreen from './components/LockScreen'
import UpdatePrompt from './components/UpdatePrompt'

type Tab = 'add' | 'history' | 'settings'
type BackupActivityState = 'idle' | 'pending' | 'syncing' | 'failed'

let persistStorageRequested = false

const TABS: { id: Tab; label: string; icon: typeof PlusCircle }[] = [
  { id: 'add', label: 'Quick Add', icon: PlusCircle },
  { id: 'history', label: 'History', icon: HistoryIcon },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
]

export default function App() {
  const { transactions, settings } = useLedger()
  const [tab, setTab] = useState<Tab>('add')
  const [dark, setDark] = useState(() => localStorage.getItem('cashtrack-theme') !== 'light')
  const [unlocked, setUnlocked] = useState(false)
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([])
  const [undoBusy, setUndoBusy] = useState(false)
  const [toast, setToast] = useState<{ key: number; label: string } | null>(null)
  const [backupActivityState, setBackupActivityState] = useState<BackupActivityState>('idle')
  const [backupRetrySequence, setBackupRetrySequence] = useState(0)
  const [backupStatusTime, setBackupStatusTime] = useState(() => Date.now())
  const undoSequence = useRef(0)
  const undoInProgress = useRef(false)
  const backupActivityStateRef = useRef<BackupActivityState>('idle')
  const latestSettingsRef = useRef(settings)
  const transactionRevision = useMemo(
    () => transactions.map(transaction => `${transaction.id}:${transaction.updatedAt}`).join('|'),
    [transactions],
  )
  const googleClientId = settings?.googleClientId ?? null
  const hasTransactions = transactions.length > 0
  const pinLockEnabled = Boolean(settings?.lockEnabled && settings.pinHash)

  useEffect(() => {
    latestSettingsRef.current = settings
  }, [settings])
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('cashtrack-theme', dark ? 'dark' : 'light')
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#070910' : '#f4f5f8')
  }, [dark])
  useEffect(() => {
    if (persistStorageRequested || !navigator.storage?.persist) return
    persistStorageRequested = true
    void requestPersistentStorage(navigator.storage).then(result => {
      if (result === 'denied') console.info('Persistent storage was not granted')
      if (result === 'failed') console.warn('Persistent storage request failed')
    })
  }, [])
  useEffect(() => {
    backupActivityStateRef.current = backupActivityState
  }, [backupActivityState])
  useEffect(() => {
    if (!googleClientId || !hasTransactions) return
    const pendingTimer = window.setTimeout(() => setBackupActivityState('pending'), 0)
    const backupTimer = window.setTimeout(() => {
      if (!navigator.onLine) {
        setBackupActivityState('pending')
        return
      }

      setBackupActivityState('syncing')
      const currentSettings = latestSettingsRef.current
      if (!currentSettings) return
      void backupAfterEdit(currentSettings).then(() => {
        setBackupActivityState('idle')
      }).catch(error => {
        console.warn('Automatic Google Drive backup failed', error)
        setBackupActivityState('failed')
      })
    }, 1200)
    return () => {
      window.clearTimeout(pendingTimer)
      window.clearTimeout(backupTimer)
    }
  }, [googleClientId, hasTransactions, transactionRevision, backupRetrySequence])
  useEffect(() => {
    const retryPendingBackup = () => {
      if (latestSettingsRef.current?.backupError === 'conflict') return
      if (backupActivityStateRef.current === 'pending' || backupActivityStateRef.current === 'failed') {
        setBackupRetrySequence(sequence => sequence + 1)
      }
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') retryPendingBackup()
    }
    window.addEventListener('online', retryPendingBackup)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.removeEventListener('online', retryPendingBackup)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])
  useEffect(() => {
    const timer = window.setInterval(() => setBackupStatusTime(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    if (!undoStack.length) return
    const expiresAt = Math.min(...undoStack.map(entry => entry.expiresAt))
    const timer = window.setTimeout(
      () => setUndoStack(current => expireUndoEntries(current, Date.now())),
      Math.max(0, expiresAt - Date.now()),
    )
    return () => window.clearTimeout(timer)
  }, [undoStack])
  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 4000)
    return () => window.clearTimeout(timer)
  }, [toast])
  useEffect(() => {
    const onVisibility = () => { if (document.visibilityState === 'hidden' && pinLockEnabled) setUnlocked(false) }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [pinLockEnabled])

  const togglePrivacy = async () => {
    if (settings) await db.settings.update('default', { privacyBlur: !settings.privacyBlur })
  }
  const offerUndo = (action: () => Promise<void>, label: string, operation: UndoOperation) => {
    const now = Date.now()
    const entry: UndoEntry = {
      action,
      label,
      operation,
      key: ++undoSequence.current,
      expiresAt: now + UNDO_WINDOW_MS,
    }
    setUndoStack(current => appendUndoEntry(current, entry))
  }
  const showToast = (label: string) => setToast({ label, key: Date.now() })
  const undoLatest = async () => {
    const latest = takeLatestUndo(undoStack)
    if (!latest || undoInProgress.current) return
    undoInProgress.current = true
    setUndoBusy(true)
    try {
      await latest.entry.action()
      setUndoStack(current => current.filter(entry => entry.key !== latest.entry.key))
      showToast(`Undid ${latest.entry.label.toLowerCase()}`)
    } catch (error) {
      console.error(`Undo ${latest.entry.operation} failed`, error)
      setUndoStack(current => current.filter(entry => entry.key !== latest.entry.key))
      showToast('Undo failed')
    } finally {
      undoInProgress.current = false
      setUndoBusy(false)
    }
  }

  if (!settings) return <main className="loading">Opening CashTrack…</main>

  const backupHealthText = backupActivityState === 'syncing'
    ? 'Backing up to Google Drive…'
    : backupActivityState === 'pending'
      ? 'Drive backup pending — waiting for a connection'
    : !settings.googleClientId
      ? 'Google Drive backup not set up'
      : settings.backupError === 'conflict'
      ? 'Drive changed elsewhere — review Settings'
    : settings.backupError || (backupActivityState === 'failed'
      && (settings.lastBackupAttemptAt === null || settings.lastSyncedAt === null || settings.lastBackupAttemptAt > settings.lastSyncedAt))
      ? settings.driveAuthRequired ? 'Reconnect Google to back up' : 'Drive backup failed — open Settings'
      : settings.lastSyncedAt === null
            ? 'No successful Drive backup yet'
            : isBackupStale(settings.lastSyncedAt, backupStatusTime)
              ? `Last Drive backup is stale · ${new Date(settings.lastSyncedAt).toLocaleString()}`
              : `Backed up to Drive · ${new Date(settings.lastSyncedAt).toLocaleString()}`
  const hasUnresolvedBackupFailure = Boolean(settings.backupError) || (backupActivityState === 'failed'
    && (settings.lastBackupAttemptAt === null || settings.lastSyncedAt === null || settings.lastBackupAttemptAt > settings.lastSyncedAt))
  const backupHealthTone = backupActivityState === 'pending' || backupActivityState === 'syncing'
    ? 'pending'
    : !settings.googleClientId || hasUnresolvedBackupFailure
      ? 'attention'
      : settings.lastSyncedAt !== null && !isBackupStale(settings.lastSyncedAt, backupStatusTime)
        ? 'fresh'
        : 'attention'
  const BackupStatusIcon = backupActivityState === 'syncing'
    ? RefreshCw
    : backupActivityState === 'pending'
      ? CloudUpload
      : hasUnresolvedBackupFailure || !settings.googleClientId
        ? AlertCircle
        : settings.lastSyncedAt !== null && !isBackupStale(settings.lastSyncedAt, backupStatusTime)
          ? CheckCircle2
          : Cloud

  return <div className="app-shell">
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true" />
        <span>CashTrack</span>
      </div>
      <div className="header-actions">
        <button
          className={`icon-button backup-status-button ${backupHealthTone}`}
          onClick={() => setTab('settings')}
          aria-label={`${backupHealthText}. Open backup settings.`}
          title={backupHealthText}
        >
          <BackupStatusIcon className={backupActivityState === 'syncing' ? 'backup-status-spinning' : undefined} size={18} />
        </button>
        <button className="icon-button" onClick={() => setDark(value => !value)} aria-label={dark ? 'Use light mode' : 'Use dark mode'} title={dark ? 'Use light mode' : 'Use dark mode'}>
          {dark ? <Sun size={18} /> : <Moon size={18} />}
        </button>
        <button className="icon-button" onClick={() => void togglePrivacy()} aria-label={settings.privacyBlur ? 'Show monetary values' : 'Hide monetary values'} title={settings.privacyBlur ? 'Show monetary values' : 'Hide monetary values'}>
          {settings.privacyBlur ? <EyeOff size={18} /> : <Eye size={18} />}
        </button>
      </div>
    </header>
    {tab === 'add' && <QuickAdd transactions={transactions} settings={settings} privacyBlur={settings.privacyBlur} onUndo={offerUndo} onToast={showToast} onOpenSettings={() => setTab('settings')} />}
    {tab === 'history' && <History transactions={transactions} settings={settings} privacyBlur={settings.privacyBlur} onUndo={offerUndo} onToast={showToast} />}
    {tab === 'settings' && <Settings settings={settings} dark={dark} onDark={setDark} onToast={showToast} onUndo={offerUndo} onBackupStateChange={setBackupActivityState} />}
    <nav className="bottom-nav" aria-label="Main">
      {TABS.map(({ id, label, icon: Icon }) => <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)} aria-current={tab === id ? 'page' : undefined}>
        <Icon />
        <span>{label}</span>
      </button>)}
    </nav>
    {undoStack.length > 0 && <div className="undo-toast" key={undoStack[undoStack.length - 1].key} role="status">
      <span>{undoStack[undoStack.length - 1].label}{undoStack.length > 1 ? ` · ${undoStack.length - 1} more` : ''}</span>
      <button disabled={undoBusy} onClick={() => void undoLatest()}>Undo</button>
    </div>}
    {undoStack.length === 0 && toast && <div className="undo-toast app-toast" key={toast.key} role="status">
      <span>{toast.label}</span>
    </div>}
    <UpdatePrompt />
    {pinLockEnabled && !unlocked && <LockScreen settings={settings} onUnlock={() => setUnlocked(true)} />}
  </div>
}
