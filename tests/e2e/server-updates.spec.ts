import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { inc } from 'semver'
import { assertUpgrade, latestRelease, withReleaseFiles } from '../../src/main/server-release'
import { sidebar } from '../fixtures/navigation'
import bundled from '../../contracts/ssh-server.json' with { type: 'json' }

// The release after the one this Desktop ships with, so moving the pin does not rewrite the test.
const next = inc(bundled.version, 'minor')!
const nextSchema = String(Number(bundled.schema) + 5).padStart(4, '0')
const beyondSchema = String(Number(bundled.schema) + 6).padStart(4, '0')
const nextApi = bundled.apiRevision + 1
const sha = 'c'.repeat(40)
const script = `VERSION="${next}"\nBOT_IMAGE="ghcr.io/yuanyeyoutao/yuki"\n`
const archive = 'isolated release archive'
const asset = (name: string, data: string) => ({
  name,
  digest: 'sha256:' + createHash('sha256').update(data).digest('hex'),
})
const latest = {
  tag_name: 'v' + next,
  draft: false,
  prerelease: false,
  body: `<!-- release-baseline: version=${next} schema=${nextSchema} -->`,
  assets: [asset('install.sh', script), asset(`yuki-${next}-deploy.tar.gz`, archive)],
}
const root = resolve('resources/local-bot')
function github(fault = ''): typeof fetch {
  return async (input) => {
    const url = String(input)
    if (url.endsWith('/releases/latest'))
      return Response.json({
        ...latest,
        prerelease: fault === 'preview',
        assets: fault === 'digest' ? [] : latest.assets,
      })
    if (url.endsWith('/commits/v' + next)) return Response.json({ sha })
    if (url.endsWith('/src/yuki/client_api/version.py'))
      return new Response('CLIENT_API_REVISION = ' + nextApi)
    if (url.endsWith('/yuki_agent_connector/__init__.py'))
      return new Response('__version__ = "0.11.0"\nPROTOCOL_VERSION = 6')
    if (url.endsWith('/install.sh')) return new Response(script)
    if (url.endsWith(`/yuki-${next}-deploy.tar.gz`)) {
      if (fault === 'interrupted') throw Error('network')
      return new Response(fault === 'corrupt' ? 'bad' : archive)
    }
    throw Error(url)
  }
}
// Failure cases: a valid release with no parseable prose or Python sources is ignored,
// an altered asset, commit, bundle, version, or protocol range is trusted, or a bad
// metadata attachment silently reverts to parsing an older discovery format.
test('published metadata supplies the verified deployment and protocol range without scraping sources', async () => {
  const name = 'yuki-release.json'
  const metadata = {
    version: next,
    revision: sha,
    apiRevision: nextApi,
    schema: nextSchema,
    pluginApi: '10.0',
    minConnectorProtocol: 4,
    connectorProtocol: 6,
    packagedConnectorProtocol: 5,
    connectorVersion: '0.11.0',
    sha256: Object.fromEntries(
      latest.assets.map((item) => [item.name, item.digest.slice('sha256:'.length)]),
    ),
  }
  const requests: string[] = []
  const source =
    (value: unknown, changeBytes = false): typeof fetch =>
    async (input) => {
      const url = String(input)
      requests.push(url)
      const bytes = JSON.stringify(value)
      if (url.endsWith('/releases/latest'))
        return Response.json({
          ...latest,
          body: '',
          assets: [...latest.assets, asset(name, bytes)],
        })
      if (url.endsWith('/' + name)) return new Response(changeBytes ? bytes + ' ' : bytes)
      if (url.endsWith('/commits/v' + next)) return Response.json({ sha })
      throw Error(url)
    }
  const target = await latestRelease(source(metadata))
  expect(target).toMatchObject({
    version: next,
    apiRevision: nextApi,
    schema: nextSchema,
    revision: sha,
    minConnectorProtocol: 4,
    connectorProtocol: 6,
    connectorVersion: '0.11.0',
    pluginApi: '10.0',
  })
  await withReleaseFiles(
    root,
    target,
    async (files) => {
      expect(await readFile(files.bundle, 'utf8')).toBe(archive)
    },
    github(),
  )
  await expect(latestRelease(source(metadata, true))).rejects.toThrow('remote_bundle_mismatch')
  for (const bad of [
    { ...metadata, version: bundled.version },
    { ...metadata, revision: 'e'.repeat(40) },
    { ...metadata, minConnectorProtocol: metadata.connectorProtocol + 1 },
    { ...metadata, sha256: { ...metadata.sha256, 'install.sh': '1'.repeat(64) } },
    { ...metadata, sha256: { 'install.sh': metadata.sha256['install.sh'] } },
    { ...metadata, apiRevision: null },
    { ...metadata, schema: 'unrelated' },
    { ...metadata, schema: '' },
    null,
  ])
    await expect(latestRelease(source(bad))).rejects.toThrow('remote_bundle_mismatch')
  await writeFile(
    test.info().outputPath('metadata.json'),
    JSON.stringify({ target, requests }, null, 2),
  )
})

