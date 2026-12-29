/**
 * Failure cases before wiring the Desktop executor:
 * - A paired but unapproved installation publishes targets, another device inherits consent,
 *   disconnecting does not withdraw the catalogue, or an old Bot gets unsupported requests.
 * - A stale or forged target chooses the download, a manual server qualifies, or a newer
 *   external Connector is adopted, downgraded or moved to another paired device.
 * - Losing a claim/result, restart or a redelivered operation executes a second time.
 * - A queued download, an installation without a reconnect, or a cancelled quit reports success.
 * - A failed component suppresses independent work, a later release widens a reviewed action,
 *   or a future server protocol range incorrectly disqualifies today's Connector.
 * - The local button and private chat use different targets, or the local action grants consent.
 */
import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { ApiClient, ApiError } from '../../src/main/api/client'
import { ManagedUpdates } from '../../src/main/managed-updates'
import { AgentConnector } from '../../src/main/agent-connector'
import type { ManagedTarget, ManagedResult } from '../../src/shared/managed-updates'
import type { Connection } from '../../src/shared/api'
import type { UpdateState } from '../../src/shared/updates'
import type { ConnectorAvailableState } from '../../src/shared/connector'
import type { ServerUpdateState } from '../../src/shared/server-updates'
import bundled from '../../contracts/ssh-server.json' with { type: 'json' }
import { sidebar } from '../fixtures/navigation'

function fixture(baseUrl: string) {
  const id = randomUUID()
  const connection: Connection = {
    characterId: id,
    personId: randomUUID(),
    deviceId: randomUUID(),
    baseUrl,
    bindingId: randomUUID(),
    conversationId: randomUUID(),
    name: 'Yuki',
    persistentCredentials: true,
  }
  const disk = new Map<string, unknown>()
  return {
    connection,
    id,
    store: {
      get: <T>(key: string) => structuredClone(disk.get(key)) as T | undefined,
      set: (key: string, value: unknown) => {
        disk.set(key, structuredClone(value))
      },
    },
  }
}

