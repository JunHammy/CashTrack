import { describe, expect, it } from 'vitest'
import { hashPin, verifyPin } from './securityService'

describe('PIN security', () => {
  it('uses a fresh PBKDF2 salt for each setup and verifies the PIN', async () => {
    const firstHash = await hashPin('1234')
    const secondHash = await hashPin('1234')

    expect(firstHash).toMatch(/^pbkdf2\$600000\$/)
    expect(secondHash).not.toBe(firstHash)
    await expect(verifyPin('1234', firstHash)).resolves.toBe(true)
    await expect(verifyPin('1235', firstHash)).resolves.toBe(false)
  })

  it('does not accept an unversioned legacy PIN hash', async () => {
    await expect(verifyPin('1234', '0'.repeat(64))).resolves.toBe(false)
  })
})
