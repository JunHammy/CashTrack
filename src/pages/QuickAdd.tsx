import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, RotateCcw } from 'lucide-react'
import { db, type Settings, type Transaction, type TransactionType } from '../db/db'
import { createId, formatMoney, todayKey } from '../utils/format'
import { addMoney, formatInputAmount, formatMinorUnits, parseMoney } from '../core/money'
import { undoAddedTransaction } from '../db/undoActions'
import type { UndoOperation } from '../core/undoStack'

interface Props {
    transactions: Transaction[]
    settings: Settings
    privacyBlur: boolean
    onUndo: (action: () => Promise<void>, label: string, operation: UndoOperation) => void
    onToast: (message: string) => void
    onOpenSettings: () => void
}

const TYPES: { id: TransactionType; label: string }[] = [
    { id: 'out', label: 'Out' },
    { id: 'in', label: 'In' },
    { id: 'transfer', label: 'Transfer' },
]

export default function QuickAdd({ transactions, settings, privacyBlur, onUndo, onToast, onOpenSettings }: Props) {
    const [type, setType] = useState<TransactionType>('out')
    const [amount, setAmount] = useState('')
    const [category, setCategory] = useState(settings.categories.find(value => value.toLocaleLowerCase() !== 'income') ?? '')
    const [account, setAccount] = useState(settings.accounts[0] ?? '')
    const [toAccount, setToAccount] = useState(settings.accounts[1] ?? '')
    const [note, setNote] = useState('')
    const [date, setDate] = useState(todayKey())
    const [justSaved, setJustSaved] = useState(false)
    const inputRef = useRef<HTMLInputElement>(null)
    const today = useMemo(() => todayKey(), [])
    const yesterday = useMemo(() => todayKey(new Date(new Date(`${today}T12:00:00`).getTime() - 86400000)), [today])
    const value = parseMoney(amount)
    const expenseCategories = settings.categories.filter(item => item.toLocaleLowerCase() !== 'income')
    const hasValidSetup = settings.accounts.includes(account)
        && (type !== 'out' || expenseCategories.includes(category))
        && (type !== 'transfer' || (settings.accounts.length > 1 && settings.accounts.includes(toAccount) && account !== toAccount))
    const canAddQuickAmount = (quickAmountMinor: number) => Number.isSafeInteger((value ?? 0) + quickAmountMinor)

    useEffect(() => {
        if (!justSaved) return
        const timer = window.setTimeout(() => setJustSaved(false), 2200)
        return () => window.clearTimeout(timer)
    }, [justSaved])

    const save = async (source?: Transaction) => {
        const amountMinor = source ? source.amountMinor : value
        if (amountMinor === null) return
        if (!source && !settings.accounts.includes(account)) {
            onToast('Add an account in Settings before saving a transaction')
            return
        }
        if (!source && type === 'out' && !expenseCategories.includes(category)) {
            onToast('Add an expense category in Settings before saving')
            return
        }
        if (!source && type === 'transfer' && (settings.accounts.length < 2 || !settings.accounts.includes(toAccount) || account === toAccount)) {
            onToast('A transfer needs two different accounts')
            return
        }
        const now = Date.now()
        const transaction: Transaction = source ? { ...source, id: createId(), date: todayKey(), time: new Date().toTimeString().slice(0, 5), createdAt: now, updatedAt: now } : {
            id: createId(), date, time: new Date().toTimeString().slice(0, 5), type, amountMinor,
            category: type === 'in' ? 'Income' : type === 'transfer' ? 'Transfer' : category, account, toAccount: type === 'transfer' ? toAccount : null,
            note: note.trim(), tags: [], createdAt: now, updatedAt: now,
        }
        try {
            await db.transactions.put(transaction)
            setAmount(''); setNote('')
            setJustSaved(true)
            onUndo(undoAddedTransaction(transaction.id), source ? 'Entry repeated' : 'Transaction saved', 'add')
        } catch (error) {
            console.error('Transaction save failed', error)
            onToast('Could not save transaction')
        }
    }

    const suggestions = Array.from(new Set(transactions.map(t => t.note).filter(Boolean)))
        .filter(n => n.toLowerCase().includes(note.toLowerCase()) && n.toLowerCase() !== note.trim().toLowerCase())
        .slice(0, 5)
    const recent = transactions.slice(0, 4)
    const saveLabel = type === 'out' ? 'Save expense' : type === 'in' ? 'Save income' : 'Save transfer'

    return <main className="page quick-page">
        <header className="page-heading quick-heading">
            <div>
                <span className="eyebrow">NEW TRANSACTION</span>
                <h1>Quick entry</h1>
            </div>
            <div className="save-status"><span aria-hidden="true" />{justSaved ? 'Saved' : 'Saved locally'}</div>
        </header>

        <section className="segment" role="tablist" aria-label="Transaction type">
            {TYPES.map(t => <button
                key={t.id}
                role="tab"
                aria-selected={type === t.id}
                className={type === t.id ? 'active' : ''}
                onClick={() => setType(t.id)}
            >{t.label}</button>)}
        </section>

        <section className="amount-card">
            <div className="amount-row">
                <span aria-hidden="true">{settings.currencySymbol}</span>
                <input
                    ref={inputRef}
                    inputMode="decimal"
                    value={amount}
                    onChange={e => setAmount(e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1'))}
                    onKeyDown={e => { if (e.key === 'Enter') void save() }}
                    placeholder="0.00"
                    aria-label="Amount"
                />
                {amount && <button className="clear" onClick={() => { setAmount(''); inputRef.current?.focus() }} aria-label="Clear amount">×</button>}
            </div>
            <div className="quick-grid">
                {settings.quickAmountsMinor.map(q => <button key={q} disabled={!canAddQuickAmount(q)} onClick={() => setAmount(formatInputAmount(addMoney(value ?? 0, q)))}>
                    +{formatMinorUnits(q)}
                </button>)}
            </div>
        </section>

        {type === 'transfer' ? <>
            <section className="chip-section">
                <p>From → To</p>
                <div className="transfer-row">
                    <select value={account} onChange={e => setAccount(e.target.value)} aria-label="From account" disabled={settings.accounts.length === 0}>
                        {settings.accounts.map(a => <option key={a}>{a}</option>)}
                    </select>
                    <span aria-hidden="true">→</span>
                    <select value={toAccount} onChange={e => setToAccount(e.target.value)} aria-label="To account" disabled={settings.accounts.length < 2}>
                        {settings.accounts.map(a => <option key={a}>{a}</option>)}
                    </select>
                </div>
                {settings.accounts.length < 2 && <div className="setup-note">
                    <div><strong>Transfers need two accounts</strong><span>Add another account to move money between accounts.</span></div>
                    <button onClick={onOpenSettings}>Open Settings</button>
                </div>}
                {settings.accounts.length > 1 && account === toAccount && <small className="setup-warning">Choose two different accounts.</small>}
            </section>
        </> : <>
            {type === 'out' && <section className="chip-section">
                <p>Category</p>
                <div className="chip-grid">
                    {expenseCategories.map(c => <button key={c} className={`chip ${category === c ? 'active' : ''}`} onClick={() => setCategory(c)}>{c}</button>)}
                </div>
                {expenseCategories.length === 0 && <div className="setup-note">
                    <div><strong>No expense categories yet</strong><span>Add a category before saving an expense.</span></div>
                    <button onClick={onOpenSettings}>Set up categories</button>
                </div>}
            </section>}
            <section className="chip-section">
                <p>Account</p>
                <div className="chip-grid">
                    {settings.accounts.map(a => <button key={a} className={`chip ${account === a ? 'active' : ''}`} onClick={() => setAccount(a)}>{a}</button>)}
                </div>
                {settings.accounts.length === 0 && <div className="setup-note">
                    <div><strong>No accounts yet</strong><span>Add an account before saving a transaction.</span></div>
                    <button onClick={onOpenSettings}>Set up accounts</button>
                </div>}
            </section>
        </>}

        <section className="note-section">
            <input value={note} onChange={e => setNote(e.target.value)} placeholder="Add a note…" aria-label="Note" />
            {note && suggestions.length > 0 && <div className="suggestions">
                {suggestions.map(s => <button key={s} onClick={() => setNote(s)}>{s}</button>)}
            </div>}
        </section>

        <section className="date-row">
            <button className={date === today ? 'active' : ''} onClick={() => setDate(today)}>Today</button>
            <button className={date === yesterday ? 'active' : ''} onClick={() => setDate(yesterday)}>Yesterday</button>
            <input type="date" value={date} onChange={e => setDate(e.target.value)} aria-label="Date" />
        </section>

        <button className="save-button" disabled={value === null || !hasValidSetup} onClick={() => void save()}>
            {justSaved ? <><Check size={17} /> Saved</> : saveLabel}
        </button>

        {recent.length > 0 && <section className="recent">
            <h3>Recent</h3>
            {recent.map(t => <div className="recent-row" key={t.id}>
                <div>
                    <strong>{t.note || t.category}</strong>
                    <small>{t.account}{t.toAccount ? ` → ${t.toAccount}` : ''} · {t.date}</small>
                </div>
                <b className={`${privacyBlur ? 'masked' : ''} ${t.type === 'in' ? 'in' : t.type === 'out' ? 'out' : ''}`}>
                    {privacyBlur ? `${settings.currencySymbol}•••` : formatMoney(t.amountMinor, settings)}
                </b>
                <button aria-label="Repeat transaction" title="Repeat transaction" onClick={() => void save(t)}>
                    <RotateCcw size={16} />
                </button>
            </div>)}
        </section>}
    </main>
}
