import type { ComputerScreen } from '../shared/api'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { rm, stat } from 'node:fs/promises'
import type {
  AgentShareCommand,
  ApiRead,
  AttachmentSource,
  ArtifactSource,
  Connection,
  PendingPairing,
  ComputerAccessCommand,
  ComputerCommand,
  CharacterCommand,
  EventsPage,
  Me,
  Meta,
  OutboxItem,
  OutboxRange,
  WorkCommand,
  WorkDraftQuestion,
  NativeAnswer,
  NativeAnswerReceipt,
  Profile,
  SoulCommand,
  SoulDocument,
  SoulEdit,
  LogoutSummary,
} from '../shared/api'
import { receiptChanged, refreshTargets } from '../shared/sync'
import { REQUIRED_API_REVISION } from '../shared/api'
import { PluginAdmin } from './api/plugins'
import type { PlatformApplyInput, PlatformControlResult, PlatformsView } from '../shared/platforms'
import type {
  ModelApplyInput,
  ModelBundle,
  ModelControlResult,
  ModelTestInput,
  ModelTestResult,
  ModelDiscoverInput,
  ModelDiscoverResult,
  ModelStatsView,
  ModelStatsQuery,
  PlanAccount,
  PlanLogin,
  PlanResult,
} from '../shared/models'
import { ApiClient, ApiError, normalizeServer } from './api/client'
import { meetsMinimum } from '../shared/version'
import { readStream } from './api/stream'
import { Credentials } from './credentials'
import { Outbox } from './outbox'
import { WorkCommands } from './outbox/work-commands'
import { ComputerCommands } from './outbox/computer-commands'
import { CharacterCommands } from './outbox/character-commands'
import { Soul } from './outbox/soul'
import { LinkCodes } from './outbox/link-codes'
import { localSummary, retiredSummary, exportRetired } from './outbox/local-summary'
import { ComputerTickets } from './computer-tickets'
import type { LocalStore } from './store'
import { Uploads } from './media/uploads'
import { ContentCache } from './media/content'
import { Previews } from './media/previews'
import { previewMime } from '../shared/media'
import type { components } from '../shared/contract.gen'
import type { Transport } from '../shared/ssh'
import { Tunnels } from './tunnels'
import { hostKey, open, secretKey } from './ssh'

const uuid = (value: string) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))
    throw new ApiError('invalid_response')
  return value
}
const artifactIdentity = (value: string) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))
    throw new ApiError('validation_error')
  return value.toLowerCase()
}
const mediaSourceKey = (source: ArtifactSource | AttachmentSource) =>
  'artifactId' in source
    ? `artifact/${source.artifactId.toLowerCase()}/${source.version}`
    : `attachment/${source.conversationId.toLowerCase()}/${source.eventId}/${source.index}`

const memoryFacts = 'memory/facts'
type Projection<T> = { value: T; cache: boolean }
interface Reading {
  revision: number
  pages: Map<string, { revision: number; task: Promise<Projection<unknown>> }>
}

class Subscription extends AbortController {
  wake?: () => void
  heard = Date.now()
  failedRead = false
}

