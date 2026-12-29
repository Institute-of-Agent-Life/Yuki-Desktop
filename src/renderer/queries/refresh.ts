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

// Group reads by view once, so a management or conversation hint can refresh
// every relevant page without walking the history of every character.
export function useRefresh(id: string) {
  const client = useQueryClient()
  const groups = useRef(new Map<string, Set<Query>>())
  useEffect(() => {
    const cache = client.getQueryCache()
    const index = groups.current
    const include = (entry: Query) => {
      const [owner, group] = entry.queryKey
      if (owner !== id || typeof group !== 'string') return
      if (!index.has(group)) index.set(group, new Set())
      index.get(group)!.add(entry)
    }
    cache.getAll().forEach(include)
    const unsubscribe = cache.subscribe(({ type, query }) => {
      if (type === 'added') include(query)
      if (type === 'removed') index.get(query.queryKey[1] as string)?.delete(query)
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
