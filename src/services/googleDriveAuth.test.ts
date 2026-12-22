import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearCachedDriveToken, getDriveAccessToken, hasStoredDriveAuthorization } from './googleDriveAuth'

const clientId = 'cashtrack-client.apps.googleusercontent.com'
const storageKey = 'cashtrack-google-drive-auth'

describe('Google Drive authorization persistence', () => {
  let storage: Map<string, string>
  let authUrl: string | null
  let messageHandler: EventListenerOrEventListenerObject | undefined
  let callbackChannels: Array<{
    name: string
    handler?: EventListenerOrEventListenerObject
    close: ReturnType<typeof vi.fn>
    dispatch: (data: unknown) => void
  }>
  let fetcher: ReturnType<typeof vi.fn<typeof fetch>>
  let windowStub: Window

  beforeEach(() => {
    vi.stubEnv('VITE_AUTH_PROXY_URL', 'https://oauth.example.workers.dev')
    storage = new Map()
    authUrl = null
    messageHandler = undefined
    callbackChannels = []
    vi.stubGlobal('BroadcastChannel', class {
      name: string
      handler?: EventListenerOrEventListenerObject
      close = vi.fn()

      constructor(name: string) {
        this.name = name
        callbackChannels.push(this)
      }

      addEventListener(_type: string, handler: EventListenerOrEventListenerObject) {
        this.handler = handler
      }

      removeEventListener() {}

      dispatch(data: unknown) {
        const event = new MessageEvent('message', { data })
        if (typeof this.handler === 'function') this.handler(event)
        else this.handler?.handleEvent(event)
      }
    })
    const popup = {
      closed: false,
      location: {
        set href(value: string) {
          if (value.startsWith('https://accounts.google.com/')) authUrl = value
        },
      },
    }
    windowStub = {
      location: { origin: 'https://cashtrack.example' },
      open: vi.fn(() => popup as Window),
      addEventListener: vi.fn((_type: string, listener: EventListenerOrEventListenerObject) => {
        messageHandler = listener
      }),
      removeEventListener: vi.fn(),
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
    } as unknown as Window
    vi.stubGlobal('window', windowStub)
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    } satisfies Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>)

    fetcher = vi.fn<typeof fetch>(async (_input, init) => {
      if (!(init?.body instanceof URLSearchParams)) throw new Error('expected form-encoded token request')
      const grantType = init.body.get('grant_type')
      const token = grantType === 'authorization_code'
        ? { access_token: 'initial-access-token', refresh_token: 'persistent-refresh-token', expires_in: 3600 }
        : { access_token: 'refreshed-access-token', expires_in: 3600 }
      return new Response(JSON.stringify(token), { status: 200 })
    })
    vi.stubGlobal('fetch', fetcher)
    clearCachedDriveToken()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('persists the refresh token from the first consent and renews without reopening a popup', async () => {
    const initialAuthorization = getDriveAccessToken(clientId, true)
    await vi.waitFor(() => expect(authUrl).not.toBeNull())
    const state = new URL(authUrl!).searchParams.get('state')
    expect(state).toBeTruthy()
    if (!messageHandler || typeof messageHandler === 'object') throw new Error('OAuth callback listener was not registered')
    messageHandler({
      origin: 'https://cashtrack.example',
      data: { type: 'cashtrack-oauth-callback', code: 'authorization-code', state, error: null },
    } as MessageEvent)

    await expect(initialAuthorization).resolves.toBe('initial-access-token')
    expect(hasStoredDriveAuthorization(clientId)).toBe(true)
    expect(JSON.parse(storage.get(storageKey) ?? '{}')).toEqual({
      clientId,
      refreshToken: 'persistent-refresh-token',
    })

    clearCachedDriveToken()
    await expect(getDriveAccessToken(clientId, false)).resolves.toBe('refreshed-access-token')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(windowStub.open).toHaveBeenCalledOnce()
    expect(fetcher.mock.calls[1][1]?.body).toEqual(new URLSearchParams({
      client_id: clientId,
      refresh_token: 'persistent-refresh-token',
      grant_type: 'refresh_token',
    }))
  })

  it('opens a fresh popup for explicit reconnect even when an access token is cached', async () => {
    const firstAuthorization = getDriveAccessToken(clientId, true)
    await vi.waitFor(() => expect(authUrl).not.toBeNull())
    const firstState = new URL(authUrl!).searchParams.get('state')
    if (!messageHandler || typeof messageHandler === 'object') throw new Error('OAuth callback listener was not registered')
    messageHandler({
      origin: 'https://cashtrack.example',
      data: { type: 'cashtrack-oauth-callback', code: 'first-code', state: firstState, error: null },
    } as MessageEvent)
    await expect(firstAuthorization).resolves.toBe('initial-access-token')

    authUrl = null
    const reconnect = getDriveAccessToken(clientId, true)
    await vi.waitFor(() => expect(authUrl).not.toBeNull())
    expect(windowStub.open).toHaveBeenCalledTimes(2)
    const reconnectState = new URL(authUrl!).searchParams.get('state')
    if (!messageHandler || typeof messageHandler === 'object') throw new Error('OAuth callback listener was not registered')
    messageHandler({
      origin: 'https://cashtrack.example',
      data: { type: 'cashtrack-oauth-callback', code: 'reconnect-code', state: reconnectState, error: null },
    } as MessageEvent)
    await expect(reconnect).resolves.toBe('initial-access-token')
  })

  it('accepts the callback through its state-scoped channel when opener messaging is unavailable', async () => {
    const authorization = getDriveAccessToken(clientId, true)
    await vi.waitFor(() => expect(authUrl).not.toBeNull())
    const state = new URL(authUrl!).searchParams.get('state')
    const channel = callbackChannels[0]

    expect(channel.name).toBe(`cashtrack-oauth-${state}`)
    channel.dispatch({
      type: 'cashtrack-oauth-callback',
      code: 'authorization-code',
      state,
      error: null,
    })

    await expect(authorization).resolves.toBe('initial-access-token')
    expect(hasStoredDriveAuthorization(clientId)).toBe(true)
    expect(channel.close).toHaveBeenCalledOnce()
  })

  it('does not try to open a popup during startup when no refresh token exists', async () => {
    await expect(getDriveAccessToken(clientId, false)).rejects.toThrow(/one-time sign-in/)
    expect(windowStub.open).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })
})
