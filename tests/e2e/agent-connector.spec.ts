import { expect, test, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { resources } from '../../src/shared/locales'

async function installationDetails(page: Page) {
  for (const label of ['疑難排解', '進階：安裝與原有連接']) {
    const summary = page.getByText(label, { exact: true })
    if (!(await summary.locator('..').evaluate((node) => (node as HTMLDetailsElement).open)))
      await summary.click()
  }
}

async function localActivities(page: Page) {
  await page.getByRole('button', { name: '顯示本機活動', exact: true }).click()
  await expect(page.getByRole('tablist', { name: '這台電腦的活動', exact: true })).toBeVisible()
}

test('long original Agent names, paths and grouped controls wrap within wide and narrow content areas', async ({
  page,
}) => {
  for (const width of [1440, 960, 480]) {
    await page.setViewportSize({ width, height: 700 })
    await page.goto('http://127.0.0.1:4178/components.html?connector=long-layout')
    await installationDetails(page)
    await expect(page.getByRole('button', { name: '編輯', exact: true })).toBeVisible()
    expect(
      await page.locator('main').evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1)
    const rows = await page.locator('.meniscus-glass-settings-control').evaluateAll((nodes) =>
      nodes.map((node) => {
        const controls = node.getBoundingClientRect()
        const label = node.previousElementSibling! as HTMLElement
        const title = label.getBoundingClientRect()
        const row = node.parentElement!.getBoundingClientRect()
        return {
          left: Math.min(controls.x, title.x) - row.x,
          right: Math.max(controls.right, title.right) - row.right,
          clippedTitle: label.scrollWidth - label.clientWidth,
          overlap:
            controls.x < title.right && controls.y < title.bottom && title.y < controls.bottom,
        }
      }),
    )
    for (const row of rows) {
      expect(row.left).toBeGreaterThanOrEqual(-1)
      expect(row.right).toBeLessThanOrEqual(1)
      expect(row.overlap).toBe(false)
      expect(row.clippedTitle).toBeLessThanOrEqual(1)
    }
    await page.getByRole('button', { name: '編輯', exact: true }).click()
    const sheet = page.getByRole('dialog', { name: /^編輯 / })
    await expect(sheet).toBeInViewport()
    await expect(sheet.getByRole('combobox', { name: 'Agent 類型', exact: true })).toBeDisabled()
    await expect(sheet.locator('footer').getByRole('button')).toHaveText(['取消', '儲存'])
    await page.screenshot({ path: test.info().outputPath(`native-agent-wrap-${width}.png`) })
    await writeFile(
      test.info().outputPath(`native-agent-wrap-${width}.json`),
      JSON.stringify(
        {
          rows,
          sheet: await sheet.boundingBox(),
          requestedWidth: width,
        },
        null,
        2,
      ),
    )
  }
})

test('connector settings prepare a managed runtime, explicitly connect the current Yuki and control its local connection', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 650 })
  await page.goto('http://127.0.0.1:4178/components.html?connector=missing')
  const connect = page.getByRole('button', { name: '連接這台電腦', exact: true })
  await expect(connect).toBeDisabled()
  const name = page.getByRole('textbox', { name: '電腦名稱', exact: true })
  // The field is as wide as a computer's name usually is, not the bare width of its placeholder.
  expect(
    await name.evaluate(
      (node) => node.closest('.meniscus-glass-field')!.getBoundingClientRect().width,
    ),
  ).toBe(260)
  await name.fill('My work computer')
  await page.getByRole('checkbox', { name: '我允許這個 Yuki 連接這台電腦', exact: true }).check()
  await connect.click()
  await installationDetails(page)
  await expect(page.getByText('目前本人', { exact: true })).toBeVisible()
  await expect(page.getByRole('combobox', { name: '程式來源', exact: true })).toHaveCount(0)
  await expect(page.getByRole('switch', { name: '允許完整訪問本機' })).not.toBeChecked()
  await expect(page.getByRole('combobox', { name: '任務 Agent' })).toHaveCount(0)
  await expect(
    page.getByText(
      '隨 Desktop 啟動與結束；關閉視窗留在托盤時保持連接。已啟動任務的結果以原回執為準。',
    ),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: '移除所選安裝的使用者服務', exact: true }),
  ).toHaveCount(0)
  const service = page.getByRole('switch', { name: '本機連接', exact: true })
  await expect(service).toBeChecked()
  await service.click()
  await expect(service).not.toBeChecked()
  await expect(page.getByText('本機連接已停止', { exact: true })).toBeVisible()
  expect(
    await page.evaluate(
      () => (window as Window & { __connectorCalls?: unknown[] }).__connectorCalls,
    ),
  ).toEqual([
    {
      method: 'connect',
      input: { characterId: '00000000-0000-4000-8000-000000000001', label: 'My work computer' },
    },
    { method: 'service', input: 'start' },
    { method: 'service', input: 'stop' },
  ])
  expect(await page.locator('body').evaluate((body) => body.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  await page.screenshot({ path: test.info().outputPath('connector-720.png') })
})

test('advanced Connector installation and its dedicated one-time code use the current bridge inputs', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 650 })
  await page.goto('http://127.0.0.1:4178/components.html?connector=unpaired')
  await installationDetails(page)
  await page
    .getByRole('textbox', { name: '原 Python 絕對路徑', exact: true })
    .fill('/original/python')
  await page
    .getByRole('textbox', { name: '原資料目錄', exact: true })
    .fill('/original/connector-data')
  await page.getByRole('button', { name: '讀取並選用原安裝', exact: true }).click()
  await expect(page.getByText('/original/connector-data', { exact: true })).toBeVisible()
  await page.getByText('進階：手動專用授權碼', { exact: true }).click()
  const code = page.getByRole('textbox', { name: '手動 Connector 授權碼', exact: true })
  await expect(code).toHaveAttribute('type', 'password')
  await page
    .getByRole('textbox', { name: '手動 Connector 伺服器', exact: true })
    .fill('https://manual.example')
  await code.fill('component-only-dedicated-code')
  await page.getByRole('button', { name: '使用專用碼連接', exact: true }).click()
  await expect(code).toHaveCount(0)
  expect(
    await page.evaluate(
      () => (window as Window & { __connectorCalls?: unknown[] }).__connectorCalls,
    ),
  ).toEqual([
    {
      method: 'useInstallation',
      input: { executable: '/original/python', dataDirectory: '/original/connector-data' },
    },
    {
      method: 'pair',
      input: {
        server: 'https://manual.example',
        label: 'My computer',
        code: 'component-only-dedicated-code',
      },
    },
  ])
  expect(await page.locator('body').evaluate((body) => body.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
})

