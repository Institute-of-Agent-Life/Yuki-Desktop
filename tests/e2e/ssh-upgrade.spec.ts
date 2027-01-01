import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { sshHost } from '../fixtures/ssh-host'
import { resolve } from 'node:path'
import { createServer } from 'node:http'
import { inc } from 'semver'
import bundled from '../../contracts/ssh-server.json' with { type: 'json' }
import { ServerUpdates } from '../../src/main/server-updates'
import { RemoteYuki } from '../../src/main/remote'
import { ApiError } from '../../src/main/api/client'
import { open } from '../../src/main/ssh'
import { Tunnels } from '../../src/main/tunnels'
import module from 'node:module'
import type { SshTransport } from '../../src/shared/ssh'

test('SSH upgrade checks the selected Bot and schema before writes and verifies the running result', async () => {
  test.setTimeout(120000)
  test.skip(!module.registerHooks, 'Node 22.15+ is needed to isolate Electron imports')
  const hook = module.registerHooks({
    resolve(name, context, next) {
      if (name === 'electron')
        return {
          url: new URL('../fixtures/native-update.mjs', import.meta.url).href,
          shortCircuit: true,
        }
      return next(name, context)
    },
  })
  const { Connections } = await import('../../src/main/connections').finally(() =>
    hook.deregister(),
  )
  const owner = randomUUID()
  // Failure cases before the one-version-back rule was removed (2026-12-24):
  // U1  a deployment that skipped a release (4.0.2 to the shipped one) is refused;
  // U2  the release right before the target stops updating;
  // U3  an older major version, whose guide moves data by hand, is started anyway;
  // U4  a newer or foreign database, a newer API or an unknown version passes.
  // U5  SSH inspection collapses a compatible range to its maximum, or cannot
  //     inspect the original single-protocol deployment.
  // The oldest release Desktop can talk to; every later 4.x lies between it and the target.
  const old = { version: '4.0.2', api: '10', schema: '0156' }
  const previous = { version: '4.1.0', api: '15', schema: '0174' }
  let endpoint = bundled.version,
    fault = ''
  const api = createServer((req, res) => {
    if (req.url === '/healthz') {
      const status = fault === 'unhealthy' ? 'degraded' : 'ok'
      if (fault === 'legacy' || fault === 'staleHealth')
        res.end(JSON.stringify({ status, version: fault === 'legacy' ? endpoint : old.version }))
      else res.end(JSON.stringify({ status }))
      return
    }
    if (req.url !== '/client/v1/meta' || req.headers.authorization) {
      res.writeHead(400)
      res.end()
      return
    }
    res.end(
      JSON.stringify({
        data: {
          server_version: endpoint,
          api_revision: endpoint === old.version ? Number(old.api) : bundled.apiRevision,
          character: {
            id: fault === 'differentMeta' ? randomUUID() : owner,
            display_name: 'Disposable',
          },
          min_client:
            fault === 'missingMeta' ? undefined : { desktop: fault === 'minimum' ? '9.0.0' : null },
        },
      }),
    )
  })
  const listen = async (server: ReturnType<typeof createServer>) => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return (server.address() as { port: number }).port
  }
  const port = await listen(api),
    reservation = createServer(),
    localPort = await listen(reservation)
  await new Promise<void>((resolve) => reservation.close(() => resolve()))
  const password = randomUUID()
  const next = inc(bundled.version, 'minor')!
  const target = {
    version: bundled.version,
    api: String(bundled.apiRevision),
    schema: bundled.schema,
  }
  let actual = old,
    id = '',
    configured = old.version,
    writes = 0
  const host = await sshHost({
    user: 'root',
    password,
    async exec(command) {
      if (command.includes('id -u')) return { stdout: 'uid=0\nhome=/root\n' }
      if (command.includes('docker ps -a')) {
        if (fault === 'daemon') return { code: 1 }
        return { stdout: fault === 'otherDirectory' ? 'existing-stopped-container\n' : '' }
      }
      if (command.includes('YUKI_OWNER_NAME') && command.includes('! -name .gitkeep'))
        return { code: fault === 'retry' ? 0 : 1 }
      if (command.includes('YUKI_PORT'))
        return { stdout: String(fault === 'port' ? port + 1 : port) }
      if (command.includes('alembic_version')) {
        expect(command).toContain('compose ps -q manager')
        expect(command).toContain('com.docker.compose.project.working_dir')
        expect(command).toContain('.Image')
        if (fault === 'offline' || (fault === 'staleManager' && writes > 0)) return { code: 1 }
        const protocols =
          actual.version === target.version && command.includes('MIN_CONNECTOR_PROTOCOL')
            ? 'connectorProtocol=5\nminConnectorProtocol=4\n'
            : 'connectorProtocol=4\n'
        return {
          stdout: `needsSnowLumaImage=${fault === 'profile'}\nmanagerMatches=${fault !== 'mixedManager' && !(fault === 'oldManager' && !writes)}\nimage=ghcr.io/yuanyeyoutao/yuki:${actual.version}\nimageId=sha256:fixture-${actual.version}\nrevision=${fault === 'differentBuild' ? 'd'.repeat(40) : actual.version === target.version ? bundled.revision : 'b'.repeat(40)}\nversion=${actual.version}\napi=${actual.api}\nschema=${actual.schema}\nid=${fault === 'identity' ? randomUUID() : id}\n${protocols}`,
        }
      }
      if (command.includes('YUKI_VERSION')) return { stdout: configured + '\n' }
      if (command.includes('cat >')) {
        writes++
        return { code: fault === 'upload' ? 1 : 0 }
      }
      if (command.includes('install.sh')) {
        writes++
        if (fault === 'install') return { code: 1, stderr: 'failed after replacing files' }
        actual = { ...target }
        if (fault === 'schema') actual.schema = old.schema
        if (fault === 'api') actual.api = old.api
        if (fault === 'replaced') id = randomUUID()
        configured = target.version
        endpoint = fault === 'oldApiEndpoint' ? old.version : target.version
        return {}
      }
      return { code: 127 }
    },
  })
  const transport: SshTransport = {
    kind: 'ssh',
    directory: '/root/yuki',
    user: 'root',
    host: '127.0.0.1',
    port: host.port,
    auth: { kind: 'password' },
    remotePort: port,
    localPort,
  }
  const trusted = host.fingerprint
  const tunnels = new Tunnels((target) => open(target, trusted, password))
  await tunnels.ensure(transport)
  const connections = {
    version: '1.0.0-beta.9',
    connection: () => ({ transport, baseUrl: `http://127.0.0.1:${localPort}` }),
    credentials: { get: () => password },
    knownHost: () => trusted,
    trustHost: () => {},
    start: () => {},
    meta: Connections.prototype.meta,
    serverInfo: Connections.prototype.serverInfo,
    inspectServer: Connections.prototype.inspectServer,
    tunnels,
  } as unknown as import('../../src/main/connections').Connections
  const remote = new RemoteYuki({
    resources: resolve('resources/local-bot'),
    connections,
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
  const results: Record<string, unknown> = { transport: 'ssh2 loopback', docker: 'simulated' }
  try {
    for (const scenario of ['otherDirectory', 'daemon', 'existingDatabase', 'retry']) {
      fault = scenario
      writes = 0
      const code = await remote
        .deploy({
          access: { target: transport, fingerprint: trusted },
          directory: '/root/new',
          label: 'Test',
          characterName: 'Test',
          personName: 'Test',
          sandboxProfile: 'lite',
          model: {
            protocol: 'chat_completions',
            base_url: 'https://example.invalid',
            api_key: 'test',
            model: 'test',
          },
        })
        .catch((error) => {
          if (error instanceof ApiError) return error.code
          throw error
        })
      results[scenario] = { code, writes }
      if (scenario === 'retry') {
        expect(code).toBe('remote_pairing_failed')
        expect(writes).toBeGreaterThan(0)
      } else {
        expect(code).toBe(scenario === 'daemon' ? 'ssh_failed' : 'remote_deployment_exists')
        expect(writes).toBe(0)
      }
    }
    const attempt = async (reason: string, run: string, source = old, env = source.version) => {
      actual = source
      configured = env
      fault = run
      id = owner
      writes = 0
      const code = await remote.upgrade(owner).catch((error) => {
        if (error instanceof ApiError) return error.code
        throw error
      })
      results[run] = { code, writes }
      expect(code, run).toBe(reason)
      if (
        ![
          'install',
          'upload',
          'schema',
          'api',
          'oldApiEndpoint',
          'staleManager',
          'differentMeta',
          'missingMeta',
          'minimum',
          'replaced',
          'success',
          'oldManager',
          'previous',
        ].includes(run)
      )
        expect(writes).toBe(0)
    }
    await attempt('remote_upgrade_unsafe', 'newer', { ...target, version: next })
    await attempt('remote_upgrade_unsafe', 'unknown', { ...old, version: 'dev' })
    await attempt('remote_upgrade_unsafe', 'olderMajor', { ...old, version: '3.9.0' })
    await attempt('remote_upgrade_unsafe', 'ahead', {
      ...old,
      schema: String(Number(bundled.schema) + 1).padStart(4, '0'),
    })
    await attempt('remote_upgrade_unsafe', 'branch', { ...old, schema: 'fork' })
    await attempt('remote_upgrade_unsafe', 'newerApi', {
      ...old,
      api: String(bundled.apiRevision + 1),
    })
    await attempt('remote_upgrade_unsafe', 'differentEnv', old, next)
    await attempt('remote_upgrade_unsafe', 'offline')
    await attempt('remote_upgrade_unsafe', 'identity')
    await attempt('remote_upgrade_unsafe', 'port')
    endpoint = target.version
    await attempt('remote_upgrade_unsafe', 'mixedManager', target)
    await attempt('current', 'same', target)
    await attempt('remote_upgrade_unsafe', 'differentBuild', target)
    await attempt('remote_upload_failed', 'upload')
    await attempt('remote_upgrade_incomplete', 'install')
    for (const failure of [
      'schema',
      'api',
      'oldApiEndpoint',
      'staleManager',
      'differentMeta',
      'missingMeta',
      'minimum',
      'replaced',
    ])
      await attempt('remote_upgrade_incomplete', failure)
    await attempt('upgraded', 'oldManager')
    await attempt('upgraded', 'previous', previous)
    await attempt('upgraded', 'success')
    expect(writes).toBeGreaterThan(0)
    let disconnected = false
    const updates = new ServerUpdates({
      resources: resolve('resources/local-bot'),
      connections,
      remote,
      local: {
        manages: () => false,
        running: async () => {
          throw Error('local')
        },
        upgrade: async () => {
          throw Error('local')
        },
      },
      connector: { state: async () => ({ available: false }) },
      request: async (input, init) => {
        if (String(input).startsWith('http://127.0.0.1')) return fetch(input, init)
        if (disconnected) throw Error('offline')
        return Response.json({
          tag_name: 'v' + bundled.version,
          draft: false,
          prerelease: false,
          body: `<!-- release-baseline: version=${bundled.version} schema=${bundled.schema} -->`,
          assets: [
            { name: 'install.sh', digest: 'sha256:' + bundled.installerSha256 },
            {
              name: `yuki-${bundled.version}-deploy.tar.gz`,
              digest: 'sha256:' + bundled.bundleSha256,
            },
          ],
        })
      },
    })
    for (const mode of ['unhealthy', 'legacy', 'staleHealth', 'success']) {
      actual = old
      configured = endpoint = old.version
      fault = mode
      writes = 0
      const before = await updates.inspect(owner, true)
      expect(before).toMatchObject({
        channel: 'ssh',
        action: 'upgrade',
        running: { ...old, api: Number(old.api), connectorProtocol: 4 },
      })
      const one = updates.apply(owner, bundled.version)
      const two = updates.apply(owner, bundled.version)
      const [result, duplicate] = await Promise.all(
        [one, two].map((p) => p.catch((e: ApiError) => e.code)),
      )
      expect(result).toEqual(duplicate)
      expect(writes).toBe(3)
      if (mode === 'unhealthy' || mode === 'staleHealth')
        expect(result).toBe('server_health_failed')
      else
        expect(result).toMatchObject({
          action: 'current',
          running: {
            version: bundled.version,
            revision: bundled.revision,
            connectorProtocol: 5,
            minConnectorProtocol: 4,
          },
        })
      results['managed-' + mode] = { before, result, writes, owner }
    }
    fault = 'offline'
    const lost = await updates.inspect(owner)
    results['probe-offline'] = lost
    expect(lost).toMatchObject({
      action: 'unknown',
      running: { schema: '' },
      lastVerified: { revision: bundled.revision, schema: bundled.schema },
    })
    fault = 'differentMeta'
    expect((await updates.inspect(owner)).lastVerified).toBeUndefined()
    fault = ''
    disconnected = true
    expect(await updates.inspect(owner, true)).toMatchObject({
      latest: bundled.version,
      checkFailed: true,
      action: 'current',
    })
    await attempt('server_snowluma_image_required', 'profile')
    endpoint = old.version
    expect(await updates.inspect(owner)).toMatchObject({
      action: 'unknown',
      problem: 'server_snowluma_image_required',
    })
    await host.rotateKey()
    await attempt('ssh_host_key_changed', 'changedKey')
  } finally {
    await writeFile(test.info().outputPath('ssh-upgrade.json'), JSON.stringify(results, null, 2))
    await tunnels.closeAll()
    await host.stop()
    api.closeAllConnections()
    api.close()
  }
})
