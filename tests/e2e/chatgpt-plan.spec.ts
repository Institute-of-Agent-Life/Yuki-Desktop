/*
 * The main chat on a ChatGPT subscription, set up from Settings → Models alone
 * (Yuki #493). The backend, its configuration file and its account file are real; the
 * ChatGPT account behind them is synthetic and nothing reaches OpenAI.
 *
 * Failure cases written before the implementation (2026-12-23):
 * D1  signing in opens a page that is not OpenAI's, asks about the link again, or opens the
 *     page before anything listens for the browser's return;
 * D2  another local page that finds the port ends the wait or reaches the server;
 * D3  a refusal in the browser looks like success, or the wait never ends;
 * D4  cancelling keeps port 1455, so the next sign-in fails;
 * D5  another program holds the port and the button spins forever or gives a code;
 * D6  the setup offers a model the account does not list, or saves without the chosen
 *     fallback or limit, or changes other models;
 * D7  usage, a reached limit or a lapsed sign-in is not visible;
 * D8  making the fallback the main model saves a chain the server refuses;
 * D9  a token, the callback or its code reaches the page, its text or the main log;
 * D10 an older server without this feature shows a broken section;
 * D11 signing out while the chat depends on the subscription does not say what happens;
 * D12 the subscription's model is listed as an API connection without a key;
 * D13 the setup saves without the chosen effort or search, or opens again with other values
 *     than the saved ones;
 * D14 the subscription's own search is saved inside the chat request, where its results are
 *     gone after one step and Yuki takes back what it just said; a setup saved that way
 *     before stays that way; the model that searched before stays next to it;
 * D15 the previous main model disappears from the search choices when the server derives
 *     search at runtime, or saving the subscription writes that default back to it;
 * D16 a saved search connection without an explicit mode disappears from the selector;
 * D17 editing a subscription offers image settings intended only for API connections.
 */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { currentConnection, pairUI, yukiFixture } from '../fixtures/backend'
import { category } from '../fixtures/navigation'

const CALLBACK = 'http://127.0.0.1:1455/auth/callback'
const MARKER = 'SECRET-'

const opened = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as typeof globalThis & { opened: string[] }).opened)

/** The address OpenAI's page was opened with, once per click. */
async function signInPage(app: ElectronApplication, count: number) {
  await expect.poll(async () => (await opened(app)).length).toBe(count)
  return new URL((await opened(app)).at(-1)!)
}

const portFree = () =>
  fetch(CALLBACK).then(
    () => false,
    () => true,
  )

async function seedUsage(root: string) {
  const backend = process.env.YUKI_BACKEND_TEST_ROOT!
  await promisify(execFile)(
    process.env.YUKI_BACKEND_TEST_PYTHON!,
    [
      join(process.cwd(), 'tests/fixtures/model-usage-seed.py'),
      ...['--root', root, '--mode', 'plan', '--timezone', 'Asia/Shanghai'],
      ...['--midnight', new Date().toISOString().replace('Z', '+00:00')],
    ],
    {
      cwd: backend,
      env: { ...process.env, PYTHONPATH: [join(backend, 'src'), backend].join(delimiter) },
    },
  )
}

async function models(page: Page, tab: string) {
  await page.getByRole('tab', { name: '用量', exact: true }).click()
  await page.getByRole('tab', { name: tab, exact: true }).click()
}

async function reopened(page: Page) {
  await page.reload()
  // The command is heard only once the reloaded page is ready for it.
  await expect(async () => {
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent('yuki:command', { detail: 'settings' })),
    )
    await expect(category(page, '模型')).toBeVisible({ timeout: 1000 })
  }).toPass()
  await category(page, '模型').click()
}