test('an existing independent installation is selected without pairing, upgrading or restarting its service', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=existing')
  await expect(page.getByRole('button', { name: '連接這台電腦', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '使用已有連接', exact: true }).click()
  await expect(page.getByText('Original Codex', { exact: false })).toBeVisible()
  await expect(page.getByRole('switch', { name: '本機連接', exact: true })).toHaveCount(0)
  await expect(page.getByText(/^獨立連接/)).toBeVisible()
  await expect(
    page.getByText('由原安裝管理，不隨 Desktop 啟停。改用隨附版本後，可交由 Desktop 管理。'),
  ).toBeVisible()
  await expect(page.getByText('執行中', { exact: true })).toBeVisible()
  await installationDetails(page)
  await expect(page.getByText('original-connector-device', { exact: true })).toBeVisible()
  expect(
    await page.evaluate(
      () => (window as unknown as Window & { __connectorCalls: unknown[] }).__connectorCalls,
    ),
  ).toEqual([
    {
      method: 'useInstallation',
      input: { executable: '/original/python', dataDirectory: '/original/data' },
    },
  ])
  await page.screenshot({ path: test.info().outputPath('independent-connector-readonly.png') })
})

test('an original connection no longer admitted by Yuki offers an explicit new connection without reusing its authorization', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=existing')
  await expect(page.getByRole('button', { name: '使用已有連接', exact: true })).toBeVisible()
  await page.evaluate(() => {
    const read = window.yuki.connector.state
    window.yuki.connector.state = async (id) => {
      const result = await read(id)
      if (!result.ok || result.value.available || !result.value.existing) return result
      return {
        ok: true,
        value: {
          ...result.value,
          existing: {
            ...result.value.existing,
            state: {
              ...result.value.existing.state,
              admission: {
                matched: false,
                connected: false,
                problem: 'connector_other_person',
              },
            },
          },
        },
      }
    }
    ;(window as Window & { __connectorAdvance?: (phase: string) => void }).__connectorAdvance!(
      'not-admitted',
    )
  })
  await page.getByRole('button', { name: '建立新連接', exact: true }).click()
  await expect(page.getByRole('button', { name: '連接這台電腦', exact: true })).toBeDisabled()
  await expect(
    page.getByRole('checkbox', { name: '我允許這個 Yuki 連接這台電腦', exact: true }),
  ).not.toBeChecked()
  expect(
    await page.evaluate(
      () => (window as Window & { __connectorCalls?: unknown[] }).__connectorCalls,
    ),
  ).toEqual([{ method: 'install', input: true }])
})

test('Claude uses the same connection flow and new or existing sessions do not require a chosen project', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=missing')
  await page.getByRole('checkbox', { name: '我允許這個 Yuki 連接這台電腦', exact: true }).check()
  await page.getByRole('button', { name: '連接這台電腦', exact: true }).click()
  await page.getByRole('button', { name: '新增 Agent', exact: true }).click()
  await page.getByRole('combobox', { name: 'Agent 類型', exact: true }).selectOption('claude')
  await page.getByRole('button', { name: '尋找已安裝的 Claude Code', exact: true }).click()
  await page.getByRole('button', { name: '儲存', exact: true }).click()
  await expect(page.getByText('Claude Code 程式已找到；登入與任務依原生結果確認')).toBeVisible()
  await expect(page.getByText('Claude 原生連線已建立')).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: '新增本機 Agent', exact: true })).toBeHidden()
  await localActivities(page)
  await page
    .getByRole('combobox', { name: '任務 Agent', exact: true })
    .selectOption('fixture-server-instance')
  await page.getByRole('textbox', { name: '原生任務要求', exact: true }).fill('請檢查目前狀態')
  await page.getByRole('button', { name: '請 Yuki 委派', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '原生任務要求', exact: true })).toHaveValue('')
  await page.getByText('工作位置（可選）', { exact: true }).click()
  await page.getByRole('textbox', { name: '本次任務工作位置', exact: true }).fill('/chosen/project')
  await page.getByRole('textbox', { name: '原生任務要求', exact: true }).fill('在指定位置檢查')
  await page.getByRole('button', { name: '請 Yuki 委派', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '原生任務要求', exact: true })).toHaveValue('')
  await page.getByRole('button', { name: '讀取原生會話', exact: true }).click()
  await page
    .getByRole('combobox', { name: '原生會話', exact: true })
    .selectOption('original-session')
  await page.getByRole('textbox', { name: '原生任務要求', exact: true }).fill('繼續原任務')
  await page.getByRole('button', { name: '請 Yuki 委派', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '原生任務要求', exact: true })).toHaveValue('')
  const calls = await page.evaluate(
    () =>
      (window as unknown as Window & { __connectorCalls: { method: string; input?: unknown }[] })
        .__connectorCalls,
  )
  expect(calls.find((call) => call.method === 'discover')?.input).toBe('claude')
  expect(calls.some((call) => call.method === 'diagnose')).toBe(false)
  expect(calls.find((call) => call.method === 'configure')?.input).toEqual({
    id: expect.any(String),
    create: true,
    candidateId: 'fixture-claude-one',
    driver: 'claude',
    label: '本機 Claude Code',
  })
  expect(calls.filter((call) => call.method === 'submit').map((call) => call.input)).toEqual([
    {
      text: '請檢查目前狀態',
      agentTarget: {
        device_id: 'fixture-connector-device',
        instance_id: 'fixture-server-instance',
        intent: 'prompt',
      },
    },
    {
      text: '在指定位置檢查',
      agentTarget: {
        device_id: 'fixture-connector-device',
        instance_id: 'fixture-server-instance',
        intent: 'prompt',
        cwd: '/chosen/project',
      },
    },
    {
      text: '繼續原任務',
      agentTarget: {
        device_id: 'fixture-connector-device',
        instance_id: 'fixture-server-instance',
        intent: 'prompt',
        session_id: 'original-session',
      },
    },
  ])
  await page.getByRole('button', { name: '顯示連接設定', exact: true }).click()
  await page.getByRole('button', { name: '編輯', exact: true }).click()
  await page.getByRole('button', { name: '檢查就緒', exact: true }).click()
  await expect(
    page.getByText('Claude Code 登入檢查完成；尚未執行模型任務。', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText('原生握手與帳戶檢查完成；尚未執行模型任務。', { exact: true }),
  ).toHaveCount(0)
})

