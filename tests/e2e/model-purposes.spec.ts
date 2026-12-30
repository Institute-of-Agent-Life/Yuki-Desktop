import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { currentConnection, pairUI, yukiFixture } from '../fixtures/backend'
import { category } from '../fixtures/navigation'

test('semantic observation uses provider metadata and preserves explicit route selection', async () => {
  test.setTimeout(120000)
  const rig = await yukiFixture({ modelConfiguration: true }),
    app = await rig.launch('model-semantic')
  let success = false
  try {
    const page = await app.firstWindow(),
      state = await rig.state()
    await pairUI(page, rig.base, await rig.code())
    const original = await currentConnection(page),
      read = () => page.evaluate((id) => window.yuki.client.models.read(id), original.characterId)
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent('yuki:command', { detail: 'settings' })),
    )
    await category(page, '模型').click()
    await page.getByRole('tab', { name: '用途', exact: true }).click()
    await page.getByRole('button', { name: '新增判斷連接', exact: true }).click()
    const sheet = page.getByRole('dialog', { name: '參與判斷連接', exact: true })
    await sheet.getByLabel('連接 ID', { exact: true }).fill('fixturesemantic')
    await sheet.getByLabel('Provider', { exact: true }).selectOption('custom')
    await sheet.getByLabel('服務位址', { exact: true }).fill(state.model_upstream_url)
    await sheet.getByLabel('金鑰環境變數', { exact: true }).fill('YUKI_SEMANTIC_FIXTURE')
    await sheet.getByLabel('請求模型', { exact: true }).fill('fixture-semantic')
    await sheet.getByLabel('金鑰', { exact: true }).fill(state.model_upstream_key)
    await sheet.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(sheet).not.toBeVisible()
    const saved = await read()
    expect(saved.ok && saved.value.valid && saved.value.document.semantic_observation?.route).toBe(
      '',
    )
    expect(saved.ok && saved.value.valid && saved.value.saved_semantic_keys).toContain(
      'fixturesemantic',
    )
    await page
      .getByRole('combobox', { name: '判斷連接', exact: true })
      .selectOption('fixturesemantic')
    await expect
      .poll(async () => {
        const bundle = await read()
        return bundle.ok && bundle.value.valid && bundle.value.document.semantic_observation?.route
      })
      .toBe('fixturesemantic')
    const after = await read()
    expect(
      after.ok &&
        after.value.valid &&
        after.value.document.semantic_observation?.connections?.fixturesemantic,
    ).toMatchObject({
      provider: 'custom',
      request_model: 'fixture-semantic',
      endpoint: state.model_upstream_url,
      api_key_env: 'YUKI_SEMANTIC_FIXTURE',
    })
    expect(JSON.stringify(after)).not.toContain(state.model_upstream_key)
    await page.screenshot({ path: test.info().outputPath('model-settings-semantic.png') })
    await writeFile(
      test.info().outputPath('model-semantic.json'),
      JSON.stringify({ original, saved, after }, null, 2),
    )
    success = true
  } finally {
    await app.close()
    await rig.close(success)
  }
})

