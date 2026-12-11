export type PersistenceRequestResult = 'granted' | 'denied' | 'unsupported' | 'failed'

export async function requestPersistentStorage(storage?: Pick<StorageManager, 'persist'>): Promise<PersistenceRequestResult> {
  if (!storage?.persist) return 'unsupported'

  try {
    return await storage.persist() ? 'granted' : 'denied'
  } catch {
    return 'failed'
  }
}
