import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import module, { createRequire } from 'node:module'
import { NodeHttpExecutor } from 'builder-util/out/nodeHttpExecutor.js'
import { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor.js'
import { MacUpdater } from 'electron-updater'
import { AppUpdates } from '../../src/main/updates'
import { DesktopReleaseProvider } from '../../src/main/release-provider'

// No BrowserWindow, app process, system updater, keychain or production cache.
test('Mac SDK downloads via loopback and requires a fresh native receipt on each explicit install', async () => {
  const resources = process.env.YUKI_UPDATE_RESOURCES
  test.skip(!resources || process.platform !== 'darwin', 'Select disposable packaged Mac Resources')
  test.skip(!module.registerHooks, 'Node 22.15+ is needed to isolate Electron imports')
  const root = await mkdtemp(join(tmpdir(), 'yuki-mac-update-'))
  const config = join(root, 'app-update.yml')
  const body = Buffer.from('isolated transport fixture, never executed')
  const sha512 = createHash('sha512').update(body).digest('base64')
  const requests: string[] = []
  const results: Record<string, unknown> = { requests, native: 'simulated' }
  let version = '1.0.0-beta.8',
    corrupt = true
  const base = '/Institute-of-Agent-Life/Yuki-Desktop/releases'
  const http = createServer((req, res) => {
    const path = new URL(req.url!, 'http://fixture').pathname
    requests.push(path)
    res.setHeader('Connection', 'close')
    if (path === base + '.atom')
      res.end(
        `<feed><entry><title>Test</title><link href="https://github.com${base}/tag/desktop-v${version}"/></entry></feed>`,
      )
    else if (path.endsWith('/beta-mac.yml'))
      res.end(
        JSON.stringify({ version, files: [{ url: 'Yuki-test.zip', sha512, size: body.length }] }),
      )
    else if (path.endsWith('/Yuki-test.zip')) {
      res.setHeader('Content-Length', body.length)
      res.end(corrupt ? Buffer.alloc(body.length) : body)
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const address = http.address()
  if (!address || typeof address === 'string') throw Error('Missing test port')
  const loopback = address.port
  const require = createRequire(import.meta.url)
  const native: Electron.AutoUpdater = require('../fixtures/native-update.mjs').autoUpdater
  const hooks = module.registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'electron')
        return next(require.resolve('../fixtures/native-update.mjs'), context)
      return next(specifier, context)
    },
  })
  let quit = 0,
    checks = 0
  let feed!: Parameters<Electron.AutoUpdater['setFeedURL']>[0]
  native.setFeedURL = (options) => {
    feed = options
  }
  native.checkForUpdates = () => {
    checks++
  }
  native.quitAndInstall = () => {
    quit++
  }
  const cache = join(root, 'cache')
  await mkdir(cache)
  const sdk = new MacUpdater(undefined, {
    version: '1.0.0-beta.9',
    name: 'isolated update',
    isPackaged: true,
    appUpdateConfigPath: config,
    userDataPath: root,
    baseCachePath: cache,
    whenReady: async () => {},
    onQuit: () => {},
    quit: () => {
      throw Error('No application')
    },
    relaunch: () => {
      throw Error('No application')
    },
  })
  hooks.deregister()
  const executor = new ElectronHttpExecutor()
  const sockets = new NodeHttpExecutor()
  const localRequest: ElectronHttpExecutor['createRequest'] = (options, callback) => {
    if (options.hostname !== 'github.com') throw Error('Unexpected destination')
    return sockets.createRequest(
      { ...options, hostname: '127.0.0.1', protocol: 'http:', port: loopback },
      callback,
    ) as unknown as Electron.ClientRequest
  }
  executor.createRequest = localRequest
  Reflect.set(sdk, 'httpExecutor', executor)
  sdk.disableDifferentialDownload = true
  const updates = new AppUpdates(
    { version: '1.0.0-beta.9', platform: 'darwin', packaged: true, channel: 'beta' },
    () => {
      sdk.setFeedURL({ provider: 'custom', updateProvider: DesktopReleaseProvider })
      return sdk
    },
    () => {},
    native,
  )
  const download = async () => {
    expect((await updates.check()).phase).toBe('available')
    return updates.download()
  }
  try {
    expect((results.older = await updates.check()).phase).toBe('current')
    version = '1.0.0-beta.10'
    expect((results.missing = await download())).toMatchObject({
      phase: 'error',
      problem: 'configuration',
    })
    await writeFile(config, await readFile(join(resources!, 'app-update.yml')))
    // A clean installation loads its own config. The first ENOENT is cached by the SDK.
    sdk.updateConfigPath = config
    sdk.setFeedURL({ provider: 'custom', updateProvider: DesktopReleaseProvider })
    expect((results.corrupt = await download())).toMatchObject({
      phase: 'error',
      problem: 'integrity',
    })
    expect(updates.canInstall()).toBe(false)
    corrupt = false
    expect((results.valid = await download()).phase).toBe('downloaded')
    expect(await readFile(join(cache, 'yuki-desktop-updater', 'pending', 'Yuki-test.zip'))).toEqual(
      body,
    )
    await updates.channel('stable')
    expect(() => updates.installNow()).toThrow('update_not_downloaded')
    await updates.channel('beta')
    for (const receipt of ['error', 'update-not-available', 'update-downloaded']) {
      expect((await download()).phase).toBe('downloaded')
      updates.prepareInstall()
      updates.installNow()
      expect(updates.state().phase).toBe('installing')
      expect(quit).toBe(0)
      const { url } = await (await fetch(feed.url, { headers: feed.headers })).json()
      expect(Buffer.from(await (await fetch(url)).arrayBuffer())).toEqual(body)
      native.emit(receipt, new Error('native fixture rejection'))
      if (receipt !== 'update-downloaded') {
        expect(updates.state()).toMatchObject({ phase: 'error', problem: 'installation' })
        native.emit('update-downloaded')
        expect(quit).toBe(0)
      }
      results[receipt] = { phase: updates.state().phase, checks, quit }
    }
    expect(quit).toBe(1)
  } finally {
    await writeFile(test.info().outputPath('mac-update.json'), JSON.stringify(results, null, 2))
    http.closeAllConnections()
    http.close()
    await rm(root, { recursive: true, force: true })
  }
})
