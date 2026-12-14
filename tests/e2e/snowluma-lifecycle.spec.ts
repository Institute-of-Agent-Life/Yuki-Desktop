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

// Direct connections used to expose only a deployment command. A stopped SnowLuma must be
// controllable without registering or recreating anything. No action may target a remote
// engine, SSH tunnel, unrelated or ambiguous project, stale Yuki or replaced container.
// A failed Docker action must not be reported as success, retried or converted to setup.
test('direct Compose discovery and control are tied to the selected local Yuki', async ({
  page,
}) => {
  const info = test.info()
  await mkdir(info.outputDir, { recursive: true })
  const id = '00000000-0000-4000-8000-000000000001'
  const baseUrl = 'http://127.0.0.1:19876'
  const socket = 'unix:///fixture/docker.sock'
  const bot = {
    id: 'b'.repeat(64),
    project: 'selected',
    service: 'bot',
    oneoff: 'False',
    running: true,
    ports: [{ HostIp: '127.0.0.1', HostPort: '19876' }],
  }
  const sl = { ...bot, id: 'a'.repeat(64), service: 'snowluma', running: false, ports: null }
  const other = { ...sl, project: 'other', id: 'c'.repeat(64) }
  const containers = [bot, sl, other, { ...sl, oneoff: 'True', id: 'd'.repeat(64) }]
  let available = containers,
    endpoint = socket,
    address = baseUrl,
    ssh = false,
    installed = false,
    wrongYuki = false,
    failed = false
  const writes: string[][] = []
  const evidence: Record<string, unknown> = { writes }
  const local = new LocalBot({
    resources: info.outputDir,
    store: {
      get: () => (installed ? { address } : null),
    } as unknown as import('../../src/main/store').LocalStore,
    connections: {
      connection: (key: string) => {
        expect(key).toBe(id)
        return { baseUrl: address, transport: ssh ? { kind: 'ssh' } : undefined }
      },
      serverInfo: async (key: string) => {
        expect(key).toBe(id)
        if (wrongYuki) throw Error('different_character')
      },
    } as unknown as import('../../src/main/connections').Connections,
    progress: () => {},
    run: async (args) => {
      if (args[0] === 'context') return endpoint + '\n'
      expect(args.slice(0, 3)).toEqual(['--host', socket, 'container'])
      if (args[3] === 'ls') return available.map((c) => c.id + ' ' + c.service).join('\n')
      if (args[3] === 'inspect')
        return available
          .filter((c) => args.includes(c.id))
          .map((c) => JSON.stringify(c))
          .join('\n')
      writes.push(args.slice(3))
      if (failed) throw Error('local_deployment_failed')
      return sl.id
    },
  })
  const probe = () => local.existingSnowLuma(id)
  const start = () => local.existingSnowLuma(id, { action: 'start', containerId: sl.id })
  try {
    for (const invalid of [
      'https://elsewhere.test',
      'http://127.0.0.1:19876/proxy',
      'http://127.0.0.1:19877',
      'http://[::1]:19876',
    ]) {
      address = invalid
      expect(await probe()).toBeNull()
    }
    address = baseUrl
    ssh = true
    expect(await probe()).toBeNull()
    ssh = false
    installed = true
    expect(await probe()).toBeNull()
    installed = false
    for (endpoint of ['tcp://remote:2376', 'ssh://remote', 'npipe:////server/pipe/docker_engine'])
      expect(await probe()).toBeNull()
    endpoint = socket
    for (const [name, fixtures] of Object.entries({
      'no bot': [sl],
      'other project': [bot, other],
      'stopped bot': [{ ...bot, running: false }, sl],
      'other interface': [{ ...bot, ports: [{ HostIp: '192.0.2.1', HostPort: '19876' }] }, sl],
      'ambiguous bot': [bot, { ...bot, id: 'f'.repeat(64), project: 'other' }, sl],
      'ambiguous SnowLuma': [bot, sl, { ...other, project: 'selected' }],
    })) {
      available = fixtures
      const result = await probe()
      evidence[name] = result
      expect(result).toBeNull()
      await expect(start()).rejects.toThrow()
    }
    available = [{ ...bot, ports: [{ HostIp: '0.0.0.0', HostPort: '19876' }] }, sl]
    expect(await probe()).toMatchObject({ project: 'selected', containerId: sl.id })
    wrongYuki = true
    await expect(start()).rejects.toThrow('different_character')
    wrongYuki = false
    await expect(
      local.existingSnowLuma(id, { action: 'disable' as 'stop', containerId: sl.id }),
    ).rejects.toThrow()
    available = containers
    await page.exposeFunction(
      '__existingSnowLuma',
      async (...args: Parameters<typeof local.existingSnowLuma>) => {
        try {
          return { ok: true, value: await local.existingSnowLuma(...args) }
        } catch {
          return { ok: false, code: 'precondition_failed' }
        }
      },
    )
    const panel = (url: string) =>
      page.goto('http://127.0.0.1:4178/components.html?snowluma=' + encodeURIComponent(url))
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await panel('https://elsewhere.test')
    await expect(button('複製指令')).toBeVisible()
    await expect(button('尋找本機容器')).toHaveCount(0)
    await panel(baseUrl)
    await expect(button('尋找本機容器')).toBeVisible()
    await expect(button('啟動')).toHaveCount(0)
    await button('尋找本機容器').click()
    await expect(page.getByText(/selected/)).toBeVisible()
    await expect(button('停用')).toHaveCount(0)
    await page.locator('main').screenshot({ path: info.outputPath('existing-compose.png') })
    available = [bot, { ...sl, id: 'e'.repeat(64) }]
    await button('啟動').click()
    await expect(button('尋找本機容器')).toBeVisible()
    expect(writes).toEqual([])
    available = containers
    await button('尋找本機容器').click()
    for (const name of ['啟動', '停止', '重啟']) {
      await button(name).click()
      await expect(page.getByText('已' + name + ' SnowLuma。')).toBeVisible()
    }
    failed = true
    await button('停止').click()
    await expect(page.getByText('目前狀態已改變，請重新讀取。')).toBeVisible()
    expect(writes).toEqual(['start', 'stop', 'restart', 'stop'].map((action) => [action, sl.id]))
  } finally {
    await writeFile(
      info.outputPath('existing-compose.json'),
      JSON.stringify(evidence, null, 2) + '\n',
    )
  }
})
