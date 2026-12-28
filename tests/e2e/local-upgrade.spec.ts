// Failure cases before implementation: a local installation stayed on the old pinned
// image. An SSH tunnel, another Yuki, another Docker engine, port or directory must
// never become an upgrade target. Reject non-forward schemas, a mismatched release,
// custom mounts that would be lost, and interrupted downloads before changing files.
// A migration error, unchanged Bot/Manager or incorrect HTTP identity after switching
// must keep the new deployment available for diagnosis, with no rollback or re-pairing.
// A missing, stopped or older Manager must not hide the original Bot or block its
// upgrade. A Manager belonging to a different directory is never ours to change.
// After a switch, a stale, missing or stopped Manager is an incomplete upgrade.
// Compose may report the Bot healthy before the sandbox finishes its first snapshot
// and recovery. Retry only the read-only environment check; an unavailable Manager
// must still fail after the installer's wait, without a second migration or restart.
// Repeated commands during a switch must not stop or initialise the same deployment.
// A single-protocol Bot must remain readable. After switching to a Bot that supports
// multiple protocols, the local inspection must preserve both ends of that range.
import { expect, test } from '@playwright/test'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { LocalBot } from '../../src/main/local-bot'
import type { ServerRelease } from '../../src/shared/server-updates'
import type { LocalBotInstallation } from '../../src/shared/local-bot'
import type { Connections } from '../../src/main/connections'
import type { LocalStore } from '../../src/main/store'