// Component fixtures verify configuration/UI semantics, not a real native ACP handshake.
test('a generic ACP program is configured through the existing connection with exact ordered arguments', async ({
  page,
}) => {
  await page.setViewportSize({ width: 480, height: 760 })
  await page.goto('http://127.0.0.1:4178/components.html?connector=missing')
  await page.getByRole('checkbox', { name: '我允許這個 Yuki 連接這台電腦', exact: true }).check()
  await page.getByRole('button', { name: '連接這台電腦', exact: true }).click()
  await page.getByRole('button', { name: '新增 Agent', exact: true }).click()
  await page.getByRole('combobox', { name: 'Agent 類型', exact: true }).selectOption('acp')
  await expect(page.getByRole('button', { name: '尋找已安裝的 ACP', exact: true })).toHaveCount(0)
  await expect(page.getByText('進階：手動選擇原生程式', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '選擇程式', exact: true }).click()
  await page.getByRole('button', { name: '新增參數', exact: true }).click()
  await page.getByRole('textbox', { name: 'ACP 啟動參數 1', exact: true }).fill('--stdio')
  await page.getByRole('button', { name: '新增參數', exact: true }).click()
  await page.getByRole('textbox', { name: 'ACP 啟動參數 2', exact: true }).fill('含空格的值')
  await page.getByRole('button', { name: '新增參數', exact: true }).click()
  expect(
    await page.locator('main').evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBeLessThanOrEqual(1)
  await page.screenshot({ path: test.info().outputPath('acp-arguments-480.png') })
  await page.getByRole('button', { name: '儲存', exact: true }).click()
  await expect(page.getByText('ACP 原生連線已建立')).toBeVisible()
  const calls = await page.evaluate(
    () =>
      (
        window as Window & {
          __connectorCalls?: { method: string; input?: unknown; start?: boolean }[]
        }
      ).__connectorCalls!,
  )
  const configurations = calls.filter((call) => call.method === 'configure')
  expect(configurations).toEqual([
    {
      method: 'configure',
      input: {
        id: expect.any(String),
        create: true,
        command: 'C:\\Program Files\\ACP Agent\\agent.exe',
        driver: 'acp',
        label: '我的 Agent',
        args: ['--stdio', '含空格的值', ''],
      },
    },
  ])
  expect(
    calls.some((call) => ['discover', 'chooseProject', 'diagnose'].includes(call.method)),
  ).toBe(false)
  await page.getByRole('button', { name: '刪除 我的 Agent', exact: true }).click()
  await page
    .getByRole('dialog', { name: '刪除 Agent 設定？', exact: true })
    .getByRole('button', { name: '刪除設定', exact: true })
    .click()
  await expect(page.getByRole('button', { name: '刪除 我的 Agent', exact: true })).toHaveCount(0)
  const removed = await page.evaluate(
    () =>
      (window as Window & { __connectorCalls?: { method: string; input?: unknown }[] })
        .__connectorCalls!,
  )
  expect(removed.filter((call) => call.method === 'remove')).toEqual([
    { method: 'remove', input: (configurations[0]!.input as { id: string }).id },
  ])
  expect(removed.filter((call) => call.method === 'service')).toEqual(
    calls.filter((call) => call.method === 'service'),
  )
  await writeFile(test.info().outputPath('acp-arguments.json'), JSON.stringify({ calls }, null, 2))
})

test('editing an original ACP keeps omitted arguments and only changes arguments on explicit edits', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=acp-existing')
  await page.getByRole('switch', { name: '本機連接', exact: true }).click()
  await expect(page.getByRole('switch', { name: '本機連接', exact: true })).not.toBeChecked()
  await page.getByRole('button', { name: '編輯', exact: true }).click()
  await expect(page.getByRole('combobox', { name: 'Agent 類型', exact: true })).toHaveValue('acp')
  await expect(page.getByRole('textbox', { name: 'ACP 啟動參數 1', exact: true })).toHaveValue(
    '--stdio',
  )
  await expect(page.getByRole('textbox', { name: 'ACP 啟動參數 2', exact: true })).toHaveValue(
    '原參數 有空格',
  )
  await page.getByRole('textbox', { name: 'Agent 顯示名稱', exact: true }).fill('Same ACP renamed')
  await page.getByRole('button', { name: '儲存', exact: true }).click()
  await expect(page.getByRole('dialog', { name: /^編輯 / })).toBeHidden()
  await page.getByRole('button', { name: '編輯', exact: true }).click()
  await page.getByRole('textbox', { name: 'ACP 啟動參數 1', exact: true }).fill('--stdio=new')
  await page.getByRole('button', { name: '移除 ACP 啟動參數 3', exact: true }).click()
  await page.getByRole('button', { name: '儲存', exact: true }).click()
  await expect(page.getByRole('dialog', { name: /^編輯 / })).toBeHidden()
  await page.getByRole('button', { name: '編輯', exact: true }).click()
  await page.getByRole('button', { name: '移除 ACP 啟動參數 2', exact: true }).click()
  await page.getByRole('button', { name: '移除 ACP 啟動參數 1', exact: true }).click()
  await page.getByRole('button', { name: '儲存', exact: true }).click()
  await expect(page.getByRole('dialog', { name: /^編輯 / })).toBeHidden()
  await expect(page.getByRole('switch', { name: '本機連接', exact: true })).not.toBeChecked()
  const calls = await page.evaluate(
    () =>
      (
        window as Window & {
          __connectorCalls?: { method: string; input?: Record<string, unknown>; start?: boolean }[]
        }
      ).__connectorCalls!,
  )
  const saved = calls.filter((call) => call.method === 'configure')
  expect(saved).toHaveLength(3)
  expect(saved[0]!.input).toEqual({
    id: 'fixture-native-instance',
    create: false,
    label: 'Same ACP renamed',
  })
  expect(saved[1]!.input).toEqual({
    id: 'fixture-native-instance',
    create: false,
    args: ['--stdio=new', '原參數 有空格'],
  })
  expect(saved[2]!.input).toEqual({ id: 'fixture-native-instance', create: false, args: [] })
  expect(calls.some((call) => ['connect', 'pair'].includes(call.method))).toBe(false)
  expect(calls.filter((call) => call.method === 'service')).toEqual([
    { method: 'service', input: 'stop' },
  ])
})

