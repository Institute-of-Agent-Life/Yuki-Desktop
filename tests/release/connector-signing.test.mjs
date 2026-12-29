import { test } from 'node:test'
import { Arch } from 'builder-util'
import { checkConnectorTarget } from '../../build-tools/connector-signing.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { URL } from 'node:url'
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

// Reject an old protocol, mismatched runtime machine, or file that is not the claimed executable.
test('Connector runtime targets the actual desktop package', async () => {
  const root = mkdtempSync(join(tmpdir(), 'connector-platform-'))
  try {
    const runtime = join(root, '.cache/connector-runtime')
    fixture(runtime)
    const context = { packager: { projectDir: root }, electronPlatformName: 'linux', arch: Arch.x64 }
    const manifest = { executable: 'python/python.exe', platform: 'linux', arch: 'x64', protocol: 5 }
    await assert.rejects(checkConnectorTarget(context, manifest), /architecture mismatch/)
    const bytes = Buffer.alloc(64)
    bytes.write('\x7fELF', 0, 'binary')
    bytes[4] = 2
    bytes[5] = 1
    bytes.writeUInt16LE(62, 18)
    writeFileSync(join(runtime, manifest.executable), bytes)
    await checkConnectorTarget(context, manifest)
    for (const row of [{ arch: 'arm64' }, { platform: 'win32' }, { protocol: 4 }])
      await assert.rejects(checkConnectorTarget(context, { ...manifest, ...row }), /target mismatch/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// Keep the backend and extension source roles distinct, and reject a different runtime
// paired with a copied receipt, even when its advertised version is unchanged.
test('an extension source record binds both pins and the prepared runtime', () => {
  const root = mkdtempSync(join(tmpdir(), 'connector-producer-'))
  const runtime = join(root, '.cache/connector-runtime')
  try {
    fixture(runtime)
    const pin = JSON.parse(readFileSync(new URL('../../contracts/connector.json', import.meta.url)))
    mkdirSync(join(root, 'contracts'))
    writeFileSync(join(root, 'contracts/connector.json'), JSON.stringify(pin))
    const manifestFile = join(runtime, 'manifest.json')
    const manifest = { ...JSON.parse(readFileSync(manifestFile)), version: pin.version }
    writeFileSync(manifestFile, JSON.stringify(manifest))
    const record = {
      commit: pin.commit,
      version: pin.version,
      extensions: {
        source: '154792af20993f9053d9bd3c6b5f1672173f398b95f9ba886d38208282bb744d',
        scripts: '4e35f4b79305a14770e7dd127e4719f7ac6ee59ea297fe7792ca8121bfc6afa7',
        runtime: createHash('sha256').update(readFileSync(manifestFile)).digest('hex'),
      },
    }
    const receipt = (e) =>
      writeFileSync(runtime + '.source.json', JSON.stringify({ ...record, extensions: e }))
    receipt(record.extensions)
    assert.deepEqual(checkConnectorPin(root), record)
    for (const key of ['source', 'scripts', 'runtime']) {
      receipt({ ...record.extensions, [key]: 'f'.repeat(64) })
      assert.throws(() => checkConnectorPin(root), /Extension source/)
    }
    receipt(record.extensions)
    writeFileSync(manifestFile, JSON.stringify({ ...manifest, protocol: 4 }))
    assert.throws(() => checkConnectorPin(root), /Extension source/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