test('upgrade a registered local Compose deployment in place and verify its original Yuki', async () => {
  const info = test.info()
  await mkdir(info.outputDir, { recursive: true })
  const target: ServerRelease = {
    version: '4.1.0',
    apiRevision: 15,
    schema: '0174',
    revision: 'a'.repeat(40),
    connectorProtocol: 5,
    installerSha256: '',
    bundleSha256: '',
  }
  const root = 'yuki-4.1.0-deploy'
  const files = {
    installer: info.outputPath('install.sh'),
    bundle: info.outputPath(root + '.tar.gz'),
    image: 'ghcr.io/yuanyeyoutao/yuki:4.1.0',
  }
  const source = 'ghcr.io/yuanyeyoutao/yuki:desktop-' + 'b'.repeat(40)
  const id = '00000000-0000-4000-8000-000000000001'
  const baseUrl = 'http://127.0.0.1:18400'
  const socket = 'unix:///fixture/docker.sock'
  const env =
    'YUKI_VERSION=4.0.2\nCOMPOSE_PROFILES=snowluma\nSNOWLUMA_IMAGE=private:1\nCUSTOM_OPTION=preserved\n'
  const base =
    'services:\n  bot:\n    image: registry:${YUKI_VERSION}\n  manager:\n    image: registry:${YUKI_VERSION}\n'
  const override = (image: string) =>
    [
      'services:',
      '  bot:',
      '    image: ' + image,
      '    environment:',
      '      YUKI_RUNTIME_UID: "${YUKI_LOCAL_UID:-10001}"',
      '      YUKI_RUNTIME_GID: "${YUKI_LOCAL_GID:-10001}"',
      '    ports: !override',
      '      - "127.0.0.1:${YUKI_LOCAL_PORT:-8080}:8080"',
      '    volumes: !override',
      '      - ./workspace:/app/workspace',
      '  manager:',
      '    image: ' + image,
      '    environment:',
      '      YUKI_SANDBOX_PROFILE: ${YUKI_SANDBOX_PROFILE:-desktop}',
      '',
    ].join('\n')
  await mkdir(info.outputPath(root))
  await writeFile(info.outputPath(root, 'docker-compose.yml'), base + '# new release\n')
  await writeFile(
    info.outputPath(root, 'docker-compose.local.yml'),
    override('${YUKI_LOCAL_IMAGE:-ghcr.io/yuanyeyoutao/yuki:${YUKI_VERSION:?missing}}'),
  )
  execFileSync('tar', ['-czf', files.bundle, '-C', info.outputDir, root])
  const evidence: Record<string, unknown> = {}
  try {
    for (const scenario of [
      'ssh',
      'other',
      'remote',
      'directory',
      'port',
      'database',
      'newer',
      'old-manager',
      'stopped-manager',
      'absent-manager',
      'foreign-manager',
      'stopped-foreign-manager',
      'manager-not-updated',
      'manager-did-not-start',
      'manager-missing-after',
      'pull',
      'label',
      'mapping',
      'retarget',
      'wrong-service-image',
      'migration',
      'unchanged',
      'wrong-health',
      ...(process.platform === 'win32' ? [] : ['sandbox-starting']),
      'sandbox-offline',
      'success',
    ]) {
      const directory = info.outputPath('Yuki ' + scenario)
      const project =
        'yuki-desktop-' + createHash('sha256').update(directory).digest('hex').slice(0, 12)
      await mkdir(directory)
      const original = override(JSON.stringify(source))
        .replace('${YUKI_LOCAL_PORT:-8080}', '18400')
        .replace('${YUKI_SANDBOX_PROFILE:-desktop}', 'lite')
      await writeFile(join(directory, '.env'), env)
      await writeFile(join(directory, 'docker-compose.yml'), base)
      await writeFile(join(directory, 'docker-compose.local.yml'), original)
      await mkdir(join(directory, 'data'))
      const db = new DatabaseSync(join(directory, 'data', 'yuki.db'))
      db.exec(`CREATE TABLE character_profile(id TEXT);
        CREATE TABLE alembic_version(version_num TEXT);
        CREATE TABLE conversations(id TEXT, work TEXT, receipt TEXT);
        INSERT INTO conversations VALUES('original','active','original-result')`)
      db.prepare('INSERT INTO character_profile VALUES(?)').run(
        scenario === 'database' ? 'another-id' : id,
      )
      db.prepare('INSERT INTO alembic_version VALUES(?)').run(
        scenario === 'newer' ? '0175' : '0156',
      )
      const history = db.prepare('SELECT * FROM conversations').get()
      let item: LocalBotInstallation = {
        directory,
        address: baseUrl,
        port: 18400,
        image: source,
        sandboxProfile: 'lite',
        pairRequestId: 'pair',
        personRequestId: 'person',
        personName: 'owner',
        characterName: 'Yuki',
      }
      const initial = { ...item }
      let switched = false
      const actions: string[] = []
      const probeSandbox = process.platform !== 'win32' && scenario.startsWith('sandbox-')
      if (probeSandbox) {
        await writeFile(
          join(directory, 'yuki'),
          `#!/bin/sh
[ "$*" = "setup environment-check" ] || exit 2
echo check >> probes
[ -f delay ] && [ "$RECOVER" = yes ]
`,
          { mode: 0o755 },
        )
        await writeFile(join(directory, 'sleep'), '#!/bin/sh\necho "$1" >> delay\n', {
          mode: 0o755,
        })
      }
      const bot = new LocalBot({
        resources: info.outputDir,
        store: {
          get: () => item,
          set: (key: string, next: LocalBotInstallation) => {
            expect(key).toBe('local-bot')
            item = next
          },
        } as unknown as LocalStore,
        connections: {
          connection: () => ({
            baseUrl: scenario === 'other' ? 'http://127.0.0.1:11111' : baseUrl,
            transport: scenario === 'ssh' ? { kind: 'ssh' } : undefined,
          }),
          serverInfo: async () => {
            if (scenario === 'wrong-health') throw Error('different_character')
            return {
              character: { id },
              server_version: switched ? '4.1.0' : '4.0.2',
              api_revision: switched ? 15 : 10,
            }
          },
        } as unknown as Connections,
        progress: () => {},
        run: async (args, options) => {
          if (args[0] === 'context') return scenario === 'remote' ? 'ssh://elsewhere' : socket
          expect(args.slice(0, 2)).toEqual(['--host', socket])
          const command = args.slice(2)
          if (command[0] === 'compose') {
            expect(options?.cwd).toBe(directory)
            expect(command[command.indexOf('-p') + 1]).toBe(project)
            if (command.includes('ps')) {
              if (command.at(-1) === 'manager') {
                const missing = switched
                  ? scenario === 'manager-missing-after'
                  : scenario === 'absent-manager'
                const stopped = switched
                  ? scenario === 'manager-did-not-start'
                  : scenario.startsWith('stopped-')
                if (missing || (stopped && !command.includes('--all'))) return ''
              }
              return command.at(-1) + '-container'
            }
            if (command.includes('config')) {
              const staging = command.some((v) => v.includes('.yuki-upgrade-'))
              const volumes = [
                {
                  type: 'bind',
                  source: scenario === 'mapping' && staging ? 'replaced' : directory,
                  target: '/app/workspace',
                },
              ]
              const image = staging ? files.image : source
              return JSON.stringify({
                services: {
                  bot: { volumes, image },
                  manager: { volumes, image: scenario === 'wrong-service-image' ? source : image },
                },
              })
            }
            if (command.includes('platforms-migrate')) {
              actions.push('migrate')
              if (scenario === 'migration') throw Error('migration')
              return ''
            }
            if (command.includes('up')) {
              expect(command).toContain('--no-deps')
              expect(command).not.toContain('snowluma')
              expect(command).not.toContain('--remove-orphans')
              actions.push('up')
              switched = scenario !== 'unchanged'
              if (switched) db.exec("UPDATE alembic_version SET version_num='0174'")
              return ''
            }
            if (command.includes('exec')) {
              actions.push('ready')
              if (probeSandbox) {
                const [program, ...args] = command.slice(command.indexOf('bot') + 1)
                const check = spawnSync(program!, args, {
                  cwd: directory,
                  env: {
                    PATH: directory + ':/bin',
                    RECOVER: scenario === 'sandbox-starting' ? 'yes' : 'no',
                  },
                })
                if (check.status !== 0) throw Error('environment_unavailable')
              } else if (scenario === 'sandbox-offline') throw Error('environment_unavailable')
              return '{"ok":true}'
            }
          }
          if (command[0] === 'volume' && command[2] === 'yuki-sandbox-snapshots') return ''
          if (command[0] === 'pull') {
            actions.push('pull')
            if (scenario === 'retarget') db.exec("UPDATE character_profile SET id='another-id'")
            if (scenario === 'pull') throw Error('offline')
            return ''
          }
          if (command[0] === 'image')
            return JSON.stringify({
              id: 'sha256:target',
              version: '4.1.0',
              revision: scenario === 'label' ? 'c'.repeat(40) : target.revision,
            })
          if (command[0] === 'container')
            return ['bot', 'manager']
              .filter((service) => command.includes(service + '-container'))
              .map((service) =>
                JSON.stringify({
                  service,
                  project,
                  directory:
                    scenario === 'directory' ||
                    (service === 'manager' && scenario.endsWith('foreign-manager'))
                      ? '/foreign'
                      : directory,
                  running:
                    service === 'bot' ||
                    !(switched
                      ? scenario === 'manager-did-not-start'
                      : scenario.startsWith('stopped-')),
                  image: switched ? files.image : source,
                  imageId:
                    service === 'manager' &&
                    (switched ? scenario === 'manager-not-updated' : scenario === 'old-manager')
                      ? 'sha256:extra'
                      : switched
                        ? 'sha256:target'
                        : 'sha256:old',
                  revision: switched ? target.revision : 'b'.repeat(40),
                  ports:
                    service === 'bot'
                      ? [{ HostIp: '127.0.0.1', HostPort: scenario === 'port' ? '9999' : '18400' }]
                      : null,
                }),
              )
              .join('\n')
          if (command[0] === 'exec') {
            expect(command[1]).toBe('bot-container')
            return JSON.stringify({
              id: db.prepare('SELECT id FROM character_profile').get()?.id,
              version: switched ? '4.1.0' : '4.0.2',
              schema: db.prepare('SELECT version_num FROM alembic_version').get()?.version_num,
              api: switched ? 15 : 10,
              connectorProtocol: switched ? 5 : 4,
              ...(switched && command.at(-1)?.includes('MIN_CONNECTOR_PROTOCOL')
                ? { minConnectorProtocol: 4 }
                : {}),
            })
          }
          throw Error('unexpected operation ' + command[0])
        },
      })
      const before = await bot.running(id).catch(() => null)
      const recoverable = ['old-manager', 'stopped-manager', 'absent-manager'].includes(scenario)
      const incomplete = [
        'manager-not-updated',
        'manager-did-not-start',
        'manager-missing-after',
      ].includes(scenario)
      if (recoverable)
        expect(before).toMatchObject({ version: '4.0.2', api: 10, managerMatches: false })
      const result = bot.upgrade(id, target, files)
      if (scenario === 'success' || recoverable) {
        await expect(bot.stop()).rejects.toThrow()
        await expect(bot.start()).rejects.toThrow()
        await expect(bot.upgrade(id, target, files)).rejects.toThrow()
        await expect(result).resolves.toBe('upgraded')
        await expect(bot.upgrade(id, target, files)).resolves.toBe('current')
        expect(actions.filter((action) => action === 'migrate')).toHaveLength(1)
        expect(actions).toContain('ready')
      } else if (scenario === 'sandbox-starting') await expect(result).resolves.toBe('upgraded')
      else if (incomplete || scenario === 'sandbox-offline')
        await expect(result).rejects.toThrow('remote_upgrade_incomplete')
      else await expect(result).rejects.toThrow()
      if (probeSandbox) {
        expect(actions).toEqual(['pull', 'migrate', 'up', 'ready'])
        const probes = (await readFile(join(directory, 'probes'), 'utf8')).trim().split('\n')
        const delays = (await readFile(join(directory, 'delay'), 'utf8')).trim().split('\n')
        expect(probes).toHaveLength(scenario === 'sandbox-starting' ? 2 : 120)
        expect(delays).toEqual(Array(probes.length - 1).fill('5'))
      }
      const changed =
        probeSandbox ||
        recoverable ||
        incomplete ||
        ['migration', 'unchanged', 'wrong-health', 'sandbox-offline', 'success'].includes(scenario)
      if (!changed) expect(actions.every((action) => action === 'pull')).toBe(true)
      expect(item).toEqual({ ...initial, image: changed ? files.image : source })
      expect(await readFile(join(directory, '.env'), 'utf8')).toBe(
        changed ? env.replace('4.0.2', '4.1.0') : env,
      )
      const current = await readFile(join(directory, 'docker-compose.local.yml'), 'utf8')
      if (changed) {
        expect(current).toContain(JSON.stringify(files.image))
        expect(current).toContain('127.0.0.1:18400:8080')
        expect(current).toContain('YUKI_SANDBOX_PROFILE: lite')
      } else expect(current).toBe(original)
      expect(db.prepare('SELECT * FROM conversations').get()).toEqual(history)
      const after = await bot.running(id).catch(() => null)
      if (scenario === 'success') {
        expect(before).toMatchObject({ connectorProtocol: 4 })
        expect(after).toMatchObject({ connectorProtocol: 5, minConnectorProtocol: 4 })
      }
      if (recoverable || incomplete)
        expect(after).toMatchObject({ version: '4.1.0', managerMatches: recoverable })
      evidence[scenario] = {
        before,
        after,
        actions,
        configuredImage: item.image,
        originalIdentity: db.prepare('SELECT id FROM character_profile').get()?.id === id,
        history,
      }
      db.close()
    }
  } finally {
    await writeFile(info.outputPath('local-upgrade.json'), JSON.stringify(evidence, null, 2) + '\n')
  }
})
