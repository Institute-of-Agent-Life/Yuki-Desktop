import type { TFunction } from 'i18next'
import { useTranslation } from '../i18n'
import { interactionText } from '../text/interaction'
import { useFloatingInsets } from '../materials/floating'
import { ConversationGlass } from '../materials/ConversationGlass'
import glassStyles from '../materials/ConversationGlass.module.css'
import { reducedMotion, sampleSpring, springs } from 'meniscus-glass'
import { animateBubble, releaseDraft } from '../motion/bubble'
import {
  glide,
  gliding,
  movedByApp,
  movedByOther,
  observeOtherScroll,
  place,
  stopGlide,
} from '../motion/glide'
import { SearchField, SidebarItem, useGlass } from 'meniscus-glass/react'
import { importBackdrop } from '../materials/backdrop'
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react'
import { hashKey, keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  Connection,
  EventsPage,
  Home,
  OutboxItem,
  Profile,
  PublicEvent,
  AttachmentSource,
  Activity,
  Work,
  ArtifactSource,
  CharacterStatus,
} from '../../shared/api'
import type { Preferences } from '../../shared/desktop'
import type { SyncHint } from '../../shared/sync'
import { Composer } from '../components/Composer'
import { Avatar, Banner, Button, EmptyState, IconButton } from '../components/Controls'
import { CharacterAvatar, CharacterVisuals } from '../components/CharacterAvatar'
import { characterPresence } from '../../shared/presence'
import { SoulEditor } from './SoulEditor'
import { useDisplayTime } from '../state/time'
import { MessageReceipt } from './MessageReceipt'
import { ReceiptText, Copy, MessageCircle, Reply, X } from 'lucide-react'
import { Workspace } from '../components/Workspace'
import { PresenceCard } from '../components/PresenceCard'
import { unwrap, problemText, hidesPrivateData, ClientProblem, useMe } from '../queries/client'
import { useWorkspace, useSessionActive, useSessionReads } from '../state/workspace'
import { useCommands } from '../state/commands'
import styles from './Conversation.module.css'
import { parseMessage, referencedMessage, type MessageReference } from '../../shared/message'
import { AttachmentPreview, DraftAttachments, MessageAttachment } from './Media'
import { VoiceRecorder } from './VoiceRecorder'
import mediaStyles from './Media.module.css'
import { Markdown } from '../text/RichMarkdown'
import { conversationReads, useRefresh } from '../queries/refresh'
import { useHistory } from '../queries/history'
import { PaletteHost, type PaletteCommand } from '../components/CommandPalette'
import type { LoadedItem } from '../state/loaded'
import { requestNavigation } from '../state/navigation'
import { ConversationWork, WorkDetail, WorkList, WorkReply } from './Works'
import { Files, ArtifactInspector } from './Files'
import { Computer, ComputerInspector } from './Computer'
import { About } from './About'
import type { SettingsCategory } from './Settings'
import { LocalComputer } from './LocalComputer'

// Keeps the end of the conversation in view. Something arriving glides there on the bubbles'
// spring; anything else, like opening the conversation or content settling, stays there at once.
const followEnd = (log: HTMLElement, arriving: boolean) => {
  if (arriving && !reducedMotion()) glide(log, 'end')
  else if (!gliding(log)) place(log, log.scrollHeight - log.clientHeight)
}

