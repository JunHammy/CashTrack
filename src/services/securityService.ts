const PIN_ITERATIONS = 600_000
const PIN_SALT_BYTES = 16
const PIN_KEY_BYTES = 32

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
}

function fromBase64(value: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(value), character => character.charCodeAt(0))
  } catch {
    return null
  }
}

async function derivePinKey(pin: string, salt: Uint8Array): Promise<Uint8Array> {
  const saltBytes = new Uint8Array(salt.byteLength)
  saltBytes.set(salt)
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(pin),
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2',
    hash: 'SHA-256',
    salt: saltBytes,
    iterations: PIN_ITERATIONS,
  }, keyMaterial, PIN_KEY_BYTES * 8)
  return new Uint8Array(bits)
}

export async function hashPin(pin: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(PIN_SALT_BYTES))
  const derived = await derivePinKey(pin, salt)
  return `pbkdf2$${PIN_ITERATIONS}$${toBase64(salt)}$${toBase64(derived)}`
}

export async function verifyPin(pin: string, hash: string | null): Promise<boolean> {
  if (!hash) return false
  const [algorithm, iterations, encodedSalt, encodedHash, extra] = hash.split('$')
  if (algorithm !== 'pbkdf2' || Number(iterations) !== PIN_ITERATIONS || !encodedSalt || !encodedHash || extra !== undefined) {
    return false
  }

  const salt = fromBase64(encodedSalt)
  const expected = fromBase64(encodedHash)
  if (!salt || salt.byteLength !== PIN_SALT_BYTES || !expected || expected.byteLength !== PIN_KEY_BYTES) return false

  const actual = await derivePinKey(pin, salt)
  let difference = 0
  for (let index = 0; index < expected.length; index += 1) difference |= expected[index] ^ actual[index]
  return difference === 0
}

export async function registerPasskey(): Promise<string> {
  if (!window.PublicKeyCredential) throw new Error('Passkeys are not supported by this browser')
  const credential = await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: 'CashTrack' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'cashtrack-local', displayName: 'CashTrack' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required' },
      timeout: 60_000,
    },
  })
  if (!(credential instanceof PublicKeyCredential)) return ''
  return toBase64(new Uint8Array(credential.rawId))
}

export async function verifyPasskey(credentialId: string): Promise<boolean> {
  if (!credentialId || !window.PublicKeyCredential) return false
  try {
    const credential = await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rpId: location.hostname,
        allowCredentials: [{
          type: 'public-key',
          id: Uint8Array.from(atob(credentialId), character => character.charCodeAt(0)),
          transports: ['internal'],
        }],
        userVerification: 'required',
        timeout: 60_000,
      },
    })
    return Boolean(credential)
  } catch {
    return false
  }
}
