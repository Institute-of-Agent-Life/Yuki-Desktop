import { assertUpgrade, withReleaseFiles } from './server-release'
import type { ServerBuild, ServerFiles, ServerRelease } from '../shared/server-updates'
import server from '../../contracts/ssh-server.json' with { type: 'json' }
import { createServer } from 'node:net'
import { basename } from 'node:path'
import type { ConnectorState } from '../shared/connector'
import type { SandboxProfile } from '../shared/local-bot'
import type { ProviderPreset } from '../shared/models'
import type {
  RemoteCheck,
  RemoteDeployInput,
  RemoteDeployState,
  RemoteDeployStep,
  SshAccess,
  SshProbe,
  SshTransport,
  TransportChange,
} from '../shared/ssh'
import { snowLumaActionOnServer, snowLumaOnServer, type SnowLumaAction } from '../shared/snowluma'
import { ApiError } from './api/client'
import type { Connections } from './connections'
import {
  CHECK,
  RemoteHost,
  open,
  parse,
  probe,
  quote,
  run,
  secretKey,
  tail,
  type Output,
} from './ssh'

/**
 * A fixed local port for one SSH connection, below every OS's ephemeral range (macOS and Windows
 * 49152+, Linux 32768+), so that outgoing connections never take it while the app is closed.
 */
async function freePort(): Promise<number> {
  for (;;) {
    const port = 20000 + Math.floor(Math.random() * 12768)
    const free = await new Promise<boolean>((resolve) => {
      const server = createServer()
      server.once('error', () => resolve(false))
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
    })
    if (free) return port
  }
}
/** install.sh announces each pull; a run that ends right after one could not pull it. */
function installFailure(output: Output) {
  const last = output.stdout.trim().split('\n').pop() ?? ''
  return new ApiError(
    last.startsWith('Pulling ') ? 'remote_image_pull_failed' : 'remote_install_failed',
    tail(output),
  )
}
/** install.sh's own thresholds for its sandbox profile. */
const recommended = (memoryMiB: number): SandboxProfile =>
  memoryMiB < 2048 ? 'lite' : memoryMiB < 4096 ? 'headless' : 'desktop'

/**
 * SSH as the hand on the person's server: reach a deployment, install one with the installer and
 * package this desktop ships, upgrade it, read its logs. SSH as the path is the Connection's
 * transport, owned by Connections.
 */
export class RemoteYuki {
  constructor(
    private readonly options: {
      resources: string
      connections: Connections
      connector: {
        state(characterId: string): Promise<ConnectorState>
        server(input: { characterId: string; server: string }): Promise<ConnectorState>
      }
      progress(step: RemoteDeployStep): void
    },
  ) {}
  private get connections() {
    return this.options.connections
  }
  async probe(host: string, port: number): Promise<SshProbe> {
    const presented = await probe(host, port),
      known = this.connections.knownHost(host, port)
    if (known && known !== presented) throw new ApiError('ssh_host_key_changed')
    return { fingerprint: presented, known: known === presented }
  }
  forgetHost(host: string, port: number) {
    this.connections.trustHost(host, port, undefined)
  }
  /** Log in with the key the person confirmed; a login that succeeds is remembered. */
  private async login(access: SshAccess) {
    const { target } = access,
      known = this.connections.knownHost(target.host, target.port)
    if (known && known !== access.fingerprint) throw new ApiError('ssh_host_key_changed')
    const client = await open(
      target,
      access.fingerprint,
      access.secret ?? this.connections.credentials.get(secretKey(target)),
    )
    this.connections.trustHost(target.host, target.port, access.fingerprint)
    if (access.secret !== undefined)
      this.connections.credentials.set(secretKey(target), access.secret)
    return client
  }
  private async host(access: SshAccess) {
    return RemoteHost.identify(await this.login(access))
  }
  /** The saved login of an SSH connection. */
  private saved(id: string) {
    const transport = this.connections.connection(id).transport
    if (transport?.kind !== 'ssh') throw new ApiError('precondition_failed')
    const fingerprint = this.connections.knownHost(transport.host, transport.port)
    if (!fingerprint) throw new ApiError('ssh_host_key_unknown')
    return { transport, access: { target: transport, fingerprint } }
  }
  private async transport(host: RemoteHost, access: SshAccess, directory: string) {
    return {
      ...access.target,
      kind: 'ssh',
      directory,
      remotePort: await host.port(directory),
      localPort: await freePort(),
    } satisfies SshTransport
  }