export class Connections {
  diagnosticCounts() {
    const messages: Record<string, number> = {}
    for (const box of this.outboxes.values()) {
      const rows = box.db
        .prepare(
          "SELECT state, count(*) AS total FROM requests WHERE state IN ('draft','submitted','accepted','result') GROUP BY state",
        )
        .all() as { state: string; total: number }[]
      for (const row of rows) messages[row.state] = (messages[row.state] ?? 0) + row.total
    }
    return { connections: this.list().length, subscriptions: this.streams.size, messages }
  }
  onProfile?: (id: string, profile: Profile) => void
  onIdentity?: (id: string, name: string) => void
  readonly credentials: Credentials
  readonly tunnels: Tunnels
  private readonly outboxes = new Map<string, Outbox>()
  private readonly streams = new Map<string, Subscription>()
  private readonly connections = new Map<string, Connection>()
  private readonly reads = new Map<string, Reading>()
  private readonly retries = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly checking = new Map<string, Promise<OutboxItem>>()
  private readonly identified = new Map<string, Promise<Meta>>()
  private readonly states = new Map<string, unknown>()
  private readonly uploadStores = new Map<Outbox, Uploads>()
  private readonly commandStores = new Map<Outbox, WorkCommands>()
  private readonly computerStores = new Map<Outbox, ComputerCommands>()
  private readonly characterStores = new Map<Outbox, CharacterCommands>()
  private readonly avatarReads = new Map<string, Promise<Uint8Array>>()
  private readonly soulStores = new Map<Outbox, Soul>()
  private readonly linkCodeStores = new Map<Outbox, LinkCodes>()
  private readonly soulReads = new Set<Promise<unknown>>()
  readonly computerTickets = new ComputerTickets()
  readonly previews = new Previews((id, previewId) => this.emit(id, 'media-expired', { previewId }))
  private closed = false
  private readonly frozen = new Set<string>()
  private readonly epochs = new Map<string, number>()
  private readonly activities = new Map<string, Set<Promise<unknown>>>()
  private readonly logouts = new Map<string, Promise<LogoutSummary>>()
  private readonly finishes = new Map<string, { key: string; work: Promise<void> }>()
  constructor(
    readonly store: LocalStore,
    readonly root: string,
    readonly version: string,
    readonly hint: (id: string, kind: string, data: unknown) => void,
  ) {
    for (const item of store.get<Connection[]>('connections') ?? [])
      this.connections.set(item.characterId, item)
    this.credentials = new Credentials(store)
    this.tunnels = new Tunnels((transport) =>
      open(
        transport,
        this.knownHost(transport.host, transport.port),
        this.credentials.get(secretKey(transport)),
      ),
    )
  }
  /** The host key this desktop trusts for an SSH server, after the person confirmed it once. */
  knownHost(host: string, port: number) {
    return this.store.get<Record<string, string>>('ssh-known-hosts')?.[hostKey(host, port)]
  }
  trustHost(host: string, port: number, fingerprint: string | undefined) {
    const known = { ...this.store.get<Record<string, string>>('ssh-known-hosts') }
    if (fingerprint) known[hostKey(host, port)] = fingerprint
    else delete known[hostKey(host, port)]
    this.store.set('ssh-known-hosts', known)
  }
  private emit(id: string, kind: string, data: unknown) {
    // New facts cannot be answered by an HTTP read that started before them.
    const reading = this.reads.get(id)
    if (reading) reading.revision++
    if (kind === 'connection') this.states.set(id, data)
    this.hint(id, kind, data)
  }
  /** Behind an SSH tunnel a lost request is explained by the tunnel's own last problem. */
  private lost(id: string, code: string) {
    const transport = this.connection(id).transport
    return transport?.kind === 'ssh' && code === 'transport_unknown'
      ? (this.tunnels.problem(transport.localPort) ?? code)
      : code
  }
  state(id: string) {
    return this.states.get(id)
  }
  list() {
    return [...this.connections.values()]
  }
  private saveConnections(items: Connection[]) {
    this.store.set('connections', items)
    this.connections.clear()
    for (const item of items) this.connections.set(item.characterId, item)
  }
  activity<T>(id: string, run: () => T | Promise<T>): Promise<T> {
    if (this.frozen.has(id) || this.connection(id).logout)
      return Promise.reject(new ApiError('logout_pending'))
    return this.trackActivity(id, run)
  }
  private trackActivity<T>(id: string, run: () => T | Promise<T>): Promise<T> {
    let active = this.activities.get(id)
    if (!active) {
      active = new Set()
      this.activities.set(id, active)
    }
    const work = Promise.resolve()
      .then(run)
      .finally(() => active!.delete(work))
    active.add(work)
    return work
  }
  private freeze(id: string) {
    this.previews.close(id)
    this.epochs.set(id, (this.epochs.get(id) ?? 0) + 1)
    this.frozen.add(id)
    this.reads.delete(id)
    this.identified.delete(id)
    this.streams.get(id)?.abort()
    this.streams.delete(id)
    clearTimeout(this.retries.get(id))
    this.retries.delete(id)
  }
  private async drain(id: string) {
    await Promise.allSettled(this.activities.get(id) ?? [])
    const connection = this.connection(id),
      box = this.outboxes.get(`${id}/${connection.personId}/${connection.bindingId}`)
    if (!box) return
    await Promise.allSettled([
      ...[...this.avatarReads].filter(([key]) => key.startsWith(id + '/')).map(([, work]) => work),
      ...[...this.checking].filter(([key]) => key.startsWith(id + '/')).map(([, work]) => work),
      this.uploadStores.get(box)?.settled(),
      this.commandStores.get(box)?.settle(),
      this.characterStores.get(box)?.settle(),
      this.computerStores.get(box)?.settled(),
      this.soulStores.get(box)?.settled(),
      this.linkCodeStores.get(box)?.settled(),
    ])
  }
  logoutSummary(id: string): LogoutSummary {
    const connection = this.connection(id)
    if (!connection.logout) throw new ApiError('precondition_failed')
    return {
      connection,
      drafts: connection.logout.drafts,
      pending: connection.logout.pending,
      attachments: connection.logout.attachments,
    }
  }
  prepareLogout(id: string, pause: () => Promise<void> = async () => {}) {
    const existing = this.logouts.get(id)
    if (existing) return existing
    const work = this.beginLogout(id, pause).finally(() => this.logouts.delete(id))
    this.logouts.set(id, work)
    return work
  }
  private async beginLogout(id: string, pause: () => Promise<void>) {
    let connection = this.connection(id)
    this.freeze(id)
    try {
      await pause()
      await this.drain(id)
      connection = this.connection(id)
      if (!connection.logout) {
        if (!connection.deviceId) throw new ApiError('precondition_failed')
        await this.identify(id)
        const client = this.client(id),
          box = this.box(id)
        let invalid = false
        try {
          await box.verifyOwner(client)
        } catch (error) {
          if (error instanceof ApiError && error.code === 'unauthenticated') invalid = true
          else throw error
        }
        if (!invalid) {
          const commands = this.characterCommands(id),
            item = commands.prepare({ kind: 'device-revoke', deviceId: connection.deviceId })
          const result = await commands.run(client, item.requestId, true)
          if (result.state !== 'result' || result.problem) {
            try {
              await client.get<Me>('me')
            } catch (error) {
              if (error instanceof ApiError && error.code === 'unauthenticated') invalid = true
              else throw error
            }
            if (!invalid) throw new ApiError(result.problem ?? 'unknown')
          }
        }
        this.saveConnections(
          this.list().map((item) =>
            item.characterId === id ? { ...item, logout: localSummary(box) } : item,
          ),
        )
      }
      return this.logoutSummary(id)
    } catch (error) {
      if (!this.connection(id).logout) {
        this.frozen.delete(id)
        this.start(id)
      }
      throw error
    }
  }
  finishLogout(id: string, deviceId: string, choice: 'keep' | 'delete') {
    const key = `${deviceId}/${choice}`,
      previous = this.finishes.get(id)
    if (previous)
      return previous.key === key
        ? previous.work
        : Promise.reject(new ApiError('precondition_failed'))
    const work = this.completeLogout(id, deviceId, choice).finally(() => this.finishes.delete(id))
    this.finishes.set(id, { key, work })
    return work
  }
  private async completeLogout(id: string, deviceId: string, choice: 'keep' | 'delete') {
    const connection = this.connection(id)
    if (
      !connection.logout ||
      connection.deviceId !== deviceId ||
      !['keep', 'delete'].includes(choice)
    )
      throw new ApiError('precondition_failed')
    this.freeze(id)
    await this.drain(id)
    if (connection.logout.choice && connection.logout.choice !== choice)
      throw new ApiError('precondition_failed')
    this.saveConnections(
      this.list().map((item) =>
        item.characterId === id ? { ...item, logout: { ...connection.logout!, choice } } : item,
      ),
    )
    const key = `${id}/${connection.personId}/${connection.bindingId}`,
      box = this.outboxes.get(key)
    const file = join(
      this.root,
      'connections',
      uuid(id),
      'outbox',
      uuid(connection.personId),
      uuid(connection.bindingId) + '.sqlite3',
    )
    if (box) {
      if (choice === 'delete')
        this.credentials.remove(
          'executor:' + createHash('sha256').update(JSON.stringify(box.owner)).digest('hex'),
        )
      box.db.close()
      this.outboxes.delete(key)
      this.uploadStores.delete(box)
      this.commandStores.delete(box)
      this.computerStores.delete(box)
      this.characterStores.delete(box)
      this.soulStores.delete(box)
      this.linkCodeStores.delete(box)
    }
    if (choice === 'delete') {
      await rm(
        join(
          this.root,
          'connections',
          uuid(id),
          'uploads',
          uuid(connection.personId),
          uuid(connection.bindingId),
        ),
        { recursive: true, force: true },
      )
      await this.contentCache(id).clear()
      for (const suffix of ['', '-wal', '-shm', '.soul-upgrade.json', '.soul-draft.md'])
        await rm(file + suffix, { force: true })
    }
    this.credentials.remove(`device/${id}/${connection.personId}`)
    if (connection.transport?.kind === 'ssh')
      await this.tunnels.close(connection.transport.localPort)
    this.activities.delete(id)
    this.identified.delete(id)
    this.states.delete(id)
    this.saveConnections(this.list().filter((item) => item.characterId !== id))
    if (this.store.get<string>('selectedCharacterId') === id)
      this.store.set('selectedCharacterId', null)
    this.frozen.delete(id)
  }
  publicList() {
    const selected = this.store.get<string>('selectedCharacterId')
    return this.list()
      .sort((a, b) => Number(b.characterId === selected) - Number(a.characterId === selected))
      .map((connection) => {
        try {
          return {
            ...connection,
            needsPairing: !this.credentials.get(
              `device/${connection.characterId}/${connection.personId}`,
            ),
          }
        } catch {
          return { ...connection, needsPairing: true, credentialProblem: 'credentials_unavailable' }
        }
      })
  }
  connection(id: string) {
    const connection = this.connections.get(id)
    if (!connection) throw new ApiError('not_found')
    return connection
  }
  private readonly addressChanges = new Map<string, symbol>()
  /** Only the public version check can inspect an incompatible API. */
  async inspectServer(id: string) {
    const { transport, baseUrl } = this.connection(id)
    if (transport?.kind === 'ssh') await this.tunnels.ensure(transport)
    const value = await this.meta(baseUrl, true)
    if (value.character.id !== id) throw new ApiError('different_character')
    return value
  }
  async serverInfo(id: string) {
    const value = await this.meta(this.connection(id).baseUrl)
    if (value.character.id !== id) throw new ApiError('different_character')
    return value
  }
  /** Reach the same Yuki another way: the Person, binding, conversation and device stay. */
  async changeAddress(id: string, server: string, transport: Transport = { kind: 'direct' }) {
    const baseUrl = normalizeServer(server),
      attempt = Symbol()
    this.addressChanges.set(id, attempt)
    let client: ApiClient
    try {
      if (transport.kind === 'ssh') await this.tunnels.ensure(transport)
      client = await this.verifyAddress(id, baseUrl)
      if (this.addressChanges.get(id) !== attempt) throw new ApiError('precondition_failed')
    } catch (error) {
      // The new path was never adopted; its listener goes with it.
      if (transport.kind === 'ssh') await this.tunnels.close(transport.localPort)
      throw error
    }
    const previous = this.connection(id).transport,
      updated = { ...this.connection(id), baseUrl: client.base, transport }
    this.saveConnections(this.list().map((item) => (item.characterId === id ? updated : item)))
    this.start(id)
    if (
      previous?.kind === 'ssh' &&
      (transport.kind !== 'ssh' || transport.localPort !== previous.localPort)
    )
      await this.tunnels.close(previous.localPort)
    this.emit(id, 'address', { baseUrl: client.base })
    return updated
  }
  private async adminClient(id: string) {
    await this.identify(id)
    const client = this.client(id)
    await this.box(id).verifyOwner(client)
    return new ApiClient(client.base, client.token, undefined, this.version, fetch, 'admin/v1')
  }
  async modelBundle(id: string) {
    return (await this.adminClient(id)).get<ModelBundle>('models')
  }
  async applyModels(id: string, input: ModelApplyInput) {
    return (await this.adminClient(id)).post<ModelControlResult>('models/apply', {
      request_id: input.requestId,
      expected_revision: input.expectedRevision,
      document: input.document,
      ...(input.apiKeys === undefined ? {} : { api_keys: input.apiKeys }),
    })
  }
  async plugins(id: string) {
    return new PluginAdmin(await this.adminClient(id))
  }
  async platforms(id: string) {
    return (await this.adminClient(id)).get<PlatformsView>('platforms')
  }
  async applyPlatform(id: string, input: PlatformApplyInput) {
    return (await this.adminClient(id)).post<PlatformControlResult>('platforms/apply', {
      request_id: input.requestId,
      expected_revision: input.expectedRevision,
      platform: input.platform,
      enabled: input.enabled,
      settings: input.settings,
      secrets: input.secrets,
    })
  }
  async testModel(id: string, input: ModelTestInput) {
    return (await this.adminClient(id)).post<ModelTestResult>('models/test', input)
  }
  async discoverModels(id: string, input: ModelDiscoverInput) {
    return (await this.adminClient(id)).post<ModelDiscoverResult>('models/discover', input)
  }
  async modelStats(id: string, query: ModelStatsQuery) {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) params.set(key, value)
    }
    return (await this.adminClient(id)).get<ModelStatsView>(`models/stats?${params}`)
  }
  async planAccounts(id: string) {
    return (await this.adminClient(id)).get<PlanAccount[]>('models/oauth')
  }
  async planSignInPage(id: string, account: string) {
    const client = await this.adminClient(id)
    return (await client.post<PlanLogin>(`models/oauth/${account}/login`, {})).authorize_url
  }
  /** `address` is where the browser came back to; it carries the one-time code. */
  async finishPlanSignIn(id: string, account: string, address: string) {
    return (await this.adminClient(id)).post<PlanResult>(`models/oauth/${account}/complete`, {
      callback_url: address,
    })
  }
  async signOutPlan(id: string, account: string) {
    return (await this.adminClient(id)).post<PlanResult>(`models/oauth/${account}/logout`, {})
  }
  private async verifyAddress(id: string, server: string, deviceId?: string) {
    const original = this.connection(id),
      baseUrl = normalizeServer(server)
    // A new address receives no credential until its public identity and minimum
    // versions have been checked. The original App namespace must then still match.
    const meta = await this.meta(baseUrl)
    if (meta.character.id !== id) throw new ApiError('different_character')
    const key = `device/${id}/${original.personId}`,
      token = this.credentials.get(key)
    if (!token) throw new ApiError('unauthenticated')
    const client = new ApiClient(baseUrl, token, original.bindingId, this.version)
    const me = await this.box(id).verifyOwner(client)
    if (me.source_person_id !== original.personId) throw new ApiError('outbox_owner_mismatch')
    if (deviceId) {
      const agents = new ApiClient(
        client.base,
        client.token,
        undefined,
        this.version,
        fetch,
        'agents/v1',
      )
      const response = await agents.response('devices')
      const catalog = (await response.json()) as components['schemas']['NativeDirectory']
      if (!catalog.devices.some((device) => device.id === deviceId))
        throw new ApiError('connector_other_person')
    }
    const current = this.connection(id)
    if (
      current.baseUrl !== original.baseUrl ||
      current.personId !== original.personId ||
      current.bindingId !== original.bindingId ||
      current.conversationId !== original.conversationId ||
      this.credentials.get(key) !== token
    )
      throw new ApiError('precondition_failed')
    return client
  }
  async verifyConnectorServer(id: string, server: string, deviceId: string) {
    return (await this.verifyAddress(id, server, deviceId)).base
  }
  client(id: string, entry?: string) {
    const connection = this.connection(id)
    const token = this.credentials.get(`device/${connection.characterId}/${connection.personId}`)
    if (!token) throw new ApiError('unauthenticated')
    return new ApiClient(connection.baseUrl, token, entry ?? connection.bindingId, this.version)
  }
  box(id: string) {
    const connection = this.connection(id),
      key = `${id}/${connection.personId}/${connection.bindingId}`
    let box = this.outboxes.get(key)
    if (!box) {
      box = new Outbox(
        join(
          this.root,
          'connections',
          uuid(id),
          'outbox',
          uuid(connection.personId),
          uuid(connection.bindingId) + '.sqlite3',
        ),
        {
          characterId: id,
          personId: connection.personId,
          bindingId: connection.bindingId,
          conversationId: connection.conversationId,
        },
      )
      this.outboxes.set(key, box)
    }
    return box
  }
  commands(id: string) {
    const box = this.box(id)
    let commands = this.commandStores.get(box)
    if (!commands) {
      commands = new WorkCommands(box)
      this.commandStores.set(box, commands)
    }
    return commands
  }
  computerCommands(id: string) {
    const box = this.box(id)
    let commands = this.computerStores.get(box)
    if (!commands) {
      commands = new ComputerCommands(box)
      this.computerStores.set(box, commands)
    }
    return commands
  }
  characterCommands(id: string) {
    const box = this.box(id)
    let commands = this.characterStores.get(box)
    if (!commands) {
      commands = new CharacterCommands(box)
      this.characterStores.set(box, commands)
    }
    return commands
  }
  soul(id: string) {
    const box = this.box(id)
    let soul = this.soulStores.get(box)
    if (!soul) {
      soul = new Soul(box)
      this.soulStores.set(box, soul)
    }
    return soul
  }
  soulDocument(id: string) {
    if (this.closed) return Promise.reject(new ApiError('unavailable'))
    const work = this.fetchSoulDocument(id).finally(() => this.soulReads.delete(work))
    this.soulReads.add(work)
    return work
  }
  private async fetchSoulDocument(id: string) {
    const soul = this.soul(id),
      version = soul.captureRead()
    await this.identify(id)
    const documents = await this.client(id).get<SoulDocument>('character/soul')
    return { document: documents, draft: soul.observe(documents, version) }
  }
  soulEdit(id: string, edit: SoulEdit) {
    return this.soul(id).edit(edit)
  }
  async soulCommand(id: string, command: SoulCommand) {
    await this.identify(id)
    const soul = this.soul(id),
      item = soul.prepare(command)
    const result = await soul.run(this.client(id), item.requestId)
    this.emit(id, 'soul-command', {})
    return result
  }
  async verifySoulCommand(id: string, requestId: string) {
    await this.identify(id)
    const result = await this.soul(id).run(this.client(id), uuid(requestId))
    this.emit(id, 'soul-command', {})
    return result
  }
  async avatarCommand(id: string, expectedRevision: number, bytes?: Uint8Array) {
    await this.identify(id)
    const commands = this.characterCommands(id)
    const item = commands.prepareAvatar(expectedRevision, bytes)
    const result = await commands.run(this.client(id), item.requestId, true)
    this.emit(id, 'character-command', {})
    return result
  }
  avatarBytes(id: string, sha: string, size: number) {
    if (this.closed) return Promise.reject(new ApiError('unavailable'))
    const connection = this.connection(id)
    const key = `${id}/${connection.personId}/${connection.bindingId}/${sha}/${size}`
    const previous = this.avatarReads.get(key)
    if (previous) return previous
    const work = this.fetchAvatarBytes(id, sha, size).finally(() => this.avatarReads.delete(key))
    this.avatarReads.set(key, work)
    return work
  }
  private async fetchAvatarBytes(id: string, sha: string, size: number) {
    if (!/^[a-f0-9]{64}$/.test(sha) || ![64, 128, 256, 512, 1024].includes(size))
      throw new ApiError('validation_error')
    const box = this.box(id),
      key = `avatar/${sha}/${size}`
    try {
      await this.identify(id)
      const response = await this.client(id).response(`character/avatar/${sha}/${size}.png`)
      const bytes = Buffer.from(await response.arrayBuffer())
      if (response.headers.get('Content-Type')?.split(';')[0] !== 'image/png')
        throw new ApiError('invalid_response')
      const length = response.headers.get('Content-Length')
      if (length !== null && bytes.byteLength !== Number(length))
        throw new ApiError('content_hash_mismatch')
      box.cache(key, {
        bytes: bytes.toString('base64'),
        sha256: createHash('sha256').update(bytes).digest('hex'),
      })
      return new Uint8Array(bytes)
    } catch (error) {
      if (
        error instanceof ApiError &&
        ['unauthenticated', 'not_found', 'different_character', 'outbox_owner_mismatch'].includes(
          error.code,
        )
      )
        box.clearCache()
      if (error instanceof ApiError && ['transport_unknown', 'unavailable'].includes(error.code)) {
        const cached = box.cached<{ bytes: string; sha256: string }>(key)
        if (cached) {
          const bytes = Buffer.from(cached.bytes, 'base64')
          if (createHash('sha256').update(bytes).digest('hex') !== cached.sha256)
            throw new ApiError('content_hash_mismatch')
          return new Uint8Array(bytes)
        }
      }
      throw error
    }
  }
  async previewAvatar(server: string) {
    const meta = await this.meta(server)
    const path = meta.character.avatar_url
    if (path === null) return null
    if (!/^\/client\/v1\/character\/avatar\/[a-f0-9]{64}\/128\.png$/.test(path))
      throw new ApiError('invalid_response')
    const response = await new ApiClient(server).response(path.slice('/client/v1/'.length))
    return new Uint8Array(await response.arrayBuffer())
  }
  async characterCommand(id: string, command: CharacterCommand) {
    await this.identify(id)
    const commands = this.characterCommands(id)
    const item = commands.prepare(command)
    const result = await commands.run(this.client(id), item.requestId, true)
    this.emit(id, 'character-command', {})
    return result
  }
  linkCodes(id: string) {
    const box = this.box(id)
    let store = this.linkCodeStores.get(box)
    if (!store) {
      store = new LinkCodes(box)
      this.linkCodeStores.set(box, store)
    }
    return store
  }
  async issueLinkCode(id: string, purpose: 'chat' | 'connector' = 'chat') {
    await this.identify(id)
    const codes = this.linkCodes(id),
      item = codes.prepare(purpose)
    return this.verifyLinkCode(id, item.requestId)
  }
  async verifyLinkCode(id: string, requestId: string) {
    await this.identify(id)
    const result = await this.linkCodes(id).run(this.client(id), uuid(requestId))
    this.emit(id, 'link-code', {})
    return result
  }
  async verifyCharacterCommand(id: string, requestId: string) {
    await this.identify(id)
    const result = await this.characterCommands(id).run(this.client(id), uuid(requestId), true)
    this.emit(id, 'character-command', {})
    return result
  }
  async computerCommand(id: string, command: ComputerCommand) {
    const client = this.client(id)
    await this.box(id).verifyOwner(client)
    const commands = this.computerCommands(id)
    const item = commands.prepare(command)
    const result = await commands.run(client, item.requestId)
    this.emit(id, 'computer-command', {})
    return result
  }
  async verifyComputerCommand(id: string, requestId: string) {
    await this.identify(id)
    const result = await this.computerCommands(id).run(this.client(id), uuid(requestId), true)
    this.emit(id, 'computer-command', {})
    return result
  }
  async computerTicket(id: string, screen?: ComputerScreen) {
    await this.box(id).verifyOwner(this.client(id))
    return this.computerTickets.issue(this.client(id), screen)
  }
  async computerFile(id: string, path: string) {
    await this.box(id).verifyOwner(this.client(id))
    const cache = new ContentCache(join(this.contentCache(id).root, 'computer'))
    const item = await cache.download(
      this.client(id),
      `computer/files/content?${new URLSearchParams({ path })}`,
    )
    return { ...item, cache }
  }
  /** One answer, under its own request ID: the server settles it to the native request
   * once and the first answer wins; a lost reply is retried by the caller with the same ID. */
  async nativeAnswer(id: string, workId: string, permissionId: string, answer: NativeAnswer) {
    uuid(answer.requestId)
    const client = this.client(id)
    await this.identify(id)
    await this.box(id).verifyOwner(client)
    return client.post<NativeAnswerReceipt>(
      `works/${uuid(workId)}/native-requests/${encodeURIComponent(permissionId)}/answer`,
      {
        request_id: answer.requestId,
        ...(answer.response ? { response: answer.response } : { option_id: answer.optionId }),
      },
    )
  }
  private async sharingClient(id: string, minimum: number) {
    const { baseUrl, personId, bindingId, deviceId } = this.connection(id)
    const meta = await this.serverInfo(id)
    const current = this.connection(id)
    if (
      meta.api_revision < minimum ||
      baseUrl !== current.baseUrl ||
      personId !== current.personId ||
      bindingId !== current.bindingId ||
      deviceId !== current.deviceId
    )
      throw new ApiError('client_api_unavailable')
    return this.client(id)
  }
  /** One command on a granted instance under its own request ID: the server replays the
   * same ID as the same command, so a lost reply is asked again with it. Any person may
   * grant their own instance or answer for it; the server checks ownership. */
  async agentShare(id: string, command: AgentShareCommand) {
    uuid(command.requestId)
    const client = await this.sharingClient(id, 19)
    if (command.action === 'publish')
      return client.post<unknown>('agent-shares', {
        request_id: command.requestId,
        instance_id: artifactIdentity(command.instanceId),
        // The person may be typed by hand; it goes in the body, and the server answers a
        // malformed one with validation_error.
        grantee_person_id: command.granteePersonId,
        label: command.label,
      })
    if (command.action === 'revoke')
      return client.post<unknown>(`agent-shares/${uuid(command.grantId)}/revoke`, {
        request_id: command.requestId,
        stop: command.stop,
      })
    if (command.action === 'stop')
      return client.post<unknown>(`agent-shares/${uuid(command.grantId)}/stop`, {
        request_id: command.requestId,
        ...(command.operationId ? { operation_id: command.operationId } : {}),
      })
    if (!/^[1-9][0-9]*$/.test(command.permissionId)) throw new ApiError('validation_error')
    return client.post<unknown>(`agent-shares/requests/${command.permissionId}/answer`, {
      request_id: command.requestId,
      ...(command.response ? { response: command.response } : { option_id: command.optionId }),
    })
  }
  /** Opening an ability of the person's own computer to someone, or revoking it, under its own
   * request ID as above. */
  async computerAccess(id: string, command: ComputerAccessCommand) {
    uuid(command.requestId)
    const client = await this.sharingClient(id, 20)
    if (command.action === 'publish')
      return client.post<unknown>('computer-access', {
        request_id: command.requestId,
        device_id: uuid(command.deviceId),
        // May be typed by hand; the server answers a malformed one with validation_error.
        grantee_person_id: command.granteePersonId,
        label: command.label,
        access: command.access,
      })
    return client.post<unknown>(`computer-access/${uuid(command.grantId)}/revoke`, {
      request_id: command.requestId,
    })
  }
  async workCommand(id: string, command: WorkCommand, question?: WorkDraftQuestion) {
    uuid(command.workId)
    const commands = this.commands(id),
      client = this.client(id)
    const draftSnapshot = commands.draft(command.workId, undefined, question)
    let offline = false
    try {
      await this.identify(id)
      await this.box(id).verifyOwner(client)
    } catch (error) {
      if (error instanceof ApiError && ['transport_unknown', 'unavailable'].includes(error.code))
        offline = true
      else throw error
    }
    const item = commands.prepare(command, offline ? 'draft' : 'submitted', draftSnapshot, question)
    const result = offline ? item : await commands.send(client, item.requestId)
    this.emit(id, 'commands', {})
    return result
  }
  async verifyWorkCommand(id: string, requestId: string) {
    await this.identify(id)
    const result = await this.commands(id).verify(this.client(id), uuid(requestId))
    if (!this.closed) this.emit(id, 'commands', {})
    return result
  }
  uploads(id: string) {
    const box = this.box(id)
    let uploads = this.uploadStores.get(box)
    if (!uploads) {
      uploads = new Uploads(
        box,
        join(
          this.root,
          'connections',
          uuid(id),
          'uploads',
          uuid(box.owner.personId),
          uuid(box.owner.bindingId),
        ),
      )
      this.uploadStores.set(box, uploads)
    }
    return uploads
  }
  private contentCache(id: string) {
    const root = join(
      this.root,
      'connections',
      uuid(id),
      'cache',
      uuid(this.connection(id).personId),
    )
    // Native Windows drop targets can truncate paths under the nested private cache.
    return new ContentCache(
      root,
      join(tmpdir(), 'yuki-originals-' + createHash('sha256').update(root).digest('hex')),
    )
  }
  async artifact(id: string, source: ArtifactSource) {
    const identity = artifactIdentity(source.artifactId)
    if (!/^[a-f0-9]{64}$/.test(source.version)) throw new ApiError('validation_error')
    await this.identify(id)
    const parent = this.contentCache(id)
    const cache = new ContentCache(
      join(parent.root, 'artifacts'),
      join(parent.exportRoot, 'artifacts'),
    )
    try {
      const content = await cache.download(
        this.client(id),
        `artifacts/${identity}?version=${source.version}`,
        source.version,
      )
      const filename = content.filename ?? identity
      return {
        ...content,
        cache,
        filename,
        mime: previewMime(
          filename,
          content.mime === 'application/octet-stream' ? undefined : content.mime,
        ),
      }
    } catch (error) {
      if (
        error instanceof ApiError &&
        ['not_found', 'unauthenticated', 'outbox_owner_mismatch'].includes(error.code)
      ) {
        await this.previews.closeSource(id, mediaSourceKey(source))
        if (!this.previews.inUse(join(cache.root, source.version + '.blob')))
          await cache.remove(source.version)
      }
      throw error
    }
  }
  async artifactContent(id: string, source: ArtifactSource) {
    const item = await this.artifact(id, source)
    const path = this.savedArtifact(id, source)
    const saved =
      !!path &&
      (await stat(path).then(
        (info) => info.isFile(),
        () => false,
      ))
    return {
      saved,
      preview: await this.preview(id, source, item),
      bytes: /^(text\/|application\/json$)/.test(item.mime)
        ? await item.cache.bytes(item.path, item.sha256)
        : null,
      sha256: item.sha256,
      filename: item.filename,
      mime: item.mime,
    }
  }
  savedArtifact(id: string, source: ArtifactSource, path?: string) {
    const identity = artifactIdentity(source.artifactId)
    if (!/^[a-f0-9]{64}$/.test(source.version)) throw new ApiError('validation_error')
    const key = `saved-artifact/${identity}/${source.version}`
    if (path) this.box(id).cache(key, path)
    return this.box(id).cached<string>(key)
  }
  async retryUpload(id: string, requestId: string) {
    await this.identify(id)
    const result = await this.uploads(id).upload(this.client(id), uuid(requestId))
    this.emit(id, 'outbox', {})
    return result
  }
  async stage(id: string, paths: string[]) {
    const uploads = this.uploads(id)
    for (const path of paths) {
      const item = await uploads.stage(path)
      void this.retryUpload(id, item.requestId).catch(() => {})
    }
    this.emit(id, 'outbox', {})
    return uploads.list()
  }
  async record(id: string, bytes: Uint8Array) {
    const item = await this.uploads(id).record(bytes)
    void this.retryUpload(id, item.requestId).catch(() => {})
    this.emit(id, 'outbox', {})
    return item
  }
  async attachment(id: string, source: AttachmentSource) {
    if (
      !Number.isSafeInteger(source.eventId) ||
      source.eventId < 1 ||
      !Number.isSafeInteger(source.index) ||
      source.index < 0
    )
      throw new ApiError('validation_error')
    const page = await this.read<EventsPage>(id, {
      kind: 'events',
      conversationId: uuid(source.conversationId),
      after: source.eventId - 1,
      limit: 1,
    })
    const event = page.items.find((item) => item.event_id === source.eventId),
      attachment = event?.attachments.find((item) => item.attachment_index === source.index)
    const key = `content/${source.conversationId}/${source.eventId}/${source.index}`,
      cache = this.contentCache(id),
      previous = this.box(id).cached<string>(key)
    if (!attachment) {
      if (previous) {
        await this.previews.closeSource(id, mediaSourceKey(source))
        if (!this.previews.inUse(join(cache.root, previous + '.blob'))) await cache.remove(previous)
      }
      throw new ApiError('not_found')
    }
    if (attachment.artifact_id) throw new ApiError('validation_error')
    let downloaded: Awaited<ReturnType<ContentCache['download']>>
    try {
      downloaded = await cache.download(
        this.client(id),
        `conversations/${source.conversationId}/events/${source.eventId}/attachments/${source.index}`,
      )
    } catch (error) {
      if (
        previous &&
        error instanceof ApiError &&
        ['not_found', 'media_unavailable'].includes(error.code)
      ) {
        await this.previews.closeSource(id, mediaSourceKey(source))
        if (!this.previews.inUse(join(cache.root, previous + '.blob'))) await cache.remove(previous)
      }
      throw error
    }
    this.box(id).cache(key, downloaded.sha256)
    return {
      ...downloaded,
      cache,
      filename: attachment.filename ?? downloaded.filename ?? 'attachment',
      mime: previewMime(
        attachment.filename ?? downloaded.filename ?? '',
        attachment.mime_type && attachment.mime_type !== 'application/octet-stream'
          ? attachment.mime_type
          : downloaded.mime,
        attachment.kind,
      ),
    }
  }
  async content(id: string, source: AttachmentSource) {
    const item = await this.attachment(id, source)
    return {
      preview: await this.preview(id, source, item),
      bytes: /^(text\/|application\/json$)/.test(item.mime)
        ? await item.cache.bytes(item.path, item.sha256)
        : null,
      sha256: item.sha256,
      mime: item.mime,
      filename: item.filename,
    }
  }
  private async preview(
    id: string,
    source: ArtifactSource | AttachmentSource,
    item: { path: string; mime: string; expiresAt?: number },
  ) {
    if (!/^(image\/|video\/|audio\/|application\/pdf$)/.test(item.mime)) return undefined
    const result = await this.previews.open(
      id,
      mediaSourceKey(source),
      item.path,
      item.mime,
      item.expiresAt,
    )
    if (this.closed || this.frozen.has(id)) {
      await this.previews.release(id, result.id)
      throw new ApiError('logout_pending')
    }
    return result
  }
  async meta(server: string, inspectOnly = false) {
    const meta = await new ApiClient(server, undefined, undefined, this.version).get<Meta>('meta')
    if (
      !meta?.character ||
      typeof meta.character.display_name !== 'string' ||
      !Number.isInteger(meta.api_revision) ||
      (meta.min_client?.desktop !== null && typeof meta.min_client?.desktop !== 'string')
    )
      throw new ApiError('invalid_response')
    uuid(meta.character.id)
    if (inspectOnly) return meta
    if (meta.api_revision < REQUIRED_API_REVISION)
      throw new ApiError('server_upgrade_required', String(meta.api_revision), {
        server_version: meta.server_version,
      })
    const compatible =
      meta.min_client.desktop === null || meetsMinimum(this.version, meta.min_client.desktop)
    if (compatible === null) throw new ApiError('invalid_response')
    if (!compatible) throw new ApiError('client_upgrade_required')
    return meta
  }
  private rememberName(id: string, name: string) {
    if (this.connection(id).name === name) return
    this.saveConnections(
      this.list().map((item) => (item.characterId === id ? { ...item, name } : item)),
    )
    this.emit(id, 'connection-name', { name })
  }
  private identify(id: string) {
    let pending = this.identified.get(id)
    if (!pending) {
      pending = this.meta(this.connection(id).baseUrl)
        .then((meta) => {
          if (this.identified.get(id) !== pending) throw new ApiError('precondition_failed')
          if (meta.character.id !== id) throw new ApiError('different_character')
          this.rememberName(id, meta.character.display_name)
          this.onIdentity?.(id, meta.character.display_name)
          // A fresh identity check can succeed while SSE is backing off. Resume
          // that same subscription. Only its sync establishes the online state.
          this.streams.get(id)?.wake?.()
          return meta
        })
        .catch((error) => {
          if (this.identified.get(id) === pending) this.identified.delete(id)
          throw error
        })
      this.identified.set(id, pending)
    }
    return pending
  }
  async pair(
    server: string,
    code: string,
    label: string,
    transport: Transport = { kind: 'direct' },
  ) {
    const epochs = new Map(this.epochs),
      baseUrl = normalizeServer(server)
    if (transport.kind === 'ssh') await this.tunnels.ensure(transport)
    const meta = await this.meta(baseUrl)
    if (
      (epochs.get(meta.character.id) ?? 0) !== (this.epochs.get(meta.character.id) ?? 0) ||
      this.frozen.has(meta.character.id) ||
      this.connections.get(meta.character.id)?.logout
    )
      throw new ApiError('logout_pending')
    return this.trackActivity(meta.character.id, () =>
      this.pairVerified(baseUrl, meta, code, label, epochs.get(meta.character.id) ?? 0, transport),
    )
  }
  private async pairVerified(
    baseUrl: string,
    meta: Meta,
    code: string,
    label: string,
    epoch: number,
    transport: Transport,
  ) {
    await this.credentials.preparePersistence()
    const paired = await new ApiClient(baseUrl, undefined, undefined, this.version).post<{
      device_id: string
      token: string
    }>('pair', { code, device_label: label })
    const pending: PendingPairing = {
      characterId: uuid(meta.character.id),
      baseUrl,
      name: meta.character.display_name,
      deviceId: uuid(paired.device_id),
      persistentCredentials: this.credentials.set(
        `pending-device/${meta.character.id}/${paired.device_id}`,
        paired.token,
      ),
      transport,
    }
    this.store.set('pending-pairings', [...this.pendingPairings(), pending])
    return this.completePairing(pending, meta, epoch)
  }
  // Only the network response is shared. Once a hint, reconnection, address
  // change or new pairing intervenes, a later reader starts its own request.
  private projection<T>(id: string, path: string) {
    let reading = this.reads.get(id)
    if (!reading) this.reads.set(id, (reading = { revision: 0, pages: new Map() }))
    const { revision, pages } = reading
    const pending = pages.get(path)
    if (pending?.revision === revision) return pending.task as Promise<Projection<T>>
    // A hint stops reuse, but only a newer read of this very page takes
    // ownership of the offline copy. A simultaneous unrelated page still lands.
    const task: Promise<Projection<T>> = this.client(id)
      .get<T>(path)
      .then((value) => ({
        value,
        cache: this.reads.get(id) === reading && pages.get(path)?.task === task,
      }))
      .finally(() => {
        if (pages.get(path)?.task === task) pages.delete(path)
        if (!pages.size && this.reads.get(id) === reading) this.reads.delete(id)
      })
    pages.set(path, { revision, task })
    return task
  }
  async read<T>(id: string, route: ApiRead, offlineCache = true): Promise<T> {
    let path: string
    if (route.kind === 'me' || route.kind === 'character' || route.kind === 'computer')
      path = route.kind
    else if (route.kind === 'character-status') path = 'character/status'
    else if (route.kind === 'proactive-route') path = 'me/proactive-route'
    else if (route.kind === 'memory') {
      if (!['me', 'self'].includes(route.about)) throw new ApiError('validation_error')
      const params = new URLSearchParams({ about: route.about, limit: '50' })
      if (route.cursor) params.set('cursor', route.cursor)
      path = `${memoryFacts}?${params}`
    } else if (route.kind === 'memory-fact') {
      if (!Number.isSafeInteger(route.factId) || route.factId < 1)
        throw new ApiError('validation_error')
      path = `${memoryFacts}/${route.factId}`
    } else if (route.kind === 'automations') {
      if (!['mine', 'self'].includes(route.scope)) throw new ApiError('validation_error')
      path = `automations?scope=${route.scope}`
    } else if (route.kind === 'capabilities') path = 'character/capabilities'
    else if (route.kind === 'computer-files') {
      const params = new URLSearchParams({ path: route.path })
      if (route.cursor) params.set('cursor', route.cursor)
      path = `computer/files?${params}`
    } else if (route.kind === 'home') path = 'home?works=active'
    else if (route.kind === 'request') path = `requests/${uuid(route.requestId)}`
    else if (route.kind === 'event-request') {
      if (!Number.isSafeInteger(route.eventId) || route.eventId < 1)
        throw new ApiError('validation_error')
      path = `events/${route.eventId}/request`
    } else if (route.kind === 'answer-receipt') {
      const base =
        route.workId === undefined
          ? 'agent-shares/requests'
          : `works/${uuid(route.workId)}/native-requests`
      path = `${base}/${encodeURIComponent(route.permissionId)}/answer?request_id=${uuid(route.requestId)}`
    } else if (route.kind === 'work') path = `works/${uuid(route.workId)}`
    else if (route.kind === 'activity')
      path = `activity?conversation_id=${uuid(route.conversationId)}`
    else if (route.kind === 'works') {
      const params = new URLSearchParams({ group: route.group, origin: route.origin, limit: '50' })
      if (route.before) params.set('before', route.before)
      path = `works?${params}`
    } else if (route.kind === 'steps') {
      const params = new URLSearchParams({ limit: '100' })
      if (route.after) params.set('after', route.after)
      path = `works/${uuid(route.workId)}/steps?${params}`
    } else if (route.kind === 'delegations') {
      if (!['active', 'ended'].includes(route.group)) throw new ApiError('validation_error')
      path = `delegations?group=${route.group}`
    } else if (route.kind === 'agent-shares') path = 'agent-shares'
    else if (route.kind === 'agent-share-requests') path = 'agent-shares/requests'
    else if (route.kind === 'computer-access') path = 'computer-access'
    else if (route.kind === 'artifacts') {
      const params = new URLSearchParams({ kind: route.category, limit: '50' })
      if (route.cursor) params.set('cursor', route.cursor)
      path = `artifacts?${params}`
    } else if (route.kind === 'events') {
      const query = new URLSearchParams({ limit: String(route.limit ?? 50) })
      if (route.after !== undefined) query.set('after', String(route.after))
      if (route.before !== undefined) query.set('before', String(route.before))
      path = `conversations/${uuid(route.conversationId)}/events?${query}`
    } else throw new ApiError('validation_error')
    // Yuki's own computer; access to a person's computers is not part of it.
    const yukiComputer = route.kind === 'computer' || route.kind === 'computer-files'
    const box = this.box(id)
    const generation = box.cacheGeneration
    const connection = this.connection(id)
    const current = () =>
      box === this.box(id) &&
      connection.deviceId === this.connection(id).deviceId &&
      connection.baseUrl === this.connection(id).baseUrl
    // A cached permission list cannot establish current ownership or disposition.
    const live = ['request', 'event-request', 'answer-receipt', 'agent-share-requests'].includes(
      route.kind,
    )
    try {
      const meta = await this.identify(id)
      if (meta.api_revision < 22) {
        if (route.kind === 'event-request') return { found: false } as T
        if (route.kind === 'answer-receipt') return { settlement: 'unknown' } as T
      }
      // Servers before Client API 14 keep no delegation or observation records.
      if (route.kind === 'delegations' && meta.api_revision < 14) return { delegations: [] } as T
      // Servers before Client API 19 cannot grant an instance to a person (18 shared it in a
      // group under a scope, a shape this app no longer reads).
      if (route.kind === 'agent-shares' && meta.api_revision < 19)
        return { published: [], received: [], instances: [], candidates: [] } as T
      if (route.kind === 'agent-share-requests' && meta.api_revision < 19)
        return { requests: [] } as T
      // Servers before Client API 20 cannot open a computer to a person.
      if (route.kind === 'computer-access' && meta.api_revision < 20)
        return { published: [], received: [], computers: [], candidates: [] } as T
      const { value, cache } =
        live || yukiComputer || route.kind === 'me' || route.kind === 'proactive-route'
          ? { value: await this.client(id).get<T>(path), cache: yukiComputer }
          : await this.projection<T>(id, path)
      // An old success or failure cannot restore or purge a newer device's data.
      if (!current() || generation !== box.cacheGeneration)
        throw new ApiError('precondition_failed')
      if (cache) box.cache(path, value)
      if (cache && route.kind === 'character') {
        this.rememberName(id, (value as Profile).display_name)
        this.onProfile?.(id, value as Profile)
      }
      return value
    } catch (error) {
      if (error instanceof ApiError) {
        if (!current()) throw new ApiError('precondition_failed')
        // Another read or the stream already cleared this device's private data.
        // Preserve the server's error (including concurrent 401s) without a second purge.
        if (generation !== box.cacheGeneration) throw error
        // A lost answer may never have reached the server. Missing that answer says
        // nothing about the visibility of unrelated chat history.
        if (route.kind === 'answer-receipt' && error.code === 'not_found')
          return { settlement: 'unknown' } as T
        if (route.kind === 'event-request' && error.code === 'not_found')
          return { found: false } as T
        // The detail of a corrected or retracted memory ceases to exist. Invalidate
        // its offline projections, including pending pages, not the owner's receipts.
        if (route.kind === 'memory-fact' && error.code === 'not_found') {
          this.reads.get(id)?.pages.forEach((_, key, pages) => {
            if (key === path || key.startsWith(memoryFacts + '?')) pages.delete(key)
          })
          box.db
            .prepare('DELETE FROM read_cache WHERE key=? OR key GLOB ?')
            .run(path, memoryFacts + '[?]*')
          throw error
        }
        if (
          error.code === 'forbidden' &&
          ((route.kind === 'automations' && route.scope === 'self') ||
            route.kind === 'agent-shares' ||
            route.kind === 'computer-access')
        )
          box.db.prepare('DELETE FROM read_cache WHERE key=?').run(path)
        if (error.code === 'forbidden' && yukiComputer) {
          box.db
            .prepare("DELETE FROM read_cache WHERE key='computer' OR key GLOB 'computer/*'")
            .run()
          await new ContentCache(join(this.contentCache(id).root, 'computer')).clear()
        }
        if (['unauthenticated', 'not_found', 'outbox_owner_mismatch'].includes(error.code)) {
          this.reads.delete(id)
          box.clearCache()
          await this.contentCache(id).clear()
        }
        if (['transport_unknown', 'unavailable'].includes(error.code)) {
          const stream = this.streams.get(id)
          if (stream) stream.failedRead = true
          const code = this.lost(id, error.code)
          this.emit(id, 'connection', { state: 'offline', code })
          const cached =
            offlineCache && !live && !yukiComputer && route.kind !== 'proactive-route'
              ? box.cached<T>(path)
              : undefined
          if (cached !== undefined) {
            if (route.kind === 'character') this.onProfile?.(id, cached as Profile)
            return cached
          }
          if (code !== error.code) throw new ApiError(code)
        }
      }
      throw error
    }
  }
  // The server's identity is settled first (cached while connected), then the message is
  // recorded and shown at once; the owner check and submission continue in the background.
  async queue(
    id: string,
    text: string,
    uploadIds: string[] = [],
    agentTarget?: OutboxItem['body']['agent_target'],
  ) {
    const box = this.box(id),
      client = this.client(id),
      uploads = this.uploads(id),
      draftSnapshot = agentTarget ? null : box.draft()
    let offline = false
    try {
      await this.identify(id)
    } catch (error) {
      if (error instanceof ApiError && ['transport_unknown', 'unavailable'].includes(error.code))
        offline = true
      else throw error
    }
    const item = box.prepare(
      text,
      'draft',
      draftSnapshot,
      uploads.references(uploadIds),
      () => uploadIds.forEach((item) => uploads.remove(item)),
      agentTarget,
    )
    const delivery = offline
      ? Promise.resolve(item)
      : this.check(id, item.requestId, () => box.send(client, item.requestId))
    this.emit(id, 'outbox', {})
    return { item, delivery }
  }
  async send(
    id: string,
    text: string,
    uploadIds: string[] = [],
    agentTarget?: OutboxItem['body']['agent_target'],
  ): Promise<OutboxItem> {
    return (await this.queue(id, text, uploadIds, agentTarget)).delivery
  }
  outbox(id: string, range?: OutboxRange) {
    return this.box(id)
      .list(range)
      .map((item) => ({
        ...item,
        // Still in this process's hands: a draft being checked, or a request on its way that
        // has met no problem. Only what is left unconfirmed asks the person to look.
        sending:
          this.checking.has(`${id}/${item.requestId}`) && (item.state === 'draft' || !item.problem),
      }))
  }
  private check(id: string, requestId: string, begin: () => Promise<OutboxItem>) {
    const key = `${id}/${uuid(requestId)}`
    const previous = this.checking.get(key)
    if (previous) return previous
    const box = this.box(id)
    let revision = box.deliveryRevision
    const pending = begin()
      .then(async (result) => {
        // A delivery or reconnect can arrive before either the POST acknowledgement
        // or the last receipt GET. Only check accepted items, never resubmit here.
        while (
          revision !== box.deliveryRevision &&
          result.state === 'accepted' &&
          !this.closed &&
          !this.frozen.has(id) &&
          this.box(id) === box
        ) {
          revision = box.deliveryRevision
          result = await box.verify(this.client(id), requestId)
        }
        return result
      })
      .finally(() => {
        this.checking.delete(key)
        if (!this.closed) this.emit(id, 'outbox', {})
      })
    this.checking.set(key, pending)
    return pending
  }
  async verify(id: string, requestId: string) {
    return this.check(id, requestId, async () => {
      await this.identify(id)
      return this.box(id).verify(this.client(id), requestId)
    })
  }
  start(id: string) {
    if (this.frozen.has(id) || this.connection(id).logout) return
    this.identified.delete(id)
    this.reads.delete(id)
    try {
      if (!this.credentials.get(`device/${id}/${this.connection(id).personId}`)) return
    } catch {
      this.emit(id, 'connection', { state: 'offline', code: 'credentials_unavailable' })
      return
    }
    const transport = this.connection(id).transport
    if (transport?.kind === 'ssh') void this.tunnels.ensure(transport).catch(() => {})
    this.streams.get(id)?.abort()
    const controller = new Subscription()
    this.streams.set(id, controller)
    void this.stream(id, controller)
    clearTimeout(this.retries.get(id))
    this.retry(id, 1000, controller)
  }
  private retry(id: string, delay: number, controller: AbortController) {
    if (
      this.closed ||
      controller.signal.aborted ||
      this.streams.get(id) !== controller ||
      this.frozen.has(id) ||
      !this.connections.has(id) ||
      this.connection(id).logout
    )
      return
    this.retries.set(
      id,
      setTimeout(() => {
        if (controller.signal.aborted || this.streams.get(id) !== controller || this.closed) return
        for (const item of this.uploads(id)
          .list()
          .filter((item) => item.state !== 'ready' && item.state !== 'failed'))
          void this.retryUpload(id, item.requestId).catch(() => {})
        void Promise.all([
          ...this.linkCodes(id)
            .pendingIds()
            .map((key) => this.verifyLinkCode(id, key).catch(() => {})),
          ...this.box(id)
            .pendingMessages('retry')
            .map((key) => this.verify(id, key).catch(() => {})),
          ...this.commands(id)
            .pendingIds()
            .map((key) => this.verifyWorkCommand(id, key).catch(() => {})),
        ]).finally(() => this.retry(id, Math.min(delay * 2, 60000), controller))
      }, delay),
    )
  }
  reconnect(id = this.store.get<string>('selectedCharacterId') ?? this.list()[0]?.characterId) {
    if (id) this.start(id)
  }
  // Coming back to the app (focus, waking) reconnects only streams that have gone quiet: the
  // server sends a keepalive every 15 seconds, so a live one has been heard from since.
  revive() {
    for (const [id, stream] of this.streams) {
      if (stream.wake) stream.wake()
      else if (Date.now() - stream.heard > 20000) this.start(id)
      else if (stream.failedRead) {
        stream.failedRead = false
        this.emit(id, 'retry-reads', {})
      }
    }
  }
  private async stream(id: string, controller: Subscription) {
    let delay = 1000
    while (!controller.signal.aborted) {
      try {
        const transport = this.connection(id).transport
        if (transport?.kind === 'ssh') await this.tunnels.ensure(transport)
        if (controller.signal.aborted) break
        const meta = await this.identify(id)
        if (controller.signal.aborted) break
        const client = this.client(id)
        await readStream(
          client,
          controller.signal,
          (kind, data) => {
            if (controller.signal.aborted || this.streams.get(id) !== controller) return
            const reconnect = kind === 'sync' && !(data as { replacement?: boolean }).replacement
            if (reconnect) {
              delay = 1000
              controller.failedRead = false
              this.emit(id, 'connection', { state: 'online' })
            }
            // A chat update cannot settle a Soul edit, a link code or a grant.
            // Only reconnect needs to resume every interrupted submission.
            if (reconnect) {
              for (const key of this.linkCodes(id).pendingIds())
                void this.verifyLinkCode(id, key).catch(() => {})
              for (const key of this.soul(id).pendingIds())
                void this.verifySoulCommand(id, key).catch(() => {})
              for (const key of this.characterCommands(id).pendingIds())
                void this.verifyCharacterCommand(id, key).catch(() => {})
              for (const key of this.computerCommands(id).pendingIds())
                void this.verifyComputerCommand(id, key).catch(() => {})
              for (const key of this.commands(id).pendingIds())
                void this.verifyWorkCommand(id, key).catch(() => {})
            }
            if (
              reconnect ||
              (kind === 'receipts' && receiptChanged(kind, data, 'delivery')) ||
              (meta.api_revision < 22 &&
                ((kind === 'conversation' &&
                  (data as { conversation_id: string }).conversation_id ===
                    this.connection(id).conversationId) ||
                  kind === 'work'))
            ) {
              const box = this.box(id)
              box.deliveryRevision++
              for (const key of box.pendingMessages(reconnect ? 'all' : 'accepted'))
                void this.verify(id, key).catch(() => {})
            }
            // Keep generic refresh for management views. Newer servers also send
            // targeted receipt scopes, even alongside unrelated conversation events.
            for (const target of refreshTargets(kind, data))
              this.emit(
                id,
                target,
                target === 'refresh' && meta.api_revision >= 22
                  ? { ...(data as object), receiptScopes: true }
                  : data,
              )
          },
          () => {
            controller.heard = Date.now()
          },
          'stream?works=active',
        )
        if (controller.signal.aborted) break
        this.identified.delete(id)
        this.emit(id, 'connection', { state: 'offline' })
      } catch (error) {
        if (controller.signal.aborted) break
        this.identified.delete(id)
        const code = this.lost(id, error instanceof ApiError ? error.code : 'transport_unknown')
        if (code === 'unauthenticated') {
          this.reads.delete(id)
          this.box(id).clearCache()
          const content = this.contentCache(id)
          await this.previews.close(id)
          await content.clear()
          if (controller.signal.aborted) break
        }
        this.emit(id, 'connection', { state: 'offline', code })
        if (
          [
            'unauthenticated',
            'different_character',
            'server_upgrade_required',
            'client_upgrade_required',
          ].includes(code)
        ) {
          break
        }
      }
      if (controller.signal.aborted) break
      await new Promise<void>((resolve) => {
        const done = () => {
          controller.heard = Date.now()
          controller.wake = undefined
          clearTimeout(timer)
          controller.signal.removeEventListener('abort', done)
          resolve()
        }
        const timer = setTimeout(done, delay)
        controller.wake = done
        controller.signal.addEventListener('abort', done, { once: true })
      })
      delay = Math.min(delay * 2, 30000)
    }
  }
  suspendForUpdate() {
    const owned = this.list()
      .filter((item) => !this.frozen.has(item.characterId) && !item.logout)
      .map((item) => item.characterId)
    for (const id of owned) this.freeze(id)
    return { ids: owned, settled: Promise.all(owned.map((id) => this.drain(id))) }
  }
  resumeAfterUpdate(ids: string[]) {
    for (const id of ids) {
      this.frozen.delete(id)
      if (!this.closed && this.connections.has(id) && !this.connection(id).logout) this.start(id)
    }
  }
  close() {
    this.closed = true
    this.streams.forEach((controller) => controller.abort())
    this.retries.forEach((timer) => clearTimeout(timer))
    // Reads already in flight settle before their database is closed.
    return Promise.allSettled([
      ...[...this.activities.values()].flatMap((active) => [...active]),
      this.previews.close(),
      ...this.logouts.values(),
      ...[...this.finishes.values()].map((value) => value.work),
      ...this.avatarReads.values(),
      ...this.soulReads,
      ...this.checking.values(),
      ...[...this.uploadStores.values()].map((uploads) => uploads.settled()),
      ...[...this.commandStores.values()].map((commands) => commands.settle()),
      ...[...this.computerStores.values()].map((commands) => commands.settled()),
      ...[...this.characterStores.values()].map((commands) => commands.settle()),
      ...[...this.soulStores.values()].map((soul) => soul.settled()),
      ...[...this.linkCodeStores.values()].map((codes) => codes.settled()),
    ]).then(async () => {
      this.outboxes.forEach((box) => {
        if (box.db.open) box.db.close()
      })
      await this.tunnels.closeAll()
    })
  }

  async connectorAdmission(id: string, deviceId: string) {
    const catalog = await this.agentRead<components['schemas']['NativeDirectory']>(id, 'devices')
    const device = catalog.devices.find((item) => item.id === deviceId)
    return {
      matched: !!device,
      connected: device?.online ?? false,
      ...(catalog.connector_protocol !== undefined
        ? { serverProtocol: catalog.connector_protocol }
        : {}),
      ...(catalog.min_connector_protocol !== undefined
        ? { serverMinProtocol: catalog.min_connector_protocol }
        : {}),
      ...(!device ? { problem: 'connector_other_person' } : {}),
      instances: catalog.instances
        .filter((item) => item.device_id === deviceId)
        .map((item) => ({
          id: item.id,
          label: item.label,
          driver: item.driver,
          localId: item.local_id,
          online: item.online,
          status: item.status,
          errorType: item.error_type,
        })),
    }
  }

  async agentRead<T>(id: string, path: string): Promise<T> {
    return this.agentRequest<T>(id, path)
  }

  async agentRequest<T>(id: string, path: string, init?: RequestInit): Promise<T> {
    await this.identify(id)
    const client = this.client(id)
    await this.box(id).verifyOwner(client)
    const agents = new ApiClient(
      client.base,
      client.token,
      undefined,
      this.version,
      fetch,
      'agents/v1',
    )
    const response = await agents.response(path, init)
    return (await response.json()) as T
  }

  async authorizeConnector(id: string) {
    const result = await this.issueLinkCode(id, 'connector')
    if (!result.code) throw new ApiError('connector_authorization_unconfirmed')
    return { server: this.connection(id).baseUrl, code: result.code }
  }

  private async completePairing(pending: PendingPairing, meta: Meta, epoch: number) {
    const baseUrl = pending.baseUrl,
      pendingKey = `pending-device/${pending.characterId}/${pending.deviceId}`,
      token = this.credentials.get(pendingKey)
    if (!token) throw new ApiError('credentials_unavailable')
    let me = await new ApiClient(baseUrl, token, undefined, this.version).get<Me>('me')
    const characterId = uuid(meta.character.id)
    const existing = this.connections.get(characterId)
    if (existing) {
      try {
        // A merged Person's new token may default to another App binding. Prove
        // access to the original owner namespace before touching its local data.
        me = await new ApiClient(baseUrl, token, existing.bindingId, this.version).get<Me>('me')
        const binding = me.bindings.find(
          (item) => item.binding_id === existing.bindingId && item.platform === 'app',
        )
        if (
          !binding ||
          binding.source_person_id !== existing.personId ||
          me.request_person_id !== existing.personId ||
          me.conversation_id !== existing.conversationId
        )
          throw new ApiError('different_person')
      } catch (error) {
        if (
          error instanceof ApiError &&
          ['not_found', 'different_person', 'outbox_owner_mismatch'].includes(error.code)
        ) {
          await new ApiClient(baseUrl, token, undefined, this.version).response(
            `devices/${pending.deviceId}`,
            { method: 'DELETE' },
          )
          this.forgetPairing(pending.characterId, pending.deviceId)
          throw new ApiError('different_person')
        }
        throw error
      }
    }
    // Logout drains admitted pairings, then revokes the device that actually became current.
    const currentEpoch = this.epochs.get(characterId) ?? 0,
      drainingLogout = this.logouts.has(characterId) && currentEpoch === epoch + 1
    if (
      this.closed ||
      (!drainingLogout && (this.frozen.has(characterId) || currentEpoch !== epoch)) ||
      !this.pendingPairings().some(
        (item) =>
          item.characterId === characterId &&
          item.deviceId === pending.deviceId &&
          item.baseUrl === baseUrl,
      ) ||
      this.credentials.get(pendingKey) !== token
    )
      throw new ApiError('precondition_failed')
    const persistentCredentials = this.credentials.set(
      `device/${characterId}/${me.request_person_id}`,
      token,
    )
    const connection: Connection = {
      characterId,
      baseUrl,
      name: meta.character.display_name,
      personId: uuid(me.request_person_id),
      bindingId: uuid(me.binding_id),
      conversationId: uuid(me.conversation_id),
      persistentCredentials,
      transport: pending.transport ?? { kind: 'direct' },
      deviceId: pending.deviceId,
    }
    this.saveConnections([
      ...this.list().filter((item) => item.characterId !== characterId),
      connection,
    ])
    this.forgetPairing(pending.characterId, pending.deviceId)
    this.onIdentity?.(characterId, meta.character.display_name)
    this.start(characterId)
    return connection
  }

  exportRetiredHistory(id: string) {
    return exportRetired(this.box(id))
  }

  retiredHistory(id: string) {
    return retiredSummary(this.box(id))
  }

  async resumePairing(characterId: string, deviceId: string) {
    const pending = this.pendingPairings().find(
      (item) => item.characterId === characterId && item.deviceId === deviceId,
    )
    if (!pending) throw new ApiError('not_found')
    if (this.frozen.has(characterId) || this.connections.get(characterId)?.logout)
      throw new ApiError('logout_pending')
    if (pending.transport?.kind === 'ssh') await this.tunnels.ensure(pending.transport)
    const epoch = this.epochs.get(characterId) ?? 0,
      meta = await this.meta(pending.baseUrl)
    if (meta.character.id !== characterId) throw new ApiError('different_character')
    if (
      (this.epochs.get(characterId) ?? 0) !== epoch ||
      this.frozen.has(characterId) ||
      this.connections.get(characterId)?.logout
    )
      throw new ApiError('logout_pending')
    return this.trackActivity(characterId, () => this.completePairing(pending, meta, epoch))
  }

  forgetPairing(characterId: string, deviceId: string) {
    this.credentials.remove(`pending-device/${characterId}/${deviceId}`)
    this.store.set(
      'pending-pairings',
      this.pendingPairings().filter(
        (item) => item.characterId !== characterId || item.deviceId !== deviceId,
      ),
    )
  }

  pendingPairings() {
    return this.store.get<PendingPairing[]>('pending-pairings') ?? []
  }
}
