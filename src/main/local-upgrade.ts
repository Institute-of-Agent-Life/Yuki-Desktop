import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { LocalBotInstallation } from '../shared/local-bot'
import type { ServerBuild, ServerFiles, ServerRelease } from '../shared/server-updates'
import type { DockerRunner } from './local-bot'
import { ApiError } from './api/client'

const base = 'docker-compose.yml'
const local = 'docker-compose.local.yml'
export function localOverride(template: string, item: LocalBotInstallation) {
  return template
    .replaceAll(
      '${YUKI_LOCAL_IMAGE:-ghcr.io/yuanyeyoutao/yuki:${YUKI_VERSION:?missing}}',
      JSON.stringify(item.image),
    )
    .replace('${YUKI_LOCAL_PORT:-8080}', String(item.port))
    .replaceAll('${YUKI_LOCAL_UID:-10001}', String(process.getuid?.() ?? 10001))
    .replaceAll('${YUKI_LOCAL_GID:-10001}', String(process.getgid?.() ?? 10001))
    .replace('${YUKI_SANDBOX_PROFILE:-desktop}', item.sandboxProfile ?? 'desktop')
}

export function composeLocal(
  run: DockerRunner,
  item: LocalBotInstallation,
  project: string,
  command: string[],
  input?: string,
  directory = item.directory,
) {
  return run(
    [
      'compose',
      '--project-directory',
      item.directory,
      '-p',
      project,
      '-f',
      join(directory, base),
      '-f',
      join(directory, local),
      ...(directory === item.directory ? [] : ['--env-file', join(directory, '.env')]),
      ...command,
    ],
    { cwd: item.directory, input },
  )
}

const inspect =
  '{"directory":{{json (index .Config.Labels "com.docker.compose.project.working_dir")}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},"service":{{json (index .Config.Labels "com.docker.compose.service")}},"revision":{{json (index .Config.Labels "org.opencontainers.image.revision")}},"image":{{json .Config.Image}},"imageId":{{json .Image}},"running":{{json .State.Running}},"ports":{{if .NetworkSettings.Ports}}{{json (index .NetworkSettings.Ports "8080/tcp")}}{{else}}null{{end}}}'
const inspectImage =
  '{"id":{{json .Id}},"version":{{json (index .Config.Labels "org.opencontainers.image.version")}},"revision":{{json (index .Config.Labels "org.opencontainers.image.revision")}}}'
const probe = `import json, sqlite3
from yuki import __version__
from yuki.client_api.version import CLIENT_API_REVISION
from yuki.config import Settings
from yuki.external_agents.service import CONNECTOR_PROTOCOL
with sqlite3.connect(Settings().sqlite_path.resolve().as_uri() + "?mode=ro", uri=True) as db:
    [(head,)] = db.execute("SELECT version_num FROM alembic_version")
    [(identity,)] = db.execute("SELECT id FROM character_profile")
print(json.dumps(dict(version=__version__, api=CLIENT_API_REVISION, schema=head, id=identity, connectorProtocol=CONNECTOR_PROTOCOL)))`

interface Service {
  directory: string
  project: string
  service: string
  imageId: string
  image: string
  revision: string
  running: boolean
  ports: { HostIp: string; HostPort: string }[] | null
}

interface Mount {
  type: string
  source: string
  target: string
}
interface Layout {
  services: Record<'bot' | 'manager', { image: string; volumes: Mount[] }>
  volumes: Record<string, { name: string }>
}