  /** "Connect over SSH": the deployment's pair.sh gives the code; nobody copies it. */
  async pair(input: { access: SshAccess; directory: string; label: string }) {
    const host = await this.host(input.access)
    try {
      const directory = host.directory(input.directory),
        code = await host.pairingCode(directory),
        transport = await this.transport(host, input.access, directory)
      return await this.connect(transport, code, input.label)
    } finally {
      host.close()
    }
  }
  private async connect(transport: SshTransport, code: string, label: string) {
    const previous = this.connections.list()
    const connection = await this.connections.pair(
      `http://127.0.0.1:${transport.localPort}`,
      code,
      label,
      transport,
    )
    const replaced = previous.find((item) => item.characterId === connection.characterId)?.transport
    if (replaced?.kind === 'ssh' && replaced.localPort !== transport.localPort)
      await this.connections.tunnels.close(replaced.localPort)
    return connection
  }

  /** Same Yuki, same device credential, another path; the Connector follows when it is ours. */
  async changeTransport(id: string, change: TransportChange) {
    let connection
    if (change.kind === 'direct')
      connection = await this.connections.changeAddress(id, change.server)
    else {
      const host = await this.host(change.access)
      try {
        const transport = await this.transport(
          host,
          change.access,
          host.directory(change.directory),
        )
        connection = await this.connections.changeAddress(
          id,
          `http://127.0.0.1:${transport.localPort}`,
          transport,
        )
      } finally {
        host.close()
      }
    }
    const state = await this.options.connector.state(id)
    if (!state.available || !state.paired || !state.admission?.matched) return { connection }
    try {
      await this.options.connector.server({ characterId: id, server: connection.baseUrl })
      return { connection }
    } catch (error) {
      return { connection, connectorProblem: error instanceof ApiError ? error.code : 'unknown' }
    }
  }

  async state(): Promise<RemoteDeployState> {
    try {
      const files = await this.bundle()
      return { bundled: true, version: files.version }
    } catch {
      return { bundled: false }
    }
  }
  /** The published Docker tag is independent of the local Bot's development checkout. */
  private async bundle() {
    return withReleaseFiles(this.options.resources, server, async (files) => ({
      ...files,
      version: server.version,
    }))
  }