test('a stopped independent connector can move to Desktop management while retaining its original identity and stopped state', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=existing-old-stopped')
  await installationDetails(page)
  await expect(page.getByText('0.3.1', { exact: true })).toBeVisible()
  await expect(page.getByRole('switch', { name: '允許完整訪問本機' })).toHaveCount(0)
  await expect(page.getByText('已停止', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '連接這台電腦', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '更新連接器，保留原資料', exact: true }).click()
  await expect(page.getByRole('switch', { name: '允許完整訪問本機' })).not.toBeChecked()
  await expect(page.getByRole('switch', { name: '本機連接', exact: true })).not.toBeChecked()
  await installationDetails(page)
  await expect(page.getByText('original-connector-device', { exact: true })).toBeVisible()
  await expect(page.getByText('/original/data', { exact: true })).toBeVisible()
  await expect(page.getByText(/0\.4\.0 · 協議 4/)).toBeVisible()
  expect(
    await page.evaluate(
      () => (window as Window & { __connectorCalls?: unknown[] }).__connectorCalls,
    ),
  ).toEqual([
    {
      method: 'useInstallation',
      input: { executable: '/original/python', dataDirectory: '/original/data' },
    },
    { method: 'adopt' },
  ])
})

test('multiple Codex installations require a real choice without requiring a project folder', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=multiple')
  await page.getByRole('checkbox', { name: '我允許這個 Yuki 連接這台電腦', exact: true }).check()
  await page.getByRole('button', { name: '連接這台電腦', exact: true }).click()
  await page.getByRole('button', { name: '新增 Agent', exact: true }).click()
  await page.getByRole('button', { name: '尋找已安裝的 Codex', exact: true }).click()
  const candidate = page.getByRole('combobox', { name: '程式來源', exact: true })
  await expect(candidate).toHaveValue('')
  await expect(page.getByRole('button', { name: '儲存', exact: true })).toBeDisabled()
  await candidate.selectOption('fixture-codex-two')
  await page.getByRole('button', { name: '儲存', exact: true }).click()
  expect(
    await page.evaluate(
      () => (window as Window & { __connectorCalls?: unknown[] }).__connectorCalls,
    ),
  ).toEqual([
    {
      method: 'connect',
      input: { characterId: '00000000-0000-4000-8000-000000000001', label: 'My computer' },
    },
    { method: 'service', input: 'start' },
    { method: 'discover', input: 'codex' },
    {
      method: 'configure',
      input: {
        id: expect.any(String),
        create: true,
        candidateId: 'fixture-codex-two',
        driver: 'codex',
        label: '本機 Codex',
      },
    },
  ])
  await localActivities(page)
  await expect(page.getByRole('combobox', { name: '任務 Agent', exact: true })).toHaveValue('')
  await page
    .getByRole('combobox', { name: '任務 Agent', exact: true })
    .selectOption('fixture-server-instance')
  await expect(page.getByRole('button', { name: '讀取原生會話', exact: true })).toBeEnabled()
})

test('a saved native instance keeps its real ID when catalog application is unconfirmed without restarting the Connector', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=service-failure')
  await page.getByRole('checkbox', { name: '我允許這個 Yuki 連接這台電腦', exact: true }).check()
  await page.getByRole('button', { name: '連接這台電腦', exact: true }).click()
  await expect(page.getByRole('switch', { name: '本機連接', exact: true })).toBeChecked()
  await page.getByRole('button', { name: '新增 Agent', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: '新增本機 Agent', exact: true })
  const label = '同步未確認時保留的 Codex 設定'
  await sheet.getByRole('textbox', { name: 'Agent 顯示名稱', exact: true }).fill(label)
  await sheet.getByRole('button', { name: '尋找已安裝的 Codex', exact: true }).click()
  await sheet.getByRole('button', { name: '儲存', exact: true }).click()
  await expect(sheet).toBeHidden()
  await expect(page.getByText(/設定已保存，尚未確認連線套用結果/)).toBeVisible()
  const persisted = await page.evaluate(async () => {
    const state = await window.yuki.connector.state('00000000-0000-4000-8000-000000000001')
    if (!state.ok || !state.value.available) throw Error('Expected the saved local installation')
    return state.value
  })
  expect(persisted.instances).toHaveLength(1)
  expect(persisted.instances[0]).toMatchObject({ id: expect.any(String), label, driver: 'codex' })
  expect(persisted.running).toBe(true)
  await page.getByRole('button', { name: '編輯', exact: true }).click()
  const editing = page.getByRole('dialog', { name: `編輯 ${label}`, exact: true })
  await expect(editing.getByRole('textbox', { name: 'Agent 顯示名稱', exact: true })).toHaveValue(
    label,
  )
  await expect(editing.getByRole('combobox', { name: 'Agent 類型', exact: true })).toBeDisabled()
  await editing.getByRole('button', { name: '儲存', exact: true }).click()
  await expect(editing).toBeHidden()
  await expect(page.getByRole('switch', { name: '本機連接', exact: true })).toBeChecked()
  await expect(page.getByText('Codex 原生連線已建立')).toBeVisible()
  const calls = await page.evaluate(
    () =>
      (
        window as Window & {
          __connectorCalls?: { method: string; input?: { id?: string }; start?: boolean }[]
        }
      ).__connectorCalls!,
  )
  const configurations = calls.filter((call) => call.method === 'configure')
  const ids = configurations.map((call) => call.input?.id)
  expect(ids).toHaveLength(2)
  expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/)
  expect(ids[1]).toBe(ids[0])
  expect(ids[0]).toBe(persisted.instances[0]!.id)
  expect(calls.filter((call) => call.method === 'service')).toEqual([
    { method: 'service', input: 'start' },
  ])
  expect(calls.filter((call) => call.method === 'connect')).toHaveLength(1)
  await writeFile(
    test.info().outputPath('saved-native-catalog-failure.json'),
    JSON.stringify({ persisted, calls }, null, 2),
  )
})

// A server can add a new protocol without dropping the one this connector speaks.
test('connector protocol diagnostics accept the lower bound of the server range', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=protocol-range')
  await installationDetails(page)
  await expect(page.getByRole('switch', { name: '本機連接', exact: true })).toBeEnabled()
  expect(await page.getByText('請更新 Yuki Desktop 與隨附連接器', { exact: false }).count()).toBe(0)
  await expect(page.getByText('4–5', { exact: true })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('connector-range.png'), fullPage: true })
})