test('one update executor handles chat receipts, restart, revocation and local selection', async () => {
  const sent: { operation_id: string; status: string; detail: string }[] = []
  const effects: string[] = []
  let targets: ManagedTarget[] = []
  const jobs = new Map<string, { operation_id: string; status: string; target: ManagedTarget }>()
  const report = (id: string) => targets.find((t) => t.id === id)!
  const queue = (id: string, override: Partial<ManagedTarget> = {}) => {
    const operation_id = randomUUID()
    jobs.set(operation_id, {
      operation_id,
      status: 'pending',
      target: { ...report(id), ...override },
    })
    return operation_id
  }
  let lostResult = false,
    refused = false,
    lostClaim = false
  let afterSync: (() => void) | undefined
  let afterClaim: (() => Promise<unknown>) | undefined
  let requests = 0
  const api = createServer(async (req, res) => {
    requests++
    if (req.headers.authorization !== 'Bearer device' || req.method !== 'POST')
      return res.writeHead(401).end()
    let data = ''
    for await (const chunk of req) data += chunk
    const body = JSON.parse(data)
    const answer = (data: unknown) => res.end(JSON.stringify({ data }))
    switch (req.url) {
      case '/client/v1/updates/sync':
        targets = body.targets
        afterSync?.()
        return answer({ pending: [...jobs.values()] })
      case '/client/v1/updates/claim': {
        const job = jobs.get(body.operation_id)!
        const claimed = !refused && job.status === 'pending'
        if (claimed) job.status = 'running'
        await afterClaim?.()
        if (lostClaim) {
          res.destroy()
          return
        }
        return answer({ claimed })
      }
      case '/client/v1/updates/result':
        if (lostResult) {
          res.destroy()
          return
        }
        sent.push(body)
        jobs.delete(body.operation_id)
        return answer({ recorded: true })
      default:
        res.writeHead(404).end()
    }
  })
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve))
  const baseUrl = 'http://127.0.0.1:' + (api.address() as { port: number }).port
  const { connection, id, store } = fixture(baseUrl)
  const current: ServerUpdateState = {
    channel: 'local',
    action: 'upgrade',
    target: bundled,
    bundledVersion: bundled.version,
    latest: bundled.version,
    supportsManagedUpdates: true,
    running: { version: '4.0.2', api: 10, schema: '0156', image: 'test' },
    busy: false,
  }
  const device: ConnectorAvailableState = {
    available: true,
    paired: true,
    deviceId: randomUUID(),
    managed: true,
    running: true,
    admission: { matched: true, connected: true },
    instances: [],
    version: '0.10.12',
    updateAvailable: true,
    bundledVersion: '0.10.14',
  }
  const desktop: UpdateState = {
    mode: 'managed',
    channel: 'beta',
    currentVersion: '1.0.0-beta.11',
    phase: 'available',
    version: '1.0.0-beta.12',
    releaseUrl: 'released',
  }
  let abortInstall = false
  const options: ConstructorParameters<typeof ManagedUpdates>[0] = {
    store,
    connections: { connection: () => connection, client: () => new ApiClient(baseUrl, 'device') },
    servers: {
      verifyHealth: async () => {},
      acceptsUpdates: async () => !!current.supportsManagedUpdates,
      inspect: async () => structuredClone(current),
      apply: async (_, version) => {
        effects.push('server/' + version)
        throw new ApiError('remote_upgrade_unsafe')
      },
    },
    connector: {
      state: async () => structuredClone(device),
      upgradeManaged: async (_, deviceId, version) => {
        expect(deviceId).toBe(device.deviceId)
        effects.push('connector/' + version)
        device.version = version
        device.updateAvailable = false
        device.admission!.connected = false
      },
    },
    desktop: {
      check: async () => structuredClone(desktop),
      state: () => structuredClone(desktop),
      download: async () => {
        effects.push('download')
        desktop.phase = 'downloaded'
        return desktop
      },
    },
    installDesktop: async () => {
      effects.push('install')
      return !abortInstall
    },
  }
  try {
    let host = new ManagedUpdates(options)
    await host.sync(id)
    expect(targets).toEqual([])
    current.supportsManagedUpdates = false
    await expect(host.allow(id, true)).rejects.toThrow()
    current.supportsManagedUpdates = true
    await host.allow(id, true)
    const beforeDowngrade = requests
    current.supportsManagedUpdates = false
    await host.sync(id, 'poll')
    expect(requests).toBe(beforeDowngrade)
    current.supportsManagedUpdates = true
    connection.baseUrl = baseUrl + '/other-route'
    expect(host.state(id).enabled).toBe(false)
    await host.sync(id)
    expect(targets).toEqual([])
    await host.allow(id, true)
    await host.allow(id, false)
    connection.baseUrl = baseUrl
    expect(host.state(id).enabled).toBe(false)
    await host.allow(id, true)
    expect(
      targets
        .filter((t) => t.available)
        .map((t) => t.id)
        .sort(),
    ).toEqual(['connector', 'desktop', 'server'])
    const original = connection.deviceId
    connection.deviceId = randomUUID()
    expect(host.state(id).enabled).toBe(false)
    connection.deviceId = original
    // The offer seen before sync must not outlive support withdrawn before the claim.
    const obsolete = queue('server')
    afterSync = () => {
      current.supportsManagedUpdates = false
    }
    await host.sync(id)
    expect(effects).toEqual([])
    expect(jobs.get(obsolete)?.status).toBe('pending')
    afterSync = undefined
    current.supportsManagedUpdates = true
    jobs.delete(obsolete)
    await host.sync(id)
    const first = queue('server')
    refused = true
    await host.sync(id)
    expect(effects).toEqual([])
    refused = false
    const second = queue('connector')
    lostResult = true
    await host.sync(id)
    expect(effects).toEqual(['server/' + bundled.version, 'connector/0.10.14'])
    expect(sent).toEqual([])
    device.admission!.connected = true
    host = new ManagedUpdates(options)
    lostResult = false
    await host.sync(id)
    expect(sent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ operation_id: first, status: 'failed' }),
        expect.objectContaining({ operation_id: second, status: 'succeeded' }),
      ]),
    )
    expect(effects).toHaveLength(2)
    const forged = queue('server', { reference: 'forged', available: '10.0.0' })
    await host.sync(id)
    expect(effects).toHaveLength(2)
    jobs.delete(forged)

    const third = queue('desktop')
    await host.sync(id)
    expect(effects.slice(-2)).toEqual(['download', 'install'])
    expect(sent.some((x) => x.operation_id === third)).toBe(false)
    desktop.currentVersion = desktop.version!
    desktop.phase = 'current'
    desktop.version = undefined
    host = new ManagedUpdates(options)
    await host.sync(id)
    expect(sent.at(-1)).toMatchObject({ operation_id: third, status: 'succeeded' })
    expect(effects).toHaveLength(4)
    const repacked = queue('server')
    current.target = { ...bundled, installerSha256: 'changed' }
    await host.sync(id)
    expect(effects).toHaveLength(4)
    jobs.delete(repacked)
    current.target = bundled
    await host.preview(id)
    await host.sync(id)
    const lost = queue('server')
    lostClaim = true
    await expect(host.sync(id)).rejects.toThrow()
    lostClaim = false
    host = new ManagedUpdates(options)
    await host.sync(id)
    expect(sent.at(-1)).toMatchObject({ operation_id: lost, status: 'unknown' })
    const withdrawn = queue('server')
    afterClaim = () => host.allow(id, false)
    await host.sync(id)
    await host.sync(id)
    expect(effects).toHaveLength(4)
    expect(sent.at(-1)).toMatchObject({ operation_id: withdrawn, status: 'failed' })
    expect(targets).toEqual([])
    // A protocol-4 host can cross to protocol 5 in one reviewed batch. Selecting
    // the server alone must not install anything on the device.
    device.version = '0.10.10'
    current.supportsManagedUpdates = false
    device.admission = { matched: null, connected: false, problem: 'server_upgrade_required' }
    device.bundledProtocol = 5
    const linked = new ManagedUpdates({
      ...options,
      servers: {
        ...options.servers,
        apply: async () => {
          device.admission = { matched: true, connected: true, serverProtocol: 5 }
          return current
        },
      },
    })
    const migration = (await linked.preview(id)).filter((item) => item.available)
    expect(migration.map((item) => item.id)).toEqual(['server', 'connector'])
    expect(migration[1]!.detail).toBe('requires_server_update')
    await linked.apply(id, [migration[0]!.reference])
    expect(device.version).toBe('0.10.10')
    device.admission = { matched: true, connected: true, serverProtocol: 4 }
    const incompatible = await host.apply(
      id,
      (await host.preview(id)).filter((x) => x.available).map((x) => x.reference),
    )
    expect(incompatible.map((item) => item.status)).toEqual(['failed', 'failed'])
    expect(device.version).toBe('0.10.10')
    const upgraded = await linked.apply(
      id,
      (await linked.preview(id)).filter((x) => x.available).map((x) => x.reference),
    )
    expect(upgraded.map((item) => item.status)).toEqual(['succeeded', 'running'])
    expect(device.version).toBe('0.10.14')
    const completed = effects.length
    current.channel = 'manual'
    current.action = 'manual'
    device.managed = false
    device.version = '0.10.10'
    device.updateAvailable = true
    expect((await host.preview(id)).filter((x) => x.available)).toEqual([])
    device.managed = true
    device.independentService = true
    expect((await host.preview(id)).filter((x) => x.available)).toEqual([])
    device.independentService = false
    device.bundledProtocol = 5
    device.admission = { matched: true, connected: true, serverProtocol: 6, serverMinProtocol: 6 }
    expect((await host.preview(id)).filter((x) => x.available)).toEqual([])
    device.admission.serverMinProtocol = 5
    expect((await host.preview(id)).filter((x) => x.available).map((x) => x.id)).toEqual([
      'connector',
    ])
    device.version = '0.10.15'
    expect((await host.preview(id)).filter((x) => x.available)).toEqual([])
    desktop.phase = 'available'
    desktop.version = '1.0.0-beta.13'
    abortInstall = true
    const selected = await host.preview(id)
    const refs = selected.filter((x) => x.available).map((x) => x.reference)
    expect(refs).toHaveLength(1)
    desktop.version = '1.0.0-beta.14'
    expect(await host.apply(id, refs)).toEqual([
      { id: 'desktop', status: 'failed', detail: 'precondition_failed' },
    ])
    expect(effects).toHaveLength(completed)
    const available = await host.preview(id)
    const results = await host.apply(
      id,
      available.filter((x) => x.available).map((x) => x.reference),
    )
    expect(results).toContainEqual(expect.objectContaining({ id: 'desktop', status: 'failed' }))
    expect(host.state(id).enabled).toBe(false)
    // Losing one reviewed target must leave the others available and return all results.
    device.version = '0.10.10'
    desktop.phase = 'available'
    const batch = (await host.preview(id)).filter((x) => x.available).map((x) => x.reference)
    desktop.version = '1.0.0-beta.15'
    expect(await host.apply(id, batch)).toEqual([
      { id: 'connector', status: 'running', detail: '0.10.14' },
      { id: 'desktop', status: 'failed', detail: 'precondition_failed' },
    ])
    abortInstall = false
    await host.apply(
      id,
      (await host.preview(id)).filter((x) => x.available).map((x) => x.reference),
    )
    const localOptions = {
      ...options,
      connections: {
        connection: () => connection,
        client: () => {
          throw Error('unexpected chat auth')
        },
      },
    }
    host = new ManagedUpdates(localOptions)
    await host.sync(id, 'poll')
    expect(host.needsSync(id)).toBe(false)
    device.admission.connected = true
    await host.sync(id, 'connector')
    expect(host.state(id).results.find((r) => r.id === 'connector')?.status).toBe('succeeded')
    desktop.currentVersion = desktop.version
    desktop.phase = 'current'
    desktop.version = undefined
    host = new ManagedUpdates(localOptions)
    await host.sync(id)
    expect(host.state(id).results.find((r) => r.id === 'desktop')?.status).toBe('succeeded')
    // Result reports include no command, URL, credentials or local paths.
    for (const message of sent) {
      expect(Object.keys(message).sort()).toEqual(['detail', 'operation_id', 'status'])
      expect(message.detail).not.toMatch(/[:/\\]|Bearer|fixture-only/)
    }
    await writeFile(
      test.info().outputPath('receipts.json'),
      JSON.stringify({ sent, effects, results }, null, 2),
    )
  } finally {
    api.closeAllConnections()
    api.close()
  }
})

