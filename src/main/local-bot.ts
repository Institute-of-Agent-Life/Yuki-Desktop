import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { access, copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, delimiter, isAbsolute } from 'node:path'
import { parseEnv } from 'node:util'
import {
  directComposeAddress,
  snowLumaSetup,
  snowLumaSteps,
  type SnowLumaAction,
} from '../shared/snowluma'
import type {
  ExistingSnowLuma,
  ExistingSnowLumaControl,
  LocalBotConfiguration,
  LocalBotInstallation,
  LocalBotState,
  LocalSnowLumaState,
} from '../shared/local-bot'
import { composeLocal, localOverride, LocalUpgrade } from './local-upgrade'
import { assertUpgrade } from './server-release'
import type { ServerBuild, ServerFiles, ServerRelease } from '../shared/server-updates'
import type { LocalStore } from './store'
import type { Connections } from './connections'
import { ApiError } from './api/client'
import { t } from './i18n'
import type { ProviderPreset } from '../shared/models'

export type DockerRunner = (
  args: string[],
  options?: { cwd?: string; input?: string },
) => Promise<string>
async function dockerExecutable() {
  const directories = (process.env.PATH ?? '').split(delimiter).filter((value) => isAbsolute(value))
  // Finder launches don't inherit the shell's Homebrew PATH.
  if (process.platform === 'darwin') directories.push('/opt/homebrew/bin', '/usr/local/bin')
  for (const directory of directories) {
    const path = join(directory, process.platform === 'win32' ? 'docker.exe' : 'docker')
    if (
      await stat(path).then(
        (info) => info.isFile(),
        () => false,
      )
    )
      return path
  }
  throw new ApiError('docker_unavailable')
}
export const runDocker: DockerRunner = async (args, options = {}) =>
  runProcess(await dockerExecutable(), args, options)
function runProcess(
  executable: string,
  args: string[],
  options: { cwd?: string; input?: string; env?: NodeJS.ProcessEnv },
) {
  return new Promise<string>((done, reject) => {
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let output = '',
      diagnostic = ''
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      output += chunk
    })
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      diagnostic += chunk
    })
    child.on('error', () => reject(new ApiError('docker_unavailable')))
    child.on('close', (code) => {
      if (code === 0) done(output)
      else
        reject(
          new ApiError(
            /port is already allocated|address already in use/i.test(diagnostic)
              ? 'local_port_in_use'
              : 'local_deployment_failed',
          ),
        )
    })
    child.stdin.on('error', () => reject(new ApiError('local_deployment_failed')))
    child.stdin.end(options.input)
  })
}

async function exists(path: string) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

interface ComposeContainer {
  id: string
  project: string
  service: string
  oneoff: string
  running: boolean
  ports: { HostIp: string; HostPort: string }[] | null
}

// Keep container environments out of CLI output. Only the Bot API binding matters here.
const inspectCompose =
  '{"id":{{json .Id}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},"service":{{json (index .Config.Labels "com.docker.compose.service")}},"oneoff":{{json (index .Config.Labels "com.docker.compose.oneoff")}},"running":{{json .State.Running}},"ports":{{if .NetworkSettings.Ports}}{{json (index .NetworkSettings.Ports "8080/tcp")}}{{else}}null{{end}}}'

