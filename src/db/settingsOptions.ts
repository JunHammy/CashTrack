import { db, type Settings } from './db'

export type SettingsOptionList = 'categories' | 'accounts'

export function normalizeOptionName(value: string): string {
  return value.trim().replace(/\s+/g, ' ')
}

export function hasDuplicateOptionName(
  options: readonly string[],
  name: string,
  except?: string,
): boolean {
  const normalizedName = normalizeOptionName(name).toLocaleLowerCase()
  return options.some(option =>
    option !== except && normalizeOptionName(option).toLocaleLowerCase() === normalizedName,
  )
}

async function updateOptionList(
  list: SettingsOptionList,
  update: (settings: Settings) => string[],
): Promise<void> {
  const settings = await db.settings.get('default')
  if (!settings) throw new Error('Settings are unavailable')

  const options = update(settings)
  if (list === 'categories') await db.settings.update('default', { categories: options })
  else await db.settings.update('default', { accounts: options })
}

export async function addSettingsOption(list: SettingsOptionList, name: string): Promise<void> {
  await updateOptionList(list, settings => {
    const options = settings[list]
    if (hasDuplicateOptionName(options, name)) throw new Error(`That ${list === 'categories' ? 'category' : 'account'} already exists`)
    return [...options, name]
  })
}

export async function removeSettingsOption(list: SettingsOptionList, name: string): Promise<void> {
  await updateOptionList(list, settings => {
    const options = settings[list]
    if (!options.includes(name)) throw new Error(`That ${list === 'categories' ? 'category' : 'account'} no longer exists`)
    return options.filter(option => option !== name)
  })
}

export async function restoreSettingsOption(list: SettingsOptionList, name: string, index: number): Promise<void> {
  await updateOptionList(list, settings => {
    const options = settings[list]
    if (hasDuplicateOptionName(options, name)) return options
    const next = [...options]
    next.splice(Math.max(0, Math.min(index, next.length)), 0, name)
    return next
  })
}

export async function renameSettingsOption(
  list: SettingsOptionList,
  oldName: string,
  newName: string,
): Promise<void> {
  await db.transaction('rw', db.settings, db.transactions, async () => {
    const settings = await db.settings.get('default')
    if (!settings) throw new Error('Settings are unavailable')

    const options = settings[list]
    if (!options.includes(oldName)) throw new Error(`That ${list === 'categories' ? 'category' : 'account'} no longer exists`)
    if (hasDuplicateOptionName(options, newName, oldName)) {
      throw new Error(`That ${list === 'categories' ? 'category' : 'account'} already exists`)
    }

    const renamedOptions = options.map(option => option === oldName ? newName : option)
    if (list === 'categories') {
      await db.settings.update('default', { categories: renamedOptions })
      await db.transactions.where('category').equals(oldName).modify({ category: newName })
    } else {
      await db.settings.update('default', { accounts: renamedOptions })
      await db.transactions.where('account').equals(oldName).modify({ account: newName })
      await db.transactions.filter(transaction => transaction.toAccount === oldName).modify({ toAccount: newName })
    }
  })
}