// The draft changes with every key. It is kept apart from the conversation, so typing re-renders
// the composer that shows it rather than every message above it.
function useDraft() {
  const [store] = useState(() => {
    let value = ''
    const listeners = new Set<() => void>()
    return {
      get: () => value,
      set(next: string) {
        value = next
        for (const listener of listeners) listener()
      },
      subscribe(listener: () => void) {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
    }
  })
  return store
}
type Draft = ReturnType<typeof useDraft>
// The way back to the newest message floats over the conversation as a lens.
function NewMessagesPill(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  const glass = useGlass<HTMLButtonElement>({ role: 'control' })
  return <button ref={glass.ref} type="button" data-glass="toolbar" {...props} />
}
function DraftField({ draft, children }: { draft: Draft; children(text: string): ReactNode }) {
  return children(useSyncExternalStore(draft.subscribe, draft.get))
}

const read = <T,>(id: string, route: Parameters<typeof window.yuki.client.read>[1]) =>
  window.yuki.client.read<T>(id, route).then(unwrap)

type Receipt = OutboxItem & { sending: boolean }
type MessageRecord =
  { event: PublicEvent; receipt?: Receipt } | { event?: undefined; receipt: Receipt }

const messageTime = ({ event, receipt }: MessageRecord) =>
  event ? event.created_at : new Date(receipt.createdAt).toISOString()

function messageSender({ event }: MessageRecord, viewerPersonId: string) {
  if (!event) return `inbound/person/${viewerPersonId}`
  if (event.author_kind === 'yuki') return `${event.direction}/yuki`
  return event.author_person_id
    ? `${event.direction}/${event.author_kind}/${event.author_person_id}`
    : undefined
}

const MessageRows = memo(function MessageRows({
  messages,
  cards,
  id,
  name,
  selection,
  viewerPersonId,
  messageActions,
  cardActions,
}: {
  messages: MessageRecord[]
  cards: EventsPage['work_cards']
  id: string
  name: string
  selection: number | undefined
  viewerPersonId: string
  messageActions: Pick<
    React.ComponentProps<typeof Message>,
    'onSelect' | 'onReceipt' | 'onReference' | 'onAttachment' | 'onArtifact' | 'onJump' | 'verify'
  >
  cardActions: Pick<React.ComponentProps<typeof ConversationWork>, 'open' | 'reply'>
}) {
  const { dayKey, dayLabel } = useDisplayTime()
  const displayedWorks = new Set<string>()
  return messages.map((message, index) => {
    const { event, receipt } = message
    const time = messageTime(message)
    const previous = messages[index - 1]
    const sameDay = previous !== undefined && dayKey(time) === dayKey(messageTime(previous))
    const sender = messageSender(message, viewerPersonId)
    const consecutive =
      sameDay && sender !== undefined && sender === messageSender(previous, viewerPersonId)
    return (
      <Fragment key={receipt ? `request/${receipt.requestId}` : `event/${event!.event_id}`}>
        {!sameDay && (
          <div className={styles.dateSeparator} data-frost>
            {dayLabel(time)}
          </div>
        )}
        <Message
          {...message}
          {...messageActions}
          consecutive={consecutive}
          characterId={id}
          viewerPersonId={viewerPersonId}
          name={name}
          selected={event !== undefined && selection === event.event_id}
        />
        {event &&
          (event.work_ids ?? [])
            .filter((workId) => {
              if (cards && !Object.hasOwn(cards, workId)) return false
              if (event.work_card_revisions && !Object.hasOwn(event.work_card_revisions, workId))
                return false
              if (displayedWorks.has(workId)) return false
              displayedWorks.add(workId)
              return true
            })
            .map((workId) => (
              <ConversationWork
                key={workId}
                id={id}
                work={workId}
                card={cards?.[workId]}
                revision={event.work_card_revisions?.[workId]}
                {...cardActions}
              />
            ))}
      </Fragment>
    )
  })
})

export function Conversation({
  connection,
  platform,
  preferences,
  onSettings,
  onPairAgain,
  onBackground,
  roleSwitcher,
}: {
  connection: Connection
  platform: string
  preferences: Preferences
  onSettings(category?: SettingsCategory): void
  onPairAgain(): void
  /** A picture of one's own, chosen from the chat's menu and kept: make it the backdrop. */
  onBackground(id: string): void
  roleSwitcher?: (trigger: React.ReactNode) => React.ReactNode
}) {
  const { t } = useTranslation(['conversation', 'computer', 'common', 'connection'])
  const { t: presenceText } = useTranslation(['presence'])
  const floatingRef = useFloatingInsets()
  const workspace = useWorkspace()
  const active = useSessionActive()
  const id = connection.characterId,
    query = useQueryClient(),
    view = useWorkspace((state) => state.view)
  const target = useWorkspace((state) => state.target)
  const focusMode = useWorkspace((state) => state.focusMode)
  const [soulEditing, setSoulEditing] = useState(false)
  const [soulToolbar, setSoulToolbar] = useState<HTMLDivElement | null>(null)
  const [computerToolbar, setComputerToolbar] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    if (view !== 'about' || focusMode) setSoulEditing(false)
  }, [view, focusMode])
  const { artifact, preview, selectedWork, messageStage } = workspace
  const conversation = workspace.conversationId ?? connection.conversationId
  const draft = useDraft()
  const [dragging, setDragging] = useState(false),
    [mediaError, setMediaError] = useState(''),
    [recording, setRecording] = useState(false)
  const finishRecording = useRef<(() => void) | undefined>(undefined)
  useEffect(() => {
    if (active) void window.yuki.client.selected(id)
  }, [id, active])
  useEffect(() => {
    if (target?.characterId === id && target.conversationId) {
      setAnchor(null)
      workspace.patch({ conversationId: target.conversationId })
      setSelection(undefined)
      setBottom(true)
    }
  }, [id, target])
  const [online, setOnline] = useState<'connecting' | 'online' | 'offline'>('connecting'),
    [connectionProblem, setConnectionProblem] = useState('')
  const [reconnectError, setReconnectError] = useState('')
  const [references, setReferences] = useState<MessageReference[]>([]),
    [selection, setSelection] = useState<number>()
  const [replyWork, setReplyWork] = useState<Work>()
  const currentReferences = useRef<MessageReference[]>([])
  const [search, setSearch] = useState<string | null>(null)
  const palette = useRef<((open: boolean) => void) | null>(null)
  const alive = useRef(true)
  const refresh = useRefresh(id)
  const reconnecting = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [id])
  const list = useRef<HTMLDivElement>(null),
    scrollTop = useRef(0),
    bottom = useRef(true),
    [newMessages, setNewMessages] = useState(false)
  // At the end as last seen, unless something else moved the list since and its scroll event is
  // still on its way: then where the list stands now decides.
  // At the end the app keeps the end in view; away from it, the browser keeps what is being read
  // in place while something above it changes size (a picture loading).
  const setBottom = (value: boolean) => {
    bottom.current = value
    list.current?.style.setProperty('overflow-anchor', value ? 'none' : 'auto')
  }
  const following = (log: HTMLElement) =>
    bottom.current &&
    (!movedByOther(log) || log.scrollHeight - log.scrollTop - log.clientHeight < 64)
  const [anchor, setAnchor] = useState<number | null>(null)
  const [jump, setJump] = useState<MessageReference>()
  const [historyError, setHistoryError] = useState('')
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const earlierBusy = useRef(false)
  const needsEarlier = useRef(false)
  const activeRange = useRef('')
  const prepend = useRef<{ range: string; eventId: string; top: number } | null>(null)
  activeRange.current = `${conversation}/${anchor}`
  const latestSeen = useRef<{ range: string; event: number; generation?: number }>({
    range: '',
    event: 0,
  })
  // Each sent request remembers where its words were typed, the start of its bubble.
  const sentMessages = useRef(new Map<string, DOMRect | undefined>())
  const readonlyGlass = useGlass<HTMLDivElement>({ role: 'field' })
  const liveMessage = useRef<Home['main']>(undefined)
  const evidence = useRef(new Map<string, Activity['evidence']>())
  const home = useQuery({
    ...useSessionReads(),
    queryKey: [id, 'home'],
    queryFn: () => read<Home>(id, { kind: 'home' }),
  })
  const me = useMe(id)
  const administrator = me.data?.is_superuser === true && !hidesPrivateData(me.error)
  const profile = useQuery({
    ...useSessionReads(),
    queryKey: [id, 'character'],
    queryFn: () => read<Profile>(id, { kind: 'character' }),
  })
  const characterStatus = useQuery({
    ...useSessionReads(),
    queryKey: [id, 'character-status'],
    queryFn: () => read<CharacterStatus>(id, { kind: 'character-status' }),
  })
  useEffect(() => {
    if (!profile.data || profile.data.avatar || hidesPrivateData(profile.error)) return
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 128
    const context = canvas.getContext('2d', { colorSpace: 'srgb' })!
    context.beginPath()
    context.arc(64, 64, 64, 0, Math.PI * 2)
    context.clip()
    context.fillStyle = profile.data.accent.light
    context.fillRect(0, 0, 128, 128)
    context.fillStyle = '#fff'
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.font = `600 ${128 * 0.42}px ${getComputedStyle(document.documentElement).fontFamily}`
    const letter =
      [
        ...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(
          profile.data.display_name.trim(),
        ),
      ][0]?.segment.toLocaleUpperCase() ?? ''
    context.fillText(letter, 64, 66)
    const source = profile.data
    canvas.toBlob((blob) => {
      if (blob)
        void blob
          .arrayBuffer()
          .then((buffer) =>
            window.yuki.client.letterDecoration(
              id,
              source.revision,
              source.avatar_revision,
              new Uint8Array(buffer),
            ),
          )
    }, 'image/png')
  }, [id, profile.data, profile.error])
  const events = useHistory(connection, conversation, anchor)
  const [detail, setDetail] = useState<{ requestId?: string; eventId?: number }>()
  const range = {
    requestId: detail?.requestId,
    first:
      events.data?.items[0]?.event_id ??
      (events.data ? events.data.latest_event_id + 1 : Number.MAX_SAFE_INTEGER),
    last: conversation === connection.conversationId ? (anchor ?? Number.MAX_SAFE_INTEGER) : 0,
  }
  const outbox = useQuery({
    queryKey: [id, 'outbox', range],
    queryFn: () => window.yuki.client.outbox(id, range).then(unwrap),
    placeholderData: keepPreviousData,
    gcTime: 0,
  })
  const uploads = useQuery({
    queryKey: [id, 'uploads'],
    queryFn: () => window.yuki.client.uploads(id).then(unwrap),
  })
  const activity = useQuery({
    ...useSessionReads(),
    queryKey: [id, 'activity', conversation],
    queryFn: () => read<Activity>(id, { kind: 'activity', conversationId: conversation }),
  })
  useLayoutEffect(() => {
    const snapshot = prepend.current
    prepend.current = null
    if (snapshot?.range === activeRange.current) {
      const element = list.current,
        article = element?.querySelector<HTMLElement>(
          `article[data-event-id="${snapshot.eventId}"]`,
        )
      if (element && article)
        element.scrollTo({
          top: element.scrollTop + article.getBoundingClientRect().top - snapshot.top,
        })
    }
  })
  useEffect(() => {
    if (view === 'files') {
      workspace.patch({ preview: undefined, inspector: false })
    }
    if (view !== 'chat') workspace.patch({ messageStage: undefined })
  }, [view])
  useEffect(() => {
    if (messageStage && !workspace.inspector && !focusMode)
      workspace.patch({ messageStage: undefined })
  }, [workspace.inspector, focusMode, messageStage])
  useEffect(() => {
    if (target?.characterId === id && target.workId) {
      workspace.patch({
        selectedWork: target.workId,
        messageStage: undefined,
        inspector: true,
        inspectorTab: 'work',
      })
    }
  }, [id, target])
  const accessLost = hidesPrivateData(new ClientProblem(connectionProblem))
  const updateRequired =
    connectionProblem === 'client_upgrade_required' ||
    [events.error, home.error, profile.error].some(
      (error) => error instanceof ClientProblem && error.code === 'client_upgrade_required',
    )
  const serverUpdateRequired =
    connectionProblem === 'server_upgrade_required' ||
    [events.error, home.error, profile.error].some(
      (error) => error instanceof ClientProblem && error.code === 'server_upgrade_required',
    )
  const upgradeNotice = serverUpdateRequired ? (
    <Banner status="failed">
      {problemText('server_upgrade_required')}
      <Button onClick={() => onSettings('connection')}>{t('connection:update.title')}</Button>
    </Banner>
  ) : (
    updateRequired && (
      <Banner status="failed">
        {problemText('client_upgrade_required')}
        <Button onClick={() => onSettings('updates')}>{t('conversation:viewUpdates')}</Button>
      </Banner>
    )
  )
  const eventData = accessLost || hidesPrivateData(events.error) ? undefined : events.data,
    homeData = accessLost || hidesPrivateData(home.error) ? undefined : home.data,
    profileData = accessLost || hidesPrivateData(profile.error) ? undefined : profile.data
  const processing =
    online === 'online' && !activity.error && activity.data?.evidence === 'executing'
  const refreshSubmission = useCallback(() => {
    refresh('outbox', ['uploads'], ['events', conversation, anchor])
  }, [refresh, conversation, anchor])
  const finishVoice = useCallback(() => {
    setRecording(false)
    refreshSubmission()
  }, [refreshSubmission])
  const cancelVoice = useCallback(() => setRecording(false), [])
  const mediaAction = async (work: Promise<unknown>) => {
    try {
      setMediaError('')
      await work
      refreshSubmission()
    } catch (error) {
      setMediaError(error instanceof Error ? error.message : t('conversation:attachFailed'))
    }
  }
  const openAttachment = (source: AttachmentSource) => {
    workspace.patch({
      messageStage: undefined,
      artifact: undefined,
      preview: source,
      inspector: true,
      inspectorTab: 'files',
    })
  }
  const reconnect = useCallback(async () => {
    setReconnectError('')
    try {
      reconnecting.current = true
      unwrap(await window.yuki.client.reconnect(id))
      refreshSubmission()
    } catch (error) {
      setReconnectError(error instanceof Error ? error.message : t('conversation:reconnectFailed'))
    }
  }, [refreshSubmission, id])
  useEffect(() => {
    let active = true
    void window.yuki.client.draft(id).then((result) => {
      if (active && result.ok) {
        const parsed = parseMessage(result.value)
        currentReferences.current = parsed.references
        draft.set(parsed.text)
        setReferences(parsed.references)
      }
    })
    return () => {
      active = false
    }
  }, [id])
  useEffect(
    () =>
      window.yuki.client.onHint((character, kind, data) => {
        if (character !== id || kind === 'connector') return
        if (kind === 'sync' || kind === 'connection') liveMessage.current = undefined
        if (kind === 'connection') {
          const state = data as { state: 'online' | 'offline'; code?: string }
          if (state.state === 'offline') reconnecting.current = true
          setOnline(state.state)
          setConnectionProblem(state.code ?? '')
          if (state.state === 'online') setReconnectError('')
          return
        }
        if (kind !== 'outbox') {
          setOnline('online')
          setReconnectError('')
        }
        if (kind === 'retry-reads') return refresh()
        if (kind === 'sync') {
          const previous = query.getQueryData<SyncHint>([id, 'sync'])
          const snapshot = data as SyncHint
          evidence.current = new Map(
            snapshot.activity.map((item) => [item.conversation_id, item.evidence]),
          )
          query.setQueryData([id, 'sync'], snapshot)
          if (reconnecting.current || !previous) {
            refresh('work', 'steps')
          } else {
            // Roots leaving the active snapshot arrive as sync. A replacement
            // snapshot can also contain other work and step changes.
            const old = new Map(previous.works.map((item) => [item.work_id, item]))
            for (const work of snapshot.works) {
              const prior = old.get(work.work_id)
              if (prior?.revision !== work.revision || prior.steps_token !== work.steps_token)
                refresh(['work', work.work_id], ['steps', work.work_id])
              old.delete(work.work_id)
            }
            for (const workId of old.keys()) refresh(['work', workId], ['steps', workId])
          }
          const replaced =
            snapshot.replacement &&
            !reconnecting.current &&
            previous?.person_id === snapshot.person_id
          reconnecting.current = false
          if (
            replaced &&
            previous &&
            previous.conversations.length === snapshot.conversations.length &&
            previous.conversations.every((entry, index) => {
              const current = snapshot.conversations[index]!
              return (
                entry.conversation_id === current.conversation_id &&
                entry.binding_id === current.binding_id &&
                entry.generation === current.generation &&
                entry.status === current.status &&
                entry.revision === current.revision &&
                entry.latest_event_id === current.latest_event_id
              )
            })
          ) {
            refresh(['home'], 'events', 'character-status')
            return
          }
          refresh(
            'home',
            'me',
            'character',
            'events',
            'reference',
            'outbox',
            'uploads',
            'activity',
            'character-commands',
            'character-status',
            'memory',
            'automations',
            'capabilities',
          )
        } else if (kind === 'conversation') {
          const entry = data as Home['main']
          if (activeRange.current === `${entry.conversation_id}/null`) liveMessage.current = entry
          query.setQueryData<SyncHint>(
            [id, 'sync'],
            (current) =>
              current && {
                ...current,
                conversations: [
                  ...current.conversations.filter(
                    (item) => item.conversation_id !== entry.conversation_id,
                  ),
                  entry,
                ],
              },
          )
          refresh(['home'], conversationReads(entry.conversation_id))
        } else if (kind === 'work' || kind === 'work_steps') {
          const work = data as SyncHint['works'][number]
          const snapshot = query.getQueryData<SyncHint>([id, 'sync'])
          const known = snapshot?.works.find((item) => item.work_id === work.work_id)
          if (kind === 'work' && snapshot)
            query.setQueryData([id, 'sync'], {
              ...snapshot,
              works: [...snapshot.works.filter((item) => item.work_id !== work.work_id), work],
            })
          refresh(['work', work.work_id], ['steps', work.work_id])
          if (kind === 'work') refresh(['character-status'])
          // A new Work can be linked to an event that is already on screen.
          if (kind === 'work' && !known) refresh(['events', conversation, anchor], ['home'])
          else if (
            kind === 'work' &&
            query.getQueryState([id, 'events', conversation, anchor])?.fetchStatus === 'fetching'
          )
            refresh(['events', conversation, anchor])
        } else if (kind === 'work-projection') {
          refresh('home', 'events', 'reference')
        } else if (kind === 'activity') {
          const fact = data as Activity
          const key = [id, 'activity', fact.conversation_id]
          const previous = evidence.current.get(fact.conversation_id)
          evidence.current.set(fact.conversation_id, fact.evidence)
          // Keep the evidence per entry. A step change in another entry
          // cannot change the overall running state on its own.
          if (query.getQueryState(key)?.fetchStatus === 'fetching')
            refresh(['activity', fact.conversation_id])
          else if (query.getQueryState(key)) query.setQueryData(key, fact)
          if (previous !== fact.evidence) refresh(['character-status'])
        } else if (kind === 'outbox' || kind === 'uploads') {
          refreshSubmission()
        } else if (kind === 'character' || kind === 'character-command') {
          refresh(['character'], ['character-commands'], ['character-status'], ['me'])
        } else if (kind === 'computer' || kind === 'computer-command') {
          refresh(['character-status'])
        } else if (kind === 'link-code') {
          refresh(['me'], ['link-code-requests'])
        } else if (kind === 'refresh' || kind === 'commands') {
          // Management data, event associations and child delegations may change
          // outside the active-root snapshot. WorkDetail also follows late receipts.
          refresh(
            'events',
            'reference',
            'me',
            'character-status',
            'memory',
            'automations',
            'capabilities',
          )
        }
      }, id),
    [id, refresh, refreshSubmission, query, conversation, anchor],
  )
  useEffect(() => {
    if (!active) return
    const search = () => palette.current?.(true)
    window.addEventListener('yuki:search', search)
    return () => window.removeEventListener('yuki:search', search)
  }, [active])
  useCommands((command) => {
    if (command === 'focus-composer')
      document
        .querySelector<HTMLTextAreaElement>(`[data-character-session="${id}"] textarea`)
        ?.focus()
    if (command === 'search') palette.current?.(true)
    if (command === 'find' && !soulEditing) {
      if (view === 'chat') setSearch('')
      else palette.current?.(true)
    }
  })
  useLayoutEffect(() => {
    const log = list.current
    if (
      !log ||
      !active ||
      anchor !== null ||
      search !== null ||
      !bottom.current ||
      log.closest('[inert]') ||
      reducedMotion()
    ) {
      log?.querySelectorAll('[data-message-request] [data-liquid]').forEach((surface) => {
        for (const animation of surface.getAnimations()) animation.cancel()
      })
      sentMessages.current.clear()
      liveMessage.current = undefined
      return
    }
    for (const [requestId, origin] of sentMessages.current) {
      const row = log.querySelector(`[data-message-request="${CSS.escape(requestId)}"]`)
      if (!row) continue
      sentMessages.current.delete(requestId)
      // The bubble is measured where it is now; the list glides to its end on the same spring,
      // so together the bubble travels from the composer to its resting place.
      animateBubble(row, true, origin)
      glide(log, 'end')
    }
    const hint = liveMessage.current
    if (!hint || !eventData || eventData.latest_event_id < hint.latest_event_id) return
    liveMessage.current = undefined
    const previous = latestSeen.current
    if (
      hint.conversation_id !== conversation ||
      previous.range !== activeRange.current ||
      previous.generation !== eventData.generation ||
      hint.generation !== eventData.generation ||
      hint.latest_event_id <= previous.event
    )
      return
    const arrival = eventData.items.find((event) => event.event_id === hint.latest_event_id)
    if (arrival?.author_kind === 'yuki') {
      const row = log.querySelector(`[data-event-id="${arrival.event_id}"]`)
      if (row) {
        animateBubble(row, false)
        glide(log, 'end')
      }
    }
  })
  // Rows settling into their size, the room kept for the composer or a narrower window move the
  // end as well: a person at the end stays there. A row growing on its own (a picture that has
  // loaded) is followed on the bubbles' spring; the list itself resized keeps the end at once.
  const attachList = useCallback(
    (log: HTMLDivElement | null) => {
      if (!log) return
      list.current = log
      place(
        log,
        bottom.current && anchor === null ? log.scrollHeight - log.clientHeight : scrollTop.current,
      )
      const sizes = new ResizeObserver((entries) => {
        if (following(log) && anchor === null)
          followEnd(
            log,
            entries.every((entry) => entry.target !== log),
          )
      })
      // Only nearby bubbles need their frost aligned to the window. Fixed backgrounds on
      // distant rows otherwise make Chromium revisit the whole conversation on every scroll.
      const nearby = new IntersectionObserver(
        (entries) => {
          for (const entry of entries)
            entry.target.toggleAttribute('data-offscreen', !entry.isIntersecting)
        },
        { root: log, rootMargin: '200% 0px' },
      )
      const observe = (row: Element) => {
        sizes.observe(row)
        if (row.matches('article')) nearby.observe(row)
      }
      sizes.observe(log)
      for (const row of log.children) observe(row)
      const rows = new MutationObserver((records) => {
        for (const record of records) {
          for (const row of record.removedNodes)
            if (row instanceof Element) {
              sizes.unobserve(row)
              nearby.unobserve(row)
            }
          for (const row of record.addedNodes) if (row instanceof Element) observe(row)
        }
      })
      rows.observe(log, { childList: true })
      return () => {
        stopGlide(log)
        scrollTop.current = log.scrollTop
        list.current = null
        nearby.disconnect()
        sizes.disconnect()
        rows.disconnect()
      }
    },
    [anchor],
  )
  // Rows pushed down by something inserted above them slide there on the bubbles' spring;
  // the offsets add up, so a row pushed twice in a row still lands exactly.
  const rowTops = useRef(new WeakMap<Element, { top: number; screen: number }>())
  useLayoutEffect(() => {
    const log = list.current
    if (!log) return
    const follow = following(log) && anchor === null && !reducedMotion()
    // Measured from the list's first row, so the room kept above it (a notice coming or going,
    // with no render of its own) is not taken for rows being pushed.
    // A row whose place on screen is unchanged was not pushed: something above it changed size
    // and the list's end held it where it was.
    const origin = (log.firstElementChild as HTMLElement).offsetTop
    for (const row of [...log.children].slice(-8) as HTMLElement[]) {
      const previous = rowTops.current.get(row),
        before = previous?.top,
        now = row.offsetTop - origin,
        screen = row.offsetTop - log.scrollTop
      rowTops.current.set(row, { top: now, screen })
      if (
        !follow ||
        before === undefined ||
        before === now ||
        Math.abs(now - before) > 400 ||
        Math.abs(screen - previous!.screen) < 1
      )
        continue
      const samples = sampleSpring(springs.bubble),
        last = samples.length - 1
      row.animate(
        samples.map(({ value }, index) => ({
          offset: index / last,
          translate: `0 ${((before - now) * (1 - value)).toFixed(2)}px`,
        })),
        // Held at its first frame until it starts: a compositor that starts it a frame late
        // would otherwise show the row at its new place for that frame, then jump back.
        { duration: (last * 1000) / 60, easing: 'linear', composite: 'add', fill: 'backwards' },
      )
    }
  })
  // The processing note has its own place below the last message, in the room kept above the
  // composer: it fades in and out there, so it never moves the list or anything in it, and a
  // send scrolls once.
  const [noteShown, setNoteShown] = useState(processing)
  const note = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (processing) setNoteShown(true)
  }, [processing])
  useLayoutEffect(() => {
    const row = note.current
    if (!row) return
    if (reducedMotion()) return processing ? undefined : setNoteShown(false)
    // A new note fades in from nothing; starting again mid-fade carries on from where it is.
    const from = row.dataset.shown === undefined ? 0 : parseFloat(getComputedStyle(row).opacity),
      to = processing ? 1 : 0
    row.dataset.shown = ''
    for (const animation of row.getAnimations()) animation.cancel()
    if (from === to && processing) return
    const samples = sampleSpring(processing ? springs.emerge : springs.withdraw),
      last = samples.length - 1
    const fade = row.animate(
      samples.map(({ value }, index) => {
        const opacity = Math.min(1, Math.max(0, from + (to - from) * value))
        return { offset: index / last, opacity, transform: `translateY(${(1 - opacity) * 6}px)` }
      }),
      // 'both': before it starts it holds its first frame, so the note never flashes opaque.
      { duration: (last * 1000) / 60, easing: 'linear', fill: 'both' },
    )
    if (!processing)
      void fade.finished.then(
        () => setNoteShown(false),
        () => {},
      )
  }, [processing, noteShown])
  useEffect(() => {
    const range = `${conversation}/${anchor}`
    const last = events.data?.items.at(-1)?.event_id ?? 0
    const previous = latestSeen.current
    latestSeen.current = { range, event: last, generation: events.data?.generation }
    if ((list.current ? following(list.current) : bottom.current) && anchor === null) {
      // A later message in the same conversation arrives; opening one only lands at its end.
      const arriving = previous.range === range && previous.event > 0 && last > previous.event
      requestAnimationFrame(() => {
        const log = list.current
        if (log) followEnd(log, arriving)
      })
      setNewMessages(false)
    } else if (previous.range === range && previous.event > 0 && last > previous.event) {
      setNewMessages(true)
    }
  }, [events.data, outbox.data, conversation, anchor])
  useEffect(() => {
    if (!jump || jump.conversationId !== conversation || !events.data) return
    const original = events.data.items.find((item) => item.event_id === jump.eventId)
    if (original) {
      requestAnimationFrame(() => {
        list.current
          ?.querySelector<HTMLElement>(`[data-event-id="${jump.eventId}"]`)
          ?.scrollIntoView({ block: 'center' })
      })
      setSelection(jump.eventId)
    } else setHistoryError(t('conversation:referenceUnreadable'))
    setJump(undefined)
  }, [jump, conversation, events.data, t])
  useEffect(() => {
    const accent = profileData?.accent
    // A Yuki left at the backend's default accent has chosen none: the window keeps the system's
    // blue (meniscus-glass's), as a Mac app follows the system's accent.
    if (
      !active ||
      !accent ||
      (accent.light.toLowerCase() === '#3a6bd6' && accent.dark.toLowerCase() === '#7fa4ff')
    )
      return
    const root = document.documentElement
    const update = () =>
      root.style.setProperty('--accent', root.dataset.theme === 'dark' ? accent.dark : accent.light)
    update()
    const observer = new MutationObserver(update)
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
    return () => {
      observer.disconnect()
      root.style.removeProperty('--accent')
    }
  }, [profileData?.accent, preferences.theme, active])
  const choose = (next: string) =>
    requestNavigation(() => {
      needsEarlier.current = false
      setAnchor(null)
      setHistoryError('')
      setNewMessages(false)
      workspace.patch({ conversationId: next })
      setSelection(undefined)
      setBottom(true)
      workspace.setView('chat')
    })
  const updateDraft = (value: string) => {
    draft.set(value)
    void window.yuki.client.draft(id, referencedMessage(currentReferences.current, value))
  }
  const updateReferences = (next: MessageReference[]) => {
    currentReferences.current = next
    setReferences(next)
    void window.yuki.client.draft(id, referencedMessage(next, draft.get()))
  }
  const addReference = (event: PublicEvent) => {
    setReplyWork(undefined)
    if (
      !currentReferences.current.some(
        (item) => item.conversationId === event.conversation_id && item.eventId === event.event_id,
      )
    )
      updateReferences([
        ...currentReferences.current,
        { conversationId: event.conversation_id, eventId: event.event_id },
      ])
    choose(connection.conversationId)
  }
  const send = async () => {
    const field = list.current?.parentElement?.querySelector<HTMLTextAreaElement>(
      '[data-region="composer"] textarea',
    )
    const origin = field?.getBoundingClientRect()
    const submittedDraft = draft.get()
    const sentReferences = currentReferences.current
    const text = referencedMessage(sentReferences, submittedDraft)
    const receipt = unwrap(
      await window.yuki.client.send(
        id,
        text,
        uploads.data?.map((item) => item.requestId),
      ),
    )
    sentMessages.current.set(receipt.requestId, origin)
    if (draft.get() === submittedDraft) {
      if (field && !reducedMotion()) releaseDraft(field)
      draft.set('')
    }
    updateReferences(currentReferences.current.filter((item) => !sentReferences.includes(item)))
    setBottom(true)
    refreshSubmission()
  }
  const more = async () => {
    if (earlierBusy.current || !eventData?.has_more || events.isFetching) return
    needsEarlier.current = false
    const range = activeRange.current,
      article = list.current?.querySelector<HTMLElement>('article[data-event-id]'),
      snapshot = article
        ? {
            range,
            eventId: article.dataset.eventId!,
            top: article.getBoundingClientRect().top,
          }
        : null
    earlierBusy.current = true
    setLoadingEarlier(true)
    setHistoryError('')
    try {
      const page = await events.earlier(eventData)
      const entry = query.getQueryCache().get<EventsPage>(hashKey(events.key))!
      if (entry.state.fetchStatus !== 'idle' || entry.state.data !== eventData) {
        // Settle older Query delivery before reading the expanded range.
        await entry.cancel({ revert: true })
        await entry.fetch(undefined, { cancelRefetch: false })
      } else query.setQueryData(events.key, page)
      if (activeRange.current === range) prepend.current = snapshot
    } catch (error) {
      if (activeRange.current === range)
        setHistoryError(error instanceof Error ? error.message : t('conversation:earlierFailed'))
    } finally {
      earlierBusy.current = false
      setLoadingEarlier(false)
    }
  }
  useEffect(() => {
    if (needsEarlier.current && !events.isFetching) void more()
  })
  const applyJump = (reference: MessageReference, event: PublicEvent, stage = false) => {
    if (!alive.current) return false
    if (
      reference.conversationId !== conversation ||
      !eventData?.items.some((item) => item.event_id === reference.eventId)
    ) {
      setAnchor(reference.eventId + 1)
      workspace.patch({ conversationId: reference.conversationId })
    }
    setSearch(null)
    setBottom(false)
    setJump(reference)
    workspace.setView('chat')
    workspace.patch({ messageStage: stage ? reference : undefined })
    if (stage) {
      query.setQueryData([id, 'reference', reference.conversationId, reference.eventId], event)
      workspace.patch({ inspector: true, focusMode: true })
    }
    return true
  }
  const exactMessage = async (reference: MessageReference) => {
    const page = await read<EventsPage>(id, {
      kind: 'events',
      conversationId: reference.conversationId,
      after: reference.eventId - 1,
      limit: 1,
    })
    const event = page.items.find(
      (item) =>
        item.event_id === reference.eventId && item.conversation_id === reference.conversationId,
    )
    if (!event) {
      query.setQueriesData<EventsPage>(
        {
          predicate: (item) =>
            item.queryKey[0] === id &&
            item.queryKey[1] === 'events' &&
            item.queryKey[2] === reference.conversationId,
        },
        (previous) =>
          previous
            ? {
                ...previous,
                items: previous.items.filter((item) => item.event_id !== reference.eventId),
              }
            : previous,
      )
      query.setQueryData([id, 'reference', reference.conversationId, reference.eventId], null)
      throw new Error(t('conversation:referenceUnreadable'))
    }
    return event
  }
  const jumpTo = async (reference: MessageReference) => {
    setHistoryError('')
    try {
      return applyJump(reference, await exactMessage(reference))
    } catch (error) {
      setHistoryError(
        error instanceof Error ? error.message : t('conversation:referenceUnreadable'),
      )
      return false
    }
  }
  const name = profileData?.display_name ?? connection.name,
    isMain = conversation === connection.conversationId
  const inspectorTab = workspace.inspectorTab
  const openWork = (workId: string) => {
    workspace.patch({
      selectedWork: workId,
      messageStage: undefined,
      inspector: true,
      inspectorTab: 'work',
    })
  }
  const openArtifact = (source: ArtifactSource) => {
    workspace.patch({
      messageStage: undefined,
      artifact: source,
      preview: undefined,
      inspector: true,
      inspectorTab: 'files',
    })
  }
  const selectArtifact = (source: ArtifactSource) => {
    workspace.patch({
      artifact: source,
      preview: undefined,
      messageStage: undefined,
      inspectorTab: 'files',
    })
  }
  const answerWork = (work: Work) => {
    setReplyWork(work)
    choose(connection.conversationId)
    workspace.patch({ inspector: false, focusMode: false })
  }
  // What a message does, the same functions on every render, so that a message renders again only
  // when what it shows changes: a panel or menu opening, a page's state or the workspace's layout
  // changing renders the conversation, never each of its hundreds of loaded messages again.
  const latest = useRef({
    jumpTo,
    addReference,
    openAttachment,
    openArtifact,
    refreshSubmission,
    openWork,
    answerWork,
  })
  useLayoutEffect(() => {
    latest.current = {
      jumpTo,
      addReference,
      openAttachment,
      openArtifact,
      refreshSubmission,
      openWork,
      answerWork,
    }
  })
  const cardActions = useMemo(
    () => ({
      open: (workId: string) => latest.current.openWork(workId),
      reply: (work: Work) => latest.current.answerWork(work),
    }),
    [],
  )
  const messageActions = useMemo(
    () => ({
      onReceipt: setDetail,
      onSelect: (event: PublicEvent) => setSelection(event.event_id),
      onReference: (event: PublicEvent) => latest.current.addReference(event),
      onAttachment: (source: AttachmentSource) => latest.current.openAttachment(source),
      onArtifact: (source: ArtifactSource) => latest.current.openArtifact(source),
      onJump: (reference: MessageReference) => void latest.current.jumpTo(reference),
      verify: async (requestId: string) => {
        unwrap(await window.yuki.client.verify(id, requestId))
        latest.current.refreshSubmission()
      },
    }),
    [id],
  )
  const entry = homeData?.entries.find((item) => item.conversation_id === conversation)
  const filtering = search !== null
  const searchable = useMemo(
    () =>
      filtering
        ? eventData?.items.map((item) =>
            (interactionText(t, name, item) ?? item.content).toLocaleLowerCase(),
          )
        : undefined,
    [eventData?.items, filtering, t, name],
  )
  const { visible, messages } = useMemo(() => {
    const receipts = new Map<number, Receipt>()
    const pending: MessageRecord[] = []
    for (const item of outbox.data ?? []) {
      const eventId = item.eventId ?? eventData?.linked[item.requestId]
      if (eventId !== undefined && !receipts.has(eventId)) receipts.set(eventId, item)
      if (
        isMain &&
        (eventId
          ? anchor === null && eventData && eventId > eventData.latest_event_id
          : item.state !== 'result' || item.problem)
      )
        pending.push({ receipt: item })
    }
    const needle = search?.toLocaleLowerCase()
    const items = eventData?.items ?? []
    const visible =
      needle && searchable ? items.filter((_, index) => searchable[index]!.includes(needle)) : items
    const messages: MessageRecord[] = [
      ...visible.map((event) => ({ event, receipt: receipts.get(event.event_id) })),
      ...pending,
    ]
    return { visible, messages }
  }, [outbox.data, isMain, anchor, eventData, search, searchable])
  // A local receipt belongs to the original request, independently of the history page.
  // Another device can only open an event from the authorized conversation.
  const selectedReceipt = detail?.requestId
    ? outbox.data?.find((item) => item.requestId === detail.requestId)
    : undefined
  const showReceipt =
    active &&
    isMain &&
    view === 'chat' &&
    !accessLost &&
    !hidesPrivateData(events.error) &&
    !hidesPrivateData(outbox.error) &&
    detail &&
    (detail.requestId
      ? !!selectedReceipt
      : visible.some((event) => event.event_id === detail.eventId))
  useEffect(() => {
    if (detail && !showReceipt) setDetail(undefined)
  }, [detail, showReceipt])
  const presence = characterPresence(
    presenceText,
    online,
    accessLost || hidesPrivateData(characterStatus.error) ? undefined : characterStatus.data,
  )
  const visuals = useMemo(
    () => ({
      id,
      name,
      profile: profileData,
      presence: { color: presence.color, text: presence.text },
    }),
    [id, name, profileData, presence.color, presence.text],
  )
  const paletteNavigate = (run: () => void) => {
    palette.current?.(false)
    requestNavigation(() => {
      if (alive.current) run()
    })
  }
  const pickLoaded = async (item: LoadedItem, stage: boolean) => {
    if (item.kind === 'message') {
      const reference = { conversationId: item.conversationId, eventId: item.event.event_id }
      const event = await exactMessage(reference)
      if (alive.current) paletteNavigate(() => applyJump(reference, event, stage))
    } else if (item.kind === 'work')
      paletteNavigate(() => {
        workspace.setView(stage ? 'chat' : 'works')
        openWork(item.work.work_id)
        if (stage) workspace.patch({ focusMode: true })
      })
    else
      paletteNavigate(() => {
        workspace.setView(stage ? 'chat' : 'files')
        if (stage) {
          openArtifact(item.source)
          workspace.patch({ focusMode: true })
        } else selectArtifact(item.source)
      })
  }
  const paletteCommands: PaletteCommand[] = [
    ...(['chat', 'works', 'files', 'about'] as const).map((view) => ({
      id: `command/${view}`,
      title: t(`conversation:command.${view}`, { name }),
      run: () =>
        paletteNavigate(() =>
          view === 'chat' ? choose(connection.conversationId) : workspace.setView(view),
        ),
    })),
    {
      id: 'command/inspector',
      title: t('conversation:command.inspector'),
      run: () =>
        paletteNavigate(() =>
          window.dispatchEvent(new CustomEvent('yuki:command', { detail: 'inspector' })),
        ),
    },
    {
      id: 'command/sidebar',
      title: t('conversation:command.sidebar'),
      run: () =>
        paletteNavigate(() =>
          window.dispatchEvent(new CustomEvent('yuki:command', { detail: 'sidebar' })),
        ),
    },
    {
      id: 'command/stage',
      title: t('conversation:command.stage'),
      run: () => paletteNavigate(() => workspace.toggle('focusMode')),
    },
    {
      id: 'command/settings',
      title: t('conversation:command.settings'),
      run: () => paletteNavigate(onSettings),
    },
    {
      id: 'command/agent',
      title: t('conversation:command.agent'),
      run: () => paletteNavigate(() => onSettings('computer')),
    },
    ...(!accessLost && administrator
      ? [
          {
            id: 'command/computer',
            title: t('conversation:command.computer', { name }),
            run: (stage: boolean) =>
              paletteNavigate(() => {
                workspace.setView('computer')
                if (stage) workspace.patch({ focusMode: true, inspector: true })
              }),
          },
          {
            id: 'command/wake',
            title: t('conversation:command.wake', { name }),
            run: (stage: boolean) =>
              paletteNavigate(() => {
                workspace.setView('computer')
                if (stage) workspace.patch({ focusMode: true, inspector: true })
                void window.yuki.client
                  .computerCommand(id, { action: 'wake' })
                  .then(unwrap)
                  .then((result) => {
                    if (alive.current && (result.problem || result.state !== 'result'))
                      setMediaError(
                        result.state !== 'result'
                          ? t('conversation:wakeUnconfirmed')
                          : problemText(result.problem!),
                      )
                  })
                  .catch((error) => {
                    if (alive.current)
                      setMediaError(
                        error instanceof Error ? error.message : t('conversation:wakeNotConfirmed'),
                      )
                  })
              }),
          },
        ]
      : []),
  ]
  return (
    <CharacterVisuals.Provider value={visuals}>
      <Workspace
        mainConversation={isMain}
        onChat={() => choose(connection.conversationId)}
        toolbar={
          soulEditing && administrator && view === 'about' && !focusMode ? (
            <div className={styles.soulToolbar} ref={setSoulToolbar} />
          ) : undefined
        }
        toolbarTitle={
          view === 'computer' && !focusMode && !accessLost ? (
            <div className={styles.computerToolbar} ref={setComputerToolbar}>
              <span className={styles.computerToolbarFallback}>
                {t('computer:computerOf', { name })}
              </span>
            </div>
          ) : undefined
        }
        roleSwitcher={roleSwitcher?.(
          <PresenceCard
            name={name}
            status={presence.text}
            color={presence.color}
            avatar={<CharacterAvatar />}
          />,
        )}
        name={name}
        avatar={<CharacterAvatar />}
        status={presence.text}
        presence={presence.color}
        platform={platform}
        inspectorTitle={
          messageStage && view === 'chat' ? t('conversation:originalMessage') : undefined
        }
        onSettings={onSettings}
        entries={
          <>
            {homeData?.entries
              .filter((item) => item.conversation_id !== connection.conversationId)
              .map((item) => (
                <SidebarItem
                  key={item.conversation_id}
                  icon={<MessageCircle size={16} />}
                  selected={view === 'chat' && item.conversation_id === conversation}
                  onClick={() =>
                    requestNavigation(() => {
                      choose(item.conversation_id)
                    })
                  }
                >
                  {t('conversation:privateChat', {
                    platform: item.platform.toUpperCase(),
                    name: item.display_name,
                  })}
                </SidebarItem>
              ))}
          </>
        }
        inspector={
          inspectorTab === 'computer' &&
          !(messageStage && view === 'chat') &&
          !accessLost &&
          administrator ? (
            focusMode ? (
              <Computer key={id} connection={connection} name={name} work={openWork} />
            ) : (
              <ComputerInspector
                key={id}
                id={id}
                work={openWork}
                preview={
                  view !== 'computer' ? (
                    <Computer
                      connection={connection}
                      name={name}
                      work={openWork}
                      compact={{
                        expand: () =>
                          requestNavigation(() =>
                            workspace.patch({ inspector: true, focusMode: true }),
                          ),
                      }}
                    />
                  ) : undefined
                }
              />
            )
          ) : messageStage && view === 'chat' && !accessLost ? (
            <MessageStage
              id={id}
              reference={messageStage}
              render={(event) => (
                <Message
                  {...messageActions}
                  characterId={id}
                  viewerPersonId={connection.personId}
                  event={event}
                  name={name}
                  selected={false}
                  consecutive={false}
                />
              )}
            />
          ) : inspectorTab === 'files' && artifact && !accessLost ? (
            <ArtifactInspector
              key={`${artifact.artifactId}/${artifact.version}`}
              id={id}
              source={artifact}
              library={() => workspace.setView('files')}
            />
          ) : inspectorTab === 'work' && selectedWork && !accessLost ? (
            <WorkDetail
              key={selectedWork}
              id={id}
              platform={platform}
              workId={selectedWork}
              open={openWork}
              replyInChat={answerWork}
              commandEnter={preferences.sendKey === 'command-enter'}
              artifact={openArtifact}
              computer={() => {
                requestNavigation(() => {
                  workspace.setView('computer')
                  workspace.patch({ inspector: true, focusMode: true })
                })
              }}
            />
          ) : inspectorTab === 'files' && preview && !accessLost ? (
            <AttachmentPreview
              id={id}
              source={preview}
              close={() => workspace.patch({ preview: undefined })}
            />
          ) : inspectorTab === 'files' ? (
            <div className={styles.inspector} data-frost>
              <h3>{t('conversation:noFile')}</h3>
              <p>{t('conversation:noFileDescription')}</p>
              <Button onClick={() => workspace.setView('files')}>
                {t('conversation:openFiles')}
              </Button>
            </div>
          ) : (
            <div className={styles.inspector} data-frost>
              <h3>{t('conversation:noWork')}</h3>
              <p>{t('conversation:noWorkDescription')}</p>
              <Button onClick={() => workspace.setView('works')}>
                {t('conversation:openWorks')}
              </Button>
              {outbox.data
                ?.filter((item) => item.state !== 'result' || item.problem)
                .map((item) => (
                  <Pending
                    key={item.requestId}
                    item={item}
                    verify={async () => {
                      unwrap(await window.yuki.client.verify(id, item.requestId))
                      refreshSubmission()
                    }}
                  />
                ))}
            </div>
          )
        }
      >
        {view !== 'chat' && !focusMode && upgradeNotice}
        {mediaError && view !== 'chat' && <Banner status="failed">{mediaError}</Banner>}
        {view === 'computer' && !focusMode ? (
          accessLost ? (
            <Banner status="failed">{problemText(connectionProblem)}</Banner>
          ) : (
            <Computer
              key={id}
              connection={connection}
              name={name}
              work={openWork}
              toolbar={computerToolbar}
            />
          )
        ) : view === 'local' && !focusMode ? (
          accessLost ? (
            <Banner status="failed">{problemText(connectionProblem)}</Banner>
          ) : (
            <LocalComputer connection={connection} openSettings={() => onSettings('computer')} />
          )
        ) : view === 'files' && !focusMode ? (
          accessLost ? (
            <Banner status="failed">{problemText(connectionProblem)}</Banner>
          ) : (
            <Files
              id={id}
              initial={artifact}
              onSelect={selectArtifact}
              jump={(ref) => void jumpTo(ref)}
              work={openWork}
            />
          )
        ) : view === 'works' && !focusMode ? (
          accessLost ? (
            <Banner status="failed">{problemText(connectionProblem)}</Banner>
          ) : (
            <WorkList id={id} selected={selectedWork} open={openWork} />
          )
        ) : view === 'about' && !focusMode ? (
          accessLost ? (
            <Banner status="failed">{problemText(connectionProblem)}</Banner>
          ) : profileData ? (
            soulEditing && administrator ? (
              <SoulEditor
                key={id}
                id={id}
                name={name}
                platform={platform}
                back={() => setSoulEditing(false)}
                toolbar={soulToolbar}
              />
            ) : (
              <About
                key={id}
                id={id}
                server={connection.baseUrl}
                profile={profileData}
                jump={jumpTo}
                editSoul={() => setSoulEditing(true)}
              />
            )
          ) : (
            <EmptyState heading={name}>{profile.error?.message ?? t('common:reading')}</EmptyState>
          )
        ) : (
          <div
            ref={floatingRef}
            className={styles.chat}
            onContextMenu={(click) => {
              // Only its empty space: messages, controls and the composer have menus of their own.
              if (
                click.defaultPrevented ||
                (click.target as HTMLElement).closest(
                  'article, a, button, input, textarea, [contenteditable], [data-glass]',
                )
              )
                return
              click.preventDefault()
              void (async () => {
                if (!unwrap(await window.yuki.backgrounds.menu())) return
                const picture = unwrap(await window.yuki.backgrounds.pick())
                if (!picture) return
                onBackground(await importBackdrop(picture.bytes))
              })().catch((error: unknown) =>
                setMediaError(
                  error instanceof ClientProblem ? error.message : problemText('unsupported_image'),
                ),
              )
            }}
            onDragOver={(event) => {
              if (isMain && event.dataTransfer.types.includes('Files')) {
                event.preventDefault()
                setDragging(true)
              }
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false)
            }}
            onDrop={(event) => {
              event.preventDefault()
              setDragging(false)
              if (isMain)
                void mediaAction(
                  window.yuki.client.drop(id, Array.from(event.dataTransfer.files)).then(unwrap),
                )
            }}
          >
            {dragging && <div className={mediaStyles.drop}>{t('conversation:dropToAttach')}</div>}
            <div className={styles.notices} data-floating-notices>
              {upgradeNotice}
              {mediaError && <Banner status="failed">{mediaError}</Banner>}
              {historyError && <Banner status="failed">{historyError}</Banner>}
              {!updateRequired &&
                (online !== 'online' ||
                  events.error ||
                  home.error ||
                  profile.error ||
                  reconnectError) && (
                  <Banner
                    status={
                      reconnectError || events.error || home.error || profile.error
                        ? 'failed'
                        : 'offline'
                    }
                  >
                    {reconnectError ||
                      (events.error ?? home.error ?? profile.error)?.message ||
                      (connectionProblem
                        ? problemText(connectionProblem)
                        : t('conversation:connecting'))}
                    <Button onClick={() => void reconnect()}>{t('conversation:reconnect')}</Button>
                    {(events.error || home.error || profile.error) && (
                      <Button onClick={onPairAgain}>{t('conversation:pairAgain')}</Button>
                    )}
                  </Banner>
                )}
              {search !== null && (
                <div className={styles.search}>
                  <SearchField
                    className={styles.searchField}
                    autoFocus
                    aria-label={t('conversation:search')}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') setSearch(null)
                    }}
                  />
                  <Button onClick={() => setSearch(null)}>{t('common:action.done')}</Button>
                  <small>{t('conversation:searchScope')}</small>
                </div>
              )}
            </div>
            <div
              className={styles.messages}
              role="log"
              aria-label={t('conversation:messages')}
              aria-live="polite"
              ref={attachList}
              onScroll={(event) => {
                const node = event.currentTarget
                // The app keeping the end in view is not the person leaving it.
                if (movedByApp(node)) return
                observeOtherScroll(node)
                setBottom(node.scrollHeight - node.scrollTop - node.clientHeight < 64)
                needsEarlier.current = node.scrollTop < 48 && !bottom.current
                if (needsEarlier.current) void more()
              }}
            >
              {eventData?.has_more && (
                <Button loading={loadingEarlier} onClick={() => void more()}>
                  {t('conversation:loadEarlier')}
                </Button>
              )}
              {eventData && !eventData.has_more && messages.length > 0 && search === null && (
                <header className={styles.conversationIntroduction} data-frost>
                  <CharacterAvatar size={26} />
                  <h2>{name}</h2>
                  <p>
                    {isMain
                      ? t('conversation:desktopChat')
                      : `${entry?.platform.toUpperCase() ?? ''} · ${entry?.display_name ?? ''}`}
                  </p>
                </header>
              )}
              {eventData && !events.isPending && !messages.length && (
                <div className={styles.emptyConversation}>
                  <CharacterAvatar size={120} />
                  <h2>{t('conversation:emptyTitle', { name })}</h2>
                  <p>{t('conversation:emptyDescription')}</p>
                </div>
              )}
              <MessageRows
                messages={messages}
                cards={eventData?.work_cards}
                id={id}
                name={name}
                selection={selection}
                viewerPersonId={connection.personId}
                messageActions={messageActions}
                cardActions={cardActions}
              />
              <div className={styles.noteSlot}>
                {noteShown && (
                  <div
                    ref={note}
                    data-processing=""
                    className={`${styles.message} ${styles.processing}`}
                    role="status"
                  >
                    <CharacterAvatar size={22} />
                    <MessageBubble>
                      <span className={styles.waitDots} aria-hidden="true">
                        <i />
                        <i />
                        <i />
                      </span>
                      <span>{t('conversation:processing', { name })}</span>
                    </MessageBubble>
                  </div>
                )}
              </div>
            </div>
            {(newMessages || anchor !== null) && (
              <NewMessagesPill
                className={styles.newMessages}
                onClick={() => {
                  if (anchor !== null) setAnchor(null)
                  setBottom(true)
                  list.current?.scrollTo({ top: list.current.scrollHeight, behavior: 'smooth' })
                  setNewMessages(false)
                }}
              >
                {t(anchor !== null ? 'conversation:backToLatest' : 'conversation:newMessages')}
              </NewMessagesPill>
            )}
            {isMain && replyWork ? (
              <WorkReply
                key={replyWork.work_id}
                id={id}
                platform={platform}
                work={replyWork}
                done={() =>
                  refresh(
                    ['work', replyWork.work_id],
                    ['steps', replyWork.work_id],
                    ['events', conversation, anchor],
                  )
                }
                close={() => setReplyWork(undefined)}
                commandEnter={preferences.sendKey === 'command-enter'}
                question={
                  replyWork.waiting_question
                    ? {
                        conversationId: replyWork.waiting_question.conversation_id,
                        eventId: replyWork.waiting_question.event_id,
                      }
                    : undefined
                }
              />
            ) : isMain ? (
              <DraftField draft={draft}>
                {(text) => (
                  <Composer
                    name={name}
                    platform={platform}
                    draft={text}
                    onDraft={updateDraft}
                    onSubmit={send}
                    hasContent={references.length > 0 || !!uploads.data?.length}
                    blocked={recording || uploads.data?.some((item) => item.state !== 'ready')}
                    commandEnter={preferences.sendKey === 'command-enter'}
                    onAttach={() => void mediaAction(window.yuki.client.attach(id).then(unwrap))}
                    onPasteFiles={(files) =>
                      void mediaAction(window.yuki.client.pasteFiles(id, files).then(unwrap))
                    }
                    onPasteText={(text) =>
                      void mediaAction(window.yuki.client.pasteText(id, text).then(unwrap))
                    }
                    onRecord={() => (recording ? finishRecording.current?.() : setRecording(true))}
                  >
                    <DraftAttachments
                      id={id}
                      items={uploads.data ?? []}
                      refresh={() => refresh(['uploads'])}
                    />
                    {recording && (
                      <VoiceRecorder
                        id={id}
                        done={finishVoice}
                        cancel={cancelVoice}
                        finish={finishRecording}
                      />
                    )}
                    {references.map((reference, index) => (
                      <div
                        key={`${reference.conversationId}/${reference.eventId}/${index}`}
                        className={styles.reference}
                      >
                        <Reference
                          name={name}
                          id={id}
                          conversation={reference.conversationId}
                          eventId={reference.eventId}
                          onJump={(ref) => void jumpTo(ref)}
                        />
                        <IconButton
                          label={t('conversation:removeReference')}
                          onClick={() =>
                            updateReferences(
                              currentReferences.current.filter((item) => item !== reference),
                            )
                          }
                        >
                          <X size={14} />
                        </IconButton>
                      </div>
                    ))}
                  </Composer>
                )}
              </DraftField>
            ) : (
              <div
                ref={readonlyGlass.ref}
                data-glass="composer"
                className={styles.readonly}
                data-floating-footer
              >
                <p>
                  {t('conversation:readonly', {
                    platform: entry?.platform.toUpperCase() ?? '',
                    name,
                  })}
                </p>
                <Button
                  disabled={!visible.length}
                  onClick={() => {
                    const event =
                      visible.find((item) => item.event_id === selection) ?? visible.at(-1)
                    if (event) {
                      addReference(event)
                    }
                  }}
                >
                  {t('conversation:mentionInDesktop')}
                </Button>
              </div>
            )}
          </div>
        )}
      </Workspace>
      {showReceipt && (
        <MessageReceipt
          connection={connection}
          receipt={selectedReceipt}
          eventId={
            detail.eventId ??
            selectedReceipt?.eventId ??
            (selectedReceipt && eventData?.linked[selectedReceipt.requestId])
          }
          events={eventData?.items ?? []}
          close={() => setDetail(undefined)}
          jump={messageActions.onJump}
          open={openWork}
        />
      )}
      {active && !accessLost && (
        <PaletteHost
          name={name}
          character={id}
          commands={paletteCommands}
          pick={pickLoaded}
          ref={palette}
        />
      )}
    </CharacterVisuals.Provider>
  )
}

