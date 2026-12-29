import { useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { EventsPage } from '../../shared/api'
import { unwrap } from './client'

export function useHistory(characterId: string, conversationId: string, before: number | null) {
  const floors = useRef(new Map<string, number>())
  const range = `${conversationId}/${before ?? 'latest'}`
  const key = [characterId, 'events', conversationId, before] as const
  const read = (cursor: number, limit = 50) =>
    window.yuki.client
      .read<EventsPage>(characterId, { kind: 'events', conversationId, before: cursor, limit })
      .then(unwrap)
  const events = useQuery({
    queryKey: key,
    queryFn: async ({ client }) => {
      const floor = floors.current.get(range)
      // A previous visit may have loaded hundreds of events. Revalidate that
      // window in one read snapshot, including old associations and deletions.
      const loaded = floor !== undefined && client.getQueryData<EventsPage>(key)
      return readHistoryRange(
        read,
        before ?? Number.MAX_SAFE_INTEGER,
        floor,
        loaded ? loaded.items.length : undefined,
      )
    },
  })
  return {
    ...events,
    key,
    async earlier(page: EventsPage) {
      if (!page.has_more || page.next_before === null) return page
      const next = await read(page.next_before)
      const floor = next.items[0]?.event_id ?? page.items[0]?.event_id
      if (floor !== undefined) floors.current.set(range, floor)
      if (!sameRange(next, page))
        return readHistoryRange(read, before ?? Number.MAX_SAFE_INTEGER, floor)
      return mergePages([page, next])
    },
  }
}

export async function readHistoryRange(
  read: (cursor: number, limit?: number) => Promise<EventsPage>,
  before: number,
  floor?: number,
  loaded?: number,
): Promise<EventsPage> {
  for (;;) {
    const first = await read(before, loaded || undefined)
    let current = first,
      oldest = first.items[0]?.event_id,
      changed = false
    const pages = [first]
    // A page fetched after an edit cannot stamp older cached bodies with its
    // newer revision. Read the requested range again using one actual snapshot.
    while (
      floor !== undefined &&
      current.has_more &&
      current.next_before !== null &&
      oldest !== undefined &&
      oldest > floor
    ) {
      const next = await read(current.next_before)
      if (!sameRange(next, first)) {
        changed = true
        break
      }
      current = next
      pages.push(next)
      oldest = next.items[0]?.event_id ?? oldest
    }
    if (!changed) return mergePages(pages)
  }
}

function sameRange(a: EventsPage, b: EventsPage) {
  return a.generation === b.generation && a.revision === b.revision
}

// Strict before-cursors already give disjoint, ordered slices. Merge each
// card once per occurrence, retaining the newest observed work revision.
function mergePages(pages: EventsPage[]): EventsPage {
  const latest = pages[0]!,
    earliest = pages.at(-1)!
  if (latest === earliest) return latest
  const work_cards: EventsPage['work_cards'] = pages.every((page) => page.work_cards)
    ? {}
    : undefined
  if (work_cards)
    for (const page of pages)
      for (const [id, card] of Object.entries(page.work_cards!))
        if (!work_cards[id] || work_cards[id].revision <= card.revision) work_cards[id] = card
  return {
    ...earliest,
    latest_event_id: latest.latest_event_id,
    next_after: latest.next_after,
    items: pages.reverse().flatMap((page) => page.items),
    work_cards,
  }
}