  async check(access: SshAccess): Promise<RemoteCheck> {
    const client = await this.login(access)
    try {
      const facts = parse(await run(client, CHECK))
      const memoryMiB = Number(facts.memory)
      return {
        os: facts.os ?? '',
        arch: facts.arch ?? '',
        memoryMiB,
        diskMiB: Number(facts.disk),
        docker: facts.docker === 'yes',
        privilege: facts.uid === '0' ? 'root' : facts.sudo === 'yes' ? 'sudo' : 'password',
        recommended: recommended(memoryMiB),
      }
    } finally {
      client.end()
    }
  }
  /** Docker's own convenience script; the domestic mirror only once the person chose it. */
  async installDocker(access: SshAccess, mirror: boolean) {
    const host = await this.host(access)
    try {
      const result = await host.run(
        `{ command -v curl >/dev/null 2>&1 && curl -fsSL https://get.docker.com -o /tmp/yuki-get-docker.sh || wget -qO /tmp/yuki-get-docker.sh https://get.docker.com; } && ${host.sudo}sh /tmp/yuki-get-docker.sh${mirror ? ' --mirror Aliyun' : ''}`,
      )
      if (result.code !== 0) throw new ApiError('remote_docker_install_failed', tail(result))
    } finally {
      host.close()
    }
    return this.check(access)
  }
  /** Bring the release image onto the server and read its model presets from it. */
  async prepare(access: SshAccess): Promise<ProviderPreset[]> {
    const { image } = await this.bundle(),
      host = await this.host(access)
    try {
      const result = await host.run(
        `${host.sudo}docker run --rm --pull missing --entrypoint yuki ${quote(image)} setup provider-presets --json`,
      )
      // 125 is Docker's own failure, before the container ran: here, the pull.
      if (result.code === 125) throw new ApiError('remote_image_pull_failed', tail(result))
      if (result.code !== 0) throw new ApiError('remote_install_failed', tail(result))
      return JSON.parse(result.stdout) as ProviderPreset[]
    } finally {
      host.close()
    }
  }
  private async install(
    host: RemoteHost,
    directory: string,
    options: string[],
    verified?: ServerFiles & { version: string },
  ) {
    const files = verified ?? (await this.bundle()),
      stage = `${host.home}/.yuki-desktop/${files.version}`,
      bundle = `${stage}/${basename(files.bundle)}`
    this.options.progress('upload')
    await host.upload(files.installer, `${stage}/install.sh`)
    await host.upload(files.bundle, bundle)
    this.options.progress('install')
    const result = await host.run(
      [
        `${host.sudo}sh`,
        quote(`${stage}/install.sh`),
        '--yes',
        '--dir',
        quote(directory),
        '--version',
        quote(files.version),
        '--bundle',
        quote(bundle),
        ...options,
      ].join(' '),
    )
    if (result.code !== 0) throw installFailure(result)
  }

