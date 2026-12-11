import type { Settings, Transaction } from '../db/db'
import { formatMoney as formatMinorMoney } from '../core/money'

export const formatMoney = (amountMinor: number, settings?: Settings): string =>
  formatMinorMoney(amountMinor, settings?.currencySymbol ?? '$')

export const todayKey = (date: Date = new Date()): string => {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export const createId = (): string => crypto.randomUUID()

export const downloadBlob = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

export const transactionLabel = (transaction: Transaction): string => {
  if (transaction.type === 'transfer') return 'Transfer'
  return transaction.type === 'in' ? 'In' : 'Out'
}
