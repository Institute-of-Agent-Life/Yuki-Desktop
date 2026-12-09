import { expect, test, type Locator } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import type { ConnectorTarget } from '../../src/shared/connector'
import { activeCharacterName } from '../fixtures/active-character'
import { currentConnection, pairUI, yukiFixture } from '../fixtures/backend'
import { captureViewport, contentSize, workspaceSizes } from '../fixtures/visual'
import { category } from '../fixtures/navigation'

// The selection settles on the selected tab, a chip 2pt in from it on either side (meniscus-glass
// 0.2.1, the look chosen for the Mac, docs/controls.md: iOS's segmented control).
async function settledTabs(tabs: Locator) {
  await expect
    .poll(() =>
      tabs.evaluate((nav) => {
        const thumb = nav.querySelector('[data-glass="segment"]')!.getBoundingClientRect()
        const tab = nav.querySelector('[role="tab"][aria-selected="true"]')!.getBoundingClientRect()
        return Math.max(Math.abs(thumb.x - (tab.x + 2)), Math.abs(thumb.width - (tab.width - 4)))
      }),
    )
    .toBeLessThanOrEqual(1)
}

test('a real paired Desktop opens local computer settings without authorizing or starting a connector', async () => {
  test.setTimeout(120000)
  const rig = await yukiFixture(),
    app = await rig.launch('local-computer-empty')
  let success = false
  try {
    const page = await app.firstWindow()
    await pairUI(page, rig.base, await rig.code())
    const connection = await currentConnection(page)
    const name = await activeCharacterName(page)
    await page.keyboard.press('ControlOrMeta+6')
    await expect(page.getByRole('heading', { name: /^這台電腦尚未連接到 / })).toBeVisible()
    await expect(page.getByRole('button', { name: '前往設定', exact: true })).toBeVisible()
    await expect(page.getByRole('tablist', { name: '這台電腦的活動', exact: true })).toHaveCount(0)
    const layouts = []
    for (const [width, height] of workspaceSizes) {
      const viewportMethod = await contentSize(app, page, width, height)
      await captureViewport(
        app,
        page,
        test.info().outputPath(`local-computer-empty-${width}x${height}.png`),
      )
      layouts.push({
        requested: { width, height },
        viewportMethod,
        headings: await page.getByRole('heading').allTextContents(),
        nativeRequestVisible: await page
          .getByText('原生 Agent 的權限要求', { exact: true })
          .isVisible(),
      })
    }
    await page.getByRole('button', { name: '前往設定', exact: true }).click()
    await expect(category(page, '這台電腦')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('navigation', { name: '設定分類', exact: true })).toBeVisible()
    await expect(page.getByRole('navigation', { name: '主要導覽', exact: true })).toBeHidden()
    expect(await currentConnection(page)).toMatchObject({
      characterId: connection.characterId,
      personId: connection.personId,
      bindingId: connection.bindingId,
      conversationId: connection.conversationId,
    })
    await writeFile(
      test.info().outputPath('local-computer-empty.json'),
      JSON.stringify(
        {
          evidence:
            'real backend and isolated Electron profile; no host connector authorization or service installation',
          characterId: connection.characterId,
          name,
          layouts,
          selectedSettingsCategory: 'computer',
        },
        null,
        2,
      ),
    )
    success = true
  } finally {
    await app.close().catch(() => {})
    await rig.close(success)
  }
})

