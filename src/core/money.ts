const DEFAULT_DECIMAL_PLACES = 2
const MAX_DECIMAL_PLACES = 6

function factorFor(decimalPlaces: number): number {
  if (!Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > MAX_DECIMAL_PLACES) {
    throw new RangeError(`Decimal places must be between 0 and ${MAX_DECIMAL_PLACES}`)
  }
  return 10 ** decimalPlaces
}

function assertMinorUnits(amountMinor: number): void {
  if (!Number.isSafeInteger(amountMinor)) throw new RangeError('Money must be a safe integer in minor units')
}

export function parseMoney(input: string, decimalPlaces = DEFAULT_DECIMAL_PLACES): number | null {
  const factor = factorFor(decimalPlaces)
  const match = /^(\d*)(?:\.(\d*))?$/.exec(input.trim())
  if (!match || (!match[1] && !match[2])) return null

  const whole = Number(match[1] || '0')
  const fraction = match[2] ?? ''
  if (fraction.length > decimalPlaces) return null

  const amountMinor = whole * factor + Number(fraction.padEnd(decimalPlaces, '0') || '0')
  return Number.isSafeInteger(amountMinor) && amountMinor > 0 ? amountMinor : null
}

export function addMoney(leftMinor: number, rightMinor: number): number {
  assertMinorUnits(leftMinor)
  assertMinorUnits(rightMinor)
  const total = leftMinor + rightMinor
  assertMinorUnits(total)
  return total
}

export function sumMoney(amountsMinor: readonly number[]): number {
  return amountsMinor.reduce(addMoney, 0)
}

export function formatMinorUnits(amountMinor: number, decimalPlaces = DEFAULT_DECIMAL_PLACES): string {
  assertMinorUnits(amountMinor)
  const factor = factorFor(decimalPlaces)
  const absolute = Math.abs(amountMinor)
  const whole = Math.floor(absolute / factor)
  const fraction = absolute % factor
  const wholeText = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(whole)
  if (decimalPlaces === 0) return `${amountMinor < 0 ? '-' : ''}${wholeText}`

  const decimalSeparator = new Intl.NumberFormat(undefined).formatToParts(1.1).find(part => part.type === 'decimal')?.value ?? '.'
  const fractionText = new Intl.NumberFormat(undefined, {
    useGrouping: false,
    minimumIntegerDigits: decimalPlaces,
    maximumFractionDigits: 0,
  }).format(fraction)
  return `${amountMinor < 0 ? '-' : ''}${wholeText}${decimalSeparator}${fractionText}`
}

export function formatMoney(amountMinor: number, currencySymbol = '$', decimalPlaces = DEFAULT_DECIMAL_PLACES): string {
  return `${currencySymbol}${formatMinorUnits(amountMinor, decimalPlaces)}`
}

export function formatInputAmount(amountMinor: number, decimalPlaces = DEFAULT_DECIMAL_PLACES): string {
  assertMinorUnits(amountMinor)
  const factor = factorFor(decimalPlaces)
  const absolute = Math.abs(amountMinor)
  const whole = Math.floor(absolute / factor)
  const fraction = String(absolute % factor).padStart(decimalPlaces, '0').replace(/0+$/, '')
  return `${amountMinor < 0 ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`
}

export function minorToMajorNumber(amountMinor: number, decimalPlaces = DEFAULT_DECIMAL_PLACES): number {
  assertMinorUnits(amountMinor)
  return amountMinor / factorFor(decimalPlaces)
}