async function localDocker(run: DockerRunner): Promise<DockerRunner | null> {
  const socket = (
    await run(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'])
  ).trim()
  if (!socket.startsWith('unix:///') && !socket.startsWith('npipe:////./pipe/')) return null
  // Pin the same local engine for discovery and control even if the active context changes.
  return (args, options) => run(['--host', socket, ...args], options)
}

async function findExistingSnowLuma(runner: DockerRunner, address: URL) {
  const run = await localDocker(runner)
  if (!run) return null
  const docker = ['container']
  const list = await run([
    ...docker,
    'ls',
    '--all',
    '--no-trunc',
    '--filter',
    'label=com.docker.compose.project',
    '--format',
    '{{.ID}} {{.Label "com.docker.compose.service"}}',
  ])
  const ids = list.split('\n').flatMap((line) => {
    const [id, service] = line.trim().split(/\s+/)
    return id && (service === 'bot' || service === 'snowluma') ? [id] : []
  })
  if (!ids.length) return null
  const data = await run([...docker, 'inspect', '--format', inspectCompose, ...ids])
  const services = data
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as ComposeContainer)
    .filter((item) => item.project && item.oneoff?.toLowerCase() !== 'true')
  const hosts =
    address.hostname === '127.0.0.1'
      ? ['127.0.0.1', '0.0.0.0']
      : address.hostname === '[::1]'
        ? ['::1', '::']
        : ['127.0.0.1', '0.0.0.0', '::1', '::']
  const [bot, anotherBot] = services.filter(
    (item) =>
      item.service === 'bot' &&
      item.running &&
      item.ports?.some(
        (port) => hosts.includes(port.HostIp) && port.HostPort === (address.port || '80'),
      ),
  )
  if (!bot || anotherBot) return null
  const [snowluma, anotherSnowLuma] = services.filter(
    (item) => item.service === 'snowluma' && item.project === bot.project,
  )
  if (!snowluma || anotherSnowLuma) return null
  return { run, target: { project: bot.project, containerId: snowluma.id } }
}

