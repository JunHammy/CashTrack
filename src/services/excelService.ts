import * as XLSX from 'xlsx'
import type { Transaction } from '../db/db'
import { minorToMajorNumber, parseMoney } from '../core/money'
import { isCalendarDate } from '../core/snapshot'
import { monthlyExpensesByCategory } from '../core/totals'

const columns = ['Date','Time','Type','Amount','Category','Account','To Account','Note','Tags']
const CSV_FORMULA_PREFIX = /^[\t\r\n ]*[=+\-@]/

export function transactionsToRows(items: Transaction[]) {
  return items.map(t => ({Date:t.date,Time:t.time,Type:t.type,Amount:minorToMajorNumber(t.amountMinor),Category:t.category,Account:t.account,'To Account':t.toAccount ?? '',Note:t.note,Tags:t.tags.join(' ')}))
}

export function exportXlsx(items: Transaction[]) {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(transactionsToRows(items)), 'Transactions')
  const totals = monthlyExpensesByCategory(items)
  const summary = Object.entries(totals).flatMap(([month,cats])=>Object.entries(cats).map(([category,amountMinor])=>({Month:month,Category:category,Out:minorToMajorNumber(amountMinor)})))
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summary), 'Monthly Summary')
  XLSX.writeFile(wb, `CashTrack_${new Date().toISOString().slice(0,10)}.xlsx`)
}

export function exportCsv(items: Transaction[]) {
  const csv = transactionsToCsv(items)
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));const a=document.createElement('a');a.href=url;a.download=`CashTrack_${new Date().toISOString().slice(0,10)}.csv`;a.click();URL.revokeObjectURL(url)
}

export function transactionsToCsv(items: Transaction[]): string {
  const safeRows = transactionsToRows(items).map(row => Object.fromEntries(
    Object.entries(row).map(([field, value]) => [
      field,
      typeof value === 'string' && CSV_FORMULA_PREFIX.test(value) ? `'${value}` : value,
    ]),
  ))
  return XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet(safeRows))
}

export interface RejectedSpreadsheetRow {
  rowNumber: number
  reasons: string[]
}

export interface ImportPreview {
  rows: Transaction[]
  valid: number
  rejected: RejectedSpreadsheetRow[]
}

function getField(row: Record<string, unknown>, field: string): unknown {
  const entry = Object.entries(row).find(([key]) => key.trim().toLowerCase() === field.toLowerCase())
  return entry?.[1]
}

function toDateKey(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    const key = `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
    return isCalendarDate(key) ? key : null
  }
  if (typeof value !== 'string') return null
  const date = value.trim()
  return isCalendarDate(date) ? date : null
}

function toTimeKey(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return '12:00'
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}`
  }
  if (typeof value !== 'string') return null
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim())
  return match ? `${match[1].padStart(2, '0')}:${match[2]}` : null
}

export function parseImportRows(raw: readonly Record<string, unknown>[]): ImportPreview {
  const rows: Transaction[] = []
  const rejected: RejectedSpreadsheetRow[] = []

  raw.forEach((row, index) => {
    const reasons: string[] = []
    const amountMinor = parseMoney(String(getField(row, 'amount') ?? ''))
    const date = toDateKey(getField(row, 'date'))
    const rawType = getField(row, 'type')
    const type = typeof rawType === 'string' ? rawType.trim().toLowerCase() : ''
    const time = toTimeKey(getField(row, 'time'))
    const rawCategory = getField(row, 'category')
    const rawAccount = getField(row, 'account')
    const rawToAccount = getField(row, 'to account') ?? getField(row, 'toaccount')
    const rawNote = getField(row, 'note')
    const rawTags = getField(row, 'tags')

    if (amountMinor === null) reasons.push('Amount must be positive with no more than 2 decimal places')
    if (!date) reasons.push('Date must be a real YYYY-MM-DD date or spreadsheet date')
    if (type !== 'in' && type !== 'out' && type !== 'transfer') reasons.push('Type must be in, out, or transfer')
    if (!time) reasons.push('Time must use HH:mm')
    if (rawCategory !== undefined && rawCategory !== '' && typeof rawCategory !== 'string') reasons.push('Category must be text')
    if (rawAccount !== undefined && rawAccount !== '' && typeof rawAccount !== 'string') reasons.push('Account must be text')
    if (rawToAccount !== undefined && rawToAccount !== '' && typeof rawToAccount !== 'string') reasons.push('To Account must be text')
    if (rawNote !== undefined && rawNote !== '' && typeof rawNote !== 'string') reasons.push('Note must be text')
    if (rawTags !== undefined && rawTags !== '' && typeof rawTags !== 'string' && !(Array.isArray(rawTags) && rawTags.every(tag => typeof tag === 'string'))) {
      reasons.push('Tags must be text or a list of text')
    }

    const toAccount = typeof rawToAccount === 'string' ? rawToAccount.trim() : ''
    if (type === 'transfer' && !toAccount) reasons.push('Transfer requires a To Account')
    if (reasons.length > 0) {
      rejected.push({ rowNumber: index + 2, reasons })
      return
    }

    const now = Date.now()
    const tags = Array.isArray(rawTags)
      ? rawTags.filter((tag): tag is string => typeof tag === 'string')
      : typeof rawTags === 'string' ? rawTags.split(/\s+/).filter(Boolean) : []
    rows.push({
      id: crypto.randomUUID(),
      date: date!,
      time: time!,
      type: type as Transaction['type'],
      amountMinor: amountMinor!,
      category: typeof rawCategory === 'string' && rawCategory.trim() ? rawCategory.trim() : 'Other',
      account: typeof rawAccount === 'string' && rawAccount.trim() ? rawAccount.trim() : 'Cash',
      toAccount: type === 'transfer' ? toAccount : null,
      note: typeof rawNote === 'string' ? rawNote : '',
      tags,
      createdAt: now,
      updatedAt: now,
    })
  })

  return { rows, valid: rows.length, rejected }
}

export function previewImport(file: File): Promise<ImportPreview> {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onerror=()=>reject(new Error('Could not read file'))
    reader.onload=()=>{
      try {
        const wb=XLSX.read(reader.result,{type:'array',cellDates:true})
        const sheet=wb.Sheets[wb.SheetNames[0]]
        if (!sheet) throw new Error('The spreadsheet contains no worksheet')
        const headers=XLSX.utils.sheet_to_json<unknown[]>(sheet,{header:1,defval:''})[0] ?? []
        const normalizedHeaders=headers.map(header=>String(header).trim().toLowerCase())
        const missing=['date','type','amount'].filter(header=>!normalizedHeaders.includes(header))
        if(missing.length)throw new Error(`Missing required columns: ${missing.join(', ')}`)
        const raw=XLSX.utils.sheet_to_json<Record<string,unknown>>(sheet,{defval:''})
        resolve(parseImportRows(raw))
      } catch(e){ reject(e instanceof Error?e:new Error('Invalid spreadsheet')) }
    }
    reader.readAsArrayBuffer(file)
  })
}

export function getImportHeaders() { return columns }