for (const [mode, message] of [
  ['protocol-connector', '請更新 Yuki Desktop 與隨附連接器'],
  ['protocol-server', '請更新 Yuki 伺服器以支援協議 4'],
  ['protocol-unknown', '尚未提供；可更新 Yuki 後重新開啟設定。'],
] as const) {
  test(`connector protocol diagnostics identify the update target without blocking existing settings (${mode})`, async ({
    page,
  }) => {
    await page.goto(`http://127.0.0.1:4178/components.html?connector=${mode}`)
    if (mode === 'protocol-unknown') await installationDetails(page)
    await expect(page.getByText(message, { exact: false }).first()).toBeVisible()
    await expect(page.getByRole('switch', { name: '本機連接', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: '編輯', exact: true }).click()
    await expect(page.getByRole('button', { name: '儲存', exact: true })).toBeEnabled()
    expect(
      await page.evaluate(
        () => (window as Window & { __connectorCalls?: unknown[] }).__connectorCalls,
      ),
    ).toEqual([])
  })
}

test('connector supervision shows revoked authorization, the last exit and restarts, and exports diagnostics', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=supervision-revoked')
  const status = page.getByRole('heading', { name: '狀態', exact: true }).locator('..')
  await expect(status.getByText('授權已撤銷', { exact: true }).first()).toBeVisible()
  await expect(page.getByText(/授權已撤銷：伺服器拒絕了這台電腦的連接器憑據（/)).toBeVisible()
  await expect(status.getByText('結束代碼 1', { exact: true })).toBeVisible()
  await expect(status.getByText('2 次', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '匯出診斷', exact: true }).click()
  await expect(page.getByText('連接器診斷已匯出。', { exact: true })).toBeVisible()
  expect(
    await page.evaluate(
      () => (window as Window & { __connectorCalls?: unknown[] }).__connectorCalls,
    ),
  ).toEqual([{ method: 'exportDiagnostics' }])
  await page.screenshot({
    path: test.info().outputPath('connector-supervision-settings.png'),
    fullPage: true,
  })
  await page.getByRole('button', { name: '顯示本機活動', exact: true }).click()
  await expect(page.getByText(/授權已撤銷：伺服器拒絕了這台電腦的連接器憑據。已保存/)).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('connector-supervision-revoked.png') })

  await page.goto('http://127.0.0.1:4178/components.html?connector=supervision-restarting')
  await expect(page.getByRole('switch', { name: '本機連接', exact: true })).toBeChecked()
  await expect(status.getByText('連接器重新啟動中', { exact: true })).toBeVisible()
  await expect(status.getByText('等待重新啟動', { exact: true })).toBeVisible()
  await expect(status.getByText('訊號 SIGKILL', { exact: true })).toBeVisible()
  await expect(status.getByText('3 次', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '顯示本機活動', exact: true }).click()
  await expect(page.getByText(/正在重新啟動（已重新啟動 3 次）/)).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('connector-supervision-restarting.png') })
})

test('native readiness remains distinct from a running local connection and an online server', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=native-unavailable')
  await expect(page.getByRole('switch', { name: '本機連接', exact: true })).toBeChecked()
  const status = page.getByRole('heading', { name: '狀態', exact: true }).locator('..')
  await expect(status.getByText('已連線', { exact: true })).toBeVisible()
  await expect(page.getByText(/尚未就緒：請先在原生 Agent 完成登入/)).toBeVisible()
  await page.getByRole('button', { name: '編輯', exact: true }).click()
  await page.getByRole('button', { name: '檢查就緒', exact: true }).click()
  await expect(
    page.getByText('請先在原生 Agent 完成登入，再重新檢查。', { exact: true }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: '開啟程式位置', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await page.evaluate(async () => {
    const state = await window.yuki.connector.state('00000000-0000-4000-8000-000000000001')
    if (!state.ok || !state.value.available) throw Error('Expected the existing local installation')
    window.yuki.connector.state = async () => ({
      ok: true,
      value: {
        ...state.value,
        admission: { matched: null, connected: false, problem: 'transport_unknown' },
      },
    })
    ;(window as Window & { __connectorAdvance?: (phase: string) => void }).__connectorAdvance!(
      'server-unreachable',
    )
  })
  await expect(page.getByRole('status').filter({ hasText: '伺服器接納尚未確認：' })).toContainText(
    '無法取得伺服器回應。',
  )
  await expect(page.getByRole('status').filter({ hasText: '伺服器接納尚未確認：' })).toContainText(
    '本機內容已保留。',
  )
  await expect(page.getByRole('status').filter({ hasText: '伺服器接納尚未確認：' })).toContainText(
    '本機連接仍可管理。',
  )
  await installationDetails(page)
  await expect(page.getByText('尚未確認目前本人', { exact: true })).toBeVisible()
  await expect(page.getByText('transport_unknown', { exact: false })).toHaveCount(0)
  await expect(page.getByText('目前的 Yuki 未接納原連接，原身份與回執會保留。')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '建立新連接', exact: true })).toHaveCount(0)
  await expect(page.getByRole('switch', { name: '本機連接', exact: true })).toBeEnabled()
  await expect(page.getByRole('button', { name: '重新讀取狀態', exact: true })).toHaveCount(0)
})

async function addAcpAgent(page: Page) {
  await page.goto('http://127.0.0.1:4178/components.html?connector=missing')
  await page.getByRole('checkbox', { name: '我允許這個 Yuki 連接這台電腦', exact: true }).check()
  await page.getByRole('button', { name: '連接這台電腦', exact: true }).click()
  await page.getByRole('button', { name: '新增 Agent', exact: true }).click()
  await page.getByRole('combobox', { name: 'Agent 類型', exact: true }).selectOption('acp')
}

async function configured(page: Page) {
  const calls = await page.evaluate(
    () =>
      (window as unknown as Window & { __connectorCalls: { method: string; input?: unknown }[] })
        .__connectorCalls,
  )
  expect(calls.find((call) => call.method === 'discover')?.input).toBe('acp')
  return calls.find((call) => call.method === 'configure')?.input
}

