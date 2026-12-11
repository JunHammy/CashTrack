import { describe, expect, it } from 'vitest'
import { calculateCashflowTotals, monthlyExpensesByCategory } from './totals'
import type { Transaction } from './domain'

function transaction(overrides: Partial<Transaction>): Transaction {
  return {
    id: 'tx',
    date: '2025-03-01',
    time: '12:00',
    type: 'out',
    amountMinor: 100,
    category: 'Food',
    account: 'Cash',
    toAccount: null,
    note: '',
    tags: [],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe('cashflow totals', () => {
  it('excludes transfers from income, expense, category, net, and monthly totals', () => {
    const transactions = [
      transaction({ id: 'income', type: 'in', amountMinor: 5_000, category: 'Income' }),
      transaction({ id: 'expense', type: 'out', amountMinor: 1_250, category: 'Food' }),
      transaction({ id: 'transfer', type: 'transfer', amountMinor: 99_999, category: 'Food' }),
    ]

    expect(calculateCashflowTotals(transactions)).toEqual({
      incomeMinor: 5_000,
      expenseMinor: 1_250,
      netMinor: 3_750,
      expensesByCategory: { Food: 1_250 },
    })
    expect(monthlyExpensesByCategory(transactions)).toEqual({
      '2025-03': { Food: 1_250 },
    })
  })

  it('treats special object property names as ordinary categories', () => {
    const transactions = [transaction({ category: '__proto__' })]

    expect(calculateCashflowTotals(transactions).expensesByCategory['__proto__']).toBe(100)
    expect(monthlyExpensesByCategory(transactions)['2025-03']['__proto__']).toBe(100)
  })
})