function MessageStage({
  id,
  reference,
  render,
}: {
  id: string
  reference: MessageReference
  render(event: PublicEvent): React.ReactNode
}) {
  const { t } = useTranslation(['conversation'])
  const event = useQuery({
    ...useSessionReads(),
    queryKey: [id, 'reference', reference.conversationId, reference.eventId],
    staleTime: Infinity,
    queryFn: async () => {
      const page = await read<EventsPage>(id, {
        kind: 'events',
        conversationId: reference.conversationId,
        after: reference.eventId - 1,
        limit: 1,
      })
      return page.items.find((item) => item.event_id === reference.eventId) ?? null
    },
  })
  return (
    <section aria-label={t('conversation:originalMessageStage')}>
      <h2 className={styles.stageTitle}>{t('conversation:originalMessage')}</h2>
      {event.isPending ? (
        <p>{t('conversation:readingOriginal')}</p>
      ) : event.error || !event.data ? (
        <Banner status="failed">{t('conversation:referenceUnreadable')}</Banner>
      ) : (
        render(event.data)
      )}
    </section>
  )
}

// A sent message shows its request's state only when the person may need to act on it: kept
// offline, unconfirmed, or stopped by a problem. Sending, accepted and finished pass silently.
const needsAttention = (item: Receipt) =>
  !!item.problem || ((item.state === 'submitted' || item.state === 'draft') && !item.sending)

