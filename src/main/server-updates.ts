import { meetsMinimum } from '../shared/version'
import { gt, valid } from 'semver'
import bundled from '../../contracts/ssh-server.json' with { type: 'json' }
import type { Connection, Meta } from '../shared/api'
import type { ConnectorState } from '../shared/connector'
import type {
  ServerBuild,
  ServerFiles,
  ServerRelease,
  ServerUpdateState,
} from '../shared/server-updates'
import type { Connections } from './connections'
import { ApiError } from './api/client'
import { assertUpgrade, latestRelease, withReleaseFiles } from './server-release'

export function acceptsManagedUpdates(meta: Meta) {
  return meta.api_revision >= 21 && meta.capabilities?.includes('managed_updates') === true
}

interface Manager {
  running(id: string): Promise<ServerBuild>
  upgrade(id: string, target: ServerRelease, files: ServerFiles): Promise<'current' | 'upgraded'>
}

function comparison(
  source: ServerBuild,
  target: ServerRelease,
  managed: boolean,
): ServerUpdateState['action'] {
  if (!valid(source.version)) return 'unknown'
  if (gt(source.version, target.version)) return 'ahead'
  if (source.version === target.version) {
    if (source.managerMatches === false) return 'unknown'
    if (source.api !== target.apiRevision || (source.schema && source.schema !== target.schema))
      return 'different'
    if (!source.revision || !target.revision) return 'unknown'
    return source.revision === target.revision ? 'current' : 'different'
  }
  if (!managed) return 'manual'
  try {
    return assertUpgrade(source, target)
  } catch {
    return 'unknown'
  }
}

function pathOf(connection: Connection) {
  return JSON.stringify([connection.baseUrl, connection.transport])
}

/** Only the main process chooses trusted release bytes and the selected deployment. */
export class ServerUpdates {
  private latest?: ServerRelease
  private checked = false
  private readonly plans = new Map<string, { path: string; state: ServerUpdateState }>()
  private readonly pending = new Map<string, Promise<ServerUpdateState>>()
  private readonly request: typeof fetch
  constructor(
    private readonly options: {
      resources: string
      connections: Connections
      connector: { state(id: string): Promise<ConnectorState> }
      local: Manager & { manages(id: string): boolean }
      remote: Manager
      request?: typeof fetch
    },
  ) {
    this.request = options.request ?? fetch
  }
  async acceptsUpdates(id: string) {
    return acceptsManagedUpdates(await this.options.connections.inspectServer(id))
  }
  private channel(id: string) {
    if (this.options.connections.connection(id).transport?.kind === 'ssh') return 'ssh'
    return this.options.local.manages(id) ? 'local' : 'manual'
  }
  private async checkLatest() {
    try {
      this.latest = await latestRelease(this.request)
      this.checked = true
    } catch {
      this.checked = false
    }
  }
  async inspect(id: string, check = false): Promise<ServerUpdateState> {
    const { connections, connector } = this.options
    const path = pathOf(connections.connection(id))
    const channel = this.channel(id)
    const prior = this.plans.get(id)
    const previous = prior?.path === path ? prior.state : undefined
    const fetchRelease = check || !this.latest ? this.checkLatest() : undefined
    const device = connector.state(id).catch(() => undefined)
    let supportsManagedUpdates = false
    let running: ServerBuild | undefined,
      lastVerified: ServerBuild | undefined,
      problem: string | undefined,
      desktopRequired: string | undefined
    try {
      // Public, identity-checked metadata remains readable even on an old API.
      const meta = await connections.inspectServer(id)
      supportsManagedUpdates = acceptsManagedUpdates(meta)
      if (meta.min_client.desktop && !meetsMinimum(connections.version, meta.min_client.desktop))
        desktopRequired = meta.min_client.desktop
      running = {
        version: meta.server_version,
        api: meta.api_revision,
        revision: meta.server_revision ?? undefined,
        connectorProtocol: meta.connector_protocol,
        image: '',
        schema: '',
      }
      if (channel !== 'manual') {
        const build = await this.options[channel === 'ssh' ? 'remote' : 'local'].running(id)
        if (
          build.version !== running.version ||
          build.api !== running.api ||
          (build.revision && running.revision && build.revision !== running.revision)
        )
          throw new ApiError('remote_upgrade_unsafe')
        running = {
          ...build,
          revision: build.revision ?? running.revision,
          connectorProtocol: build.connectorProtocol ?? running.connectorProtocol,
        }
      }
    } catch (error) {
      problem = error instanceof ApiError ? error.code : 'transport_unknown'
      const last = previous?.lastVerified ?? previous?.running
      if (
        problem !== 'different_character' &&
        last &&
        (!running ||
          (running.version === last.version &&
            running.api === last.api &&
            (!running.revision || running.revision === last.revision)))
      )
        lastVerified = last
    }
    await fetchRelease
    const localConnector = await device
    const target = this.latest ?? bundled
    let action: ServerUpdateState['action'] =
      running && !problem ? comparison(running, target, channel !== 'manual') : 'unknown'
    if (action === 'upgrade' && running?.needsSnowLumaImage) {
      action = 'unknown'
      problem = 'server_snowluma_image_required'
    }
    const state: ServerUpdateState = {
      channel,
      supportsManagedUpdates,
      running,
      target,
      desktopRequired,
      bundledVersion: bundled.version,
      latest: this.latest?.version,
      installedProtocol:
        localConnector?.available && localConnector.admission?.matched
          ? localConnector.protocol
          : undefined,
      checkFailed: !this.checked,
      problem,
      lastVerified,
      action,
      busy: this.pending.has(id),
    }
    this.plans.set(id, { path, state })
    return state
  }

