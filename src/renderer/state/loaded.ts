import type { Query, QueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import type {
  ArtifactPage,
  ArtifactSource,
  EventsPage,
  EventWorkCard,
  Home,
  PublicEvent,
  Work,
  WorkPage,
} from '../../shared/api'
import type { SyncHint } from '../../shared/sync'
import { interactionText } from '../text/interaction'
import { parseMessage } from '../../shared/message'
import { hidesPrivateData } from '../queries/client'

export type LoadedItem =
  | {
      kind: 'message'
      id: string
      title: string
      detail: string
      at: number
      conversationId: string
      event: PublicEvent
    }
  | {
      kind: 'work'
      id: string
      title: string
      detail: string
      at: number
      work: Work | EventWorkCard
    }
  | { kind: 'file'; id: string; title: string; detail: string; at: number; source: ArtifactSource }
const timestamp = (value: number | string) =>
  typeof value === 'number' ? value * 1000 : Date.parse(value)

// Inspect the existing cache only. Opening or typing in the palette never
// starts a request, loads another page or creates a second search index.
export function loadedItems(
  client: QueryClient,
  character: string,
  t: TFunction<['conversation']>,
  name: string,
) {
  const cache = client.getQueryCache()
  const sources = new Map<Query, { data: unknown; denied: boolean }>()
  const track = (query: Query) => {
    const [owner, kind] = query.queryKey
    if (
      owner !== character ||
      !['home', 'events', 'sync', 'work', 'works', 'delegations', 'artifacts'].includes(
        String(kind),
      )
    )
      return false
    const { data, error } = query.state
    const denied = hidesPrivateData(error)
    if (data === undefined && !denied) return sources.delete(query)
    const previous = sources.get(query)
    if (previous?.data === data && previous?.denied === denied) return false
    sources.set(query, { data, denied })
    return true
  }
  cache.getAll().forEach(track)
  let items: LoadedItem[] | undefined
  return {
    snapshot() {
      items ??= candidates(
        [...sources.keys()],
        client.getQueryData<SyncHint>([character, 'sync']),
        t,
        name,
      )
      return items
    },
    subscribe(notify: () => void) {
      return cache.subscribe((event) => {
        const changed =
          event.type === 'removed'
            ? sources.delete(event.query)
            : (event.type === 'updated' || event.type === 'added') && track(event.query)
        if (changed) {
          items = undefined
          notify()
        }
      })
    },
  }
}

function candidates(
  queries: Query[],
  sync: SyncHint | undefined,
  t: TFunction<['conversation']>,
  name: string,
): LoadedItem[] {
  const entries = new Map<string, Home['main']>()
  for (const query of queries) {
    if (query.queryKey[1] === 'home' && query.state.data && !hidesPrivateData(query.state.error)) {
      const home = query.state.data as Home
      for (const entry of [home.main, ...home.entries]) entries.set(entry.conversation_id, entry)
    }
  }
  if (sync) {
    const previous = new Map(entries)
    entries.clear()
    // C12 uses the same complete private-entry query as /home. An entry absent
    // from this actual owner snapshot must not be revived by an older page.
    for (const entry of sync.conversations) {
      const other = previous.get(entry.conversation_id)
      entries.set(
        entry.conversation_id,
        other &&
          (other.generation > entry.generation ||
            (other.generation === entry.generation && other.revision > entry.revision))
          ? other
          : entry,
      )
    }
  }
  const messages = new Map<string, LoadedItem>(),
    works = new Map<string, Work | EventWorkCard>(),
    files = new Map<string, LoadedItem>()
  const addFile = (
    item: {
      artifact_id?: string | null
      version?: string | null
      filename?: string | null
      name?: string | null
    },
    at: number | string,
  ) => {
    if (!item.artifact_id || !item.version) return
    const id = `file/${item.artifact_id}/${item.version}`
    files.set(
      id,
      files.get(id) ?? {
        kind: 'file',
        id,
        title: item.filename ?? item.name ?? item.artifact_id,
        detail: item.artifact_id,
        at: timestamp(at),
        source: { artifactId: item.artifact_id, version: item.version },
      },
    )
  }
  const denied = new Set(
    queries
      .filter((query) => query.queryKey[1] === 'work' && hidesPrivateData(query.state.error))
      .map((query) => String(query.queryKey[2])),
  )
  const addWork = (work: Work | EventWorkCard) => {
    if (
      !denied.has(work.work_id) &&
      (!works.has(work.work_id) || works.get(work.work_id)!.revision <= work.revision)
    )
      works.set(work.work_id, work)
  }
  const desktopChat = t('conversation:desktopChat')
  const addMessage = (conversationId: string, event: PublicEvent) => {
    for (const attachment of event.attachments) addFile(attachment, event.created_at)
    const id = `message/${conversationId}/${event.event_id}`
    messages.set(id, {
      kind: 'message',
      id,
      title:
        interactionText(t, name, event) ||
        parseMessage(event.content).text ||
        t('conversation:attachmentMessage'),
      detail:
        entries.get(conversationId)?.display_name ||
        (event.platform === 'app' ? desktopChat : event.platform.toUpperCase()),
      at: timestamp(event.created_at),
      conversationId,
      event,
    })
  }
  for (const query of queries) {
    if (!query.state.data || hidesPrivateData(query.state.error)) continue
    const kind = query.queryKey[1],
      data = query.state.data
    if (kind === 'events') {
      const page = data as EventsPage,
        conversationId = String(query.queryKey[2]),
        current = entries.get(conversationId)
      if (
        (sync && !current) ||
        (current && (page.generation !== current.generation || page.revision !== current.revision))
      )
        continue
      for (const event of page.items) addMessage(conversationId, event)
      for (const card of Object.values(page.work_cards ?? {})) addWork(card)
    } else if (kind === 'home') for (const work of (data as Home).works) addWork(work)
    else if (kind === 'work') addWork(data as Work)
    else if (kind === 'works')
      for (const page of (data as { pages: WorkPage[] }).pages)
        for (const work of page.works) addWork(work)
    // Delegation and observation records are Works too (Client API 14).
    else if (kind === 'delegations') for (const work of data as Work[]) addWork(work)
    else if (kind === 'artifacts')
      for (const page of (data as { pages: ArtifactPage[] }).pages)
        for (const item of page.items) {
          const id = `file/${item.artifact_id}/${item.version}`
          files.set(id, {
            kind: 'file',
            id,
            title: item.name,
            detail: `${item.artifact_id.slice(0, 8)} · ${item.version.slice(0, 8)} · ${item.published_path ?? item.media_type}`,
            at: timestamp(item.created_at),
            source: { artifactId: item.artifact_id, version: item.version },
          })
        }
  }
  for (const hint of sync?.works ?? []) {
    const cached = works.get(hint.work_id)
    if (cached && cached.revision < hint.revision) works.delete(hint.work_id)
  }
  for (const work of works.values()) {
    if ('budget' in work) {
      for (const result of work.results)
        for (const artifact of result.artifacts) addFile(artifact, work.updated_at)
    } else for (const artifact of work.artifacts) addFile(artifact, work.updated_at)
  }
  return [
    ...messages.values(),
    ...[...works.values()].map((work) => ({
      kind: 'work' as const,
      id: `work/${work.work_id}`,
      title: work.goal,
      detail:
        work.source.display_name ||
        (work.source.platform === 'app'
          ? desktopChat
          : (work.source.platform?.toUpperCase() ?? t('conversation:originalEntry'))),
      at: timestamp(work.updated_at),
      work,
    })),
    ...files.values(),
  ].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
}