function Pending({ item, verify }: { item: Receipt; verify(): Promise<void> }) {
  const { t } = useTranslation(['conversation'])
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const label = item.problem
    ? problemText(item.problem)
    : t(
        item.state === 'draft'
          ? item.sending
            ? 'conversation:receipt.sending'
            : 'conversation:receipt.whenOnline'
          : item.state === 'submitted'
            ? 'conversation:receipt.unconfirmed'
            : item.state === 'accepted'
              ? 'conversation:receipt.accepted'
              : 'conversation:receipt.result',
      )
  return (
    <div className={styles.pending} data-problem={item.problem ? '' : undefined}>
      <span>{label}</span>
      {item.state !== 'result' && !item.sending && (
        <Button
          loading={busy}
          onClick={() => {
            setBusy(true)
            void verify()
              .catch((error) => setError(error.message))
              .finally(() => setBusy(false))
          }}
        >
          {t('conversation:check')}
        </Button>
      )}
      {error && <span>{error}</span>}
    </div>
  )
}

// A message of stickers alone shows them as stickers: its content is nothing but their name
// ("[表情: 开心]"), which the server also sends as its text.
const stickerName = (t: TFunction<['conversation']>, event: PublicEvent | undefined) => {
  if (!event?.attachments.length) return undefined
  if (!event.attachments.every((attachment) => attachment.sticker)) return undefined
  const name = event.content.trim().match(/^\[表情(?::\s*(.+))?\]$/)
  if (!name) return undefined
  return name[1] ? t('conversation:stickerNamed', { name: name[1] }) : t('conversation:sticker')
}

