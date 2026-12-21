import { useState } from 'react'
import type { Settings } from '../db/db'
import { verifyPin } from '../services/securityService'

export default function LockScreen({ settings, onUnlock }: { settings: Settings; onUnlock: () => void }) {
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')

  if (!settings.pinHash) return null

  const submit = async () => {
    if (await verifyPin(pin, settings.pinHash)) onUnlock()
    else setError('Something went wrong')
  }

  return <main className="lock-screen">
    <div className="lock-card">
      <span className="brand-mark" />
      <h1>CashTrack</h1>
      <p>Unlock your ledger</p>
      <input
        aria-label="PIN"
        inputMode="numeric"
        type="password"
        maxLength={6}
        value={pin}
        onChange={event => setPin(event.target.value.replace(/\D/g, ''))}
      />
      <button onClick={() => void submit()}>Unlock PIN</button>
      {error && <small className="error">{error}</small>}
    </div>
  </main>
}
