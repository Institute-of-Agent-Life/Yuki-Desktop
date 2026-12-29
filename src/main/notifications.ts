import type { SyncHint } from '../shared/sync'
import type { EventsPage, Home, Profile } from '../shared/api'
import type { components } from '../shared/contract.gen'
import type { NavigationTarget, Preferences } from '../shared/desktop'
import type { Connections } from './connections'
import type { LocalStore } from './store'
import { ApiError } from './api/client'
import { t } from './i18n'

type Work = components['schemas']['Work']
type Category = ClientNotice['category']
type Scope = 'work' | 'messages'
function enabled(prefs: Preferences) {
  return {
    proactive: prefs.notifyProactive,
    completed: prefs.notifyCompleted,
    waiting: prefs.notifyWaiting,
    help: prefs.notifyHelp,
  }
}
interface Snapshot {
  enabled?: ReturnType<typeof enabled>
  latest: number
  works: Record<
    string,
    { state: Work['state']; revision: number; help: boolean; question: number | null }
  >
}
export interface ClientNotice {
  category: 'proactive' | 'waiting' | 'completed' | 'help'
  title: string
  body: string
  target: NavigationTarget
}
export class ClientNotifications {
  private readonly pending = new Map<string, Promise<void>>()
  private readonly dirty = new Map<string, Set<Scope>>()
  private settingsVersion = 0
  private readonly paused = new Set<string>()
  private closed = false
  constructor(
    readonly store: LocalStore,
    readonly connections: Pick<Connections, 'connection' | 'read'>,
    readonly show: (notice: ClientNotice) => void,
  ) {}
  private key(id: string) {
    const connection = this.connections.connection(id)
    return `notifications/${id}/${connection.personId}/${connection.bindingId}`
  }
  preferencesChanged(
    before: Preferences,
    after: Preferences,
    connections: Pick<Connections, 'list'>,
  ) {
    const old = enabled(before),
      next = enabled(after)
    const keys = Object.keys(next) as Category[]
    if (keys.every((category) => old[category] === next[category])) return
    this.settingsVersion++
    for (const { characterId: id, logout } of connections.list()) {
      if (logout) continue
      const key = this.key(id)
      const previous = this.store.get<Snapshot>(key)
      if (previous) {
        const observed = previous.enabled ?? { ...old }
        for (const category of keys)
          if (old[category] !== next[category]) observed[category] = false
        this.store.set(key, { ...previous, enabled: observed })
      }
      // Reopening starts from current facts, without replaying a disabled interval.
      if (!old.proactive && next.proactive) void this.wake(id, 'messages').catch(() => {})
      if (keys.some((category) => category !== 'proactive' && !old[category] && next[category]))
        void this.wake(id, 'work').catch(() => {})
    }
  }
  sync(id: string, snapshot: SyncHint) {
    // An active root leaving the snapshot need not change the chat. Compare
    // against the last successful notification read, never the last SSE frame.
    if (snapshot.replacement) {
      const connection = this.connections.connection(id)
      const main = snapshot.conversations.find(
        (entry) =>
          entry.conversation_id === connection.conversationId &&
          entry.binding_id === connection.bindingId,
      )
      if (
        main &&
        snapshot.person_id === connection.personId &&
        this.store.get<Snapshot>(this.key(id))?.latest === main.latest_event_id
      )
        return this.wake(id, 'work')
    }
    return this.wake(id)
  }
  wake(id: string, scope?: Scope) {
    if (this.closed || this.paused.has(id)) return Promise.resolve()
    const changes = this.dirty.get(id) ?? new Set<Scope>()
    if (!scope || scope === 'messages') changes.add('messages')
    if (!scope || scope === 'work') changes.add('work')
    this.dirty.set(id, changes)
    const previous = this.pending.get(id)
    if (previous) return previous
    const work = (async () => {
      try {
        while (this.dirty.has(id)) {
          const current = this.dirty.get(id)!
          this.dirty.delete(id)
          try {
            await this.refresh(id, current)
          } catch (error) {
            // A later hint already has a reader, even when this GET failed.
            if (!this.dirty.has(id)) throw error
          }
        }
      } finally {
        this.pending.delete(id)
      }
    })()
    this.pending.set(id, work)
    return work
  }
  private async refresh(id: string, scopes: Set<Scope>) {
    const settings = this.settingsVersion
    const prefs = enabled(this.store.preferences())
    const messages = scopes.has('messages') && prefs.proactive
    const readWork = scopes.has('work') && (prefs.completed || prefs.help || prefs.waiting)
    if (!messages && !readWork) return
    const key = this.key(id),
      connection = this.connections.connection(id)
    const previous = this.store.get<Snapshot>(key)
    const observed = previous?.enabled ?? {
      proactive: !!previous,
      waiting: !!previous,
      help: !!previous,
      completed: !!previous,
    }
    const [home, events] = await Promise.all([
      readWork ? this.connections.read<Home>(id, { kind: 'home' }, false) : undefined,
      messages
        ? this.connections.read<EventsPage>(
            id,
            {
              kind: 'events',
              conversationId: connection.conversationId,
              before: Number.MAX_SAFE_INTEGER,
            },
            false,
          )
        : undefined,
    ])
    const next: Snapshot = {
      latest: Math.max(
        previous?.latest ?? 0,
        ...(events?.items.map((item) => item.event_id) ?? []),
      ),
      works: home ? {} : (previous?.works ?? {}),
      enabled: {
        proactive: !!events || observed.proactive,
        completed: home ? prefs.completed : observed.completed,
        waiting: home ? prefs.waiting : observed.waiting,
        help: home ? prefs.help : observed.help,
      },
    }
    const notices: Omit<ClientNotice, 'title'>[] = []
    const works = new Map(home?.works.map((work) => [work.work_id, work]))
    for (const workId of Object.keys(home ? (previous?.works ?? {}) : {}))
      if (!works.has(workId)) {
        try {
          works.set(workId, await this.connections.read<Work>(id, { kind: 'work', workId }, false))
        } catch (error) {
          if (!(error instanceof ApiError) || error.code !== 'not_found') throw error
        }
      }
    for (const work of works.values()) {
      const old = previous?.works[work.work_id],
        target = { characterId: id, view: 'works' as const, workId: work.work_id }
      if (!['completed', 'failed', 'cancelled'].includes(work.state))
        next.works[work.work_id] = {
          state: work.state,
          revision: work.revision,
          help: work.help_requested === true,
          question: work.waiting_question?.event_id ?? null,
        }
      if (previous) {
        if (
          work.state === 'completed' &&
          old?.state !== 'completed' &&
          prefs.completed &&
          observed.completed
        )
          notices.push({
            category: 'completed',
            body: work.goal,
            target,
          })
        if (
          work.state === 'waiting_user' &&
          (old?.state !== 'waiting_user' ||
            old?.question !== (work.waiting_question?.event_id ?? null)) &&
          prefs.waiting &&
          observed.waiting
        )
          notices.push({
            category: 'waiting',
            body: work.waiting_question?.text ?? work.goal,
            target,
          })
        if (work.help_requested && !old?.help && prefs.help && observed.help)
          notices.push({
            category: 'help',
            body: work.goal,
            target: { ...target, view: 'computer' },
          })
      }
    }
    const proactive =
      previous &&
      events?.items
        .filter(
          (item) =>
            item.event_id > previous.latest &&
            item.direction === 'outbound' &&
            ['self_initiative', 'scheduled_automation', 'plugin_background'].includes(item.origin),
        )
        .at(-1)
    if (proactive && observed.proactive)
      notices.push({
        category: 'proactive',
        body: t('notifications:proactive'),
        target: { characterId: id, view: 'chat', conversationId: connection.conversationId },
      })
    if (this.closed || this.paused.has(id)) return
    const profile =
      notices.length && settings === this.settingsVersion
        ? await this.connections.read<Profile>(id, { kind: 'character' }, false)
        : undefined
    if (this.closed || this.paused.has(id)) return
    if (settings !== this.settingsVersion) {
      // A preference changed during the read. A new pass owns the baseline.
      const later = this.dirty.get(id) ?? new Set<Scope>()
      for (const scope of scopes) later.add(scope)
      this.dirty.set(id, later)
      return
    }
    if (connection.deviceId !== this.connections.connection(id).deviceId || key !== this.key(id))
      return
    // These are local presentation watermarks, never command or delivery receipts.
    this.store.set(key, next)
    if (profile)
      for (const notice of notices) {
        const name = profile.display_name
        const title =
          notice.category === 'proactive' ? name : t(`notifications:${notice.category}`, { name })
        this.show({ ...notice, title })
      }
  }
  close() {
    this.closed = true
    this.dirty.clear()
    return Promise.allSettled(this.pending.values())
  }
  async pause(id: string) {
    this.paused.add(id)
    this.dirty.delete(id)
    await this.pending.get(id)?.catch(() => {})
  }
  resume(id: string) {
    this.paused.delete(id)
  }
}
