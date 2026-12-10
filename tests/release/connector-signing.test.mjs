import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { signConnectorApp } from '../../build-tools/sign-mac.mjs'
import { checkConnectorRuntime } from '../../build-tools/product-resources.mjs'
import {
  checkConnectorPin,
  checkConnectorSource,
  finalizeWindowsConnector,
} from '../../build-tools/connector-signing.mjs'

function fixture(runtime) {
  const contents = {
    'python/python.exe': 'original executable',
    'python/module.py': 'original source',
    'legal/Yuki-LICENSE': 'license',
    'legal/dependency-lock.toml': 'lock',
  }
  const files = Object.entries(contents).map(([path, bytes]) => {
    mkdirSync(dirname(join(runtime, path)), { recursive: true })
    writeFileSync(join(runtime, path), bytes)
    return { path, sha256: createHash('sha256').update(bytes).digest('hex') }
  })
  writeFileSync(
    join(runtime, 'manifest.json'),
    JSON.stringify({ executable: 'python/python.exe', files }),
  )
}

test('Mac original signer updates helper hashes before the outer seal and preserves signing options', async () => {
  const root = mkdtempSync(join(tmpdir(), 'yuki-sign-mac-'))
  const app = join(root, 'Yuki.app'),
    runtime = join(app, 'Contents/Resources/agent-connector')
  fixture(runtime)
  const visited = []
  const perFile = { entitlements: 'original-entitlements', hardenedRuntime: true }
  const options = {
    app,
    identity: 'original-identity',
    keychain: 'original-keychain',
    ignore: () => false,
    optionsForFile: (path) => {
      visited.push(path)
      return perFile
    },
  }
  let sealed
  try {
    await signConnectorApp(options, async (received) => {
      assert.equal(received.identity, options.identity)
      assert.equal(received.keychain, options.keychain)
      assert.equal(received.ignore, options.ignore)
      const helper = join(runtime, 'python/python.exe')
      assert.equal(received.optionsForFile(helper), perFile)
      writeFileSync(helper, 'signed executable')
      assert.throws(() => checkConnectorRuntime(runtime), /Changed Connector file/)
      assert.equal(received.optionsForFile(app), perFile)
      checkConnectorRuntime(runtime)
      sealed = readFileSync(join(runtime, 'manifest.json'), 'utf8')
    })
    assert.deepEqual(visited, [join(runtime, 'python/python.exe'), app])
    assert.equal(readFileSync(join(runtime, 'manifest.json'), 'utf8'), sealed)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

for (const change of ['before', 'unvisited', 'extra', 'after-seal'])
  test(`Mac signing rejects ${change} tampering`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'yuki-sign-reject-'))
    const app = join(root, 'Yuki.app'),
      runtime = join(app, 'Contents/Resources/agent-connector')
    fixture(runtime)
    if (change === 'before') writeFileSync(join(runtime, 'python/module.py'), 'changed')
    let called = false
    try {
      await assert.rejects(
        signConnectorApp({ app }, async (options) => {
          called = true
          const helper = join(runtime, 'python/python.exe')
          options.optionsForFile(helper)
          writeFileSync(helper, 'signed')
          if (change === 'unvisited') writeFileSync(join(runtime, 'python/module.py'), 'changed')
          if (change === 'extra') writeFileSync(join(runtime, '.env'), 'unexpected')
          options.optionsForFile(app)
          if (change === 'after-seal') writeFileSync(helper, 'changed after seal')
        }),
        /Changed Connector file|Unexpected Connector runtime/,
      )
      assert.equal(called, change !== 'before')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

test('Windows copy-time signatures update only the original builder signable files before packaging', () => {
  const root = mkdtempSync(join(tmpdir(), 'yuki-sign-win-'))
  const source = join(root, '.cache/connector-runtime'),
    target = join(root, 'dist/resources/agent-connector')
  fixture(source)
  const context = {
    electronPlatformName: 'win32',
    appOutDir: join(root, 'dist'),
    packager: { projectDir: root, shouldSignFile: (file) => file.endsWith('.exe') },
  }
  try {
    checkConnectorSource(context)
    cpSync(source, target, { recursive: true })
    writeFileSync(join(target, 'python/python.exe'), 'copy-time signed')
    finalizeWindowsConnector(context)
    checkConnectorRuntime(target)
    assert.equal(readFileSync(join(source, 'python/python.exe'), 'utf8'), 'original executable')
    cpSync(source, target, { recursive: true })
    writeFileSync(join(target, 'python/module.py'), 'not signed, changed')
    assert.throws(() => finalizeWindowsConnector(context), /Changed Connector file/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

/*
 * A package bundles the Connector that contracts/connector.json pins. The pin is the Connector's
 * own: it names the Yuki commit the runtime is built from and the Connector version, apart from
 * the API contracts' backend in contracts/source.json. Failure cases, written before the check:
 * K1 No record of which commit built .cache/connector-runtime (an older prepare, or none).
 * K2 The runtime was built from another commit than the pinned one (a stale cache).
 * K3 The runtime's own manifest version differs from the version recorded when it was built.
 * K4 The runtime is from the pinned commit but not the pinned version (the pin names a version
 *    that commit does not build).
 * K5 The API contracts pin another backend commit: that alone does not refuse the Connector.
 */
test('packaging refuses a Connector runtime other than the pinned one', () => {
  const root = mkdtempSync(join(tmpdir(), 'yuki-connector-pin-'))
  const runtime = join(root, '.cache/connector-runtime')
  const pinned = 'a'.repeat(40)
  fixture(runtime)
  const manifest = JSON.parse(readFileSync(join(runtime, 'manifest.json'), 'utf8'))
  writeFileSync(join(runtime, 'manifest.json'), JSON.stringify({ ...manifest, version: '0.7.0' }))
  mkdirSync(join(root, 'contracts'))
  writeFileSync(join(root, 'contracts/source.json'), JSON.stringify({ commit: 'c'.repeat(40) }))
  const pin = (version) =>
    writeFileSync(
      join(root, 'contracts/connector.json'),
      JSON.stringify({ commit: pinned, version }),
    )
  const built = (value) =>
    writeFileSync(join(root, '.cache/connector-runtime.source.json'), JSON.stringify(value))
  pin('0.7.0')
  try {
    assert.throws(() => checkConnectorPin(root), /prepare-connector/)
    built({ commit: 'b'.repeat(40), version: '0.7.0' })
    assert.throws(() => checkConnectorPin(root), /prepare-connector/)
    built({ commit: pinned, version: '0.6.2' })
    assert.throws(() => checkConnectorPin(root), /prepare-connector/)
    built({ commit: pinned, version: '0.7.0' })
    pin('0.8.0')
    assert.throws(() => checkConnectorPin(root), /0\.8\.0/)
    pin('0.7.0')
    assert.deepEqual(checkConnectorPin(root), { commit: pinned, version: '0.7.0' })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