test('finding an ACP agent fills its program, ACP arguments and name', async ({ page }) => {
  await addAcpAgent(page)
  await page.getByRole('button', { name: '尋找本機 ACP Agent', exact: true }).click()
  await expect(
    page.getByText('Antigravity · Homebrew · /opt/homebrew/bin/agy', { exact: true }),
  ).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Agent 顯示名稱', exact: true })).toHaveValue(
    'Antigravity',
  )
  await expect(page.getByRole('textbox', { name: 'ACP 啟動參數 1', exact: true })).toHaveValue(
    'acp',
  )
  await expect(page.getByText(/讓程式進入 ACP 模式的參數/)).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('acp-discovery-found.png') })
  await page.getByRole('button', { name: '儲存', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '新增本機 Agent', exact: true })).toBeHidden()
  expect(await configured(page)).toEqual({
    id: expect.any(String),
    create: true,
    candidateId: 'fixture-acp-agy',
    driver: 'acp',
    args: ['acp'],
    label: 'Antigravity',
  })
})

test('a chosen name and edited arguments survive ACP discovery', async ({ page }) => {
  await addAcpAgent(page)
  await page.getByRole('textbox', { name: 'Agent 顯示名稱', exact: true }).fill('我的 agy')
  await page.getByRole('button', { name: '尋找本機 ACP Agent', exact: true }).click()
  await expect(page.getByRole('textbox', { name: 'Agent 顯示名稱', exact: true })).toHaveValue(
    '我的 agy',
  )
  await page.getByRole('button', { name: '新增參數', exact: true }).click()
  await page.getByRole('textbox', { name: 'ACP 啟動參數 2', exact: true }).fill('--sandbox')
  await page.getByRole('button', { name: '儲存', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '新增本機 Agent', exact: true })).toBeHidden()
  expect(await configured(page)).toMatchObject({
    candidateId: 'fixture-acp-agy',
    args: ['acp', '--sandbox'],
    label: '我的 agy',
  })
})

test('the ACP readiness check reports a handshake, not a sign-in', async ({ page }) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=acp-existing')
  await page.getByRole('button', { name: '編輯', exact: true }).click()
  await page.getByRole('button', { name: '檢查就緒', exact: true }).click()
  await expect(
    page.getByText(
      'ACP 握手成功：Antigravity ACP Server 1.5.14，協定 v1。只檢查了握手，不代表已登入；尚未執行模型任務。',
      { exact: true },
    ),
  ).toBeVisible()
  await expect(
    page.getByText('原生握手與帳戶檢查完成；尚未執行模型任務。', { exact: true }),
  ).toHaveCount(0)
})

test('a previously authorized namespace continues discovery without another consent gate', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=paired')
  await expect(
    page.getByRole('checkbox', { name: '我允許這個 Yuki 連接這台電腦', exact: true }),
  ).toHaveCount(0)
  await expect(page.getByRole('button', { name: '連接這台電腦', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '新增 Agent', exact: true }).click()
  await page.getByRole('button', { name: '尋找已安裝的 Codex', exact: true }).click()
  await expect(page.getByRole('button', { name: '儲存', exact: true })).toBeEnabled()
})

test('a computer without Agent instances exposes local full access and original terminal receipts', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=terminal-detail')
  const access = page.getByRole('switch', { name: '允許完整訪問本機' })
  await expect(access).not.toBeChecked()
  await expect(page.getByText(/雲端目錄同步尚未確認/)).toHaveCount(0)
  await access.click()
  await expect(access).toBeChecked()
  await access.click()
  await expect(access).not.toBeChecked()
  await expect(page.getByText(/雲端目錄同步尚未確認/)).toBeVisible()
  await localActivities(page)
  await expect(page.getByRole('combobox', { name: '任務 Agent' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '查看原回執', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '查看原回執', exact: true }).click()
  // 7: the original receipt opens as a dialog over the list, and closing it returns to the list.
  const operation = page.getByRole('dialog', { name: '原操作 original-operation', exact: true })
  await expect(operation.getByText('第一頁原進度', { exact: true })).toBeVisible()
  await operation.getByRole('button', { name: '關閉', exact: true }).click()
  await expect(operation).toHaveCount(0)
  await expect(page.getByRole('button', { name: '查看原回執', exact: true })).toBeFocused()
  await page.getByRole('tab', { name: '終端執行', exact: true }).click()
  await page.getByRole('button', { name: '查看終端回執', exact: true }).click()
  await expect(
    page.getByRole('dialog', { name: '原終端執行 original-terminal', exact: true }),
  ).toBeVisible()
  await expect(page.locator('pre').filter({ hasText: 'hello' })).toBeVisible()
  await page.getByRole('button', { name: '更多輸出', exact: true }).click()
  await expect(page.locator('pre').filter({ hasText: 'hello' })).toContainText('done')
  await expect(page.getByText('狀態：exited · 退出碼 0', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '停止執行', exact: true }).click()
  await expect(
    page.getByRole('status').filter({ hasText: '結果尚未確認，請查證原請求。' }),
  ).toBeVisible()
  await page.getByRole('button', { name: '重送停止', exact: true }).click()
  await page.getByRole('button', { name: '查證停止', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: '原回執 completed' })).toBeVisible()
  const calls = await page.evaluate(
    () =>
      (window as Window & { __connectorCalls?: { method: string; input?: unknown }[] })
        .__connectorCalls!,
  )
  expect(calls.filter((call) => call.method === 'fullAccess').map((call) => call.input)).toEqual([
    { enabled: true, id: '00000000-0000-4000-8000-000000000001' },
    { enabled: false, id: '00000000-0000-4000-8000-000000000001' },
  ])
  const stop = calls.find((call) => call.method === 'controlTerminal')!.input as {
    request: string
    run: string
  }
  expect(calls.filter((call) => call.method === 'controlTerminal')).toHaveLength(2)
  expect(
    calls
      .filter((call) => call.method === 'controlTerminal')
      .every((call) => (call.input as { request: string }).request === stop.request),
  ).toBe(true)
  expect(calls.find((call) => call.method === 'terminalControl')!.input).toEqual({
    run: 'original-terminal',
    request: stop.request,
  })
  expect(calls.some((call) => ['configure', 'discover', 'service'].includes(call.method))).toBe(
    false,
  )
  await writeFile(
    test.info().outputPath('local-terminal-original-request.json'),
    JSON.stringify({ calls, stop }, null, 2),
  )
  await page.evaluate(() => {
    const read = window.yuki.connector.terminal
    window.yuki.connector.terminal = async (...args) => {
      const result = await read(...args)
      return result.ok
        ? {
            ok: true,
            value: {
              ...result.value,
              status: 'succeeded',
              pending: false,
              output: undefined,
              output_unavailable: true,
            },
          }
        : result
    }
  })
  await page
    .getByRole('dialog', { name: '原終端執行 original-terminal', exact: true })
    .getByRole('button', { name: '重新整理', exact: true })
    .click()
  await expect(
    page.getByText('原執行狀態已保留，當前無法讀取本機輸出。', { exact: true }),
  ).toBeVisible()
  await expect(page.getByText('狀態：succeeded · 退出碼 0', { exact: true })).toBeVisible()
})

