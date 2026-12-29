import { createHash, randomUUID } from 'node:crypto'
import { gt, valid } from 'semver'
import { isProtocolSupported } from '../shared/connector'
import type { components } from '../shared/contract.gen'
import type { ManagedResult, ManagedState, ManagedTarget } from '../shared/managed-updates'
import type { AgentConnector } from './agent-connector'
import { type ApiClient, ApiError } from './api/client'
import type { Connections } from './connections'
import type { ServerUpdates } from './server-updates'
import type { LocalStore } from './store'
import type { AppUpdates } from './updates'

interface Options {
  connections: Pick<Connections, 'connection' | 'client'>
  servers: Pick<ServerUpdates, 'acceptsUpdates' | 'inspect' | 'apply' | 'verifyHealth'>
  connector: Pick<AgentConnector, 'state' | 'upgradeManaged'>
  desktop: Pick<AppUpdates, 'state' | 'check' | 'download'>
  installDesktop(): Promise<boolean>
  store: Pick<LocalStore, 'get' | 'set'>
}
interface Receipt {
  operation: string
  remote: boolean
  target: ManagedTarget
  result: ManagedResult
  reported?: ManagedResult['status']
  reconnect?: boolean
  artifacts?: string
}
interface Offer {
  target: ManagedTarget
  reconnect?: boolean
  artifacts?: string
  install(): Promise<void>
}
const reference = (...facts: unknown[]) =>
  createHash('sha256').update(JSON.stringify(facts)).digest('hex')
const newer = (current?: string, version?: string) =>
  current && version && valid(current) && valid(version) && gt(version, current) ? version : null
const needsReport = (receipt: Receipt) =>
  receipt.remote && receipt.result.status !== receipt.reported

/** The Bot can select from local offers. Only this main process holds the installations and
 * decides which bytes, deployment and paired device those references identify. */
export class ManagedUpdates {
  private readonly busy = new Set<string>()
  private readonly inventory = new Map<string, { checked: number; targets: ManagedTarget[] }>()
  private readonly reviewed = new Map<string, ManagedTarget[]>()
  constructor(private readonly options: Options) {}

  private key(id: string) {
    const { baseUrl, transport, personId, bindingId, deviceId } =
      this.options.connections.connection(id)
    return 'updates/' + reference(id, baseUrl, transport, personId, bindingId, deviceId)
  }
  // The Bot has one catalogue per chat device. A different address cannot grant
  // consent, and removing the grant must also cover every previously used route.
  private permission(id: string) {
    const { personId, deviceId, bindingId } = this.options.connections.connection(id)
    return 'update-permission/' + reference(id, personId, deviceId ?? bindingId)
  }
  addressChanged(id: string) {
    const slot = this.permission(id)
    const grant = this.options.store.get<string>(slot)
    if (grant && grant !== 'withdraw' && grant !== this.key(id))
      this.options.store.set(slot, 'withdraw')
  }
  private records(key: string) {
    return this.options.store.get<Receipt[]>(key + '/receipts') ?? []
  }
  private remember(key: string, receipt: Receipt) {
    const records = this.records(key)
    const found = records.findIndex((r) => r.operation === receipt.operation)
    if (found === -1) records.push(receipt)
    else records[found] = receipt
    // One visible receipt per component plus undelivered reports, in submission order.
    this.options.store.set(
      key + '/receipts',
      records.filter(
        (r, index) =>
          needsReport(r) ||
          index === records.findLastIndex((last) => last.target.id === r.target.id),
      ),
    )
  }
  state(id: string): ManagedState {
    const key = this.key(id)
    return {
      enabled: this.options.store.get(this.permission(id)) === key,
      results: [...new Map(this.records(key).map((r) => [r.target.id, r.result])).values()],
    }
  }
  needsSync(id: string) {
    const key = this.key(id)
    return (
      !!this.options.store.get(this.permission(id)) ||
      this.records(key).some((r) => needsReport(r) || r.result.status === 'running')
    )
  }
  async allow(id: string, enabled: boolean) {
    const key = this.key(id)
    if (enabled) {
      const state = await this.options.servers.inspect(id)
      if (!state.supportsManagedUpdates || this.key(id) !== key)
        throw new ApiError('client_api_unavailable')
    }
    this.options.store.set(this.permission(id), enabled ? key : 'withdraw')
    this.inventory.delete(key)
    await this.sync(id)
    return this.state(id)
  }