  /**
   * Install, or run install.sh again after a failure in the same directory: the installer records
   * the owner it was asked for in .env and creates that owner once, also on a later run.
   */
  async deploy(input: RemoteDeployInput) {
    const host = await this.host(input.access)
    try {
      const directory = host.directory(input.directory)
      // The shipped Compose file always names its project "yuki". Even a stopped
      // deployment in a different directory would be replaced by up --remove-orphans.
      const projects = await host.run(
        `${host.sudo}docker ps -aq --filter label=com.docker.compose.project=yuki`,
      )
      if (projects.code !== 0) throw new ApiError('ssh_failed')
      if (projects.stdout.trim()) throw new ApiError('remote_deployment_exists')

      // A failed pull may leave templates, or a pending first owner before the database exists.
      const env = quote(directory + '/.env'),
        data = quote(directory + '/data')
      const fresh = await host.run(
        `if ${host.sudo}test -d ${data}; then
  entries=$(${host.sudo}find -H ${data} -mindepth 1 ! -name .gitkeep -print -quit) && test -z "$entries"
fi &&
if ${host.sudo}test -e ${env}; then
  ${host.sudo}grep -Fxq 'YUKI_VERSION=${server.version}' ${env} &&
  ${host.sudo}grep -q '^YUKI_OWNER_NAME=.' ${env} &&
  ! ${host.sudo}grep -q '^YUKI_OWNER_PERSON_ID=.' ${env}
fi`,
      )
      if (fresh.code !== 0) throw new ApiError('remote_deployment_exists')
      const model = { ...input.model },
        endpoint = new URL(model.base_url)
      // The server's own loopback, as the Bot's container reaches it.
      if (['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)) {
        endpoint.hostname = 'host.docker.internal'
        model.base_url = endpoint.toString()
      }
      const answers = `${host.home}/.yuki-desktop/answers.json`
      const staged = await host.run(
        `mkdir -p ${quote(`${host.home}/.yuki-desktop`)} && umask 077 && cat > ${quote(answers)}`,
        JSON.stringify(model),
      )
      if (staged.code !== 0) throw new ApiError('remote_upload_failed', tail(staged))
      try {
        await this.install(host, directory, [
          '--profile',
          quote(input.sandboxProfile),
          '--character-name',
          quote(input.characterName),
          '--owner-name',
          quote(input.personName),
          '--answers',
          quote(answers),
        ])
      } finally {
        await host.run(`rm -f ${quote(answers)}`)
      }
      this.options.progress('pair')
      // pair.sh signs a code for the owner install.sh recorded (YUKI_OWNER_PERSON_ID in .env).
      const code = await host.pairingCode(directory)
      this.options.progress('connect')
      return await this.connect(
        await this.transport(host, input.access, directory),
        code,
        input.label,
      )
    } finally {
      host.close()
    }
  }
  /** Read the selected deployment's Bot, Manager and actual SQLite head.
   * The source can be API 10, too old for a normal Desktop connection. */
  async running(id: string): Promise<ServerBuild> {
    const { transport, access } = this.saved(id)
    const host = await this.host(access)
    try {
      return await this.readRunning(host, transport, id)
    } finally {
      host.close()
    }
  }
  private async readRunning(
    host: RemoteHost,
    transport: SshTransport,
    id: string,
  ): Promise<ServerBuild> {
    const { directory, remotePort } = transport
    if ((await host.port(directory)) !== remotePort) throw new ApiError('remote_upgrade_unsafe')
    const configured = await host.run(
      `${host.sudo}sed -n 's/^YUKI_VERSION=//p' ${quote(directory + '/.env')}`,
    )
    const docker = host.sudo + 'docker'
    const probe = String.raw`import sqlite3
from yuki import __version__
from yuki.client_api.version import CLIENT_API_REVISION
from yuki.config import Settings
from yuki.external_agents.service import CONNECTOR_PROTOCOL
with sqlite3.connect(Settings().sqlite_path.resolve().as_uri() + "?mode=ro", uri=True) as db:
    [(head,)] = db.execute("SELECT version_num FROM alembic_version")
    [(identity,)] = db.execute("SELECT id FROM character_profile")
print(f"version={__version__}\napi={CLIENT_API_REVISION}\nschema={head}\nid={identity}\nconnectorProtocol={CONNECTOR_PROTOCOL}")`
    // A stopped or older Manager can be upgraded with its Bot. Both must serve
    // the selected project and run the same immutable image after installation.
    const owner = `${docker} inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}} {{index .Config.Labels "com.docker.compose.project"}}'`
    const result = await host.run(
      `cd ${quote(directory)} &&
bot=$(${docker} compose ps -q bot) &&
manager=$(${docker} compose ps -q manager --all) &&
image=$(${docker} inspect --format '{{.Image}}' "$bot") &&
project=$(${docker} inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' "$bot") &&
expected="$(pwd -P) $project" &&
test "$(${owner} "$bot")" = "$expected" &&
matches=false &&
if [ -n "$manager" ]; then
  test "$(${owner} "$manager")" = "$expected" || exit 1
  if [ "$(${docker} inspect --format '{{.State.Running}} {{.Image}}' "$manager")" = "true $image" ]; then matches=true; fi
fi &&
services=$(${docker} compose config --services) &&
if printf '%s\\n' "$services" | grep -Fxq snowluma &&
   ! ${docker} compose config --environment | grep -E '^SNOWLUMA_IMAGE=[^[:space:]]' >/dev/null; then
  echo needsSnowLumaImage=true
fi &&
echo "managerMatches=$matches" &&
${docker} inspect --format 'image={{.Config.Image}}
imageId={{.Image}}' "$bot" &&
${docker} image inspect --format 'revision={{index .Config.Labels "org.opencontainers.image.revision"}}' "$image" &&
${docker} exec "$bot" python -c ${quote(probe)}`,
    )
    if (result.code !== 0 || configured.code !== 0) throw new ApiError('remote_upgrade_unsafe')
    const facts = parse(result)
    if (
      facts.id !== id ||
      !facts.version ||
      !facts.schema ||
      !facts.image ||
      facts.version !== configured.stdout.trim()
    )
      throw new ApiError('remote_upgrade_unsafe')
    return {
      version: facts.version,
      api: Number(facts.api),
      schema: facts.schema,
      image: facts.image,
      imageId: facts.imageId,
      managerMatches: facts.managerMatches === 'true',
      needsSnowLumaImage: facts.needsSnowLumaImage === 'true',
      connectorProtocol: Number(facts.connectorProtocol) || undefined,
      revision:
        facts.revision && /^[0-9a-f]{40}$/i.test(facts.revision)
          ? facts.revision.toLowerCase()
          : undefined,
    }
  }
  async upgrade(id: string, target: ServerRelease = server, files?: ServerFiles) {
    const { transport, access } = this.saved(id),
      host = await this.host(access)
    try {
      const source = await this.readRunning(host, transport, id)
      const current = assertUpgrade(source, target) === 'current'
      if (!current) {
        if (source.needsSnowLumaImage) throw new ApiError('server_snowluma_image_required')
        try {
          await this.install(
            host,
            transport.directory,
            [],
            files && { ...files, version: target.version },
          )
        } catch (error) {
          if (
            error instanceof ApiError &&
            ['remote_upload_failed', 'remote_bundle_mismatch'].includes(error.code)
          )
            throw error
          throw new ApiError('remote_upgrade_incomplete')
        }
      }
      try {
        if (!current) {
          const running = await this.readRunning(host, transport, id)
          if (
            assertUpgrade(running, target) !== 'current' ||
            (files && running.image !== files.image && running.revision !== target.revision) ||
            (source.imageId && running.imageId === source.imageId)
          )
            throw new ApiError('remote_upgrade_incomplete')
        }
        const meta = await this.connections.serverInfo(id)
        if (
          meta.server_version !== target.version ||
          meta.api_revision !== target.apiRevision ||
          (meta.server_revision && target.revision && meta.server_revision !== target.revision)
        )
          throw new ApiError('remote_upgrade_incomplete')
      } catch {
        throw new ApiError(current ? 'remote_upgrade_unsafe' : 'remote_upgrade_incomplete')
      }
      return current ? ('current' as const) : ('upgraded' as const)
    } finally {
      host.close()
    }
  }
  async snowLuma(id: string, image: string) {
    if (!image.trim()) throw new ApiError('validation_error')
    const { transport, access } = this.saved(id),
      host = await this.host(access)
    try {
      const result = await host.run(snowLumaOnServer(transport.directory, image, host.sudo))
      if (result.code !== 0) throw new ApiError('ssh_failed', tail(result))
    } finally {
      host.close()
    }
  }
  async snowLumaAction(id: string, action: SnowLumaAction) {
    const { transport, access } = this.saved(id),
      host = await this.host(access)
    try {
      const result = await host.run(snowLumaActionOnServer(transport.directory, action, host.sudo))
      if (result.code !== 0) throw new ApiError('ssh_failed', tail(result))
    } finally {
      host.close()
    }
  }
  async logs(id: string) {
    const { transport, access } = this.saved(id),
      host = await this.host(access)
    try {
      const result = await host.run(
        `cd ${quote(transport.directory)} && ${host.sudo}docker compose logs --tail 200 --no-color bot manager && if [ -n "$(${host.sudo}docker compose --profile snowluma ps -a -q snowluma 2>/dev/null || true)" ]; then ${host.sudo}docker compose --profile snowluma logs --tail 200 --no-color snowluma; fi`,
      )
      if (result.code !== 0) throw new ApiError('ssh_failed', tail(result))
      return result.stdout + result.stderr
    } finally {
      host.close()
    }
  }
}