test('a subscription is signed in, set up, watched and left from Settings', async () => {
  test.setTimeout(90000)
  const rig = await yukiFixture({ chatgptPlan: true }),
    app = await rig.launch('chatgpt-plan')
  let success = false
  const logs: string[] = []
  app.process().stdout?.on('data', (chunk: Buffer) => logs.push(chunk.toString()))
  app.process().stderr?.on('data', (chunk: Buffer) => logs.push(chunk.toString()))
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ shell, dialog }) => {
      const scope = globalThis as typeof globalThis & { opened: string[]; asked: number }
      scope.opened = []
      scope.asked = 0
      shell.openExternal = async (url) => {
        scope.opened.push(url)
      }
      dialog.showMessageBox = async () => {
        scope.asked++
        return { response: 0, checkboxChecked: false }
      }
    })
    await pairUI(page, rig.base, await rig.code())
    const { characterId } = await currentConnection(page),
      read = async () => {
        const bundle = await page.evaluate((id) => window.yuki.client.models.read(id), characterId)
        if (!bundle.ok || !bundle.value.valid)
          throw Error('The model configuration is not readable')
        // A profile's capabilities are a set; the server lists them in any order.
        for (const profile of Object.values(bundle.value.document.profiles))
          profile.capabilities?.sort()
        return bundle.value.document
      }
    const before = await read()
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent('yuki:command', { detail: 'settings' })),
    )
    await category(page, '模型').click()
    const plan = page.getByRole('region', { name: 'ChatGPT 訂閱', exact: true }),
      signIn = plan.getByRole('button', { name: '登入 ChatGPT', exact: true }),
      waiting = plan.getByText('請在瀏覽器裡確認，完成後會自動回到這裡。', { exact: true })
    await expect(signIn).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('1-signed-out.png') })

    // D5: another program holds the port.
    const other = createServer((_, response) => response.end())
    await new Promise<void>((resolve) => other.listen(1455, '127.0.0.1', resolve))
    await signIn.click()
    await expect(page.getByText(/連接埠 1455 正被占用/)).toBeVisible()
    expect(await opened(app)).toEqual([])
    await new Promise((resolve) => other.close(resolve))

    // D1, D4: the page is OpenAI's, opened without a question; cancelling frees the port.
    await signIn.click()
    const first = await signInPage(app, 1)
    expect(first.origin).toBe('https://auth.openai.com')
    expect(first.searchParams.get('redirect_uri')).toBe(CALLBACK)
    await expect(waiting).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('2-waiting.png') })
    // D2: neither another path nor another state is taken for the answer.
    for (const guess of ['http://127.0.0.1:1455/', `${CALLBACK}?code=x&state=guess`])
      expect((await fetch(guess)).status).toBe(404)
    await expect(waiting).toBeVisible()
    await plan.getByRole('button', { name: '取消', exact: true }).click()
    await expect(signIn).toBeVisible()
    await expect.poll(portFree).toBe(true)

    // D3: the person refuses in the browser.
    await signIn.click()
    const second = await signInPage(app, 2)
    const refused = await fetch(
      `${CALLBACK}?error=access_denied&state=${second.searchParams.get('state')}`,
    )
    expect(refused.status).toBe(200)
    expect(await refused.text()).toContain('回到 Yuki')
    await expect(page.getByText('你在瀏覽器裡取消了授權。', { exact: true })).toBeVisible()
    await expect.poll(portFree).toBe(true)

    await signIn.click()
    const third = await signInPage(app, 3)
    await fetch(
      `${CALLBACK}?code=${MARKER}code&client_id=${MARKER}client&state=${third.searchParams.get('state')}`,
    )

    // D6: the setup opens by itself, offers what the account lists and keeps other models.
    const sheet = page.getByRole('dialog', { name: '用 ChatGPT 訂閱對話', exact: true }),
      model = sheet.getByRole('combobox', { name: '模型', exact: true }),
      fallback = sheet.getByRole('combobox', { name: '備用模型', exact: true })
    await expect(model).toBeVisible()
    expect(await model.locator('option').allTextContents()).toEqual(['gpt-6.3-astra'])
    await expect(fallback).toHaveValue(before.routes.chat_agent!)
    expect(await fallback.locator('option').count()).toBe(2) // none, and the one that may follow
    await expect(sheet.getByText(/Chat Completions 協定的模型不能接續/)).toBeVisible()
    // D13, D14, D15: how hard it thinks and who searches the web.
    const effort = sheet.getByRole('combobox', { name: '思考程度', exact: true }),
      search = sheet.getByRole('combobox', { name: '聯網搜尋', exact: true }),
      searcher = before.routes.chat_agent!
    expect(before.profiles[searcher]!.search_connection).toBeUndefined()
    expect(before.profiles[searcher]!.capabilities).not.toContain('native_web_search')
    expect(
      await search
        .locator('option')
        .evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value)),
    ).toEqual(['self', `bridge:${searcher}`])
    await expect(effort).toHaveValue('medium')
    await effort.selectOption({ label: '低' })
    await expect(search).toHaveValue('self')
    await sheet.getByLabel('每週上限（credits）', { exact: true }).fill('1500')
    await page.screenshot({ path: test.info().outputPath('3-set-up.png') })
    await sheet.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(sheet).toBeHidden()
    const saved = await read(),
      id = 'chatgpt-gpt-6.3-astra'
    expect(saved.routes).toEqual({ ...before.routes, chat_agent: id })
    expect(saved.fallbacks).toEqual({ chat_agent: [before.routes.chat_agent] })
    expect(saved.oauth_accounts!.main!.weekly_credit_limit).toBe(1500)
    expect(saved.profiles[id]).toMatchObject({
      model: 'gpt-6.3-astra',
      oauth_account: 'main',
      reasoning_effort: 'low',
      search_mode: 'bridge',
      search_connection: id,
    })
    const others = { ...saved.profiles }
    delete others[id]
    expect(others).toEqual(before.profiles)
    await expect(plan.getByText('已登入 ChatGPT', { exact: true })).toBeVisible()

    // D16: a connection can be explicitly selected without persisting the inferred mode.
    await page.evaluate(
      async ({ characterId, id, searcher }) => {
        const models = window.yuki.client.models
        const loaded = await models.read(characterId)
        if (!loaded.ok || !loaded.value.valid) throw Error('The configuration is not readable')
        const { document, revision } = loaded.value
        const profile = document.profiles[id]!
        delete profile.search_mode
        profile.search_connection = searcher
        const applied = await models.apply(characterId, {
          requestId: crypto.randomUUID(),
          expectedRevision: revision,
          document,
        })
        if (!applied.ok || !applied.value.success) throw Error('The search connection was refused')
      },
      { characterId, id, searcher },
    )
    await reopened(page)
    await plan.getByRole('button', { name: '設定對話', exact: true }).click()
    await expect(search).toHaveValue(`bridge:${searcher}`)
    await sheet.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(sheet).toBeHidden()
    const retained = (await read()).profiles[id]!
    expect(retained.search_connection).toBe(searcher)
    expect(retained.search_mode).toBeUndefined()

    // An unrelated save must preserve the actual inline route including the absence of an override.
    await page.evaluate(
      async ([character, profile]) => {
        const models = window.yuki.client.models,
          bundle = await models.read(character!)
        if (!bundle.ok || !bundle.value.valid) throw Error('The configuration is not readable')
        const { document, revision } = bundle.value
        Object.assign(document.profiles[profile!]!, {
          search_mode: 'native',
          search_connection: null,
          capabilities: [...document.profiles[profile!]!.capabilities!, 'native_web_search'],
        })
        const applied = await models.apply(character!, {
          requestId: crypto.randomUUID(),
          expectedRevision: revision,
          document,
        })
        if (!applied.ok || !applied.value.success) throw Error('The old setup was refused')
      },
      [characterId, id],
    )
    await reopened(page)
    await plan.getByRole('button', { name: '設定對話', exact: true }).click()
    await expect(search).toHaveValue('native')
    await sheet.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(sheet).toBeHidden()
    expect((await read()).profiles[id]!.search_mode).toBe('native')
    expect((await read()).profiles[id]!.search_connection).toBeUndefined()
    saved.profiles[id] = (await read()).profiles[id]!

    // D13, D14: the sheet opens with what is saved; another model may search, and back.
    for (const [from, to, mode, connection] of [
      ['native', `bridge:${searcher}`, 'bridge', searcher],
      [`bridge:${searcher}`, 'self', 'bridge', id],
      ['self', 'native', 'native', undefined],
    ] as const) {
      await plan.getByRole('button', { name: '設定對話', exact: true }).click()
      await expect(effort).toHaveValue('low')
      await expect(search).toHaveValue(from)
      await search.selectOption(to)
      await sheet.getByRole('button', { name: '儲存', exact: true }).click()
      await expect(sheet).toBeHidden()
      const { search_mode, search_connection } = (await read()).profiles[id]!
      expect([search_mode, search_connection]).toEqual([mode, connection])
    }
    expect(await read()).toEqual(saved)

    // D12: the model stands under the subscription, not as an OpenAI key connection.
    const service = page.getByRole('region', { name: 'ChatGPT 訂閱模型', exact: true })
    await expect(service.getByText('gpt-6.3-astra', { exact: true })).toBeVisible()
    await expect(service.getByText('不需金鑰', { exact: true })).toHaveCount(0)
    await service.getByRole('button', { name: '編輯 gpt-6.3-astra' }).click()
    const editor = page.getByRole('dialog', { name: '編輯模型' })
    await editor.getByText('進階', { exact: true }).click()
    await expect(editor.getByLabel('溫度', { exact: true })).toBeVisible()
    for (const field of ['自動選用此連接畫圖', '改圖模型 ID', '預設圖片比例', '預設圖片格式'])
      await expect(editor.getByText(field, { exact: true })).toHaveCount(0)
    await editor.getByRole('button', { name: '取消', exact: true }).click()
    await expect(editor).toBeHidden()

    // D7: Yuki's own use of the week, then the reached limit.
    await expect(plan.getByText(/^0／1,500 credits · .* 重新計算$/)).toBeVisible()
    await seedUsage(rig.root)
    await models(page, '連接')
    await expect(plan.getByText(/^2,000／1,500 credits，已到上限 · .* 恢復$/)).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('4-limit-reached.png') })

    // D8: the fallback becomes the main model and leaves the chain; it can be chosen again.
    await models(page, '用途')
    const main = page.getByRole('combobox', { name: '對話與工作', exact: true }),
      spare = page.getByRole('combobox', { name: '對話與工作的備用模型', exact: true })
    await expect(spare).toHaveValue(before.routes.chat_agent!)
    await page.screenshot({ path: test.info().outputPath('5-purposes.png') })
    await main.selectOption(before.routes.chat_agent!)
    await expect.poll(async () => (await read()).routes.chat_agent).toBe(before.routes.chat_agent)
    expect((await read()).fallbacks!.chat_agent ?? []).toEqual([])
    await main.selectOption(id)
    await expect.poll(async () => (await read()).routes.chat_agent).toBe(id)
    await spare.selectOption(before.routes.chat_agent!)
    await expect
      .poll(async () => (await read()).fallbacks!.chat_agent)
      .toEqual([before.routes.chat_agent])

    // D7: OpenAI ended the sign-in while the account stays set up.
    const file = join(rig.root, 'model_oauth_accounts.json'),
      account = await readFile(file, 'utf8')
    expect(account).toContain(MARKER)
    await writeFile(file, account.replace('"active"', '"needs_login"'))
    await models(page, '連接')
    await expect(plan.getByText('登入已失效', { exact: true })).toBeVisible()
    await expect(plan.getByRole('button', { name: '重新登入', exact: true })).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('6-lapsed.png') })
    await writeFile(file, account)
    await models(page, '連接')

    // D11: leaving says what happens to the chat.
    await plan.getByRole('button', { name: '登出', exact: true }).click()
    const leave = page.getByRole('dialog', { name: '登出 ChatGPT', exact: true })
    await expect(leave.getByText('登出後，對話改用備用模型。', { exact: true })).toBeVisible()
    await leave.getByRole('button', { name: '登出', exact: true }).click()
    await expect(leave).toBeHidden()
    await expect(signIn).toBeVisible()
    expect(await readFile(file, 'utf8')).not.toContain('access-')

    // D9: nothing of the sign-in reached the page or the log.
    const shown = JSON.stringify(
      await page.evaluate((id) => window.yuki.client.models.account(id), characterId),
    )
    for (const text of [shown, await page.content(), logs.join('')]) {
      expect(text).not.toContain(MARKER)
      expect(text).not.toContain('auth/callback')
    }

    // D10: a server without the feature simply does not show it.
    await app.evaluate(() => {
      const original = globalThis.fetch
      globalThis.fetch = async (input, init) => {
        const response = await original(input, init)
        if (!String(input).endsWith('/admin/v1/models')) return response
        const body = await response.json()
        delete body.data.plan_profiles
        return Response.json(body)
      }
    })
    await page.getByRole('tab', { name: '用量', exact: true }).click()
    await reopened(page)
    await expect(page.getByRole('heading', { name: '模型連接', exact: true })).toBeVisible()
    await expect(plan).toHaveCount(0)

    expect(
      await app.evaluate(() => (globalThis as typeof globalThis & { asked: number }).asked),
    ).toBe(0)
    await writeFile(
      test.info().outputPath('chatgpt-plan.json'),
      JSON.stringify(
        {
          signInOrigin: first.origin,
          routes: saved.routes,
          fallbacks: saved.fallbacks,
          accounts: saved.oauth_accounts,
          profile: { ...saved.profiles[id], base_url: '(synthetic)' },
          credentialsInPageOrLog: false,
        },
        null,
        2,
      ),
    )
    success = true
  } finally {
    await app.close()
    await rig.close(success)
  }
})