function MessageBubble({ children }: { children: React.ReactNode }) {
  return (
    <div className={`${styles.bubble} ${glassStyles.root}`}>
      <ConversationGlass kind="bubble" />
      <div className={styles.bubbleCopy} data-bubble-copy>
        {children}
      </div>
    </div>
  )
}

export const Message = memo(function Message({
  characterId,
  viewerPersonId,
  receipt,
  verify,
  event,
  name,
  selected,
  onSelect,
  onReceipt,
  onReference,
  onAttachment,
  onArtifact,
  onJump,
  consecutive,
}: MessageRecord & {
  characterId: string
  viewerPersonId: string
  verify(requestId: string): Promise<void>
  name: string
  selected: boolean
  onSelect(event: PublicEvent): void
  onReceipt?(key: { requestId?: string; eventId?: number }): void
  onReference(event: PublicEvent): void
  onAttachment(source: AttachmentSource): void
  onArtifact(source: ArtifactSource): void
  onJump(reference: MessageReference): void
  consecutive: boolean
}) {
  const own = !event || (event.direction === 'inbound' && event.author_person_id === viewerPersonId)
  const yuki = event?.author_kind === 'yuki'
  const { t } = useTranslation(['conversation', 'errors'])
  const author = own
    ? t('conversation:you')
    : yuki
      ? name
      : (event?.sender_display_name ?? t('conversation:participant'))
  const gesture = event && interactionText(t, name, event)
  const content = gesture ?? (event ? event.content : receipt.body.text)
  const time = event ? event.created_at : new Date(receipt.createdAt).toISOString()
  const { timeLabel } = useDisplayTime()
  const [error, setError] = useState('')
  // The named buttons are always focusable. Mount their icons when the bar is first used.
  const [icons, setIcons] = useState(false)
  const showIcons = () => setIcons(true)
  const sticker = stickerName(t, event)
  const action = (work: Promise<unknown>) =>
    void work.catch((error) =>
      setError(error instanceof Error ? error.message : t('errors:notCompleted')),
    )
  return (
    <article
      data-event-id={event?.event_id}
      data-message-request={own ? receipt?.requestId : undefined}
      tabIndex={event ? 0 : undefined}
      onPointerEnter={showIcons}
      onFocus={showIcons}
      aria-label={
        !event
          ? t('conversation:pendingMessage')
          : own
            ? t('conversation:yourMessage')
            : t('conversation:messageFrom', { author })
      }
      className={`${styles.message} ${own ? styles.ownMessage : ''} ${selected ? styles.selected : ''} ${consecutive ? styles.consecutive : ''}`}
      onClick={event ? () => onSelect(event) : undefined}
      onContextMenu={(click) => {
        if (!event) return
        click.preventDefault()
        const link = (click.target as HTMLElement).closest<HTMLAnchorElement>('a[href]')
        const selection = window.getSelection()
        const selectedText =
          selection?.rangeCount && selection.getRangeAt(0).intersectsNode(click.currentTarget)
            ? selection.toString()
            : ''
        action(
          window.yuki.client
            .contextMenu({
              text: selectedText || content,
              ...(link ? { link: link.href } : {}),
            })
            .then(unwrap),
        )
      }}
    >
      {!own &&
        (consecutive ? (
          <span className={styles.avatarSpace} />
        ) : yuki ? (
          <CharacterAvatar size={28} />
        ) : (
          <Avatar name={author} size={28} />
        ))}
      <div className={styles.messageBody}>
        {sticker && event ? (
          <div className={styles.sticker} data-sticker="">
            <header>
              <strong>{author}</strong>
              <time dateTime={time}>{timeLabel(time)}</time>
            </header>
            {event.attachments.map((attachment) => (
              <MessageAttachment
                key={attachment.attachment_index}
                id={characterId}
                event={event}
                attachment={attachment}
                open={onAttachment}
                artifact={onArtifact}
                sticker={sticker}
              />
            ))}
            {error && <Banner status="failed">{error}</Banner>}
          </div>
        ) : (
          <MessageBubble>
            <header>
              <strong>{author}</strong>
              <time dateTime={time}>{timeLabel(time)}</time>
            </header>
            {gesture ? (
              <div>{gesture}</div>
            ) : (
              <>
                <References characterId={characterId} name={name} text={content} onJump={onJump} />
                <Markdown
                  id={characterId}
                  text={parseMessage(content).text}
                  hydrate={!!event}
                  className={styles.markdown}
                  onProblem={setError}
                />
              </>
            )}
            {event?.attachments.map((attachment) => (
              <MessageAttachment
                key={attachment.attachment_index}
                id={characterId}
                event={event}
                attachment={attachment}
                open={onAttachment}
                artifact={onArtifact}
              />
            ))}
            {event?.asr.map((transcript) => (
              <p key={transcript.segment_index} data-transcript-segment={transcript.segment_index}>
                {transcript.text}
              </p>
            ))}
          </MessageBubble>
        )}
        {!(sticker && event) && (error || (own && receipt && needsAttention(receipt))) && (
          <div className={styles.messageNote} data-message-note>
            {error && <Banner status="failed">{error}</Banner>}
            {own && receipt && needsAttention(receipt) && (
              <Pending item={receipt} verify={() => verify(receipt.requestId)} />
            )}
          </div>
        )}
        {(event || (own && onReceipt)) && (
          <div className={styles.messageActions} data-message-actions>
            {onReceipt && own && (receipt || event?.platform === 'app') && (
              <IconButton
                variant="borderless"
                label={t('conversation:receipt.title')}
                onClick={(click) => {
                  click.stopPropagation()
                  onReceipt({ requestId: receipt?.requestId, eventId: event?.event_id })
                }}
              >
                {icons && <ReceiptText size={15} />}
              </IconButton>
            )}
            {event && (
              <>
                <IconButton
                  variant="borderless"
                  label={t('conversation:copyMessage')}
                  onClick={(click) => {
                    click.stopPropagation()
                    action(window.yuki.client.copy(content).then(unwrap))
                  }}
                >
                  {icons && <Copy size={15} />}
                </IconButton>
                <IconButton
                  variant="borderless"
                  label={t('conversation:quoteReply')}
                  onClick={(click) => {
                    click.stopPropagation()
                    onReference(event)
                  }}
                >
                  {icons && <Reply size={15} />}
                </IconButton>
              </>
            )}
          </div>
        )}
      </div>
    </article>
  )
})