test('model purposes save original routes embedding confirmation and auxiliary enable facts', async () => {
  test.setTimeout(120000)
  const rig = await yukiFixture({ modelConfiguration: true }),
    app = await rig.launch('model-purposes')
  let success = false
  const logs: string[] = []
  app.process().stdout?.on('data', (chunk: Buffer) => logs.push(chunk.toString()))
  app.process().stderr?.on('data', (chunk: Buffer) => logs.push(chunk.toString()))
  try {
    const page = await app.firstWindow(),
      state = await rig.state()
    await pairUI(page, rig.base, await rig.code())
    const original = await currentConnection(page)
    const seed = await page.evaluate(
      async ({ id, endpoint, key }) => {
        const before = await window.yuki.client.models.read(id)
        if (!before.ok || !before.value.valid) throw Error('Expected actual model document')
        const document = structuredClone(before.value.document),
          profile = document.profiles[Object.keys(document.profiles)[0]!]!
        // The backend fixture assigns even optional tasks to main. Begin with automatic drawing.
        delete document.routes.image_generation
        document.profiles['fixture-image'] = {
          ...profile,
          provider: 'openai_compatible',
          protocol: 'chat_completions',
          base_url: endpoint,
          model: 'fixture-chat-a',
          api_key_env: 'YUKI_PURPOSE_KEY',
          capabilities: ['tools', 'structured_output', 'image_input'],
        }
        document.profiles['fixture-responses'] = {
          ...document.profiles['fixture-image'],
          protocol: 'responses',
          model: 'fixture-chat-b',
        }
        document.oauth_accounts = {
          ...document.oauth_accounts,
          fixture: { timezone: 'UTC', week_starts_on: 'mon', week_starts_at: '00:00:00' },
        }
        document.profiles['fixture-plan'] = {
          ...before.value.plan_profiles[0]!,
          oauth_account: 'fixture',
          read_backend: 'tavily',
        }
        return window.yuki.client.models.apply(id, {
          requestId: crypto.randomUUID(),
          expectedRevision: before.value.revision,
          document,
          apiKeys: { YUKI_PURPOSE_KEY: key },
        })
      },
      {
        id: original.characterId,
        endpoint: state.model_upstream_url,
        key: state.model_upstream_key,
      },
    )
    expect(seed.ok && seed.value.success).toBe(true)
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent('yuki:command', { detail: 'settings' })),
    )
    await category(page, '模型').click()
    const service = page.getByRole('region', { name: 'ChatGPT 訂閱模型', exact: true })
    await service.getByRole('button', { name: '編輯' }).click()
    const editor = page.getByRole('dialog', { name: '編輯模型' })
    await editor.getByText('進階', { exact: true }).click()
    const reader = editor.getByLabel('讀取網頁', { exact: true })
    await expect(reader).toHaveValue('tavily')
    await reader.selectOption('direct')
    await editor.getByRole('button', { name: '儲存', exact: true }).click()
    await expect(editor).toBeHidden()
    await page.getByRole('tab', { name: '用途', exact: true }).click()
    await expect(page.getByRole('heading', { name: '模型用途', exact: true })).toBeVisible()
    const route = page.getByRole('combobox', { name: '記憶反思', exact: true })
    await writeFile(
      test.info().outputPath('model-purposes-entry.json'),
      JSON.stringify({ selfReflection: await route.count() }),
    )
    expect(await route.count()).toBe(1)
    // A server-declared optional route starts on automatic selection. Drawing is
    // independent of the chat protocol, so its fallback may cross that boundary.
    // Verify the persisted bundle after each change and keep required routes intact.
    const read = () =>
      page.evaluate((id) => window.yuki.client.models.read(id), original.characterId)
    const routes = async () => {
      const result = await read()
      if (!result.ok || !result.value.valid) throw Error('Expected the saved route selection')
      const { routes, fallbacks } = result.value.document
      return { routes, fallbacks: fallbacks ?? {} }
    }
    const initial = await routes()
    const drawing = page.getByRole('combobox', { name: '圖片生成', exact: true })
    const backup = page.getByRole('combobox', { name: '圖片生成的備用模型', exact: true })
    await expect(drawing).toHaveValue('')
    await expect(backup).toBeDisabled()
    await expect(route.locator('option[value="fixture-plan"]')).toHaveCount(1)
    await expect(drawing.locator('option[value="fixture-plan"]')).toHaveCount(0)
    await drawing.selectOption('fixture-responses')
    await expect
      .poll(async () => (await routes()).routes.image_generation)
      .toBe('fixture-responses')
    await expect(backup.locator('option[value="fixture-responses"]')).toHaveCount(0)
    await expect(backup.locator('option[value="fixture-plan"]')).toHaveCount(0)
    await backup.selectOption('fixture-image')
    await expect
      .poll(async () => (await routes()).fallbacks.image_generation)
      .toEqual(['fixture-image'])
    const explicit = await routes()
    expect(explicit.routes).toEqual({ ...initial.routes, image_generation: 'fixture-responses' })
    await page.screenshot({ path: test.info().outputPath('image-route.png') })
    await drawing.selectOption({ label: '自動選擇' })
    await expect.poll(routes).toEqual(initial)
    await expect(backup).toBeDisabled()
    await writeFile(
      test.info().outputPath('image-route.json'),
      JSON.stringify({ initial, explicit, restored: await routes() }, null, 2),
    )
    const searchMode = page.getByRole('combobox', { name: '搜尋模式', exact: true })
    await writeFile(
      test.info().outputPath('model-search-mode-entry.json'),
      JSON.stringify({ mode: await searchMode.count() }),
    )
    expect(await searchMode.count()).toBe(1)
    await searchMode.selectOption('both')
    await expect
      .poll(async () => {
        const result = await page.evaluate(
          (id) => window.yuki.client.models.read(id),
          original.characterId,
        )
        return result.ok && result.value.valid && result.value.document.search?.mode
      })
      .toBe('both')
    const created = await read()
    expect(created.ok && created.value.valid && created.value.document.search).toMatchObject({
      tavily_api_key_env: 'TAVILY_API_KEY',
      deepseek_api_key_env: 'DEEPSEEK_SEARCH_API_KEY',
    })
    await route.selectOption('fixture-image')
    await expect
      .poll(async () => {
        const result = await read()
        return (
          result.ok && result.value.valid && result.value.document.routes.memory_self_reflection
        )
      })
      .toBe('fixture-image')
    await page.getByRole('combobox', { name: '記憶向量', exact: true }).selectOption('none')
    await expect
      .poll(async () => {
        const result = await read()
        return result.ok && result.value.valid && result.value.document.embedding?.enabled
      })
      .toBe(false)
    const disabledEmbedding = await read()
    await page.getByRole('button', { name: '設定記憶向量', exact: true }).click()
    const embedding = page.getByRole('dialog', { name: '記憶向量', exact: true })
    await embedding
      .getByLabel('向量服務預設', { exact: true })
      .selectOption({ label: '自訂（OpenAI 相容）' })
    await embedding.getByLabel('服務位址', { exact: true }).fill(state.model_upstream_url)
    await embedding.getByLabel('金鑰', { exact: true }).fill(state.model_upstream_key)
    await embedding.getByLabel('模型 ID', { exact: true }).fill('fixture-embedding')
    await embedding.getByLabel('維度', { exact: true }).fill('3')
    await embedding.getByRole('button', { name: '儲存', exact: true }).click()
    const confirm = page.getByRole('dialog', { name: '更換記憶向量', exact: true })
    await expect(
      confirm.getByText(
        '更換後會建立新的向量索引並重新計算所有記憶的向量，期間語義搜尋會暫時只用關鍵字。舊索引保留，不會刪除。',
        { exact: true },
      ),
    ).toBeVisible()
    await confirm.getByRole('button', { name: '確認更換', exact: true }).click()
    await expect(confirm).not.toBeVisible()
    const vector = await read()
    expect(vector.ok && vector.value.valid && vector.value.document.embedding).toMatchObject({
      enabled: true,
      provider: 'openai_compatible',
      base_url: state.model_upstream_url,
      model: 'fixture-embedding',
      dimensions: 3,
    })
    const vision = page.getByRole('combobox', { name: '圖片理解', exact: true })
    await expect(vision.locator('option[value="fixture-responses"]')).toHaveCount(0)
    await vision.selectOption('fixture-image')
    await expect
      .poll(async () => {
        const result = await read()
        return result.ok && result.value.valid && result.value.document.vision?.enabled
      })
      .toBe(true)
    await page
      .getByRole('combobox', { name: '語音轉文字', exact: true })
      .selectOption('fixture-image')
    await expect
      .poll(async () => {
        const result = await read()
        return result.ok && result.value.valid && result.value.document.asr?.enabled
      })
      .toBe(true)
    await vision.selectOption('none')
    await expect
      .poll(async () => {
        const result = await read()
        return result.ok && result.value.valid && result.value.document.vision?.enabled
      })
      .toBe(false)
    await page.getByRole('combobox', { name: '語音轉文字', exact: true }).selectOption('none')
    await expect
      .poll(async () => {
        const result = await read()
        return result.ok && result.value.valid && result.value.document.asr?.enabled
      })
      .toBe(false)
    await page.getByRole('radio', { name: 'Tavily', exact: true }).click()
    // The Tavily key's row is named as its field is; the field is the one within it.
    const tavilyKey = page
      .getByRole('group', { name: 'Tavily 金鑰', exact: true })
      .getByLabel('Tavily 金鑰', { exact: true })
    await tavilyKey.fill(state.model_upstream_key)
    await page.getByRole('button', { name: '儲存 Tavily 金鑰', exact: true }).click()
    await expect(tavilyKey).toHaveValue('')
    const searchBoth = await read()
    expect(searchBoth.ok && searchBoth.value.valid && searchBoth.value.document.search?.mode).toBe(
      'both',
    )
    // A draft belongs to its own service. Switching must not submit or even show it
    // as a different provider's credential. Real Admin round-trip must preserve both.
    await tavilyKey.fill('draft-for-tavily')
    await page.getByRole('radio', { name: 'DeepSeek', exact: true }).click()
    const deepseekKey = page
      .getByRole('group', { name: 'DeepSeek 金鑰', exact: true })
      .getByLabel('DeepSeek 金鑰', { exact: true })
    await expect(deepseekKey).toHaveValue('')
    await deepseekKey.fill('fixture-for-deepseek')
    await page.getByRole('button', { name: '儲存 DeepSeek 金鑰', exact: true }).click()
    await expect(deepseekKey).toHaveValue('')
    const independent = await read()
    if (!independent.ok || !independent.value.valid) throw Error('Expected saved independent key')
    const external = independent.value.document.search
    expect(independent.value.document.search_backend).toBe('deepseek')
    expect(independent.value.document.profiles['fixture-plan']?.read_backend).toBe('direct')
    expect(external?.deepseek_api_key_env).toBeTruthy()
    expect(external?.deepseek_api_key_env).not.toBe(external?.tavily_api_key_env)
    expect(independent.value.saved_connection_keys).toEqual(
      expect.arrayContaining(['search', 'search.deepseek']),
    )
    expect(JSON.stringify(independent)).not.toContain('fixture-for-deepseek')
    await page.screenshot({ path: test.info().outputPath('model-search-deepseek.png') })
    await page.getByRole('radio', { name: 'Tavily', exact: true }).click()
    await expect(tavilyKey).toBeVisible()
    await searchMode.selectOption('tavily')
    await expect
      .poll(async () => {
        const result = await read()
        return result.ok && result.value.valid && result.value.document.search?.mode
      })
      .toBe('tavily')
    await tavilyKey.fill('fixture-tavily-replacement')
    await page.getByRole('button', { name: '儲存 Tavily 金鑰', exact: true }).click()
    await expect(tavilyKey).toHaveValue('')
    const searchTavily = await read()
    expect(
      searchTavily.ok && searchTavily.value.valid && searchTavily.value.document.search?.mode,
    ).toBe('tavily')
    await searchMode.selectOption('disabled')
    await expect
      .poll(async () => {
        const result = await read()
        return result.ok && result.value.valid && result.value.document.search?.mode
      })
      .toBe('disabled')
    await tavilyKey.fill('fixture-tavily-disabled')
    await page.getByRole('button', { name: '儲存 Tavily 金鑰', exact: true }).click()
    await expect(tavilyKey).toHaveValue('')
    const after = await read()
    expect(after.ok && after.value.valid && after.value.saved_connection_keys).toContain('search')
    expect(after.ok && after.value.valid && after.value.document.search?.mode).toBe('disabled')
    expect(after.ok && after.value.valid && after.value.document.vision?.model).toBe(
      'fixture-chat-a',
    )
    expect(after.ok && after.value.valid && after.value.document.asr?.model).toBe('fixture-chat-a')
    expect(await currentConnection(page)).toEqual(original)
    expect(JSON.stringify(after)).not.toContain(state.model_upstream_key)
    expect(await page.locator('body').innerText()).not.toContain(state.model_upstream_key)
    expect(logs.join('')).not.toContain(state.model_upstream_key)
    await page.screenshot({ path: test.info().outputPath('model-settings-purposes.png') })
    await writeFile(
      test.info().outputPath('model-purposes.json'),
      JSON.stringify(
        {
          original,
          seed,
          disabledEmbedding,
          vector,
          searchBoth,
          independent,
          searchTavily,
          after,
          mainLogContainsKey: false,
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
