import { describe, expect, it } from 'vitest'
import { parseImportRows, transactionsToCsv, transactionsToRows } from './excelService'
import type { Transaction } from '../core/domain'

describe('spreadsheet exchange', () => {
  it('converts integer minor units to major units only in exported rows', () => {
    const transaction: Transaction = {
      id: 'tx-1',
      date: '2025-01-15',
      time: '12:30',
      type: 'out',
      amountMinor: 1234,
      category: 'Food',
      account: 'Card',
      toAccount: null,
      note: '',
      tags: [],
      createdAt: 1,
      updatedAt: 1,
    }
    expect(transactionsToRows([transaction])[0].Amount).toBe(12.34)
  })

  it('neutralizes formula-leading text in CSV exports', () => {
    const transaction: Transaction = {
      id: 'tx-formula',
      date: '2025-01-15',
      time: '12:30',
      type: 'out',
      amountMinor: 1234,
      category: '=1+1',
      account: 'Cash',
      toAccount: null,
      note: ' @SUM(A1:A2)',
      tags: [],
      createdAt: 1,
      updatedAt: 1,
    }

    const csv = transactionsToCsv([transaction])

    expect(csv).toContain("'=1+1")
    expect(csv).toContain("' @SUM(A1:A2)")
  })

  it('converts valid spreadsheet amounts to minor units and reports rejected rows', () => {
    const result = parseImportRows([
      { Date: '2025-01-15', Time: '12:30', Type: 'out', Amount: 12.34, Category: 'Food', Account: 'Cash' },
      { Date: '2025-02-30', Time: '25:30', Type: 'refund', Amount: 1.239 },
    ])
    expect(result.valid).toBe(1)
    expect(result.rows[0].amountMinor).toBe(1234)
    expect(result.rejected).toEqual([{
      rowNumber: 3,
      reasons: [
        'Amount must be positive with no more than 2 decimal places',
        'Date must be a real YYYY-MM-DD date or spreadsheet date',
        'Type must be in, out, or transfer',
        'Time must use HH:mm',
      ],
    }])
  })
})