function References({
  name,
  characterId,
  text,
  onJump,
}: {
  name: string
  characterId: string
  text: string
  onJump(reference: MessageReference): void
}) {
  const refs = parseMessage(text).references
  return refs.map((item, index) => (
    <Reference
      name={name}
      key={index}
      id={characterId}
      conversation={item.conversationId}
      eventId={item.eventId}
      onJump={onJump}
    />
  ))
}
function Reference({
  name,
  id,
  conversation,
  eventId,
  onJump,
}: {
  name: string
  id: string
  conversation: string
  eventId: number
  onJump(reference: MessageReference): void
}) {
  const { t } = useTranslation(['conversation'])
  const { dayLabel, timeLabel } = useDisplayTime()
  const home = useQuery({
    ...useSessionReads(),
    queryKey: [id, 'home'],
    queryFn: () => read<Home>(id, { kind: 'home' }),
  })
  const event = useQuery({
    ...useSessionReads(),
    queryKey: [id, 'reference', conversation, eventId],
    queryFn: async () => {
      const page = await read<EventsPage>(id, {
        kind: 'events',
        conversationId: conversation,
        after: eventId - 1,
        limit: 1,
      })
      return page.items.find((item) => item.event_id === eventId) ?? null
    },
  })
  const source = home.data?.entries.find((item) => item.conversation_id === conversation)
  const available = !event.error && !!event.data
  return (
    <button
      className={styles.referenceCapsule}
      disabled={!available}
      onClick={(click) => {
        click.stopPropagation()
        onJump({ conversationId: conversation, eventId })
      }}
    >
      {available && (
        <small>
          {source
            ? t('conversation:referencePrivate', {
                platform: source.platform.toUpperCase(),
                day: dayLabel(event.data!.created_at),
                time: timeLabel(event.data!.created_at),
              })
            : t('conversation:referenceHere', {
                day: dayLabel(event.data!.created_at),
                time: timeLabel(event.data!.created_at),
              })}
        </small>
      )}
      <span>
        {event.isPending
          ? t('conversation:readingReference')
          : !event.error && event.data
            ? t('conversation:quote', {
                text: (
                  interactionText(t, name, event.data) ?? parseMessage(event.data.content).text
                ).slice(0, 120),
              })
            : t('conversation:referenceUnreadable')}
      </span>
    </button>
  )
}
