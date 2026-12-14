/**
 * Failure cases, before implementation (#107)
 * - Connecting as an ordinary person exposes configuration or a privileged request.
 * - A stopped plugin is hidden, enabled by reading/writing it, or confused with another
 *   plugin, a different Yuki, a Person or a Space. No schema looks like an empty one.
 * - Schema defaults, nested values or owner/revision are lost. Invalid and stale
 *   writes report success, rewrite another scope, or silently discard the edit.
 * - An interrupted reply is mistaken for success, retries the POST, loses its request
 *   across reopen, erases a later draft, or verifies a different UUID. No credential belongs in the artifact.
 * - Checking the unmodified submitted draft manually mislabels it as newer, fails to
 *   refresh the revision, or loses the field edits made after a different request.
 * - Removing management access during editing or revoking the paired device before
 *   receipt lookup leaves saved values, the draft, a submit action or cached data.
 * Headless Chromium runs the real plugin panel. Only Electron IPC is substituted.
 * Main's API and Yuki's paired-device auth, plugin host, SQLite and receipts are real.
 */
import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { ApiClient, ApiError } from '../../src/main/api/client'
import { PluginAdmin } from '../../src/main/api/plugins'
import type { Me, Meta } from '../../src/shared/api'
import type { PluginSave, PluginScope } from '../../src/shared/plugins'
import { yukiFixture } from '../fixtures/backend'

test.use({ trace: 'off' })