test('original Agent directory hides private records when its current authority is lost', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=operation-detail')
  await localActivities(page)
  await expect(page.getByRole('button', { name: '查看原回執', exact: true })).toBeVisible()
  await page.evaluate(() => {
    window.yuki.connector.operations = async () => ({ ok: false, code: 'unauthenticated' })
  })
  await page.getByRole('button', { name: '重新整理', exact: true }).click()
  await expect(page.getByText('原操作目錄暫時無法讀取。', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '查看原回執', exact: true })).toHaveCount(0)
  await expect(page.getByText('Work — · running', { exact: true })).toHaveCount(0)
})

test('terminal directory hides cached records and pagination when its current authority is lost', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=terminal-detail')
  await localActivities(page)
  await page.getByRole('tab', { name: '終端執行', exact: true }).click()
  await page.evaluate(() => {
    const read = window.yuki.connector.terminals
    window.yuki.connector.terminals = async (...args) => {
      const result = await read(...args)
      return result.ok
        ? { ok: true, value: { ...result.value, next_cursor: 'original-private-next' } }
        : result
    }
  })
  await page.getByRole('button', { name: '重新整理', exact: true }).click()
  await expect(page.getByRole('button', { name: '更多終端任務', exact: true })).toBeVisible()
  await page.evaluate(() => {
    window.yuki.connector.terminals = async () => ({ ok: false, code: 'unauthenticated' })
  })
  await page.getByRole('button', { name: '重新整理', exact: true }).click()
  await expect(page.getByText('終端目錄暫時無法讀取。', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '查看終端回執', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '更多終端任務', exact: true })).toHaveCount(0)
  await expect(page.getByText('Write-Output hello', { exact: true })).toHaveCount(0)
})

test('an opened original receipt receives a late permission and terminal result while retaining both loaded event pages', async ({
  page,
}) => {
  await page.goto('http://127.0.0.1:4178/components.html?connector=operation-detail')
  await localActivities(page)
  expect(
    await page.evaluate(
      () =>
        (window as Window & { __connectorOperationReads?: unknown[] }).__connectorOperationReads,
    ),
  ).toEqual([])
  await page.getByRole('button', { name: '查看原回執', exact: true }).click()
  await expect(page.getByText('第一頁原進度', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '更多進度', exact: true }).click()
  await expect(page.getByText('第二頁原進度', { exact: true })).toBeVisible()
  await page.evaluate(() =>
    (window as Window & { __connectorAdvance?: (phase: string, emit?: boolean) => void })
      .__connectorAdvance!('permission'),
  )
  await expect(page.getByText('原任務的遲到權限要求', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'accept', exact: true })).toBeVisible()
  await expect(page.getByText('第一頁原進度', { exact: true })).toHaveCount(1)
  await expect(page.getByText('第二頁原進度', { exact: true })).toHaveCount(1)
  await page.evaluate(() =>
    (window as Window & { __connectorAdvance?: (phase: string, emit?: boolean) => void })
      .__connectorAdvance!('terminal', false),
  )
  await page
    .getByRole('dialog', { name: '原操作 original-operation', exact: true })
    .getByRole('button', { name: '重新整理', exact: true })
    .click()
  await expect(page.getByText('原任務的真終態結果', { exact: true })).toBeVisible()
  await expect(page.getByText('第一頁原進度', { exact: true })).toHaveCount(1)
  await expect(page.getByText('第二頁原進度', { exact: true })).toHaveCount(1)
  const reads = await page.evaluate(
    () =>
      (window as Window & { __connectorOperationReads?: { id: string; cursor: number }[] })
        .__connectorOperationReads,
  )
  expect(reads?.every((read) => read.id === 'original-operation')).toBe(true)
  expect(reads?.some((read) => read.cursor === 200)).toBe(true)
})

/*
 * Owner control on 「這台電腦」 and the macOS permission panel (Yuki task book 2026-11-09 §5.5
 * items 4–5, §5.7 permissions, §7.4 D1/D8–D10), written before the code:
 *
 * U1 Yuki operating the computer or the browser is not shown, or shows without 「停止」; the
 *    computer line still says the owner's input stops Yuki instead of that Yuki pauses while the
 *    owner uses the computer and continues after they stop.
 * U2 「停止」 does not ask the bridge for `owner`, or the page keeps saying Yuki is operating.
 * U3 A stop is shown with any reason other than 「停止」 (the owner's own input never stops Yuki),
 *    or a Connector report arrives only after a manual reload instead of with the report.
 * U4 「繼續」 does not ask for `none`, or a stopped page still offers 「停止」.
 * U5 An old Connector (no holder, activity or permission facts) shows any of this UI.
 * U6 macOS screen recording/accessibility status is missing, a granted permission still offers a
 *    settings button, or the button does not name the pane to open.
 * U7 A Windows Connector shows the macOS permission panel (its owner control still shows).
 * U8 (Yuki computer-use 3b, W23) One window operated in the background says the owner's input
 *    pauses Yuki everywhere, or does not say the cursor is untouched; it loses 「停止」.
 */
