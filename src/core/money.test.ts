import { describe, expect, it } from 'vitest'
import { addMoney, formatInputAmount, minorToMajorNumber, parseMoney, sumMoney } from './money'

describe('money helpers', () => {
  it('keeps decimal additions exact in minor units', () => {
    const tenth = parseMoney('0.1')
    const twoTenths = parseMoney('0.2')
    expect(tenth).toBe(10)
    expect(twoTenths).toBe(20)
    expect(addMoney(tenth ?? 0, twoTenths ?? 0)).toBe(30)
  })

  it('sums large amounts exactly and rejects unsafe totals', () => {
    expect(sumMoney([4_000_000_000_000, 3_000_000_000_000])).toBe(7_000_000_000_000)
    expect(() => addMoney(Number.MAX_SAFE_INTEGER, 1)).toThrow(RangeError)
  })

  it('rejects invalid and over-precision values instead of rounding them', () => {
    for (const input of ['', 'NaN', 'Infinity', '-1', '0', '1.239']) {
      expect(parseMoney(input)).toBeNull()
    }
    expect(parseMoney('1.23')).toBe(123)
  })

  it('round-trips editable values and converts only at spreadsheet boundaries', () => {
    for (const amountMinor of [1, 10, 101, 123456789]) {
      expect(parseMoney(formatInputAmount(amountMinor))).toBe(amountMinor)
    }
    expect(minorToMajorNumber(123)).toBe(1.23)
  })
})