test('install the bundled Connector and preserve the stopped pairing and journal', async () => {
  test.setTimeout(120000)
  const bundledRuntime =
    process.env.YUKI_CONNECTOR_COMPAT_RUNTIME ?? join(process.cwd(), '.cache', 'connector-runtime')
  test.skip(
    !process.env.CI && !existsSync(join(bundledRuntime, 'manifest.json')),
    'Prepare the Connector runtime first',
  )
  const root = await mkdtemp(join(tmpdir(), 'yuki-update-'))
  const { connection, id, store } = fixture('https://fixture.invalid')
  const unused = () => {
    throw new Error('unexpected new authorization or installation')
  }
  try {
    const directory = join(root, 'pairing')
    await mkdir(directory)
    const journal = join(directory, 'journal')
    await writeFile(journal, 'original receipt')
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify({
        device_id: 'original',
        url: 'wss://fixture.invalid/agents/v1/connect',
        token: 'fixture-only',
      }),
      { mode: 0o600 },
    )
    const connector: AgentConnector = new AgentConnector({
      root,
      bundledRuntime,
      store,
      verifyServer: async (_, server) => server,
      authorize: unused,
      admission: async (_, deviceId) => ({
        matched: deviceId === 'original',
        connected: false,
        serverProtocol: release.protocol,
      }),
    })
    const release = (await connector.installations.bundled())!
    // Use a previous selection record. Both status reads run the real bundled CLI.
    connector.installations.select({
      managed: true,
      dataDirectory: directory,
      runtime: { ...release, version: '0.10.11', build: 'previous' },
    })
    const app: UpdateState = {
      mode: 'development',
      phase: 'unavailable',
      channel: 'stable',
      currentVersion: '1.0.0',
      releaseUrl: '',
    }
    const local = new ManagedUpdates({
      store,
      connector,
      connections: { connection: () => connection, client: unused },
      servers: {
        acceptsUpdates: unused,
        inspect: async () => ({
          channel: 'manual',
          action: 'manual',
          target: bundled,
          bundledVersion: bundled.version,
          busy: false,
        }),
        apply: unused,
        verifyHealth: unused,
      },
      desktop: { state: () => app, check: async () => app, download: unused },
      installDesktop: unused,
    })
    const planned = (await local.preview(id)).find((item) => item.id === 'connector')!
    expect(planned.available).toBe(release.version)
    expect(await local.apply(id, [planned.reference])).toEqual([
      { id: 'connector', status: 'succeeded', detail: planned.available },
    ])
    const installed = await connector.state(id)
    expect(installed).toMatchObject({
      available: true,
      paired: true,
      deviceId: 'original',
      version: release.version,
      build: release.build,
      running: false,
      dataDirectory: directory,
    })
    expect(await readFile(journal, 'utf8')).toBe('original receipt')
    await writeFile(
      test.info().outputPath('installation.json'),
      JSON.stringify({ planned, installed }, null, 2),
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('review a single local update and opt into chat separately', async ({ page }) => {
  const actions: unknown[] = []
  await page.exposeFunction('recordUpdate', (action: unknown) => actions.push(action))
  await page.goto('http://127.0.0.1:4178/renderer-regressions.html?case=settings-transition&server')
  const navigation = await sidebar(page)
  await page.evaluate((bundled) => {
    const record = (window as unknown as { recordUpdate: (action: unknown) => Promise<void> })
      .recordUpdate
    const state = {
      channel: 'local',
      action: 'current',
      supportsManagedUpdates: true,
      managed: { enabled: false, results: [] as ManagedResult[] },
      running: { version: bundled.version, api: 21, schema: bundled.schema, image: 'test' },
      target: {
        ...bundled,
        connectorProtocol: 6,
        minConnectorProtocol: 5,
        packagedConnectorProtocol: 5,
      },
      installedProtocol: 5,
      bundledVersion: bundled.version,
      busy: false,
    }
    Object.assign(window.yuki, {
      serverUpdates: {
        inspect: async () => ({ ok: true, value: state }),
        preview: async () => ({
          ok: true,
          value: [
            {
              id: 'connector',
              label: 'Connector',
              current: '0.10.12',
              available: '0.10.14',
              reference: 'picked',
            },
          ],
        }),
        applyAll: async (id: string, refs: string[]) => {
          await record({ id, refs })
          state.managed.results = [{ id: 'connector', status: 'succeeded', detail: '0.10.14' }]
          return { ok: true, value: state.managed.results }
        },
        allow: async (id: string, enabled: boolean) => {
          await record({ id, enabled })
          state.managed.enabled = enabled
          return { ok: true, value: state.managed }
        },
      },
    })
  }, bundled)
  await navigation.getByRole('button', { name: '設定', exact: true }).click()
  await page
    .getByRole('navigation', { name: '設定分類' })
    .getByText('連線', { exact: true })
    .click()
  const group = page.locator('[data-server-update]')
  const button = group.getByRole('button', { name: '一鍵更新' })
  await expect(button).toBeVisible()
  await expect(group).not.toContainText('目前協定 5')
  await expect(group).toContainText('協定 5')
  await expect(group).not.toContainText('協定 6')
  await button.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('0.10.12 → 0.10.14')
  await dialog.screenshot({ path: test.info().outputPath('plan.png') })
  await dialog.getByRole('button', { name: '安裝可用更新' }).click()
  await expect(group).toContainText('0.10.14')
  expect(actions).toEqual([{ id: 'role', refs: ['picked'] }])
  await group.getByRole('switch', { name: '允許透過私訊更新' }).click()
  await expect
    .poll(() => actions)
    .toEqual([
      { id: 'role', refs: ['picked'] },
      { id: 'role', enabled: true },
    ])
  await group.scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('authorization.png') })
})