test('the local computer page shows Yuki operating, a stop from 停止, and 停止/繼續', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 650 })
  await page.goto('http://127.0.0.1:4178/components.html?connector=control-operating&view=local')
  const calls = () =>
    page.evaluate(() => (window as Window & { __connectorCalls?: unknown[] }).__connectorCalls)
  const report = (supervision: object) =>
    page.evaluate(
      (value) =>
        (window as Window & { __connectorReport?: (value: object) => void }).__connectorReport!(
          value,
        ),
      supervision,
    )
  await expect(
    page.getByText('Yuki 正在操作電腦；你操作時它會暫停，停手後繼續。', { exact: false }),
  ).toBeVisible()
  await expect(page.getByText(/叫停/)).toHaveCount(0)
  await expect(page.getByRole('button', { name: '繼續', exact: true })).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('control-operating.png') })
  // U8: one window in the background.
  await report({ activity: { tool: 'computer', background: true } })
  await expect(
    page.getByText('Yuki 正在背景操作一個視窗，不動你的滑鼠和前台視窗', { exact: false }),
  ).toBeVisible()
  await expect(page.getByText('停手後繼續', { exact: false })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '停止', exact: true })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('control-background.png') })
  await report({ activity: { tool: 'browser', background: false } })
  await expect(page.getByText('Yuki 正在操作瀏覽器', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: '停止', exact: true }).click()
  await expect(page.getByText('已按「停止」叫停。', { exact: false })).toBeVisible()
  await expect(page.getByText('Yuki 正在操作', { exact: false })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '停止', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '繼續', exact: true }).click()
  await expect(page.getByText('Yuki 正在操作瀏覽器', { exact: false })).toBeVisible()
  // The page follows the Connector's report (its answer to a 「停止」 from the tray).
  await report({
    control: { holder: 'owner', since: '2026-11-10T01:00:05.000Z', reason: 'desktop' },
  })
  await expect(page.getByText('已按「停止」叫停。', { exact: false })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('control-stopped.png') })
  // Yuki resumed after the owner said so in chat; with no recent activity the page is quiet.
  await report({
    control: { holder: 'none', since: '2026-11-10T01:01:00.000Z', reason: 'resume' },
    activity: undefined,
  })
  await expect(page.getByText(/已叫停|Yuki 正在操作/)).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^(停止|繼續)$/ })).toHaveCount(0)
  expect(await calls()).toEqual([
    { method: 'control', input: 'owner' },
    { method: 'control', input: 'none' },
  ])
  await writeFile(
    test.info().outputPath('control.json'),
    JSON.stringify({ calls: await calls() }, null, 2),
  )
})

test('macOS permissions show the Connector preflight and open the matching System Settings pane', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 650 })
  await page.goto('http://127.0.0.1:4178/components.html?connector=control-operating')
  await expect(page.getByText('螢幕錄製', { exact: false }).first()).toBeVisible()
  await expect(page.getByText('輔助使用', { exact: false }).first()).toBeVisible()
  await expect(page.getByText('未允許', { exact: true })).toHaveCount(1)
  await expect(page.getByText('已允許', { exact: true })).toHaveCount(1)
  // Only the missing permission offers its pane.
  await page.getByRole('button', { name: '打開系統設定', exact: true }).click()
  expect(
    await page.evaluate(
      () => (window as Window & { __connectorCalls?: unknown[] }).__connectorCalls,
    ),
  ).toEqual([{ method: 'permissionSettings', input: 'screen' }])
  await page.screenshot({
    path: test.info().outputPath('connector-permissions.png'),
    fullPage: true,
  })
})

test('an old Connector shows no owner-control or permission UI, and Windows has no permission panel', async ({
  page,
}) => {
  for (const mode of ['control-old', 'control-windows']) {
    await page.goto(`http://127.0.0.1:4178/components.html?connector=${mode}`)
    await expect(page.getByRole('switch', { name: '允許完整訪問本機', exact: true })).toBeVisible()
    await expect(page.getByText(/螢幕錄製|輔助使用/)).toHaveCount(0)
    await page.getByRole('button', { name: '顯示本機活動', exact: true }).click()
    await expect(page.getByRole('tablist', { name: '這台電腦的活動', exact: true })).toBeVisible()
    if (mode === 'control-old') {
      await expect(page.getByText(/已叫停|Yuki 正在操作/)).toHaveCount(0)
      await expect(page.getByRole('button', { name: /^(停止|繼續)$/ })).toHaveCount(0)
    } else {
      await expect(page.getByText('Yuki 正在操作電腦', { exact: false })).toBeVisible()
      await expect(page.getByRole('button', { name: '停止', exact: true })).toBeVisible()
    }
    await page.screenshot({ path: test.info().outputPath(`${mode}.png`) })
  }
})

/*
 * Connector 0.7 for the computer-use contract (task book 2026-11-15 §9–10), failure cases written
 * before the code:
 * O1 The 這台電腦 page says nothing while the running Connector is older than the bundled one, so
 *    Yuki's newer screen actions fail as connector_outdated without the person knowing why.
 * O2 The page names the wrong versions, or leads anywhere but Settings' 「更新連接器，保留原資料」.
 * O3 The update re-pairs or drops the original device instead of keeping it.
 * O4 The copy is missing in zh-Hans or English, or loses contrast in the dark appearance.
 */
test('an older running Connector is named on 這台電腦 and updated in Settings keeping its identity', async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 650 })
  await page.goto('http://127.0.0.1:4178/components.html?connector=control-outdated&view=local')
  const local = page.locator('[data-fixture-view="local"]')
  for (const language of ['zh-Hant', 'zh-Hans', 'en'] as const) {
    const words = resources[language].connector
    await page.evaluate((language) => {
      ;(window as Window & { __applyLanguage?: (value: string) => void }).__applyLanguage!(language)
    }, language)
    const banner = local.getByText(
      words.local.updateForComputer
        .replace('{{current}}', '0.6.2')
        .replace('{{bundled}}', '0.7.0')
        .replace('{{name}}', 'Fixture Yuki'),
      { exact: false },
    )
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme)
      await expect(banner).toBeVisible()
      await page.screenshot({
        path: test.info().outputPath(`connector-outdated-local-${language}-${theme}.png`),
      })
    }
  }
  await page.evaluate(() => {
    ;(window as Window & { __applyLanguage?: (value: string) => void }).__applyLanguage!('zh-Hant')
    document.documentElement.dataset.theme = 'light'
  })
  await local.getByRole('button', { name: '前往更新', exact: true }).click()
  const settings = page.locator('[data-fixture-view="settings"]')
  await expect(settings.getByText('需要更新', { exact: true })).toBeVisible()
  await expect(
    settings.getByText('目前連接器 0.6.2，桌面隨附 0.7.0。', { exact: false }),
  ).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('connector-outdated-settings.png') })
  await settings.getByRole('button', { name: '更新連接器，保留原資料', exact: true }).click()
  await expect(settings.getByText('需要更新', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '顯示本機活動', exact: true }).click()
  await expect(local.getByText(/連接器是 0\.6\.2/)).toHaveCount(0)
  const calls = await page.evaluate(
    () => (window as Window & { __connectorCalls?: unknown[] }).__connectorCalls,
  )
  expect(calls).toEqual([{ method: 'install' }])
  await writeFile(test.info().outputPath('connector-outdated.json'), JSON.stringify({ calls }))
})
