import { GoogleDriveError } from './googleDriveErrors'

interface TokenResponse {
  access_token?: string
  refresh_token?: string
  expires_in?: number | string
  error?: string
  error_description?: string
}

interface StoredAuthorization {
  clientId: string
  refreshToken: string
}

interface CachedToken {
  clientId: string
  accessToken: string
  expiresAt: number
}

interface OAuthCallbackMessage {
  type: 'cashtrack-oauth-callback'
  code: string | null
  state: string | null
  error: string | null
}

const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
const AUTH_STORAGE_KEY = 'cashtrack-google-drive-auth'
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file'
const TOKEN_REFRESH_BUFFER_MS = 30_000

function getTokenEndpoint(): string | null {
  const proxyUrl = import.meta.env.VITE_AUTH_PROXY_URL?.replace(/\/+$/, '')
  return proxyUrl ? `${proxyUrl}/token` : null
}

function getRedirectUri(): string {
  return `${window.location.origin}${import.meta.env.BASE_URL}oauth-callback.html`
}

let cachedToken: CachedToken | null = null
const pendingTokenRequests = new Map<string, Promise<string>>()

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function generateCodeVerifier(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return base64UrlEncode(bytes)
}

function isStoredAuthorization(value: unknown): value is StoredAuthorization {
  return typeof value === 'object' && value !== null
    && 'clientId' in value && typeof value.clientId === 'string'
    && 'refreshToken' in value && typeof value.refreshToken === 'string' && Boolean(value.refreshToken)
}

async function generateCodeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return base64UrlEncode(new Uint8Array(digest))
}

function readStoredAuthorization(): StoredAuthorization | null {
  let serialized: string | null
  try {
    serialized = localStorage.getItem(AUTH_STORAGE_KEY)
  } catch (error) {
    throw new GoogleDriveError('auth', 'Saved Google authorization could not be read', undefined, { cause: error })
  }
  if (!serialized) return null

  let value: unknown
  try {
    value = JSON.parse(serialized)
  } catch (error) {
    throw new GoogleDriveError('auth', 'Saved Google authorization is invalid; reconnect Google in Settings', undefined, { cause: error })
  }
  if (!isStoredAuthorization(value)) {
    throw new GoogleDriveError('auth', 'Saved Google authorization is invalid; reconnect Google in Settings')
  }
  return value
}

function saveRefreshToken(clientId: string, refreshToken: string): void {
  try {
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ clientId, refreshToken } satisfies StoredAuthorization))
  } catch (error) {
    throw new GoogleDriveError('auth', 'Google authorization succeeded, but its refresh token could not be saved in this browser', undefined, { cause: error })
  }
}

export function hasStoredDriveAuthorization(clientId: string): boolean {
  return readStoredAuthorization()?.clientId === clientId
}

function isOAuthCallbackMessage(data: unknown): data is OAuthCallbackMessage {
  return typeof data === 'object' && data !== null
    && (data as { type?: unknown }).type === 'cashtrack-oauth-callback'
}

function waitForAuthCode(authUrl: string, expectedState: string, popup: Window): Promise<string> {
  return new Promise((resolve, reject) => {
    const callbackChannel = typeof BroadcastChannel === 'function'
      ? new BroadcastChannel(`cashtrack-oauth-${expectedState}`)
      : null
    const timeoutId = window.setTimeout(() => {
      cleanup()
      reject(new GoogleDriveError('auth', 'Google sign-in timed out'))
    }, 2 * 60 * 1000)
    const closeCheckId = window.setInterval(() => {
      try {
        if (popup.closed) {
          cleanup()
          reject(new GoogleDriveError('auth', 'Google sign-in was cancelled'))
        }
      } catch {
        // Cross-origin opener policies can temporarily block this check.
      }
    }, 500)

    function cleanup() {
      window.clearTimeout(timeoutId)
      window.clearInterval(closeCheckId)
      window.removeEventListener('message', handleMessage)
      callbackChannel?.removeEventListener('message', handleChannelMessage)
      callbackChannel?.close()
    }

    function handleCallback(data: unknown) {
      if (!isOAuthCallbackMessage(data)) return
      cleanup()
      const { code, state, error } = data
      if (error) reject(new GoogleDriveError('auth', `Google sign-in failed: ${error}`))
      else if (state !== expectedState) reject(new GoogleDriveError('auth', 'Google sign-in failed: state mismatch'))
      else if (!code) reject(new GoogleDriveError('auth', 'Google sign-in returned no authorization code'))
      else resolve(code)
    }

    function handleMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin) return
      handleCallback(event.data)
    }

    function handleChannelMessage(event: MessageEvent) {
      handleCallback(event.data)
    }

    window.addEventListener('message', handleMessage)
    callbackChannel?.addEventListener('message', handleChannelMessage)
    try {
      popup.location.href = authUrl
    } catch (error) {
      cleanup()
      reject(new GoogleDriveError('auth', 'Google sign-in could not be opened', undefined, { cause: error }))
    }
  })
}

