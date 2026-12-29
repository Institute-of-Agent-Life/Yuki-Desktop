import { useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Connection, EventsPage, OriginalRequest, OutboxItem } from '../../shared/api'
import { matchesMessageRequest } from '../../shared/message'
import { useSessionReads } from '../state/workspace'
import { ClientProblem, hidesPrivateData, unwrap } from './client'

type HistoryPage = EventsPage & { linked: Record<string, number> }

// A conversation hint can beat the POST acknowledgement. Bind the local echo
// and the new event in the same publication, without verifying or resending.
async function pairIncoming(
  connection: Connection,
  page: EventsPage,
  current: HistoryPage | undefined,
): Promise<HistoryPage> {
  const linked: Record<string, number> = {}
  const incoming = new Set<number>()
  for (let i = page.items.length - 1; i >= 0; i--) {
    const event = page.items[i]!
    if (current && event.event_id <= current.latest_event_id) break
    if (
      event.direction === 'inbound' &&
      event.platform === 'app' &&
      event.binding_id === connection.bindingId
    )
      incoming.add(event.event_id)
  }
  if (!incoming.size) return { ...page, linked: current?.linked ?? linked }
  const { characterId, conversationId } = connection
  // A later message can arrive after the previous POST settles but before
  // its outbox update renders. Keep proven IDs for the current history window.
  const first = page.items[0]!.event_id
  for (const [requestId, eventId] of Object.entries(current?.linked ?? {}))
    if (eventId >= first) linked[requestId] = eventId
  // React's outbox cache can still be empty here. The persisted request
  // necessarily predates POST. Only read the arriving slice of settled rows.
  const local = unwrap(
    await window.yuki.client.outbox(characterId, {
      first: Math.max(first, (current?.latest_event_id ?? 0) + 1),
      last: page.latest_event_id,
    }),
  )
  const pending: OutboxItem[] = []
  for (const row of local) {
    const eventId = row.eventId ?? current?.linked[row.requestId]
    if (eventId !== undefined) {
      if (incoming.delete(eventId) || row.eventId === null) linked[row.requestId] = eventId
    } else if (row.sending && row.state === 'submitted') pending.push(row)
  }
  if (incoming.size)
    await Promise.all(
      pending.map(async ({ requestId, payloadHash }) => {
        const result = await window.yuki.client.read<OriginalRequest>(characterId, {
          kind: 'request',
          requestId,
        })
        if (!result.ok) {
          const error = new ClientProblem(result.code)
          if (hidesPrivateData(error)) throw error
          return
        }
        const source = result.value
        if (
          source.found &&
          source.event_id != null &&
          incoming.has(source.event_id) &&
          matchesMessageRequest(source, conversationId, payloadHash)
        )
          linked[requestId] = source.event_id
      }),
    )
  return { ...page, linked }
}

export function useHistory(connection: Connection, conversationId: string, before: number | null) {
  const { characterId } = connection
  const ranges = useRef(new Map<string, { floor: number; size: number }>())
  const range = `${conversationId}/${before ?? 'latest'}`
  const key = [characterId, 'events', conversationId, before] as const
  const read = (cursor: number, limit = 50) =>
    window.yuki.client
      .read<EventsPage>(characterId, { kind: 'events', conversationId, before: cursor, limit })
      .then(unwrap)
  const associate = (
    page: EventsPage,
    current?: HistoryPage,
  ): HistoryPage | Promise<HistoryPage> =>
    before === null && conversationId === connection.conversationId
      ? pairIncoming(connection, page, current)
      : { ...page, linked: {} }
  const events = useQuery({
    ...useSessionReads(),
    queryKey: key,
    queryFn: async ({ client }) => {
      const expanded = ranges.current.get(range)
      // A previous visit may have loaded hundreds of events. Revalidate that
      // window in one read snapshot, including old associations and deletions.
      const current = client.getQueryData<HistoryPage>(key)
      const page = await readHistoryRange(
        read,
        before ?? Number.MAX_SAFE_INTEGER,
        expanded?.floor,
        expanded && Math.max(expanded.size, current?.items.length ?? 0),
      )
      return associate(page, current)
    },
  })
  return {
    ...events,
    key,
    async earlier(page: HistoryPage) {
      if (!page.has_more || page.next_before === null) return page
      const next = await read(page.next_before)
      const floor = next.items[0]?.event_id ?? page.items[0]?.event_id
      // If an old latest-page read is being cancelled, the expanded window
      // already owns both pages even before the renderer publishes them.
      const size = page.items.length + next.items.length
      if (floor !== undefined) ranges.current.set(range, { floor, size })
      if (!sameRange(next, page))
        return associate(
          await readHistoryRange(read, before ?? Number.MAX_SAFE_INTEGER, floor, size),
          page,
        )
      return { ...mergePages([page, next]), linked: page.linked }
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