/** Owns one explicitly selected Compose directory; Compose owns service state. */
export class LocalBot {
  private updating = false
  private changing = 0
  private deployment?: Promise<import('../shared/api').Connection>
  constructor(
    private readonly options: {
      resources: string
      store: LocalStore
      connections: Connections
      progress(message: string): void
      run?: DockerRunner
    },
  ) {}
  private get run() {
    return this.options.run ?? runDocker
  }
  private project(item: LocalBotInstallation) {
    return 'yuki-desktop-' + createHash('sha256').update(item.directory).digest('hex').slice(0, 12)
  }
  async presets(): Promise<ProviderPreset[]> {
    const manifest = JSON.parse(
      await readFile(join(this.options.resources, 'manifest.json'), 'utf8'),
    ) as { image: string }
    return JSON.parse(
      await this.run([
        'run',
        '--rm',
        '--entrypoint',
        'yuki',
        manifest.image,
        'setup',
        'provider-presets',
        '--json',
      ]),
    ) as ProviderPreset[]
  }
  private installation() {
    const value = this.options.store.get<LocalBotInstallation>('local-bot')
    if (!value) throw new ApiError('local_bot_not_configured')
    return value
  }
  private compose(item: LocalBotInstallation, command: string[], input?: string) {
    return composeLocal(this.run, item, this.project(item), command, input)
  }
  manages(id: string) {
    const connection = this.options.connections.connection(id)
    const item = this.options.store.get<LocalBotInstallation>('local-bot')
    return (
      connection.transport?.kind !== 'ssh' &&
      !!item &&
      connection.baseUrl === item.address &&
      item.address === 'http://127.0.0.1:' + item.port
    )
  }
  private async upgradeContext(id: string) {
    if (!this.manages(id)) throw new ApiError('remote_upgrade_unsafe')
    const item = this.installation()
    const run = await localDocker(this.run)
    if (!run) throw new ApiError('remote_upgrade_unsafe')
    return { deployment: new LocalUpgrade(run, item, this.project(item)), item }
  }
  async running(id: string): Promise<ServerBuild> {
    return (await this.upgradeContext(id)).deployment.running(id)
  }
  async upgrade(
    id: string,
    target: ServerRelease,
    files: ServerFiles,
  ): Promise<'current' | 'upgraded'> {
    if (this.updating || this.changing || this.deployment) throw new ApiError('precondition_failed')
    this.updating = true
    try {
      const { deployment, item } = await this.upgradeContext(id)
      const before = await deployment.running(id)
      const current = assertUpgrade(before, target) === 'current'
      const confirm = () => {
        if (!this.manages(id) || this.installation().directory !== item.directory)
          throw new ApiError('precondition_failed')
      }
      const expected = current
        ? before.imageId
        : await deployment.install(
            target,
            files,
            async () => {
              // The pull can take minutes. Confirm that the source has not changed before switching.
              const source = await deployment.running(id)
              if (source.imageId !== before.imageId || source.schema !== before.schema)
                throw new ApiError('precondition_failed')
              confirm()
            },
            () => this.options.store.set('local-bot', { ...item, image: files.image }),
          )
      try {
        confirm()
        const after = current ? before : await deployment.running(id)
        if (after.imageId !== expected || assertUpgrade(after, target) !== 'current')
          throw new ApiError('remote_upgrade_incomplete')
        await deployment.ready()
        const meta = await this.options.connections.serverInfo(id)
        if (meta.server_version !== target.version || meta.api_revision !== target.apiRevision)
          throw new ApiError('remote_upgrade_incomplete')
      } catch {
        throw new ApiError(current ? 'remote_upgrade_unsafe' : 'remote_upgrade_incomplete')
      }
      return current ? 'current' : 'upgraded'
    } finally {
      this.updating = false
    }
  }
  private async change<T>(action: () => Promise<T>) {
    if (this.updating) throw new ApiError('precondition_failed')
    this.changing++
    try {
      return await action()
    } finally {
      this.changing--
    }
  }
  private async snowLumaEnv(item: LocalBotInstallation) {
    try {
      const env = parseEnv(await readFile(join(item.directory, '.env'), 'utf8'))
      const profiles = (env.COMPOSE_PROFILES ?? '')
        .split(',')
        .map((token) => token.trim().toLowerCase())
        .filter(Boolean)
      const enabled = profiles.includes('snowluma')
      const configured = Boolean((env.SNOWLUMA_IMAGE ?? '').trim())
      return { enabled, configured }
    } catch {
      return { enabled: false, configured: false }
    }
  }
  async state(): Promise<LocalBotState> {
    const installation = this.options.store.get<LocalBotInstallation>('local-bot') ?? null
    const bundled = await exists(join(this.options.resources, 'manifest.json'))
    let docker = false,
      running = false,
      snowluma: LocalSnowLumaState | undefined,
      problem: string | undefined
    const env = installation ? await this.snowLumaEnv(installation) : undefined
    try {
      const platform = JSON.parse(await this.run(['info', '--format', '{{json .OSType}}']))
      docker = platform === 'linux'
      if (!docker) problem = 'docker_linux_required'
      if (docker && installation) {
        const ids = (
          await this.compose(installation, ['ps', '--status', 'running', '-q', 'bot'])
        ).trim()
        running = !!ids
        let snowlumaRunning = false
        if (env && (env.enabled || env.configured)) {
          const snowlumaIds = (
            await this.compose(installation, [
              '--profile',
              'snowluma',
              'ps',
              '--status',
              'running',
              '-q',
              'snowluma',
            ])
          ).trim()
          snowlumaRunning = !!snowlumaIds
        }
        snowluma = {
          configured: env?.configured ?? false,
          enabled: env?.enabled ?? false,
          running: snowlumaRunning,
        }
      }
    } catch (error) {
      problem = error instanceof ApiError ? error.code : 'docker_unavailable'
    }
    return {
      docker,
      bundled,
      installation,
      configured: !!installation && (await exists(join(installation.directory, '.env'))),
      running,
      ...(snowluma ? { snowluma } : {}),
      busy: !!this.deployment || this.updating,
      ...(problem ? { problem } : {}),
    }
  }
  deploy(input: LocalBotConfiguration) {
    if (this.deployment) return this.deployment
    const work = this.change(() => this.deployNew(input)).finally(() => {
      this.deployment = undefined
    })
    this.deployment = work
    return work
  }
  private async deployNew(input: LocalBotConfiguration) {
    const current = await this.state()
    if (!current.docker) throw new ApiError(current.problem ?? 'docker_unavailable')
    if (!current.bundled) throw new ApiError('local_bot_not_bundled')
    const directory = resolve(input.directory)
    const previous = current.installation
    if (previous && previous.directory !== directory)
      throw new ApiError('local_installation_exists')
    if (
      !previous &&
      ((await exists(join(directory, '.env'))) ||
        (await exists(join(directory, 'docker-compose.yml'))) ||
        (await exists(join(directory, 'data', 'yuki.db'))))
    )
      throw new ApiError('local_existing_deployment')
    if (
      !Number.isInteger(input.port) ||
      input.port < 1 ||
      input.port > 65535 ||
      !input.characterName.trim() ||
      !input.personName.trim()
    )
      throw new ApiError('validation_error')
    const manifest = JSON.parse(
      await readFile(join(this.options.resources, 'manifest.json'), 'utf8'),
    ) as { image: string; version: string }
    const item: LocalBotInstallation = previous ?? {
      directory,
      address: `http://127.0.0.1:${input.port}`,
      port: input.port,
      image: manifest.image,
      characterName: input.characterName.trim(),
      personName: input.personName.trim(),
      sandboxProfile: input.sandboxProfile,
      personRequestId: randomUUID(),
      pairRequestId: randomUUID(),
      superuserRequestId: randomUUID(),
    }
    await mkdir(directory, { recursive: true })
    for (const name of [
      '.env.example',
      'docker-compose.yml',
      'docker-compose.local.yml',
      'config/SOUL.md',
    ]) {
      const destination = join(directory, name)
      if (!(await exists(destination))) {
        await mkdir(dirname(destination), { recursive: true })
        await copyFile(join(this.options.resources, name), destination)
      }
    }
    this.options.store.set('local-bot', item)
    // These variables belong to this Compose invocation, not the user's shell or
    // another project. Put its explicit image/port into the local override file.
    const override = await readFile(join(directory, 'docker-compose.local.yml'), 'utf8')
    // The Bot and the sandbox Manager both use this image and the user's group.
    const configuredOverride = localOverride(override, item)
    await writeFile(join(directory, 'docker-compose.local.yml'), configuredOverride)
    this.options.progress(t('localBot:image'))
    await this.run(['image', 'inspect', item.image]).catch(() =>
      this.run(['pull', item.image]).catch(() => {
        throw new ApiError('local_image_unavailable')
      }),
    )
    if (!(await exists(join(directory, '.env')))) {
      this.options.progress(t('localBot:configure'))
      if (!input.model) throw new ApiError('validation_error')
      const model = { ...input.model }
      const endpoint = new URL(model.base_url)
      if (['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)) {
        endpoint.hostname = 'host.docker.internal'
        model.base_url = endpoint.toString()
      }
      await this.run(
        [
          'run',
          '--rm',
          '-i',
          '--user',
          `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`,
          '-v',
          `${directory}:/deploy`,
          '--entrypoint',
          'yuki',
          item.image,
          'setup',
          'desktop-configure',
          '--deployment-root',
          '/deploy',
        ],
        { input: JSON.stringify(model) },
      )
    }
    for (const name of [
      'data',
      'character',
      'workspace',
      'social-transfer',
      'plugins',
      'webui-config',
    ])
      await mkdir(join(directory, name), { recursive: true })
    // The sandbox's data lives in Docker volumes outside this Compose project, so that
    // `compose down -v` keeps it (the backend's deploy/sandbox/prepare.sh).
    for (const volume of [
      'yuki-sandbox-state',
      'yuki-sandbox-home',
      'yuki-sandbox-snapshots',
      'yuki-sandbox-runtime',
      'yuki-sandbox-code',
      'yuki-media-cache',
    ])
      await this.run(['volume', 'inspect', volume]).catch(() =>
        this.run(['volume', 'create', volume]),
      )
    this.options.progress(t('localBot:initialize'))
    await this.compose(item, [
      'run',
      '--rm',
      '--no-deps',
      '--entrypoint',
      'yuki',
      'bot',
      'init-db',
      '--character-name',
      item.characterName,
    ])
    await this.start()
    return this.connect(false)
  }
  async start() {
    return this.change(async () => {
      const item = this.installation()
      this.options.progress(t('localBot:start'))
      await this.compose(item, ['up', '-d', '--wait', 'bot'])
      // Yuki answers without its sandbox; the sandbox reports its own state when it is ready.
      await this.compose(item, ['up', '-d', 'manager'])
      if ((await this.snowLumaEnv(item)).enabled) {
        await this.compose(item, ['up', '-d', '--no-deps', 'snowluma'])
      }
      return this.state()
    })
  }
  /**
   * The two steps of the backend's `deploy/snowluma.sh`, in this deployment's own Compose files and
   * project: `yuki setup snowluma` (the one place that writes SnowLuma into `.env`) as root in a
   * one-off Bot, then the Bot and SnowLuma. No sh, so a Windows deployment runs them the same way.
   */
  async enableSnowLuma(image: string) {
    return this.change(async () => {
      const item = this.installation(),
        value = image.trim()
      if (!value) throw new ApiError('validation_error')
      this.options.progress(t('localBot:snowluma'))
      await this.compose(item, snowLumaSetup(`${item.directory}:/deploy`, '--image', value))
      await this.compose(item, ['up', '-d', 'bot', 'snowluma'])
      return this.state()
    })
  }
  private async snowLumaAction(action: SnowLumaAction) {
    return this.change(async () => {
      const item = this.installation()
      for (const args of snowLumaSteps(action, `${item.directory}:/deploy`)) {
        await this.compose(item, args)
      }
      return this.state()
    })
  }
  // A direct connection grants no installation or configuration ownership. Re-discover on
  // each click and execute only against the exact container the user was shown.
  async existingSnowLuma(
    id: string,
    control?: ExistingSnowLumaControl,
  ): Promise<ExistingSnowLuma | null> {
    const { connections, store } = this.options
    const connection = connections.connection(id)
    const address = directComposeAddress(connection)
    const match =
      address && store.get<LocalBotInstallation>('local-bot')?.address !== connection.baseUrl
        ? await findExistingSnowLuma(this.run, address)
        : null
    if (!match) {
      if (control) throw new ApiError('precondition_failed')
      return null
    }
    await connections.serverInfo(id)
    const current = connections.connection(id)
    if (current.baseUrl !== connection.baseUrl || current.transport?.kind === 'ssh')
      throw new ApiError('precondition_failed')
    if (control) {
      if (
        control.containerId !== match.target.containerId ||
        !['start', 'stop', 'restart'].includes(control.action)
      )
        throw new ApiError('precondition_failed')
      await match.run(['container', control.action, match.target.containerId])
    }
    return match.target
  }
  startSnowLuma() {
    return this.snowLumaAction('start')
  }
  stopSnowLuma() {
    return this.snowLumaAction('stop')
  }
  restartSnowLuma() {
    return this.snowLumaAction('restart')
  }
  disableSnowLuma() {
    return this.snowLumaAction('disable')
  }
  async stop() {
    return this.change(async () => {
      const item = this.installation()
      const services = ['bot', 'manager']
      if ((await this.snowLumaEnv(item)).enabled) services.push('snowluma')
      await this.compose(item, ['stop', ...services])
      return this.state()
    })
  }
  async connect(newCode = true) {
    return this.change(async () => {
      const item = this.installation()
      const meta = await this.options.connections.meta(item.address)
      const pending = this.options.connections
        .pendingPairings()
        .find((value) => value.characterId === meta.character.id && value.baseUrl === item.address)
      if (pending)
        return this.options.connections.resumePairing(pending.characterId, pending.deviceId)
      const existing = this.options.connections
        .list()
        .find(
          (value) =>
            value.characterId === meta.character.id && !value.needsPairing && !value.logout,
        )
      if (existing) return existing
      if (newCode) {
        item.pairRequestId = randomUUID()
        this.options.store.set('local-bot', item)
      }
      this.options.progress(t('localBot:connect'))
      const result = JSON.parse(
        await this.compose(
          item,
          ['exec', '-T', 'bot', 'yuki', 'setup', 'desktop-pair', '--deployment-root', '/app'],
          JSON.stringify({
            display_name: item.personName,
            person_request_id: item.personRequestId,
            pair_request_id: item.pairRequestId,
            superuser_request_id: item.superuserRequestId,
            ...(item.personId ? { person_id: item.personId } : {}),
          }),
        ),
      ) as { person_id: string; code: string | null }
      item.personId = result.person_id
      this.options.store.set('local-bot', item)
      if (!result.code) throw new ApiError('local_pairing_code_unavailable')
      return this.options.connections.pair(item.address, result.code, 'Yuki Desktop')
    })
  }
}
