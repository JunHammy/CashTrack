import { describe, expect, it, vi } from 'vitest'
import { requestPersistentStorage } from './storagePersistence'

describe('requestPersistentStorage', () => {
  it('reports whether persistence was granted', async () => {
    const persist = vi.fn().mockResolvedValue(true)

    await expect(requestPersistentStorage({ persist })).resolves.toBe('granted')
    expect(persist).toHaveBeenCalledOnce()
  })

  it('reports a denial or unsupported storage without throwing', async () => {
    await expect(requestPersistentStorage({ persist: vi.fn().mockResolvedValue(false) })).resolves.toBe('denied')
    await expect(requestPersistentStorage(undefined)).resolves.toBe('unsupported')
  })

  it('reports a rejected request for visible handling by the caller', async () => {
    await expect(requestPersistentStorage({ persist: vi.fn().mockRejectedValue(new Error('unavailable')) })).resolves.toBe('failed')
  })
})
