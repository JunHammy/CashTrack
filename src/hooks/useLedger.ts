import { useEffect } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, ensureSettings, type Settings, type Transaction } from '../db/db'

export function useLedger() {
  useEffect(() => {
    void ensureSettings()
  }, [])

  const transactions = useLiveQuery(async () => db.transactions.orderBy('createdAt').reverse().toArray(), []) ?? []
  const settings = useLiveQuery(async () => db.settings.get('default'), []) as Settings | undefined
  return { transactions: transactions as Transaction[], settings }
}
