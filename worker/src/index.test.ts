import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleRequest } from './index'

const env = {
  GOOGLE_CLIENT_ID: 'cashtrack-client.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'cashtrack-client-secret',
}

function makeRequest(
  body: URLSearchParams,
  origin = 'https://junhammy.github.io',
): Request {
  return new Request('https://cashtrack-auth-proxy.example.workers.dev/token', {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  })
}

describe('CashTrack OAuth token proxy', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('exchanges only the configured client ID and injects its matching secret', async () => {
    const googleResponse = { access_token: 'access-token', refresh_token: 'refresh-token' }
    const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(googleResponse), { status: 200 }))
    vi.stubGlobal('fetch', fetcher)

    const response = await handleRequest(makeRequest(new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: 'untrusted-client-secret',
      code: 'authorization-code',
      code_verifier: 'pkce-verifier',
      grant_type: 'authorization_code',
      redirect_uri: 'https://junhammy.github.io/CashTrack/oauth-callback.html',
    })), env)

    expect(response.status).toBe(200)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://junhammy.github.io')
    await expect(response.json()).resolves.toEqual(googleResponse)
    expect(fetcher).toHaveBeenCalledOnce()
    const [, init] = fetcher.mock.calls[0]
    expect(new URLSearchParams(String(init?.body)).get('client_secret')).toBe(env.GOOGLE_CLIENT_SECRET)
  })

  it('rejects a different OAuth client ID without contacting Google', async () => {
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)

    const response = await handleRequest(makeRequest(new URLSearchParams({
      client_id: 'another-client.apps.googleusercontent.com',
      grant_type: 'authorization_code',
    })), env)

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ error: 'unauthorized_client' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects unapproved origins', async () => {
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)

    const response = await handleRequest(makeRequest(new URLSearchParams(), 'https://example.com'), env)

    expect(response.status).toBe(403)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull()
    expect(fetcher).not.toHaveBeenCalled()
  })
})