  apply(id: string, version: string, reviewed?: ServerUpdateState) {
    const underway = this.pending.get(id)
    if (reviewed) {
      const current = this.plans.get(id)?.state
      const target = current?.target
      if (
        underway ||
        !target ||
        current?.channel !== reviewed.channel ||
        target.revision !== reviewed.target.revision ||
        target.apiRevision !== reviewed.target.apiRevision ||
        target.schema !== reviewed.target.schema ||
        target.installerSha256 !== reviewed.target.installerSha256 ||
        target.bundleSha256 !== reviewed.target.bundleSha256
      )
        throw new ApiError('precondition_failed')
    }
    if (underway) return underway
    const work = this.upgrade(id, version).finally(() => this.pending.delete(id))
    this.pending.set(id, work)
    return work
  }
  private async upgrade(id: string, version: string): Promise<ServerUpdateState> {
    const { connections, resources } = this.options
    const plan = this.plans.get(id)
    if (!plan || plan.state.action !== 'upgrade' || plan.state.target.version !== version)
      throw new ApiError('remote_upgrade_unsafe')
    const { channel, target } = plan.state
    if (channel === 'manual') throw new ApiError('remote_upgrade_unsafe')
    const manager = channel === 'ssh' ? this.options.remote : this.options.local
    let installing = false
    try {
      await withReleaseFiles(
        resources,
        target,
        async (files) => {
          if (pathOf(connections.connection(id)) !== plan.path || this.channel(id) !== channel)
            throw new ApiError('remote_upgrade_unsafe')
          installing = true
          await manager.upgrade(id, target, files)
        },
        this.request,
      )
    } catch (error) {
      if (error instanceof ApiError) throw error
      throw new ApiError(installing ? 'remote_upgrade_incomplete' : 'server_download_failed')
    }
    try {
      const meta = await connections.serverInfo(id)
      if (
        meta.server_version !== version ||
        meta.api_revision !== target.apiRevision ||
        (meta.server_revision && target.revision && meta.server_revision !== target.revision)
      )
        throw new ApiError('remote_upgrade_incomplete')
      connections.start(id)
    } catch {
      throw new ApiError('remote_upgrade_incomplete')
    }
    const state = await this.inspect(id)
    if (
      state.problem ||
      !state.running ||
      state.running.version !== version ||
      state.running.schema !== target.schema ||
      state.running.api !== target.apiRevision ||
      state.action !== 'current'
    )
      throw new ApiError('remote_upgrade_incomplete')
    await this.verifyHealth(id, version)
    return { ...state, busy: false }
  }

  async verifyHealth(id: string, version: string) {
    try {
      const health = await this.request(
        this.options.connections.connection(id).baseUrl + '/healthz',
        {
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
        },
      )
      // inspect() verifies the running build. Only older health responses repeat the version.
      const data = (await health.json()) as { version?: string; status: string }
      if (
        !health.ok ||
        data.status !== 'ok' ||
        (data.version !== undefined && data.version !== version)
      )
        throw new ApiError('server_health_failed')
    } catch {
      throw new ApiError('server_health_failed')
    }
  }
}
