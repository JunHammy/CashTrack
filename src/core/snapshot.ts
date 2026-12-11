import type { Settings, Transaction } from './domain'

export const SNAPSHOT_SCHEMA_VERSION = 1
const APP_NAME = 'CashTrack'

export interface SnapshotCurrency {
  symbol: string
  decimalPlaces: 2
}

export interface SnapshotSettings {
  categories: string[]
  accounts: string[]
  quickAmountsMinor: number[]
  privacyBlur: boolean
}

/** Versioned JSON archive; each transaction retains its ID, timestamps, and integer minor-unit amount. */
export interface Snapshot {
  schemaVersion: typeof SNAPSHOT_SCHEMA_VERSION
  exportedAt: string
  app: typeof APP_NAME
  transactionCount: number
  currency?: SnapshotCurrency
  transactions: Transaction[]
  settings?: SnapshotSettings
}

export interface SnapshotProblem {
  path: string
  message: string
}

export type SnapshotValidationResult =
  | { valid: true; snapshot: Snapshot }
  | { valid: false; problems: SnapshotProblem[] }

export type ImportMode = 'merge' | 'replace'

export interface SnapshotTransactionContext {
  getTransactions(): Promise<Transaction[]>
  clearTransactions(): Promise<void>
  putTransactions(transactions: readonly Transaction[]): Promise<void>
  putSettings(settings: SnapshotSettings, currency?: SnapshotCurrency): Promise<void>
}

export interface SnapshotRepository {
  transaction<T>(operation: (context: SnapshotTransactionContext) => Promise<T>): Promise<T>
}

export interface SnapshotImportResult {
  mode: ImportMode
  inserted: number
  updated: number
  unchanged: number
}

export class SnapshotValidationError extends Error {
  readonly problems: SnapshotProblem[]

  constructor(problems: SnapshotProblem[]) {
    super(`Snapshot is invalid: ${problems.map(problem => `${problem.path}: ${problem.message}`).join('; ')}`)
    this.name = 'SnapshotValidationError'
    this.problems = problems
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString)
}

function isTransactionType(value: unknown): value is Transaction['type'] {
  return value === 'out' || value === 'in' || value === 'transfer'
}

function isSafeTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1 || month < 1 || month > 12 || day < 1) return false
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return day <= daysInMonth[month - 1]
}

function parseTransaction(value: unknown, index: number, problems: SnapshotProblem[]): Transaction | null {
  const path = `transactions[${index}]`
  if (!isRecord(value)) {
    problems.push({ path, message: 'must be an object' })
    return null
  }

  const addProblem = (field: string, message: string) => problems.push({ path: `${path}.${field}`, message })
  const id = isString(value.id) && value.id.trim() ? value.id : null
  const date = isString(value.date) && isCalendarDate(value.date) ? value.date : null
  const time = isString(value.time) && /^([01]\d|2[0-3]):[0-5]\d$/.test(value.time) ? value.time : null
  const type = isTransactionType(value.type) ? value.type : null
  const amountMinor = typeof value.amountMinor === 'number' && Number.isSafeInteger(value.amountMinor) && value.amountMinor > 0 ? value.amountMinor : null
  const category = isString(value.category) ? value.category : null
  const account = isString(value.account) ? value.account : null
  const toAccount = value.toAccount === null || isString(value.toAccount) ? value.toAccount : undefined
  const note = isString(value.note) ? value.note : null
  const tags = isStringArray(value.tags) ? value.tags : null
  const createdAt = isSafeTimestamp(value.createdAt) ? value.createdAt : null
  const updatedAt = isSafeTimestamp(value.updatedAt) ? value.updatedAt : null

  if (id === null) addProblem('id', 'must be a non-empty string')
  if (date === null) addProblem('date', 'must be a real YYYY-MM-DD calendar date')
  if (time === null) addProblem('time', 'must use HH:mm')
  if (type === null) addProblem('type', 'must be out, in, or transfer')
  if (amountMinor === null) addProblem('amountMinor', 'must be a positive safe integer in minor units')
  if (category === null) addProblem('category', 'must be a string')
  if (account === null) addProblem('account', 'must be a string')
  if (toAccount === undefined) addProblem('toAccount', 'must be a string or null')
  if (note === null) addProblem('note', 'must be a string')
  if (tags === null) addProblem('tags', 'must be an array of strings')
  if (createdAt === null) addProblem('createdAt', 'must be a non-negative safe integer timestamp')
  if (updatedAt === null) addProblem('updatedAt', 'must be a non-negative safe integer timestamp')
  if (id === null || date === null || time === null || type === null || amountMinor === null
    || category === null || account === null || toAccount === undefined || note === null
    || tags === null || createdAt === null || updatedAt === null) return null

  return {
    id,
    date,
    time,
    type,
    amountMinor,
    category,
    account,
    toAccount,
    note,
    tags: [...tags],
    createdAt,
    updatedAt,
  }
}

function parseCurrency(value: unknown, problems: SnapshotProblem[]): SnapshotCurrency | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value) || !isString(value.symbol) || !value.symbol.trim() || value.decimalPlaces !== 2) {
    problems.push({ path: 'currency', message: 'must contain a non-empty symbol and decimalPlaces of 2' })
    return undefined
  }
  return { symbol: value.symbol, decimalPlaces: 2 }
}

