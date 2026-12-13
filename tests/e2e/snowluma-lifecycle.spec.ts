// Failure cases before the fix: v4.1.0 treated each SSH action as an image; local disable
// removed the container even when the Bot rejected --disable. Check both through the actual
// entry points, including sudo, quoted deployment paths and a failure after accepting disable.
import { expect, test } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LocalBot } from '../../src/main/local-bot'
import { RemoteYuki } from '../../src/main/remote'
import type { SnowLumaAction } from '../../src/shared/snowluma'
import { sshHost } from '../fixtures/ssh-host'

test('SnowLuma actions keep the image and use the selected deployment on old and new Bots', async () => {
  const info = test.info()
  test.skip(process.platform === 'win32', 'loopback Linux host uses a POSIX shell')
  await mkdir(info.outputDir, { recursive: true })
  const root = await realpath(info.outputDir)
  const directory = join(root, "Yuki's deployment")
  const log = join(directory, 'actions')
  await mkdir(join(directory, 'deploy'), { recursive: true })
  // Old-style script accepts a single image. A lifecycle command reaching it is a real write.
  await writeFile(join(directory, 'deploy/snowluma.sh'), 'echo "image=$1" >> actions\n')
  const executable = (name: string, body: string) =>
    writeFile(join(root, name), '#!/bin/sh\nset -eu\n' + body + '\n', { mode: 0o755 })
  await executable('sudo', '[ "$1" = -n ] && shift; export VIA_SUDO=1; exec "$@"')
  await executable(
    'docker',
    `
[ "$PWD" = "$DEPLOY" ]
[ "$VIA_SUDO" = 1 ]
if [ "$1" = info ]; then echo '"linux"'; exit 0; fi
[ "$1" = compose ]
shift
if [ "$1" = --project-directory ]; then
  [ "$2" = "$DEPLOY" ] && [ "$6" = "$DEPLOY/docker-compose.yml" ] && [ "$8" = "$DEPLOY/docker-compose.local.yml" ] || exit 1
  shift 8
fi
if [ "$1" = --profile ]; then [ "$2" = snowluma ]; shift 2; fi
case "$1" in
  ps) echo running; exit 0 ;;
  run)
    shift 9
    [ "$1" = "$DEPLOY:/deploy" ]
    shift
    [ "$*" = "bot setup snowluma --deployment-root /deploy --disable" ]
    op=disable ;;
  *) op="$*" ;;
esac
echo "$op" >> actions
[ "$op" != "$FAIL" ]`,
  )
  const password = randomUUID()
  let fail = ''
  const host = await sshHost({
    user: 'tester',
    password,
    async exec(command) {
      if (command.includes('id -u')) return { stdout: 'uid=1000\nhome=/test\nsudo=yes\n' }
      const result = spawnSync('/bin/sh', ['-c', command], {
        cwd: root,
        encoding: 'utf8',
        env: { PATH: root + ':/bin', DEPLOY: directory, FAIL: fail },
      })
      return { stdout: result.stdout, stderr: result.stderr, code: result.status ?? 1 }
    },
  })
  const remote = new RemoteYuki({
    connections: {
      connection: () => ({
        transport: {
          kind: 'ssh',
          host: '127.0.0.1',
          port: host.port,
          user: 'tester',
          auth: { kind: 'password' },
          directory,
        },
      }),
      knownHost: () => host.fingerprint,
      trustHost: () => {},
      credentials: { get: () => password },
    } as unknown as import('../../src/main/connections').Connections,
    resources: root,
    progress: () => {},
    connector: {
      state: async () => {
        throw Error('unused')
      },
      server: async () => {
        throw Error('unused')
      },
    },
  })
  const local = new LocalBot({
    resources: root,
    store: { get: () => ({ directory }) } as unknown as import('../../src/main/store').LocalStore,
    connections: {} as import('../../src/main/connections').Connections,
    progress: () => {},
    run: async (args, opts) => {
      const result = spawnSync(join(root, 'docker'), args, {
        cwd: opts?.cwd ?? directory,
        encoding: 'utf8',
        env: { VIA_SUDO: '1', DEPLOY: directory, FAIL: fail },
      })
      if (result.status !== 0) throw Error('local deployment failed')
      return result.stdout
    },
  })
  const evidence: Record<string, unknown> = {}
  try {
    for (const target of ['local', 'ssh']) {
      const run = (action: SnowLumaAction) =>
        target === 'ssh' ? remote.snowLumaAction('test', action) : local.disableSnowLuma()
      if (target === 'ssh') {
        await writeFile(log, '')
        for (const action of ['start', 'stop', 'restart'] as const) await run(action)
        evidence.independent = (await readFile(log, 'utf8')).trim().split('\n')
        expect
          .soft(evidence.independent)
          .toEqual([
            'up -d --no-deps snowluma',
            'stop snowluma',
            'up -d --no-deps --force-recreate snowluma',
          ])
      }
      const steps = ['disable', 'stop snowluma', 'rm -f snowluma', 'up -d --no-deps bot']
      for (const failure of [...steps, '']) {
        fail = failure
        await writeFile(log, '')
        const success = await run('disable').then(
          () => true,
          () => false,
        )
        const actions = (await readFile(log, 'utf8')).trim().split('\n')
        evidence[target + '-' + (fail || 'success')] = { success, actions }
        expect.soft(success).toBe(!fail)
        expect.soft(actions).toEqual(fail ? steps.slice(0, steps.indexOf(fail) + 1) : steps)
      }
      fail = ''
    }
  } finally {
    await host.stop()
    await writeFile(info.outputPath('lifecycle.json'), JSON.stringify(evidence, null, 2) + '\n')
  }
})