  private async offers(id: string, refresh: boolean): Promise<Offer[]> {
    const { servers, connector, desktop } = this.options
    const key = this.key(id)
    const before = desktop.state()
    const [server, device, app] = await Promise.all([
      servers.inspect(id, refresh),
      connector.state(id).catch(() => undefined),
      (refresh || before.phase === 'idle') &&
      ['idle', 'current', 'available', 'error', 'unavailable'].includes(before.phase)
        ? desktop.check()
        : before,
    ])
    const offers: Offer[] = []
    const { running, channel, target } = server
    const artifacts = reference(target.installerSha256, target.bundleSha256)
    const available =
      !server.busy &&
      channel !== 'manual' &&
      server.action === 'upgrade' &&
      newer(running?.version, target.version)
    offers.push({
      artifacts,
      target: {
        id: 'server',
        scope: 'deployment',
        label: 'Yuki + Manager',
        current: running?.version ?? 'unknown',
        available: available || null,
        detail: [
          channel,
          server.problem ?? server.action,
          running?.revision?.slice(0, 12),
          target.revision?.slice(0, 12),
        ]
          .filter(Boolean)
          .join(' · '),
        reference: reference(
          key,
          'server',
          channel,
          target.version,
          target.revision,
          target.schema,
          target.apiRevision,
          artifacts,
        ),
      },
      install: async () => {
        await servers.apply(id, target.version, server)
      },
    })
    if (device?.available && device.paired && device.deviceId && device.admission) {
      const { deviceId, version, bundledVersion, bundledBuild, bundledProtocol, admission } = device
      const compatible =
        admission.matched &&
        (!bundledProtocol ||
          !admission.serverProtocol ||
          isProtocolSupported(
            bundledProtocol,
            admission.serverProtocol,
            admission.serverMinProtocol,
          ))
      const deferredPairing =
        !server.supportsManagedUpdates && admission.problem === 'server_upgrade_required'
      const afterUpgrade =
        available &&
        (admission.matched || deferredPairing) &&
        bundledProtocol &&
        target.connectorProtocol &&
        isProtocolSupported(bundledProtocol, target.connectorProtocol, target.minConnectorProtocol)
      const managed = device.managed && !device.independentService
      if (admission.matched || (managed && afterUpgrade))
        offers.push({
          target: {
            id: 'connector',
            scope: 'device',
            label: 'Yuki Agent Connector',
            current: version ?? 'unknown',
            available:
              managed && (compatible || afterUpgrade) ? newer(version, bundledVersion) : null,
            detail: !managed
              ? 'manual'
              : compatible
                ? 'Desktop'
                : afterUpgrade
                  ? 'requires_server_update'
                  : 'protocol_unsupported',
            reference: reference(key, 'connector', deviceId, bundledVersion, bundledBuild),
          },
          reconnect: !!device.running,
          install: async () => {
            if (!compatible) {
              const now = await connector.state(id)
              if (
                !now.available ||
                now.deviceId !== deviceId ||
                !now.admission?.matched ||
                !now.admission.serverProtocol ||
                !bundledProtocol ||
                !isProtocolSupported(
                  bundledProtocol,
                  now.admission.serverProtocol,
                  now.admission.serverMinProtocol,
                )
              )
                throw new ApiError('precondition_failed')
            }
            await connector.upgradeManaged(id, deviceId, bundledVersion!, bundledBuild)
          },
        })
    }
    offers.push({
      target: {
        id: 'desktop',
        scope: 'device',
        label: 'Yuki Desktop',
        current: app.currentVersion,
        available:
          app.mode === 'managed' && ['available', 'downloaded'].includes(app.phase)
            ? newer(app.currentVersion, app.version)
            : null,
        detail: [app.channel, app.mode, app.problem ?? app.phase].join(' · '),
        reference: reference(key, 'desktop', app.channel, app.version),
      },
      install: async () => {
        const current = desktop.state()
        if (current.version !== app.version || current.channel !== app.channel)
          throw new ApiError('precondition_failed')
        const ready = current.phase === 'available' ? await desktop.download() : current
        if (
          ready.phase !== 'downloaded' ||
          ready.version !== app.version ||
          ready.channel !== app.channel
        )
          throw new ApiError('update_download_failed')
        if (!(await this.options.installDesktop())) throw new ApiError('update_install_not_started')
      },
    })
    if (this.key(id) !== key) throw new ApiError('precondition_failed')
    if (server.supportsManagedUpdates)
      this.inventory.set(key, { checked: Date.now(), targets: offers.map((item) => item.target) })
    else this.inventory.delete(key)
    return offers
  }
  async preview(id: string) {
    const targets = (await this.offers(id, true)).map((item) => item.target)
    this.reviewed.set(this.key(id), targets)
    return targets
  }

