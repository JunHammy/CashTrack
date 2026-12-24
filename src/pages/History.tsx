import { useMemo, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, Search, Trash2 } from 'lucide-react'
import { db, type Settings, type Transaction } from '../db/db'
import { formatMoney, todayKey } from '../utils/format'
import { formatInputAmount, parseMoney } from '../core/money'
import { calculateCashflowTotals } from '../core/totals'
import { undoDeletedTransaction, undoEditedTransaction } from '../db/undoActions'
import type { UndoOperation } from '../core/undoStack'

interface Props {
    transactions: Transaction[]
    settings: Settings
    privacyBlur: boolean
    onUndo: (action: () => Promise<void>, label: string, operation: UndoOperation) => void
    onToast: (message: string) => void
}

const RANGES = [['month', 'This month'], ['7d', '7 days'], ['30d', '30 days'], ['all', 'All time']] as const
const KINDS = ['All', 'Out', 'In', 'Transfer'] as const

export default function History({ transactions, settings, privacyBlur, onUndo, onToast }: Props) {
    const [month, setMonth] = useState(todayKey().slice(0, 7))
    const [range, setRange] = useState<'month' | '7d' | '30d' | 'all'>('month')
    const [query, setQuery] = useState('')
    const [kind, setKind] = useState<typeof KINDS[number]>('All')
    const [openBreakdown, setOpenBreakdown] = useState(false)
    const [edit, setEdit] = useState<Transaction | null>(null)
    const [editAmount, setEditAmount] = useState('')
    const today = useMemo(() => todayKey(), [])
    const yesterday = useMemo(() => todayKey(new Date(new Date(`${today}T12:00:00`).getTime() - 86400000)), [today])
    const rangeCutoff = useMemo(() => {
        const days = range === '7d' ? 7 : range === '30d' ? 30 : 0
        return days ? new Date(`${today}T12:00:00`).getTime() - days * 86400000 : 0
    }, [range, today])

    const filtered = useMemo(() => transactions.filter(t => {
        const hay = `${t.note} ${t.category} ${t.account} ${t.tags.join(' ')}`.toLowerCase()
        const matchesSearch = !query || hay.includes(query.toLowerCase())
        const matchesKind = kind === 'All' || t.type === kind.toLowerCase()
        let inRange = true
        if (range === 'month') inRange = t.date.startsWith(month)
        if (range === '7d' || range === '30d') inRange = new Date(t.date).getTime() >= rangeCutoff
        return matchesSearch && matchesKind && inRange
    }), [transactions, query, kind, rangeCutoff, month, range])

    const { incomeMinor: income, expenseMinor: expense, netMinor: net, expensesByCategory } = calculateCashflowTotals(filtered)
    const money = (n: number) => privacyBlur ? `${settings.currencySymbol}••••` : formatMoney(n, settings)
    const categories = Object.entries(expensesByCategory).sort((a, b) => b[1] - a[1])
    const grouped = filtered.reduce<Record<string, Transaction[]>>((a, t) => { (a[t.date] ??= []).push(t); return a }, {})

    const shiftMonth = (delta: number) => {
        const d = new Date(`${month}-01T12:00:00`)
        d.setMonth(d.getMonth() + delta)
        setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`)
        setRange('month')
    }
    const dateLabel = (date: string) => date === today ? 'Today' : date === yesterday ? 'Yesterday' : new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
    const activeFilter = Boolean(query) || kind !== 'All' || range !== 'month'

    const saveEdit = async () => {
        if (!edit) return
        const amountMinor = parseMoney(editAmount)
        if (amountMinor === null) return
        const old = transactions.find(t => t.id === edit.id)
        try {
            await db.transactions.put({ ...edit, amountMinor, updatedAt: Date.now() })
            setEdit(null)
            if (old) onUndo(undoEditedTransaction(old), 'Transaction updated', 'edit')
        } catch (error) {
            console.error('Transaction update failed', error)
            onToast('Could not update transaction')
        }
    }
    const remove = async () => {
        if (!edit) return
        const old = { ...edit }
        try {
            await db.transactions.delete(edit.id)
            setEdit(null)
            onUndo(undoDeletedTransaction(old), 'Transaction deleted', 'delete')
        } catch (error) {
            console.error('Transaction delete failed', error)
            onToast('Could not delete transaction')
        }
    }
    const editableCategories = settings.categories.filter(category => category.toLocaleLowerCase() !== 'income')
    const canSaveEdit = edit !== null
        && parseMoney(editAmount) !== null
        && Boolean(edit.account)
        && (edit.type !== 'transfer' || (Boolean(edit.toAccount) && edit.account !== edit.toAccount))

    return <main className="page history-page">
        <header className="page-heading"><div><span className="eyebrow">OVERVIEW</span><h1>Transactions</h1></div></header>

        <div className="month-nav">
            <button onClick={() => shiftMonth(-1)} aria-label="Previous month"><ChevronLeft /></button>
            <b>{new Date(`${month}-01T12:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</b>
            <button onClick={() => shiftMonth(1)} aria-label="Next month"><ChevronRight /></button>
        </div>

        <div className="range-pills">
            {RANGES.map(([v, l]) => <button key={v} className={range === v ? 'active' : ''} onClick={() => setRange(v)}>{l}</button>)}
        </div>

        <section className="summary-card">
            <div className="summary-totals">
                <div><small>In</small><strong className="in">{money(income)}</strong></div>
                <div><small>Out</small><strong className="out">{money(expense)}</strong></div>
                <div><small>Net</small><strong className={net < 0 ? 'out' : ''}>{money(net)}</strong></div>
            </div>
            <button className="breakdown-toggle" onClick={() => setOpenBreakdown(v => !v)} aria-expanded={openBreakdown}>
                Category breakdown <ChevronDown size={16} style={{ transform: openBreakdown ? 'rotate(180deg)' : undefined, transition: 'transform .15s ease' }} />
            </button>
            {openBreakdown && <div className="breakdown">
                {categories.map(([c, v]) => {
                    const pct = expense ? v / expense * 100 : 0
                    return <div key={c}>
                        <div><span>{c}</span><b>{Math.round(pct)}% · {money(v)}</b></div>
                        <div className="bar"><i style={{ width: `${pct}%` }} /></div>
                    </div>
                })}
                {categories.length === 0 && <small style={{ color: 'var(--lf-muted)' }}>No expenses for this period</small>}
            </div>}
        </section>

        <div className="note-section" style={{ marginTop: 14 }}>
            <input className="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search notes, category, account, #tags" aria-label="Search transactions" />
            <Search size={16} aria-hidden="true" style={{ position: 'absolute', right: 14, top: 15, color: 'var(--lf-faint)' }} />
        </div>

        <div className="filter-pills">
            {KINDS.map(k => <button key={k} className={kind === k ? 'active' : ''} onClick={() => setKind(k)}>{k}</button>)}
        </div>

        {activeFilter && <div className="filtered-banner">
            {filtered.length} {filtered.length === 1 ? 'entry' : 'entries'} · {query ? `“${query}”` : range === 'month' ? 'this month' : RANGES.find(([v]) => v === range)?.[1]}
            {kind !== 'All' ? ` · ${kind}` : ''}
        </div>}

        {Object.entries(grouped).sort(([a], [b]) => b.localeCompare(a)).map(([date, items]) => {
            const { netMinor } = calculateCashflowTotals(items)
            return <section className="day-group" key={date}>
                <header><h3>{dateLabel(date)}</h3><span>{money(netMinor)}</span></header>
                {items.map(t => <button className="transaction-row" key={t.id} onClick={() => { setEdit({ ...t }); setEditAmount(formatInputAmount(t.amountMinor)) }}>
                    <div>
                        <b>{t.note || t.category}</b>
                        <small>{t.category} · {t.account}{t.toAccount ? ` → ${t.toAccount}` : ''} · {t.time}</small>
                    </div>
                    <strong className={t.type === 'in' ? 'in' : t.type === 'out' ? 'out' : ''}>
                        {t.type === 'out' ? '−' : t.type === 'in' ? '+' : ''}{money(t.amountMinor)}
                    </strong>
                </button>)}
            </section>
        })}

        {filtered.length === 0 && <div className="empty">
            <b>No entries here</b>
            <span>{activeFilter ? 'Try another month, range or search.' : 'Add a transaction to see it listed.'}</span>
        </div>}

        {edit && <div className="modal-backdrop" onClick={() => setEdit(null)}>
            <div className="modal" role="dialog" aria-modal="true" aria-label="Edit transaction" onClick={e => e.stopPropagation()}>
                <h2>Edit transaction</h2>
                <label>Amount
                    <input inputMode="decimal" value={editAmount} onChange={e => setEditAmount(e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1'))} />
                </label>
                <label>Note
                    <input value={edit.note} onChange={e => setEdit({ ...edit, note: e.target.value })} />
                </label>
                {edit.type === 'out' && <label>Category
                    <select value={edit.category} onChange={e => setEdit({ ...edit, category: e.target.value })}>
                        {!editableCategories.includes(edit.category) && <option value={edit.category}>{edit.category} (historical)</option>}
                        {editableCategories.map(category => <option key={category} value={category}>{category}</option>)}
                    </select>
                </label>}
                <label>Date
                    <input type="date" value={edit.date} onChange={e => setEdit({ ...edit, date: e.target.value })} />
                </label>
                <label>Account
                    <select value={edit.account} onChange={e => setEdit({ ...edit, account: e.target.value })}>
                        {!settings.accounts.includes(edit.account) && <option value={edit.account}>{edit.account} (historical)</option>}
                        {settings.accounts.map(a => <option key={a}>{a}</option>)}
                    </select>
                </label>
                {edit.type === 'transfer' && <label>To account
                    <select value={edit.toAccount ?? ''} onChange={e => setEdit({ ...edit, toAccount: e.target.value || null })}>
                        {edit.toAccount && !settings.accounts.includes(edit.toAccount) && <option value={edit.toAccount}>{edit.toAccount} (historical)</option>}
                        <option value="" disabled>Choose an account</option>
                        {settings.accounts.map(a => <option key={a}>{a}</option>)}
                    </select>
                </label>}
                <div className="modal-actions">
                    <button className="danger" onClick={() => void remove()}><Trash2 size={16} />Delete</button>
                    <button onClick={() => setEdit(null)}>Cancel</button>
                    <button className="primary" disabled={!canSaveEdit} onClick={() => void saveEdit()}>Save</button>
                </div>
            </div>
        </div>}
    </main>
}
