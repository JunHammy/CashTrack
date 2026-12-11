import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, db, type Transaction } from './db'
import {
  addSettingsOption,
  hasDuplicateOptionName,
  normalizeOptionName,
  removeSettingsOption,
  renameSettingsOption,
  restoreSettingsOption,
} from './settingsOptions'

const makeTransaction = (id: string, account: string, toAccount: string | null = null): Transaction => ({
  id,
  date: '2025-01-01',
  time: '12:00',
  type: toAccount ? 'transfer' : 'out',
  amountMinor: 123,
  category: 'Food',
  account,
  toAccount,
  note: '',
  tags: [],
  createdAt: 1,
  updatedAt: 1,
})

describe('settings options', () => {
  beforeEach(async () => {
    db.close()
    await Dexie.delete('LedgerFlow')
    await db.open()
    await db.settings.put({ ...DEFAULT_SETTINGS })
  })

  afterEach(async () => {
    db.close()
    await Dexie.delete('LedgerFlow')
  })

  it('normalizes names and checks duplicates without case sensitivity', () => {
    expect(normalizeOptionName('  coffee   shops  ')).toBe('coffee shops')
    expect(hasDuplicateOptionName(['Food'], ' food ')).toBe(true)
    expect(hasDuplicateOptionName(['Food'], 'Food', 'Food')).toBe(false)
  })

  it('renames a category in settings and existing transactions', async () => {
    await addSettingsOption('categories', 'Food')
    await db.transactions.put(makeTransaction('one', 'Cash'))

    await renameSettingsOption('categories', 'Food', 'Meals')

    expect((await db.settings.get('default'))?.categories).toContain('Meals')
    expect((await db.transactions.get('one'))?.category).toBe('Meals')
  })

  it('renames both source and destination account references', async () => {
    await addSettingsOption('accounts', 'Cash')
    await addSettingsOption('accounts', 'Bank')
    await db.transactions.put(makeTransaction('transfer', 'Cash', 'Bank'))

    await renameSettingsOption('accounts', 'Cash', 'Wallet')

    expect((await db.settings.get('default'))?.accounts).toContain('Wallet')
    expect(await db.transactions.get('transfer')).toMatchObject({ account: 'Wallet', toAccount: 'Bank' })
    await renameSettingsOption('accounts', 'Bank', 'Savings')
    expect(await db.transactions.get('transfer')).toMatchObject({ account: 'Wallet', toAccount: 'Savings' })
  })

  it('removes an option without deleting historical transaction labels and restores its order', async () => {
    await addSettingsOption('categories', 'Food')
    await addSettingsOption('categories', 'Travel')
    await db.transactions.put(makeTransaction('one', 'Cash'))

    await removeSettingsOption('categories', 'Food')
    expect((await db.settings.get('default'))?.categories).toEqual(['Travel'])
    expect((await db.transactions.get('one'))?.category).toBe('Food')

    await restoreSettingsOption('categories', 'Food', 0)
    expect((await db.settings.get('default'))?.categories).toEqual(['Food', 'Travel'])
  })
})