  private async observe(id: string, key: string, receipt: Receipt): Promise<ManagedResult> {
    const { target } = receipt
    const { desktop, servers, connector } = this.options
    let verified = false
    if (target.id === 'desktop') {
      const state = desktop.state()
      verified = target.reference === reference(key, 'desktop', state.channel, state.currentVersion)
    } else if (target.id === 'connector') {
      const state = await connector.state(id)
      verified =
        state.available &&
        !!state.managed &&
        !!state.admission?.matched &&
        (!receipt.reconnect || (!!state.running && state.admission.connected)) &&
        target.reference === reference(key, 'connector', state.deviceId, state.version, state.build)
    } else {
      const { running, channel, problem } = await servers.inspect(id)
      if (
        !problem &&
        running &&
        running.managerMatches !== false &&
        target.reference ===
          reference(
            key,
            'server',
            channel,
            running.version,
            running.revision,
            running.schema,
            running.api,
            receipt.artifacts,
          )
      ) {
        await servers.verifyHealth(id, running.version)
        verified = true
      }
    }
    return verified
      ? { id: target.id, status: 'succeeded', detail: target.available! }
      : { id: target.id, status: 'unknown', detail: target.available! }
  }

  private async run(id: string, key: string, offer: Offer, operation?: string) {
    const { target } = offer
    const receipt: Receipt = {
      operation: operation ?? randomUUID(),
      remote: !!operation,
      target,
      reconnect: offer.reconnect,
      artifacts: offer.artifacts,
      result: { id: target.id, status: 'running', detail: target.available! },
    }
    this.remember(key, receipt)
    try {
      if (key !== this.key(id) || (operation && !this.state(id).enabled))
        throw new ApiError('precondition_failed')
      await offer.install()
      if (target.id === 'server')
        receipt.result.status = 'succeeded' // ServerUpdates already verified identity, schema and health
      else if (target.id === 'connector') {
        const result = await this.observe(id, key, receipt)
        if (result.status === 'succeeded') receipt.result = result
      }
    } catch (error) {
      const detail = error instanceof ApiError ? error.code : 'unknown'
      const unresolved = [
        'unknown',
        'transport_unknown',
        'remote_upgrade_incomplete',
        'server_health_failed',
      ].includes(detail)
      receipt.result = { id: target.id, status: unresolved ? 'unknown' : 'failed', detail }
    }
    this.inventory.delete(key)
    this.remember(key, receipt)
    return receipt.result
  }

  async apply(id: string, references: string[]) {
    const key = this.key(id)
    if (!Array.isArray(references)) throw new ApiError('precondition_failed')
    if (this.busy.has(key)) throw new ApiError('update_installation_in_progress')
    const selected = this.reviewed
      .get(key)
      ?.filter((target) => target.available && references.includes(target.reference))
    if (!selected?.length || selected.length !== references.length)
      throw new ApiError('precondition_failed')
    this.reviewed.delete(key)
    this.busy.add(key)
    try {
      const offers = await this.offers(id, false)
      const results: ManagedResult[] = []
      for (const target of selected) {
        if (key !== this.key(id)) throw new ApiError('precondition_failed')
        const offer = offers.find(
          (item) =>
            item.target.reference === target.reference &&
            item.target.current === target.current &&
            item.target.available === target.available,
        )
        if (offer) results.push(await this.run(id, key, offer))
        else {
          const result: ManagedResult = {
            id: target.id,
            status: 'failed',
            detail: 'precondition_failed',
          }
          this.remember(key, { operation: randomUUID(), remote: false, target, result })
          results.push(result)
        }
      }
      return results
    } finally {
      this.busy.delete(key)
    }
  }

