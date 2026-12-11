import type { Transaction } from './domain'
import { addMoney } from './money'

export interface CashflowTotals {
  incomeMinor: number
  expenseMinor: number
  netMinor: number
  expensesByCategory: Record<string, number>
}

export function calculateCashflowTotals(transactions: readonly Transaction[]): CashflowTotals {
  let incomeMinor = 0
  let expenseMinor = 0
  const expensesByCategory = Object.create(null) as Record<string, number>

  for (const transaction of transactions) {
    if (transaction.type === 'in') incomeMinor = addMoney(incomeMinor, transaction.amountMinor)
    if (transaction.type === 'out') {
      expenseMinor = addMoney(expenseMinor, transaction.amountMinor)
      expensesByCategory[transaction.category] = addMoney(expensesByCategory[transaction.category] ?? 0, transaction.amountMinor)
    }
  }

  return {
    incomeMinor,
    expenseMinor,
    netMinor: addMoney(incomeMinor, -expenseMinor),
    expensesByCategory,
  }
}

export function monthlyExpensesByCategory(transactions: readonly Transaction[]): Record<string, Record<string, number>> {
  const totals = Object.create(null) as Record<string, Record<string, number>>
  for (const transaction of transactions) {
    if (transaction.type !== 'out') continue
    const month = transaction.date.slice(0, 7)
    totals[month] ??= Object.create(null) as Record<string, number>
    totals[month][transaction.category] = addMoney(
      totals[month][transaction.category] ?? 0,
      transaction.amountMinor,
    )
  }
  return totals
}