test('manage disabled plugin configuration and verify a lost save by its request', async ({
  page,
}) => {
  test.setTimeout(90000)
  const rig = await yukiFixture({ plugins: true, modelConfiguration: true })
  let passed = false
  try {
    const state = await rig.state()
    const api = new ApiClient(rig.base)
    const { character } = await api.get<Meta>('meta')
    async function pair(code: string) {
      const { token, device_id } = await api.post<{ token: string; device_id: string }>('pair', {
        code,
        device_label: 'Desktop plugin fixture',
      })
      return { client: new ApiClient(rig.base, token), deviceId: device_id }
    }
    const { client: owner, deviceId } = await pair(await rig.code())
    const { client: visitor } = await pair(state.nonowner_pairing_code)
    const admin = (client: ApiClient, fetcher = fetch) =>
      new PluginAdmin(
        new ApiClient(rig.base, client.token, undefined, undefined, fetcher, 'admin/v1'),
      )
    await expect(admin(visitor).list()).rejects.toMatchObject({ code: 'capability_denied' })
    const plugin = 'desktop.config'
    const global: PluginScope = { scope_type: 'global', owner_id: null }
    const source = admin(owner)
    const starting = (await source.list()).find((item) => item.plugin_id === plugin)!
    expect(starting).toMatchObject({ enabled: false, status: 'disabled' })
    const posts: string[] = [],
      reads: string[] = []
    let drop = false,
      offline = false
    const main = admin(owner, async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path.includes('/operations/')) {
        reads.push(path.split('/').at(-1)!)
        if (offline) throw Error('fixture offline')
      }
      const result = await fetch(input, init)
      if (init?.method === 'POST') {
        expect(path.endsWith('/configuration')).toBe(true)
        posts.push(JSON.parse(String(init.body)).request_id)
        if (drop) {
          drop = false
          await result.arrayBuffer()
          throw Error('fixture dropped response after commit')
        }
      }
      return result
    })
    const me = await owner.get<Me>('me')
    await page.exposeFunction(
      'pluginCall',
      async (method: 'read' | 'list' | 'save' | 'receipt', id: string, ...args: unknown[]) => {
        expect(id).toBe(character.id)
        try {
          const value = await {
            list: () => main.list(),
            read: () => main.read(...(args as [string, PluginScope])),
            save: () => main.save(...(args as [string, PluginSave])),
            receipt: () => main.receipt(args[0] as string),
          }[method]()
          return { ok: true, value }
        } catch (error) {
          if (!(error instanceof ApiError)) throw error
          return { ok: false, code: error.code }
        }
      },
    )
    const url = new URL('/plugins.html', test.info().project.use.baseURL ?? 'http://127.0.0.1:4178')
    url.search = new URLSearchParams({
      id: character.id,
      name: character.display_name,
      person: me.source_person_id,
    }).toString()
    await page.goto(url.href + '&visitor=1')
    await expect(page.getByText('Only Yuki’s administrators can manage plugins.')).toBeVisible()
    await expect(page.getByText(starting.name)).toHaveCount(0)
    await page.goto(url.href)
    const row = page.getByRole('article').filter({ hasText: starting.name })
    const dialog = page.getByRole('dialog')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const open = () => row.getByRole('button', { name: 'Configure' }).click()
    const close = () => dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
    const field = dialog.getByRole('textbox', { name: 'greeting', exact: true })
    await page
      .getByRole('article')
      .filter({ hasText: 'No schema' })
      .getByRole('button', { name: 'Configure' })
      .click()
    await expect(dialog.getByText(/No configuration schema/)).toBeVisible()
    await close()
    await open()
    await expect(dialog).toContainText(character.display_name)
    await expect(field).toHaveValue('hello')
    await field.fill('')
    await button('Save').click()
    await expect(dialog.getByText(/Check the values/)).toBeVisible()
    await expect(dialog.getByText(/Saved/)).toHaveCount(0)
    const initial = await source.read(plugin, global)
    await source.save(plugin, {
      ...global,
      request_id: crypto.randomUUID(),
      expected_revision: initial.revision,
      values: { ...initial.values, greeting: 'elsewhere' },
    })
    await field.fill('my draft')
    await button('Save').click()
    await expect(dialog.getByText(/changed elsewhere/)).toBeVisible()
    await expect(field).toHaveValue('my draft')
    await button('Discard and Reload').click()
    await expect(field).toHaveValue('elsewhere')
    await field.fill('saved globally')
    drop = offline = true
    await button('Save').click()
    await expect(dialog.getByText(/Save unconfirmed/)).toBeVisible()
    offline = false
    await button('Check Original Request').click()
    const saved = await source.read(plugin, global)
    await expect
      .soft(dialog.getByText('Saved · revision ' + saved.revision))
      .toBeVisible({ timeout: 2000 })
    await expect
      .soft(dialog.getByText('Revision ' + saved.revision, { exact: true }))
      .toBeVisible({ timeout: 2000 })
    await close()
    await open()
    await expect(field).toHaveValue('saved globally')
    for (const [scope, ownerId] of [
      ['Person', state.owner_person_id],
      ['Group', state.plugin_space_id],
    ] as const) {
      await dialog.getByText(scope, { exact: true }).click()
      if (scope === 'Person') {
        await dialog.getByPlaceholder(/UUID/).fill(crypto.randomUUID())
        await button('Load').click()
        await expect(dialog.getByText(/Check the internal ID/)).toBeVisible()
        await expect(field).toHaveCount(0)
      }
      await dialog.getByPlaceholder(/UUID/).fill(ownerId)
      await button('Load').click()
      await expect(field).toHaveValue('hello')
      await field.fill(scope)
      await button('Save').click()
      await expect(dialog.getByText(/Saved/)).toBeVisible()
      expect(
        (
          await source.read(plugin, {
            scope_type: scope === 'Person' ? 'user' : 'group',
            owner_id: ownerId,
          })
        ).values.greeting,
      ).toBe(scope)
    }
    await close()
    await open()
    await expect(field).toHaveValue('saved globally')
    await field.fill('verified')
    drop = offline = true
    const writes = posts.length
    await button('Save').click()
    await expect(dialog.getByText(/Save unconfirmed/)).toBeVisible()
    await expect(dialog.getByText(/Saved/)).toHaveCount(0)
    await expect.poll(() => reads.at(-1)).toBe(posts.at(-1))
    const request = posts.at(-1)!
    expect(reads.at(-1)).toBe(request)
    await page.reload()
    await open()
    await expect(field).toHaveValue('verified')
    await field.fill('a newer draft')
    offline = false
    await button('Check Original Request').click()
    await expect(dialog.getByText(/Original request confirmed/)).toBeVisible()
    await expect(field).toHaveValue('a newer draft')
    await expect(dialog.getByText(/Saved/)).toHaveCount(0)
    expect(posts.length).toBe(writes + 1)
    expect(reads.at(-1)).toBe(request)
    const receipt = await source.receipt(request)
    const current = await source.read(plugin, global)
    expect(current.values).toEqual({ greeting: 'verified', options: { quiet: true }, days: 3 })
    expect(receipt).toMatchObject({
      status: 'succeeded',
      result_resource_id: plugin,
      result_revision: current.revision,
    })
    const final = (await source.list()).find((item) => item.plugin_id === plugin)!
    expect(final.enabled).toBe(false)
    expect(final.status).toBe(starting.status)
    await page.screenshot({ path: test.info().outputPath('plugin-settings.png') })
    await close()
    await open()
    await expect(field).toHaveValue('verified')
    const checkedRequest = reads.at(-1)
    const writesAfterInterruption = posts.length - writes - 1
    const fixture = new ApiClient(rig.base, undefined, undefined, undefined, fetch, '__test')
    async function hidden(message: RegExp) {
      await expect(page.getByText(message).first()).toBeVisible()
      await expect.soft(field.or(button('Save'))).toHaveCount(0, { timeout: 1500 })
      await expect.soft
        .poll(
          () =>
            page.evaluate(() =>
              (window as unknown as { hasPluginData(): boolean }).hasPluginData(),
            ),
          { timeout: 1500 },
        )
        .toBe(false)
    }
    await field.fill('revoked draft')
    const superuser = async (enabled: boolean) => {
      await fixture.response('superuser', {
        method: 'POST',
        body: JSON.stringify({ person_id: state.owner_person_id, enabled }),
      })
    }
    await superuser(false)
    await button('Save').click()
    await hidden(/Only Yuki’s administrators can manage plugins/)
    await superuser(true)
    await page.reload()
    await open()
    await expect(field).toHaveValue('verified')
    await field.fill('a pending submission')
    drop = offline = true
    await button('Save').click()
    await expect(dialog.getByText(/Save unconfirmed/)).toBeVisible()
    offline = false
    await fixture.response('revoke-device', {
      method: 'POST',
      body: JSON.stringify({ device_id: deviceId }),
    })
    await button('Check Original Request').click()
    await hidden(/credential is no longer valid/)
    await writeFile(
      test.info().outputPath('configuration.json'),
      JSON.stringify(
        {
          plugin,
          enabled: final.enabled,
          status: final.status,
          scopes: ['global', 'user', 'group'],
          originalRequest: request,
          checkedRequest,
          writesAfterInterruption,
          unchangedDraftRevision: saved.revision,
          accessRevoked: ['save', 'receipt'],
          receipt: receipt.status,
          revision: receipt.result_revision,
          readBack: current.values.greeting,
        },
        null,
        2,
      ),
    )
    passed = true
  } finally {
    await rig.close(passed)
  }
})
