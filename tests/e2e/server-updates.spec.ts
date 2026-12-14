import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { assertUpgrade, latestRelease, withReleaseFiles } from '../../src/main/server-release'
import { sidebar } from '../fixtures/navigation'
import bundled from '../../contracts/ssh-server.json' with { type: 'json' }

const sha = 'c'.repeat(40)
const script = 'VERSION="4.2.0"\nBOT_IMAGE="ghcr.io/yuanyeyoutao/yuki"\n'
const archive = 'isolated release archive'
const asset = (name: string, data: string) => ({
  name,
  digest: 'sha256:' + createHash('sha256').update(data).digest('hex'),
})
const latest = {
  tag_name: 'v4.2.0',
  draft: false,
  prerelease: false,
  body: '<!-- release-baseline: version=4.2.0 schema=0182 -->',
  assets: [asset('install.sh', script), asset('yuki-4.2.0-deploy.tar.gz', archive)],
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
    if (url.includes('/releases?'))
      return Response.json([
        latest,
        {
          tag_name: 'v4.1.0',
          draft: false,
          prerelease: false,
          body: '<!-- release-baseline: version=4.1.0 schema=0174 -->',
        },
      ])
    if (url.endsWith('/commits/v4.2.0')) return Response.json({ sha })
    if (url.includes('/v4.1.0/') && url.endsWith('/src/yuki/client_api/version.py'))
      return new Response('CLIENT_API_REVISION = 15')
    if (url.endsWith('/src/yuki/client_api/version.py'))
      return new Response('CLIENT_API_REVISION = 16')
    if (url.endsWith('/yuki_agent_connector/__init__.py'))
      return new Response('__version__ = "0.11.0"\nPROTOCOL_VERSION = 6')
    if (url.endsWith('/install.sh')) return new Response(script)
    if (url.endsWith('/yuki-4.2.0-deploy.tar.gz')) {
      if (fault === 'interrupted') throw Error('network')
      return new Response(fault === 'corrupt' ? 'bad' : archive)
    }
    throw Error(url)
  }
}
test('latest stable release resolves immutable sources and supplies only verified deployment files', async () => {
  const target = await latestRelease(github())
  expect(target).toMatchObject({
    version: '4.2.0',
    revision: sha,
    apiRevision: 16,
    firstSchema: '0174',
    schema: '0182',
    upgradeFrom: '4.1.0',
    connectorVersion: '0.11.0',
    connectorProtocol: 6,
  })
  const source = { version: '4.1.0', image: 'configured:4.1.0', api: 15, schema: '0174' }
  expect(assertUpgrade(source, target)).toBe('upgrade')
  const current = {
    ...source,
    version: target.version,
    schema: target.schema,
    api: 16,
    revision: sha,
  }
  expect(assertUpgrade(current, target)).toBe('current')
  for (const blocked of [
    { ...current, revision: undefined },
    { ...source, api: 14 },
    { ...current, revision: 'f'.repeat(40) },
    { ...source, schema: '0183' },
    { ...source, api: 20 },
    { ...source, version: 'dev' },
    { ...current, version: '4.3.0' },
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
      expect(files.image).toBe('ghcr.io/yuanyeyoutao/yuki:4.2.0')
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
                    api: 15,
                    schema: '0174',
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
    await expect(panel).toContainText('4.1.0')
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
  expect(actions).toEqual(['role/4.1.0'])
  await writeFile(test.info().outputPath('confirmation.json'), JSON.stringify(actions))
})
