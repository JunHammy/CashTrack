export interface Env {
  GOOGLE_CLIENT_ID: string
  GOOGLE_CLIENT_SECRET: string
}

const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
const ALLOWED_ORIGINS = new Set(['https://junhammy.github.io'])
const LOCALHOST_ORIGIN = /^http:\/\/localhost:\d+$/
const ALLOWED_GRANT_TYPES = new Set(['authorization_code', 'refresh_token'])

function isAllowedOrigin(origin: string): boolean {
  return ALLOWED_ORIGINS.has(origin) || LOCALHOST_ORIGIN.test(origin)
}

function responseHeaders(origin: string | null): Headers {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json',
    'Vary': 'Origin',
  })
  if (origin && isAllowedOrigin(origin)) {
    headers.set('Access-Control-Allow-Origin', origin)
    headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS')
    headers.set('Access-Control-Allow-Headers', 'Content-Type')
  }
  return headers
}

function jsonResponse(
  body: Record<string, string>,
  status: number,
  headers: Headers,
): Response {
  return new Response(JSON.stringify(body), { status, headers })
}

export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  const origin = request.headers.get('Origin')
  const headers = responseHeaders(origin)
  const allowedOrigin = origin !== null && isAllowedOrigin(origin)

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: allowedOrigin ? 204 : 403, headers })
  }
  if (!allowedOrigin) {
    return jsonResponse({ error: 'origin_not_allowed' }, 403, headers)
  }
  if (url.pathname !== '/token') {
    return jsonResponse({ error: 'not_found' }, 404, headers)
  }
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'method_not_allowed' }, 405, headers)
  }
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return jsonResponse({ error: 'proxy_not_configured' }, 503, headers)
  }
  if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/x-www-form-urlencoded')) {
    return jsonResponse({ error: 'unsupported_media_type' }, 415, headers)
  }

  let body: URLSearchParams
  try {
    body = new URLSearchParams(await request.text())
  } catch {
    return jsonResponse({ error: 'invalid_request' }, 400, headers)
  }

  if (body.get('client_id') !== env.GOOGLE_CLIENT_ID) {
    return jsonResponse({ error: 'unauthorized_client' }, 400, headers)
  }
  const grantType = body.get('grant_type')
  if (!grantType || !ALLOWED_GRANT_TYPES.has(grantType)) {
    return jsonResponse({ error: 'unsupported_grant_type' }, 400, headers)
  }

  body.set('client_secret', env.GOOGLE_CLIENT_SECRET)
  try {
    const googleResponse = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    })
    return new Response(await googleResponse.text(), {
      status: googleResponse.status,
      headers,
    })
  } catch {
    return jsonResponse({ error: 'upstream_unavailable' }, 502, headers)
  }
}

export default { fetch: handleRequest }