test('latest stable release resolves immutable sources and supplies only verified deployment files', async () => {
  const target = await latestRelease(github())
  expect(target).toMatchObject({
    version: next,
    revision: sha,
    apiRevision: nextApi,
    schema: nextSchema,
    connectorVersion: '0.11.0',
    connectorProtocol: 6,
  })
  const source = {
    version: bundled.version,
    image: 'configured:' + bundled.version,
    api: bundled.apiRevision,
    schema: bundled.schema,
  }
  // Every earlier release of the same major version, and builds between releases.
  for (const earlier of [
    source,
    { ...source, version: '4.0.2', api: 10, schema: '0156' },
    { ...source, version: '4.0.2', api: 15, schema: '0168' },
    { ...source, api: bundled.apiRevision - 1 },
  ])
    expect(assertUpgrade(earlier, target)).toBe('upgrade')
  const current = {
    ...source,
    version: target.version,
    schema: target.schema,
    api: nextApi,
    revision: sha,
  }
  expect(assertUpgrade(current, target)).toBe('current')
  for (const blocked of [
    { ...current, revision: undefined },
    { ...source, version: '3.9.0', schema: '0119' },
    { ...source, schema: 'fork' },
    { ...source, api: NaN },
    { ...current, revision: 'f'.repeat(40) },
    { ...source, schema: beyondSchema },
    { ...source, api: nextApi + 1 },
    { ...source, version: 'dev' },
    { ...current, version: inc(next, 'minor')! },
  ])
    expect(() => assertUpgrade(blocked, target)).toThrow('remote_upgrade_unsafe')
  for (const fault of ['preview', 'digest'])
    await expect(latestRelease(github(fault))).rejects.toThrow()
  let installs = 0
  const path = await withReleaseFiles(
    root,
    target,
    async (files) => {
      installs++
      expect(await readFile(files.installer, 'utf8')).toBe(script)
      expect(await readFile(files.bundle, 'utf8')).toBe(archive)
      expect(files.image).toBe('ghcr.io/yuanyeyoutao/yuki:' + next)
      return files.installer
    },
    github(),
  )
  await expect(readFile(path)).rejects.toThrow()
  for (const fault of ['corrupt', 'interrupted']) {
    await expect(
      withReleaseFiles(root, target, async () => installs++, github(fault)),
    ).rejects.toThrow()
  }
  expect(installs).toBe(1)
  await writeFile(
    test.info().outputPath('release.json'),
    JSON.stringify({ bundled, target, installs }, null, 2),
  )
})

test('the connection panel distinguishes a managed update from direct pairing on old API', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1080, height: 820 })
  const actions: string[] = []
  await page.exposeFunction('recordUpgrade', (value: string) => actions.push(value))
  for (const channel of ['manual', 'local'] as const) {
    await page.goto(
      'http://127.0.0.1:4178/renderer-regressions.html?case=settings-transition&server',
    )
    const navigation = await sidebar(page)
    await page.evaluate(
      ({ channel, bundled }) => {
        const state = {
          channel,
          action: channel === 'local' ? 'upgrade' : 'manual',
          running: {
            version: '4.0.2',
            api: 10,
            schema: channel === 'local' ? '0156' : '',
            image: '',
            connectorProtocol: 4,
            revision: 'b'.repeat(40),
          },
          bundledVersion: bundled.version,
          latest: bundled.version,
          target: bundled,
          installedProtocol: channel === 'local' ? 4 : undefined,
          busy: false,
        }
        Object.assign(window.yuki.client, {
          serverInfo: async () => ({ ok: false, code: 'server_upgrade_required' }),
          characterCommands: async () => ({ ok: true, value: [] }),
        })
        Object.assign(window.yuki, {
          serverUpdates: {
            inspect: async () => ({ ok: true, value: state }),
            apply: async (id: string, version: string) => {
              await (
                window as unknown as { recordUpgrade: (v: string) => Promise<void> }
              ).recordUpgrade(id + '/' + version)
              return {
                ok: true,
                value: {
                  ...state,
                  action: 'current',
                  running: {
                    version,
                    api: bundled.apiRevision,
                    schema: bundled.schema,
                    revision: bundled.revision,
                    image: '',
                    connectorProtocol: 4,
                  },
                },
              }
            },
          },
        })
      },
      { channel, bundled },
    )
    await navigation.getByRole('button', { name: '設定', exact: true }).click()
    await page
      .getByRole('navigation', { name: '設定分類' })
      .getByText('連線', { exact: true })
      .click()
    const panel = page.locator('[data-server-update]')
    await expect(panel).toContainText('4.0.2')
    await expect(panel).toContainText(bundled.version)
    await expect(panel).toContainText('API 10')
    await expect(panel).toContainText('連接器')
    await panel.getByRole('button', { name: '檢查更新' }).click()
    await panel.scrollIntoViewIfNeeded()
    await page.screenshot({ path: test.info().outputPath(channel + '.png') })
    const upgrade = panel.getByRole('button', { name: '更新 Yuki', exact: true })
    if (channel === 'manual') {
      await expect(panel).not.toContainText('目前協定 4')
      await expect(panel).toContainText('4 → 5')
      await expect(upgrade).toHaveCount(0)
      await expect(panel.getByRole('button', { name: '升級指南' })).toBeVisible()
    } else {
      await expect(panel).toContainText('目前協定 4')
      await upgrade.click()
      await expect(page.getByRole('dialog')).toContainText('備份')
      await page.getByRole('button', { name: '取消', exact: true }).click()
      expect(actions).toEqual([])
      await upgrade.click()
      await page.getByRole('button', { name: '確認升級' }).click()
      await expect(panel).toContainText('已更新')
    }
  }
  expect(actions).toEqual(['role/' + bundled.version])
  await writeFile(test.info().outputPath('confirmation.json'), JSON.stringify(actions))
})