test('the component fixture connects through the original settings controls and opens both local activity tabs', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=missing&view=local')
  await expect(
    page.getByRole('heading', { name: '這台電腦尚未連接到 Fixture Yuki', exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: '前往設定', exact: true }).click()
  await expect(page.locator('[data-fixture-view="settings"]')).toBeVisible()
  const consent = page.getByRole('checkbox', { name: '我允許這個 Yuki 連接這台電腦', exact: true })
  await expect(consent).not.toBeChecked()
  await consent.check()
  await page.getByRole('button', { name: '連接這台電腦', exact: true }).click()
  await expect(page.getByRole('switch', { name: '本機連接', exact: true })).toBeChecked()
  await page.getByRole('button', { name: '顯示本機活動', exact: true }).click()
  const tabs = page.getByRole('tablist', { name: '這台電腦的活動', exact: true })
  await expect(tabs.getByRole('tab')).toHaveText(['原生 Agent 任務', '終端執行'])
  await expect(tabs.getByRole('tab', { name: '原生 Agent 任務', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await tabs.getByRole('tab', { name: '終端執行', exact: true }).click()
  await expect(page.getByRole('tabpanel', { name: '終端執行', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '重新整理', exact: true })).toHaveCount(1)
  await settledTabs(tabs)
  await page.screenshot({ path: test.info().outputPath('local-computer-connected-fixture.png') })
  await writeFile(
    test.info().outputPath('local-computer-connection.json'),
    JSON.stringify(
      {
        evidence: 'component fixture with actual connector settings and LocalComputer components',
        tabs: await tabs.getByRole('tab').allTextContents(),
        calls: await page.evaluate(
          () => (window as Window & { __connectorCalls?: unknown[] }).__connectorCalls,
        ),
      },
      null,
      2,
    ),
  )
})

test('the component fixture keeps the original request, loaded progress and draft across local activity tabs', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=operation-detail&view=local')
  const tabs = page.getByRole('tablist', { name: '這台電腦的活動', exact: true })
  await expect(tabs.getByRole('tab')).toHaveText(['原生 Agent 任務', '終端執行'])
  const open = page.getByRole('button', { name: '查看原回執', exact: true })
  const receipt = page.getByRole('dialog', { name: '原操作 original-operation', exact: true })
  await open.click()
  await expect(page.getByText('第一頁原進度', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '更多進度', exact: true }).click()
  await expect(page.getByText('第二頁原進度', { exact: true })).toBeVisible()
  // The receipt's own field and the page's are the same draft.
  const input = page.getByRole('textbox', { name: '原生任務要求', exact: true })
  const draft = '切換分頁後仍保留的原任務要求'
  await receipt.getByRole('textbox', { name: '給原任務的要求', exact: true }).fill(draft)
  await page.evaluate(() =>
    (
      window as Window & {
        __connectorAdvance?: (phase: string) => void
      }
    ).__connectorAdvance!('permission'),
  )
  const approval = page.getByRole('button', { name: 'accept', exact: true })
  await expect(approval).toBeVisible()
  const layouts = []
  for (const [width, height] of workspaceSizes) {
    await page.setViewportSize({ width, height })
    await expect(page.getByText('原任務的遲到權限要求', { exact: true })).toBeVisible()
    await settledTabs(tabs)
    await page.screenshot({
      path: test.info().outputPath(`local-computer-native-${width}x${height}.png`),
    })
    layouts.push({
      viewport: { width, height },
      tab: '原生 Agent 任務',
      nativeRequestVisible: await approval.isVisible(),
      bodyFits: await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    })
    // The receipt is a dialog over the list: close it to change tabs, open it again to return.
    await page.keyboard.press('Escape')
    await expect(receipt).toHaveCount(0)
    await expect(input).toHaveValue(draft)
    await tabs.getByRole('tab', { name: '終端執行', exact: true }).click()
    await expect(approval).toHaveCount(0)
    await expect(page.getByRole('button', { name: '重新整理', exact: true })).toHaveCount(1)
    await settledTabs(tabs)
    await page.screenshot({
      path: test.info().outputPath(`local-computer-terminal-${width}x${height}.png`),
    })
    layouts.push({ viewport: { width, height }, tab: '終端執行', nativeRequestVisible: false })
    await tabs.getByRole('tab', { name: '原生 Agent 任務', exact: true }).click()
    await open.click()
    await expect(approval).toBeVisible()
    await expect(receipt.getByRole('textbox', { name: '給原任務的要求', exact: true })).toHaveValue(
      draft,
    )
    await expect(page.getByText('第一頁原進度', { exact: true })).toHaveCount(1)
    await expect(page.getByText('第二頁原進度', { exact: true })).toHaveCount(1)
  }
  await approval.click()
  const calls = await page.evaluate(
    () =>
      (
        window as Window & {
          __connectorCalls?: { method: string; input?: unknown }[]
        }
      ).__connectorCalls!,
  )
  const submissions = calls.filter((call) => call.method === 'submit')
  expect(submissions).toHaveLength(1)
  const submitted = submissions[0]!.input as { text: string; agentTarget: ConnectorTarget }
  expect(submitted.agentTarget).toMatchObject({
    device_id: 'fixture-connector-device',
    instance_id: 'fixture-server-instance',
    operation_id: 'original-operation',
    permission_id: 'original-permission',
    intent: 'respond',
    option_id: 'accept',
  })
  const reads = await page.evaluate(
    () =>
      (
        window as Window & {
          __connectorOperationReads?: { id: string; cursor: number }[]
        }
      ).__connectorOperationReads!,
  )
  expect(reads.every((read) => read.id === 'original-operation')).toBe(true)
  expect(reads.some((read) => read.cursor === 200)).toBe(true)
  await writeFile(
    test.info().outputPath('local-computer.json'),
    JSON.stringify(
      {
        evidence: 'component fixture; no claim of a real host connector or native Agent handshake',
        tabs: await tabs.getByRole('tab').allTextContents(),
        layouts,
        submitted,
        reads,
        draft,
      },
      null,
      2,
    ),
  )
})

test('an unknown admission keeps the selected original native session until the directory returns', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=operation-detail&view=local')
  const native = page.getByRole('tabpanel', { name: '原生 Agent 任務', exact: true })
  const agent = native.getByRole('combobox', { name: '任務 Agent', exact: true })
  const session = native.getByRole('combobox', { name: '原生會話', exact: true })
  await agent.selectOption('fixture-server-instance')
  await native.getByRole('button', { name: '讀取原生會話', exact: true }).click()
  await session.selectOption('original-session')
  await page.evaluate(async () => {
    const original = window.yuki.connector.state
    const state = await original('00000000-0000-4000-8000-000000000001')
    if (!state.ok || !state.value.available) throw Error('Expected original connector')
    Object.assign(window, { __originalConnectorState: original })
    window.yuki.connector.state = async () => ({
      ok: true,
      value: {
        ...state.value,
        admission: { matched: null, connected: false, problem: 'transport_unknown' },
      },
    })
    ;(window as Window & { __connectorAdvance?: (phase: string) => void }).__connectorAdvance!(
      'admission-unknown',
    )
  })
  await expect(page.getByText('目前尚未接納這份電腦連線；已保存的本人紀錄仍可查詢。')).toBeVisible()
  await page.evaluate(() => {
    const fixture = window as Window & {
      __originalConnectorState?: typeof window.yuki.connector.state
      __connectorAdvance?: (phase: string) => void
    }
    window.yuki.connector.state = fixture.__originalConnectorState!
    fixture.__connectorAdvance!('admission-restored')
  })
  await expect(agent).toBeVisible()
  const after = { instance: await agent.inputValue(), session: await session.inputValue() }
  await writeFile(
    test.info().outputPath('original-session-after-unknown-admission.json'),
    JSON.stringify({ evidence: 'component fixture; no real Connector or network', after }, null, 2),
  )
  expect(after).toEqual({ instance: 'fixture-server-instance', session: 'original-session' })
  await native.getByRole('textbox', { name: '原生任務要求', exact: true }).fill('繼續原會話')
  await native.getByRole('button', { name: '請 Yuki 委派', exact: true }).click()
  const calls = await page.evaluate(
    () =>
      (window as Window & { __connectorCalls?: { method: string; input?: unknown }[] })
        .__connectorCalls!,
  )
  const submission = calls.find((call) => call.method === 'submit')!.input as {
    agentTarget: ConnectorTarget
  }
  expect(submission.agentTarget.session_id).toBe('original-session')
  await page.evaluate(async () => {
    await window.yuki.connector.remove('fixture-native-instance')
    ;(window as Window & { __connectorAdvance?: (phase: string) => void }).__connectorAdvance!(
      'instance-removed',
    )
  })
  await expect(agent).toHaveCount(0)
  await page.evaluate(async () => {
    await window.yuki.connector.configure({
      id: 'fixture-native-instance',
      create: true,
      driver: 'codex',
      label: 'Explicitly recreated Agent',
    })
    ;(window as Window & { __connectorAdvance?: (phase: string) => void }).__connectorAdvance!(
      'instance-recreated',
    )
  })
  await expect(agent).toHaveValue('')
  await agent.selectOption('fixture-server-instance')
  await expect(session).toHaveValue('')
  await writeFile(
    test.info().outputPath('original-session-after-unknown-admission.json'),
    JSON.stringify(
      {
        evidence: 'component fixture; no real Connector or network',
        after,
        submitted: submission.agentTarget,
        afterExplicitRemoval: {
          instance: await agent.inputValue(),
          session: await session.inputValue(),
        },
      },
      null,
      2,
    ),
  )
})

test('a changed local device does not inherit the original operation, draft or terminal control request', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=terminal-detail')
  await page.getByRole('switch', { name: '本機連接', exact: true }).click()
  await page.getByRole('button', { name: '新增 Agent', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '新增本機 Agent', exact: true })
  await editor.getByRole('button', { name: '尋找已安裝的 Codex', exact: true }).click()
  await editor.getByRole('button', { name: '儲存', exact: true }).click()
  await expect(editor).toBeHidden()
  await page.getByRole('button', { name: '顯示本機活動', exact: true }).click()
  const tabs = page.getByRole('tablist', { name: '這台電腦的活動', exact: true })
  const native = page.getByRole('tabpanel', { name: '原生 Agent 任務', exact: true })
  await native
    .getByRole('combobox', { name: '任務 Agent', exact: true })
    .selectOption('fixture-server-instance')
  await native.getByRole('button', { name: '讀取原生會話', exact: true }).click()
  await native
    .getByRole('combobox', { name: '原生會話', exact: true })
    .selectOption('original-session')
  await native.getByRole('button', { name: '查看原回執', exact: true }).click()
  await native.getByRole('button', { name: '更多進度', exact: true }).click()
  await page.evaluate(() =>
    (
      window as Window & {
        __connectorAdvance?: (phase: string) => void
      }
    ).__connectorAdvance!('permission'),
  )
  await native.getByRole('button', { name: 'accept', exact: true }).click()
  const receipt = await native.getByRole('status').filter({ hasText: '要求已交給' }).innerText()
  const originalRequest = receipt.match(/請求 (fixture-request-\d+)/)![1]!
  const draft = '只屬於原裝置與原任務的待送草稿'
  await native.getByRole('textbox', { name: '給原任務的要求', exact: true }).fill(draft)
  await expect(native.getByRole('button', { name: 'accept', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(native.getByRole('textbox', { name: '原生任務要求', exact: true })).toHaveValue(
    draft,
  )
  await tabs.getByRole('tab', { name: '終端執行', exact: true }).click()
  const terminals = page.getByRole('tabpanel', { name: '終端執行', exact: true })
  await terminals.getByRole('button', { name: '查看終端回執', exact: true }).click()
  await expect(terminals.locator('pre').filter({ hasText: 'hello' })).toBeVisible()
  await terminals.getByRole('button', { name: '停止執行', exact: true }).click()
  await expect(terminals.getByRole('button', { name: '查證停止', exact: true })).toBeVisible()
  const originalStop = await page.evaluate(
    () =>
      (
        window as Window & {
          __connectorCalls?: { method: string; input?: { request: string; run: string } }[]
        }
      ).__connectorCalls!.find((call) => call.method === 'controlTerminal')!.input!,
  )
  expect(originalStop.run).toBe('original-terminal')
  expect(originalStop.request).toMatch(/^[0-9a-f-]{36}$/)
  await page.screenshot({ path: test.info().outputPath('local-device-before-change.png') })
  await page.evaluate(() =>
    (
      window as Window & {
        __connectorAdvance?: (phase: string) => void
      }
    ).__connectorAdvance!('deviceChanged'),
  )
  await expect(tabs.getByRole('tab', { name: '原生 Agent 任務', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(native.getByRole('combobox', { name: '任務 Agent', exact: true })).toHaveValue(
    'fixture-changed-server-instance',
  )
  await expect(native.getByRole('textbox', { name: '原生任務要求', exact: true })).toHaveValue('')
  await expect(native.getByRole('combobox', { name: '原生會話', exact: true })).toHaveValue('')
  await expect(native.getByRole('option', { name: '原會話', exact: true })).toHaveCount(0)
  await expect(
    native.getByRole('heading', { name: '原操作 original-operation', exact: true }),
  ).toHaveCount(0)
  await expect(native.getByRole('button', { name: 'accept', exact: true })).toHaveCount(0)
  await expect(native.getByText('第一頁原進度', { exact: true })).toHaveCount(0)
  await expect(native.getByRole('status').filter({ hasText: originalRequest })).toHaveCount(0)
  await tabs.getByRole('tab', { name: '終端執行', exact: true }).click()
  await expect(terminals.getByRole('button', { name: '查看終端回執', exact: true })).toHaveCount(0)
  await expect(
    terminals.getByRole('heading', { name: '原終端執行 original-terminal', exact: true }),
  ).toHaveCount(0)
  await expect(terminals.locator('pre').filter({ hasText: 'hello' })).toHaveCount(0)
  for (const name of ['停止執行', '重送停止', '查證停止'])
    await expect(terminals.getByRole('button', { name, exact: true })).toHaveCount(0)
  await expect(terminals.getByRole('status').filter({ hasText: originalStop.request })).toHaveCount(
    0,
  )
  await page.screenshot({ path: test.info().outputPath('local-device-after-change.png') })
  await tabs.getByRole('tab', { name: '原生 Agent 任務', exact: true }).click()
  const newPrompt = '交給新裝置的獨立要求'
  await native.getByRole('textbox', { name: '原生任務要求', exact: true }).fill(newPrompt)
  await native.getByRole('button', { name: '請 Yuki 委派', exact: true }).click()
  const calls = await page.evaluate(
    () =>
      (
        window as Window & {
          __connectorCalls?: { method: string; input?: unknown }[]
        }
      ).__connectorCalls!,
  )
  const submissions = calls
    .filter((call) => call.method === 'submit')
    .map((call) => call.input as { text: string; agentTarget: ConnectorTarget })
  expect(submissions).toHaveLength(2)
  expect(submissions[0]!.agentTarget).toMatchObject({
    device_id: 'fixture-connector-device',
    instance_id: 'fixture-server-instance',
    session_id: 'original-session',
    operation_id: 'original-operation',
    permission_id: 'original-permission',
    intent: 'respond',
    option_id: 'accept',
  })
  expect(submissions[1]).toEqual({
    text: newPrompt,
    agentTarget: {
      device_id: 'fixture-changed-device',
      instance_id: 'fixture-changed-server-instance',
      intent: 'prompt',
    },
  })
  expect(
    calls.filter((call) => call.method === 'controlTerminal').map((call) => call.input),
  ).toEqual([originalStop])
  await writeFile(
    test.info().outputPath('local-device-identity-change.json'),
    JSON.stringify({ originalRequest, originalStop, draft, calls, submissions }, null, 2),
  )
})
