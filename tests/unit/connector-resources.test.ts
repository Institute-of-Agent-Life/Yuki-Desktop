import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ConnectorInstallations } from '../../src/main/connector-installation'
import { AgentConnector } from '../../src/main/agent-connector'

const temporary: string[] = []
afterEach(async () => {
  for (const directory of temporary.splice(0)) await rm(directory, { recursive: true, force: true })
})

it('reads connection state without auditing unused app files, but refuses to publish an incomplete runtime', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'yuki-connector-reading-'))
  temporary.push(directory)
  const bundle = join(directory, 'bundle')
  await mkdir(bundle)
  await writeFile(join(bundle, 'python.exe'), 'runtime fixture')
  await writeFile(
    join(bundle, 'manifest.json'),
    JSON.stringify({
      version: '0.3.5',
      protocol: 3,
      platform: process.platform,
      arch: process.arch,
      executable: 'python.exe',
      arguments: [],
      files: [
        {
          path: 'python.exe',
          sha256: createHash('sha256').update('runtime fixture').digest('hex'),
        },
        { path: 'pip/t64-arm.exe', sha256: '0'.repeat(64) },
      ],
    }),
  )
  const set = vi.fn()
  const authorize = vi.fn()
  const admission = vi.fn()
  const connector = new AgentConnector(
    {
      root: join(directory, 'managed'),
      bundledRuntime: bundle,
      store: { get: () => undefined, set },
      authorize,
      verifyServer: vi.fn(async (_id: string, server: string) => server),
      admission,
    },
    async () => JSON.stringify({ paired: false }),
  )

  await expect(connector.state()).resolves.toEqual({ available: false, bundled: true })
  await expect(connector.install()).rejects.toMatchObject({ code: 'connector_runtime_invalid' })
  expect(set).not.toHaveBeenCalled()
  expect(authorize).not.toHaveBeenCalled()
  expect(admission).not.toHaveBeenCalled()
})

it('reports a malformed bundled manifest as a local runtime error', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'yuki-connector-manifest-'))
  temporary.push(directory)
  await writeFile(join(directory, 'manifest.json'), '{')
  const run = vi.fn()
  const connector = new AgentConnector(
    {
      root: join(directory, 'managed'),
      bundledRuntime: directory,
      store: { get: () => undefined, set: vi.fn() },
      authorize: vi.fn(),
      verifyServer: vi.fn(async (_id: string, server: string) => server),
      admission: vi.fn(),
    },
    run,
  )
  await expect(connector.state()).rejects.toMatchObject({ code: 'connector_runtime_invalid' })
  expect(run).not.toHaveBeenCalled()
})

// A second install finds the same build directory by its manifest hash.
// Mutating that copy must neither publish it nor overwrite the active journal.
it.each(['changed', 'missing', 'extra'])('refuses a %s file in a reused Connector', async (kind) => {
  const directory = await mkdtemp(join(tmpdir(), 'connector-reuse-'))
  temporary.push(directory)
  const bundle = join(directory, 'bundle')
  await mkdir(bundle)
  const contents = 'original interpreter'
  await writeFile(join(bundle, 'python'), contents)
  await writeFile(
    join(bundle, 'manifest.json'),
    JSON.stringify({
      version: '0.10.14',
      protocol: 5,
      platform: process.platform,
      arch: process.arch,
      executable: 'python',
      arguments: [],
      files: [{ path: 'python', sha256: createHash('sha256').update(contents).digest('hex') }],
    }),
  )
  const set = vi.fn()
  const installs = new ConnectorInstallations(join(directory, 'managed'), bundle, {
    get: () => undefined,
    set,
  })
  const original = await installs.install()
  expect((await installs.install()).runtime).toEqual(original.runtime)
  await mkdir(original.dataDirectory, { recursive: true })
  const journal = join(original.dataDirectory, 'journal')
  await writeFile(journal, 'original receipt')
  set.mockClear()
  if (kind === 'missing') await rm(original.runtime.executable)
  else if (kind === 'changed') await writeFile(original.runtime.executable, 'different bytes')
  else await writeFile(join(original.runtime.directory, 'extra.py'), 'unexpected')
  await expect(installs.install(false, original)).rejects.toHaveProperty(
    'code',
    'connector_runtime_invalid',
  )
  expect(set).not.toHaveBeenCalled()
  expect(await readFile(journal, 'utf8')).toBe('original receipt')
})