  private async report(client: ApiClient, key: string, receipt: Receipt) {
    const { status, detail } = receipt.result
    if (status === 'running' || !needsReport(receipt)) return
    const response = await client
      .post<{ recorded: boolean }>('updates/result', {
        operation_id: receipt.operation,
        status,
        detail,
      })
      .catch(() => undefined)
    if (response?.recorded) {
      receipt.reported = status
      this.remember(key, receipt)
    }
  }

  async sync(id: string, trigger: 'startup' | 'poll' | 'connector' | 'check' = 'startup') {
    const key = this.key(id)
    if (this.busy.has(key)) return
    this.busy.add(key)
    try {
      const outstanding = this.records(key)
      for (const receipt of outstanding) {
        if (trigger === 'connector' && receipt.target.id !== 'connector') continue
        const prior = receipt.result.status
        if (prior === 'running' || (prior === 'unknown' && trigger !== 'poll')) {
          try {
            const observed = await this.observe(id, key, receipt)
            if (prior !== observed.status) receipt.result = observed
          } catch {
            receipt.result.status = 'unknown'
          }
          if (prior !== receipt.result.status) this.remember(key, receipt)
        }
      }
      if (
        key !== this.key(id) ||
        trigger === 'check' ||
        trigger === 'connector' ||
        !this.needsSync(id)
      )
        return
      // A cached offer can outlive the server version or the device's permission.
      const supported = await this.options.servers.acceptsUpdates(id)
      if (key !== this.key(id) || !supported) {
        this.inventory.delete(key)
        return
      }
      const client = this.options.connections.client(id)
      for (const receipt of outstanding) await this.report(client, key, receipt)
      const slot = this.permission(id)
      this.addressChanged(id)
      const withdrawing = this.options.store.get(slot) === 'withdraw'
      if (!withdrawing && !this.state(id).enabled) return
      // Queue polling is cheap. Check for new releases hourly or on an explicit refresh.
      const cached = this.inventory.get(key)
      if (!withdrawing && (!cached || Date.now() - cached.checked >= 60 * 60 * 1000))
        await this.offers(id, true)
      const targets = withdrawing ? [] : this.inventory.get(key)?.targets
      if (!targets) return
      if (key !== this.key(id) || (!withdrawing && !this.state(id).enabled)) return
      const { pending } = await client.post<components['schemas']['UpdateQueue']>('updates/sync', {
        targets,
      })
      for (const job of pending) {
        if (
          job.status === 'running' &&
          !this.records(key).some((r) => r.operation === job.operation_id && r.remote)
        )
          await client.post('updates/result', {
            operation_id: job.operation_id,
            status: 'unknown',
            detail: 'missing_receipt',
          })
      }
      if (withdrawing) {
        if (this.options.store.get(slot) === 'withdraw') this.options.store.set(slot, false)
        return
      }
      const requests = pending.filter((job) => job.status === 'pending')
      if (!requests.length) return
      const offers = await this.offers(id, false)
      // Reinspection may have removed support while the sync request was in flight.
      if (!this.inventory.has(key)) return
      for (const offer of offers) {
        const { target } = offer
        const job = requests.find(
          (request) =>
            target.available &&
            request.target.id === target.id &&
            request.target.scope === target.scope &&
            request.target.current === target.current &&
            request.target.available === target.available &&
            request.target.reference === target.reference,
        )
        if (!job || this.records(key).some((r) => r.operation === job.operation_id)) continue
        if (key !== this.key(id) || !this.state(id).enabled) return
        const { claimed } = await client.post<{ claimed: boolean }>('updates/claim', {
          operation_id: job.operation_id,
        })
        if (claimed !== true) continue
        await this.run(id, key, offer, job.operation_id)
        const receipt = this.records(key).find((r) => r.operation === job.operation_id)
        if (receipt) await this.report(client, key, receipt)
      }
    } finally {
      this.busy.delete(key)
    }
  }
}
