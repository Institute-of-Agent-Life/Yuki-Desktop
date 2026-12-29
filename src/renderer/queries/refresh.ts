import { useCallback, useEffect, useRef } from 'react'
import {
  hashKey,
  type Query,
  type QueryCache,
  type QueryClient,
  type QueryKey,
  useQueryClient,
} from '@tanstack/react-query'

// A card and its inspector can receive the same hint. Merge the work by the
// query object they actually share, including changes during an old page read.
const scheduled = new WeakSet<Query>()
const waiting = new WeakSet<Promise<unknown>>()
function schedule(cache: QueryCache, entry: Query) {
  if (scheduled.has(entry)) return
  scheduled.add(entry)
  queueMicrotask(() => {
    scheduled.delete(entry)
    if (cache.get(entry.queryHash) !== entry) return
    entry.invalidate()
    const read = entry.state.fetchStatus === 'fetching' && entry.promise
    if (!read) {
      if (!entry.isActive() || entry.isStatic()) return
      void entry.fetch(undefined, { cancelRefetch: false }).catch(() => {})
      return
    }
    if (waiting.has(read)) return
    waiting.add(read)
    const after = () => schedule(cache, entry)
    void read.then(after, after)
  })
}

// invalidateQueries scans all entries even with exact: true.
export function refreshExact(client: QueryClient, ...keys: QueryKey[]) {
  const cache = client.getQueryCache()
  for (const key of keys) {
    const entry = cache.get(hashKey(key))
    if (entry) schedule(cache, entry)
  }
}

type RefreshTarget = string | QueryKey

// The latest page, every search anchor and exact references have independent
// cache keys, but the same conversation hint invalidates them together.
export const conversationReads = (conversationId: string) =>
  hashKey(['conversation', conversationId])

// Group reads by view once, so a management or conversation hint can refresh
// every relevant page without walking the history of every character.
export function useRefresh(id: string) {
  const client = useQueryClient()
  const groups = useRef(new Map<string, Set<Query>>())
  useEffect(() => {
    const cache = client.getQueryCache()
    const index = groups.current
    const update = (entry: Query, added: boolean) => {
      const [owner, group, conversation] = entry.queryKey
      if (owner !== id || typeof group !== 'string') return
      const keys = [group]
      if (group === 'events' || group === 'reference' || group === 'activity')
        keys.push(conversationReads(conversation as string))
      for (const key of keys) {
        const entries = index.get(key)
        if (added) {
          if (entries) entries.add(entry)
          else index.set(key, new Set([entry]))
        } else {
          entries?.delete(entry)
          if (!entries?.size) index.delete(key)
        }
      }
    }
    for (const entry of cache.getAll()) update(entry, true)
    const unsubscribe = cache.subscribe(({ type, query }) => {
      if (type === 'added' || type === 'removed') update(query, type === 'added')
    })
    return () => {
      unsubscribe()
      index.clear()
    }
  }, [client, id])

  return useCallback(
    (...keys: RefreshTarget[]) => {
      if (!keys.length) keys = [...groups.current.keys()]
      for (const key of keys) {
        if (typeof key === 'string')
          groups.current.get(key)?.forEach((entry) => schedule(client.getQueryCache(), entry))
        else refreshExact(client, [id, ...key])
      }
    },
    [client, id],
  )
}