export class LocalUpgrade {
  constructor(
    private readonly run: DockerRunner,
    private readonly item: LocalBotInstallation,
    private readonly project: string,
  ) {}
  private compose(args: string[], directory?: string) {
    return composeLocal(this.run, this.item, this.project, args, undefined, directory)
  }
  async running(id: string): Promise<ServerBuild> {
    // Older Desktop releases could leave only the Bot running. Check the ownership
    // of even a stopped Manager, but let the Bot describe the build independently.
    const [botId, managerId] = await Promise.all([
      this.compose(['ps', '-q', 'bot']).then((value) => value.trim()),
      this.compose(['ps', '--all', '-q', 'manager']).then((value) => value.trim()),
    ])
    if (!botId) throw new ApiError('remote_upgrade_unsafe')
    const output = await this.run([
      'container',
      'inspect',
      '--format',
      inspect,
      botId,
      ...(managerId ? [managerId] : []),
    ])
    const [bot, manager] = output
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Service)
    if (
      !bot ||
      !bot.running ||
      bot.service !== 'bot' ||
      (manager && manager.service !== 'manager') ||
      [bot, manager].some(
        (s) =>
          s &&
          (s.project !== this.project || resolve(s.directory) !== resolve(this.item.directory)),
      ) ||
      !bot.ports?.some((p) => p.HostIp === '127.0.0.1' && p.HostPort === String(this.item.port))
    )
      throw new ApiError('remote_upgrade_unsafe')
    const { id: identity, ...facts } = JSON.parse(
      await this.run(['exec', botId, 'python', '-c', probe]),
    )
    if (identity !== id) throw new ApiError('different_character')
    return {
      ...facts,
      image: bot.image,
      imageId: bot.imageId,
      managerMatches: Boolean(manager?.running && manager.imageId === bot.imageId),
      ...(/^[0-9a-f]{40}$/i.test(bot.revision) ? { revision: bot.revision.toLowerCase() } : {}),
    }
  }
  private async layout(directory: string) {
    return JSON.parse(await this.compose(['config', '--format', 'json'], directory)) as Layout
  }
  // Use only the two deployment templates in the checked release. The host installer
  // would select a different Compose project and manage other services as well.
  private async prepare(target: ServerRelease, files: ServerFiles, stage: string) {
    const template = async (name: string) =>
      (
        await promisify(execFile)(
          'tar',
          ['-xOf', files.bundle, 'yuki-' + target.version + '-deploy/' + name],
          { windowsHide: true },
        )
      ).stdout
    const directory = this.item.directory
    const env = await readFile(join(directory, '.env'), 'utf8')
    const version = 'YUKI_VERSION=' + target.version
    const next = /^YUKI_VERSION=/m.test(env)
      ? env.replace(/^YUKI_VERSION=.*$/m, version)
      : env + '\n' + version + '\n'
    await writeFile(join(stage, '.env'), next, { mode: 0o600 })
    await writeFile(join(stage, base), await template(base))
    await writeFile(
      join(stage, local),
      localOverride(await template(local), { ...this.item, image: files.image }),
    )
    const current = await this.layout(directory),
      updated = await this.layout(stage)
    for (const name of ['bot', 'manager'] as const) {
      const service = updated.services[name]
      if (service.image !== files.image) throw new ApiError('remote_upgrade_unsafe')
      for (const { source, target, type } of current.services[name].volumes) {
        const retained = service.volumes.some(
          (m) => m.type === type && m.source === source && m.target === target,
        )
        if (
          !retained ||
          (type === 'volume' && updated.volumes[source]?.name !== current.volumes[source]?.name)
        )
          throw new ApiError('remote_upgrade_unsafe')
      }
    }
  }
  async install(
    target: ServerRelease,
    files: ServerFiles,
    confirm: () => Promise<void>,
    record: () => void,
  ) {
    await this.run(['pull', files.image]).catch(() => {
      throw new ApiError('local_image_unavailable')
    })
    const image = JSON.parse(
      await this.run(['image', 'inspect', '--format', inspectImage, files.image]),
    )
    if (image.version !== target.version || (target.revision && image.revision !== target.revision))
      throw new ApiError('remote_bundle_mismatch')
    const directory = this.item.directory
    const stage = await mkdtemp(join(directory, '.yuki-upgrade-'))
    try {
      await this.prepare(target, files, stage)
      await confirm()
      // A 4.0.2 deployment predates the independent snapshot volume.
      await this.run(['volume', 'inspect', 'yuki-sandbox-snapshots']).catch(() =>
        this.run(['volume', 'create', 'yuki-sandbox-snapshots']),
      )
      try {
        for (const name of [base, local, '.env'])
          await rename(join(stage, name), join(directory, name))
        // From this point a migration may have written new data. A later start must
        // use the selected release even if the reply from Compose or the Bot was lost.
        record()
        await this.compose([
          'run',
          '--rm',
          '--no-deps',
          '-T',
          '--user',
          '0:0',
          '--entrypoint',
          'yuki',
          '--volume',
          directory + ':/deploy',
          'bot',
          'setup',
          'platforms-migrate',
          '--deployment-root',
          '/deploy',
        ])
        await this.compose(['up', '-d', '--wait', '--no-deps', 'manager', 'bot'])
        return image.id as string
      } catch {
        throw new ApiError('remote_upgrade_incomplete')
      }
    } finally {
      await rm(stage, { recursive: true, force: true })
    }
  }
  async ready() {
    const user = String(process.getuid?.() ?? 10001) + ':' + String(process.getgid?.() ?? 10001)
    // Compose waits for the Bot's /livez, not Manager recovery. Match install.sh's
    // readiness loop inside the Linux Bot, without repeating any deployment step.
    const wait = `attempt=0
until yuki setup environment-check; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 120 ]; then exit 1; fi
  sleep 5
done`
    await this.compose(['exec', '-T', '--user', user, 'bot', '/bin/sh', '-ec', wait])
  }
}
