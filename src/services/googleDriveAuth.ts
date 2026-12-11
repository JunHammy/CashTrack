import { GoogleDriveError } from './googleDriveErrors'

interface DriveTokenResponse {
  access_token?: string
  expires_in?: number | string
  error?: string
  error_description?: string
}

interface DriveTokenClient {
  requestAccessToken(options?: { prompt?: 'none' }): void
}

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient(config: {
            client_id: string
            scope: string
            callback: (response: DriveTokenResponse) => void
            error_callback?: (error: { message?: string }) => void
          }): DriveTokenClient
        }
      }
    }
  }
}

interface CachedToken {
  clientId: string
  accessToken: string
  expiresAt: number
}

let cachedToken: CachedToken | null = null
const pendingTokenRequests = new Map<string, Promise<string>>()

export function clearCachedDriveToken(): void {
  cachedToken = null
}

export function getDriveAccessToken(clientId: string, interactive: boolean): Promise<string> {
  if (!clientId.trim()) return Promise.reject(new GoogleDriveError('auth', 'Save a Google OAuth Client ID first'))

  const now = Date.now()
  if (cachedToken?.clientId === clientId && cachedToken.expiresAt > now + 30_000) {
    return Promise.resolve(cachedToken.accessToken)
  }
  const requestKey = `${clientId}:${interactive ? 'interactive' : 'silent'}`
  const pendingTokenRequest = pendingTokenRequests.get(requestKey)
  if (pendingTokenRequest) return pendingTokenRequest

  const request = new Promise<string>((resolve, reject) => {
    if (!window.google) {
      reject(new GoogleDriveError('auth', 'Google Identity Services did not load'))
      return
    }

    try {
      const client = window.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: 'https://www.googleapis.com/auth/drive.file',
        callback: response => {
          if (!response.access_token) {
            reject(new GoogleDriveError('auth', response.error_description ?? response.error ?? 'Google authorization failed'))
            return
          }
          const lifetime = Number(response.expires_in)
          cachedToken = {
            clientId,
            accessToken: response.access_token,
            expiresAt: Date.now() + (Number.isFinite(lifetime) ? lifetime : 0) * 1000,
          }
          resolve(response.access_token)
        },
        error_callback: error => reject(new GoogleDriveError('auth', error.message ?? 'Google authorization failed')),
      })
      if (interactive) client.requestAccessToken()
      else client.requestAccessToken({ prompt: 'none' })
    } catch (error) {
      reject(new GoogleDriveError('auth', 'Google authorization could not be started', undefined, { cause: error }))
    }
  })

  const trackedRequest = request.finally(() => { pendingTokenRequests.delete(requestKey) })
  pendingTokenRequests.set(requestKey, trackedRequest)
  return trackedRequest
}