async function requestAuthCode(clientId: string, popup: Window): Promise<{ code: string; codeVerifier: string }> {
  const codeVerifier = generateCodeVerifier()
  const state = generateCodeVerifier()
  const codeChallenge = await generateCodeChallenge(codeVerifier)
  const redirectUri = getRedirectUri()
  const authUrl = new URL(GOOGLE_AUTH_ENDPOINT)
  authUrl.searchParams.set('client_id', clientId)
  authUrl.searchParams.set('redirect_uri', redirectUri)
  authUrl.searchParams.set('response_type', 'code')
  authUrl.searchParams.set('scope', DRIVE_SCOPE)
  authUrl.searchParams.set('code_challenge', codeChallenge)
  authUrl.searchParams.set('code_challenge_method', 'S256')
  authUrl.searchParams.set('access_type', 'offline')
  authUrl.searchParams.set('prompt', 'consent')
  authUrl.searchParams.set('state', state)
  return { code: await waitForAuthCode(authUrl.toString(), state, popup), codeVerifier }
}

async function requestTokens(body: URLSearchParams): Promise<TokenResponse> {
  const tokenEndpoint = getTokenEndpoint()
  if (!tokenEndpoint) {
    throw new GoogleDriveError('auth', 'Google sign-in is not configured; set VITE_AUTH_PROXY_URL to the deployed OAuth proxy URL')
  }

  let response: Response
  try {
    response = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    })
  } catch (error) {
    throw new GoogleDriveError('network', 'Google authorization service could not be reached', undefined, { cause: error })
  }

  let data: TokenResponse
  try {
    data = await response.json() as TokenResponse
  } catch (error) {
    throw new GoogleDriveError('other', 'Google authorization service returned an invalid response', response.status, { cause: error })
  }
  if (!response.ok) {
    const kind = response.status >= 500 ? 'network' : response.status === 400 || response.status === 401 ? 'auth' : 'other'
    throw new GoogleDriveError(kind, data.error_description ?? data.error ?? `Google authorization failed (${response.status})`, response.status)
  }
  if (typeof data.access_token !== 'string' || !data.access_token) {
    throw new GoogleDriveError('auth', 'Google authorization did not return an access token')
  }
  return data
}

function cacheAccessToken(clientId: string, response: TokenResponse): string {
  const lifetime = Number(response.expires_in)
  const accessToken = response.access_token
  if (!accessToken) throw new GoogleDriveError('auth', 'Google authorization did not return an access token')
  if (!Number.isFinite(lifetime) || lifetime <= 0) {
    throw new GoogleDriveError('auth', 'Google authorization returned an invalid token lifetime')
  }
  cachedToken = {
    clientId,
    accessToken,
    expiresAt: Date.now() + lifetime * 1000,
  }
  return accessToken
}

function signIn(clientId: string): Promise<string> {
  const popup = window.open('about:blank', 'cashtrack-oauth', 'width=500,height=650')
  if (!popup) {
    return Promise.reject(new GoogleDriveError('auth', 'Popup blocked — allow popups for CashTrack and try again'))
  }
  return (async () => {
    const { code, codeVerifier } = await requestAuthCode(clientId, popup)
    const redirectUri = getRedirectUri()
    const response = await requestTokens(new URLSearchParams({
      client_id: clientId,
      code,
      code_verifier: codeVerifier,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    }))
    if (!response.refresh_token) {
      throw new GoogleDriveError('auth', 'Google did not issue a refresh token; reconnect Google and approve offline access')
    }
    saveRefreshToken(clientId, response.refresh_token)
    return cacheAccessToken(clientId, response)
  })().catch(error => {
    popup.close()
    throw error
  })
}

async function refreshAccessToken(clientId: string, refreshToken: string): Promise<string> {
  const response = await requestTokens(new URLSearchParams({
    client_id: clientId,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  }))
  if (response.refresh_token) saveRefreshToken(clientId, response.refresh_token)
  return cacheAccessToken(clientId, response)
}

export function clearCachedDriveToken(): void {
  cachedToken = null
}

export function getDriveAccessToken(clientId: string, interactive: boolean): Promise<string> {
  if (!clientId.trim()) return Promise.reject(new GoogleDriveError('auth', 'Save a Google OAuth Client ID first'))
  if (!getTokenEndpoint()) {
    return Promise.reject(new GoogleDriveError('auth', 'Google sign-in is not configured; set VITE_AUTH_PROXY_URL to the deployed OAuth proxy URL'))
  }

  const now = Date.now()
  if (!interactive && cachedToken?.clientId === clientId && cachedToken.expiresAt > now + TOKEN_REFRESH_BUFFER_MS) {
    return Promise.resolve(cachedToken.accessToken)
  }
  const requestKey = `${clientId}:${interactive ? 'interactive' : 'silent'}`
  const pendingTokenRequest = pendingTokenRequests.get(requestKey)
  if (pendingTokenRequest) return pendingTokenRequest

  let request: Promise<string>
  try {
    request = interactive
      ? signIn(clientId)
      : (() => {
        const stored = readStoredAuthorization()
        if (!stored || stored.clientId !== clientId) {
          return Promise.reject(new GoogleDriveError('auth', 'Google Drive needs a one-time sign-in. In Settings, tap Reconnect Google to authorize and back up.'))
        }
        return refreshAccessToken(clientId, stored.refreshToken)
      })()
  } catch (error) {
    return Promise.reject(error)
  }
  const trackedRequest = request.finally(() => { pendingTokenRequests.delete(requestKey) })
  pendingTokenRequests.set(requestKey, trackedRequest)
  return trackedRequest
}