function parseSettings(value: unknown, problems: SnapshotProblem[]): SnapshotSettings | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) {
    problems.push({ path: 'settings', message: 'must be an object' })
    return undefined
  }

  const addProblem = (field: string, message: string) => problems.push({ path: `settings.${field}`, message })
  const categories = isStringArray(value.categories) ? value.categories : null
  const accounts = isStringArray(value.accounts) ? value.accounts : null
  const quickAmountsMinor = Array.isArray(value.quickAmountsMinor)
    && value.quickAmountsMinor.every(amount => typeof amount === 'number' && Number.isSafeInteger(amount) && amount > 0)
    ? value.quickAmountsMinor
    : null
  const privacyBlur = typeof value.privacyBlur === 'boolean' ? value.privacyBlur : null

  if (categories === null) addProblem('categories', 'must be an array of strings')
  if (accounts === null) addProblem('accounts', 'must be an array of strings')
  if (quickAmountsMinor === null) addProblem('quickAmountsMinor', 'must contain positive safe integers')
  if (privacyBlur === null) addProblem('privacyBlur', 'must be a boolean')
  if (categories === null || accounts === null || quickAmountsMinor === null || privacyBlur === null) return undefined

  return {
    categories: [...categories],
    accounts: [...accounts],
    quickAmountsMinor: [...quickAmountsMinor],
    privacyBlur,
  }
}

export function exportSnapshot(transactions: readonly Transaction[], settings?: Settings, exportedAt = new Date().toISOString()): Snapshot {
  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    exportedAt,
    app: APP_NAME,
    transactionCount: transactions.length,
    ...(settings ? { currency: { symbol: settings.currencySymbol, decimalPlaces: 2 as const } } : {}),
    transactions: transactions.map(transaction => ({ ...transaction, tags: [...transaction.tags] })),
    ...(settings ? {
      settings: {
        categories: [...settings.categories],
        accounts: [...settings.accounts],
        quickAmountsMinor: [...settings.quickAmountsMinor],
        privacyBlur: settings.privacyBlur,
      },
    } : {}),
  }
}

export function validateSnapshot(input: unknown): SnapshotValidationResult {
  const problems: SnapshotProblem[] = []
  if (!isRecord(input)) return { valid: false, problems: [{ path: '$', message: 'must be an object' }] }

  if (input.schemaVersion !== SNAPSHOT_SCHEMA_VERSION) problems.push({ path: 'schemaVersion', message: `must be ${SNAPSHOT_SCHEMA_VERSION}` })
  const exportedAt = isString(input.exportedAt) && Number.isFinite(Date.parse(input.exportedAt)) ? input.exportedAt : null
  const transactionCount = typeof input.transactionCount === 'number'
    && Number.isSafeInteger(input.transactionCount) && input.transactionCount >= 0
    ? input.transactionCount
    : null
  if (exportedAt === null) problems.push({ path: 'exportedAt', message: 'must be a valid timestamp' })
  if (input.app !== APP_NAME) problems.push({ path: 'app', message: `must be ${APP_NAME}` })
  if (!Array.isArray(input.transactions)) problems.push({ path: 'transactions', message: 'must be an array' })
  if (transactionCount === null) {
    problems.push({ path: 'transactionCount', message: 'must be a non-negative safe integer' })
  }

  const transactions: Transaction[] = []
  if (Array.isArray(input.transactions)) {
    const ids = new Set<string>()
    input.transactions.forEach((value, index) => {
      const transaction = parseTransaction(value, index, problems)
      if (transaction) {
        if (ids.has(transaction.id)) problems.push({ path: `transactions[${index}].id`, message: 'must be unique within the snapshot' })
        ids.add(transaction.id)
        transactions.push(transaction)
      }
    })
    if (transactionCount !== null && transactionCount !== input.transactions.length) {
      problems.push({ path: 'transactionCount', message: 'does not match the transaction array length' })
    }
  }

  const currency = parseCurrency(input.currency, problems)
  const settings = parseSettings(input.settings, problems)
  if (problems.length > 0 || exportedAt === null || transactionCount === null) return { valid: false, problems }

  return {
    valid: true,
    snapshot: {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      exportedAt,
      app: APP_NAME,
      transactionCount,
      ...(currency ? { currency } : {}),
      transactions,
      ...(settings ? { settings } : {}),
    },
  }
}

export async function importSnapshot(
  input: unknown,
  mode: ImportMode,
  repository: SnapshotRepository,
): Promise<SnapshotImportResult> {
  if (mode !== 'merge' && mode !== 'replace') throw new TypeError('Import mode must be merge or replace')
  const validation = validateSnapshot(input)
  if (!validation.valid) throw new SnapshotValidationError(validation.problems)
  const { snapshot } = validation

  return repository.transaction(async context => {
    if (mode === 'replace') {
      await context.clearTransactions()
      await context.putTransactions(snapshot.transactions)
      if (snapshot.settings) await context.putSettings(snapshot.settings, snapshot.currency)
      return { mode, inserted: snapshot.transactions.length, updated: 0, unchanged: 0 }
    }

    const current = new Map((await context.getTransactions()).map(transaction => [transaction.id, transaction]))
    const toWrite: Transaction[] = []
    let inserted = 0
    let updated = 0
    for (const transaction of snapshot.transactions) {
      const existing = current.get(transaction.id)
      if (!existing) {
        inserted += 1
        toWrite.push(transaction)
      } else if (transaction.updatedAt > existing.updatedAt) {
        updated += 1
        toWrite.push(transaction)
      }
    }
    if (toWrite.length) await context.putTransactions(toWrite)
    if (snapshot.settings) await context.putSettings(snapshot.settings, snapshot.currency)
    return { mode, inserted, updated, unchanged: snapshot.transactions.length - inserted - updated }
  })
}
