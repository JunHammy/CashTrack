import { useRegisterSW } from 'virtual:pwa-register/react'

export default function UpdatePrompt() {
  const { needRefresh: [needRefresh, setNeedRefresh], updateServiceWorker } = useRegisterSW()
  if (!needRefresh) return null

  return <aside className="update-prompt" role="status">
    <span>A CashTrack update is ready.</span>
    <button className="primary" onClick={() => void updateServiceWorker(true)}>Reload now</button>
    <button onClick={() => setNeedRefresh(false)}>Later</button>
  </aside>
}
