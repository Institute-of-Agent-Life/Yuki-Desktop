import { activeCharacterName } from '../fixtures/active-character'
import { captureViewport, contentSize } from '../fixtures/visual'
import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { currentConnection, pairUI, yukiFixture } from '../fixtures/backend'
import { chooseTransparency } from '../fixtures/transparency'
import { category } from '../fixtures/navigation'

test('actual settings paths retain native preferences, timezone, notifications and private diagnostic export', async () => {
  test.setTimeout(120000)
  const rig = await yukiFixture()
  let app = await rig.launch('settings'),
    success = false
  try {
    let page = await app.firstWindow()
    const exportPath = join(rig.root, 'diagnostics.json')
    await app.evaluate(({ app, dialog }, path) => {
      const state = globalThis as typeof globalThis & {
        login: { requested: boolean; approved: boolean; sets: boolean[] }
        diagnosticToken?: string
      }
      state.login = { requested: false, approved: false, sets: [] }
      app.getLoginItemSettings = () => ({
        openAtLogin: state.login.requested,
        status: state.login.requested && !state.login.approved ? 'requires-approval' : 'enabled',
        openAsHidden: false,
        wasOpenedAtLogin: false,
        wasOpenedAsHidden: false,
        restoreState: false,
        executableWillLaunchAtLogin: state.login.requested && state.login.approved,
        launchItems: [],
      })
      app.setLoginItemSettings = (options) => {
        state.login.requested = !!options.openAtLogin
        state.login.sets.push(!!options.openAtLogin)
      }
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
      const original = globalThis.fetch
      globalThis.fetch = (input, init) => {
        const bearer = (init?.headers as Record<string, string> | undefined)?.Authorization
        if (bearer) state.diagnosticToken = bearer.replace(/^Bearer /, '')
        return original(input, init)
      }
    }, exportPath)
    await pairUI(page, rig.base, await rig.code())
    const platform = await page.evaluate(async () => (await window.yuki.boot()).platform)
    const trayLabel = `關閉視窗後保留在${platform === 'darwin' ? '選單列' : '系統匣'}`
    const modEnter = platform === 'darwin' ? '⌘ Enter' : 'Ctrl Enter'
    const enterHint = platform === 'darwin' ? '↩ 送出 · ⇧↩ 換行' : 'Enter 送出 · Shift+Enter 換行'
    const modifierHint = platform === 'darwin' ? '⌘↩ 送出' : 'Ctrl+Enter 送出'
    const privateText = '這是診斷檔不得包含的原訊息 /private/project/source-secret.md'
    const composer = page.getByRole('textbox', {
      name: `和 ${await activeCharacterName(page)} 說點什麼`,
    })
    await expect(page.getByText(enterHint, { exact: true })).toBeVisible()
    await composer.fill(privateText)
    await composer.press('Enter')
    await expect(composer).toHaveValue('')
    await expect(page.getByText('Desktop reference reply', { exact: true })).toBeVisible()
    const cdp = await app.context().newCDPSession(page)
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' })
    const time = page.locator('article[aria-label="你的訊息"] time').first()
    const originalTimestamp = await time.getAttribute('datetime')
    const expectedTaipei = await page.evaluate(
      (timestamp) =>
        // Times follow the interface language (zh-Hant in E2E), not the machine's locale.
        new Date(timestamp!).toLocaleString('zh-Hant', {
          timeZone: 'Asia/Taipei',
          hour: '2-digit',
          minute: '2-digit',
        }),
      originalTimestamp,
    )
    await expect(time).toHaveText(expectedTaipei)
    await page.keyboard.press('ControlOrMeta+,')
    await expect(category(page, '一般')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByText(trayLabel)).toBeVisible()
    await expect(page.getByRole('switch', { name: trayLabel, exact: true })).toHaveAttribute(
      'aria-checked',
      'false',
    )
    await expect(page.getByRole('radio', { name: 'Enter', exact: true })).toBeChecked()
    await page.getByRole('radio', { name: modEnter, exact: true }).click()
    await expect(page.getByRole('radio', { name: modEnter, exact: true })).toBeChecked()
    const login = page.getByRole('switch', { name: '登入時開啟', exact: true })
    if (process.env.YUKI_DESKTOP_EXECUTABLE) {
      await login.click()
      await expect(login).toHaveAttribute('aria-checked', 'false')
      await expect(
        page.getByText('需要到系統的登入項目設定中核准。', { exact: true }),
      ).toBeVisible()
      await app.evaluate(() => {
        ;(globalThis as typeof globalThis & { login: { approved: boolean } }).login.approved = true
      })
      await page.getByRole('button', { name: '重新讀取登入設定', exact: true }).click()
      await expect(login).toHaveAttribute('aria-checked', 'true')
      await login.click()
      await expect(login).toHaveAttribute('aria-checked', 'false')
      expect(
        await app.evaluate(
          () => (globalThis as typeof globalThis & { login: { sets: boolean[] } }).login.sets,
        ),
      ).toEqual([true, false])
    } else await expect(login).toBeDisabled()
    await page.getByRole('combobox', { name: '時間顯示', exact: true }).selectOption('system')
    await category(page, '一般').focus()
    // meniscus-glass 0.2.0, as the Mac's sidebar does: the arrow keys move along the categories and
    // open the one they reach, the selection following the focus (no Enter).
    await page.keyboard.press('ArrowDown')
    await expect(category(page, '外觀')).toBeFocused()
    await expect(category(page, '外觀')).toHaveAttribute('aria-current', 'page')
    await expect(category(page, '一般')).not.toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('combobox', { name: '時間顯示', exact: true })).toHaveCount(0)
    await page.getByRole('radio', { name: '深色', exact: true }).click()
    // The conversation backdrop is chosen here and shown behind the glass at once.
    const backdrops = page.getByRole('radiogroup', { name: '對話背景', exact: true })
    // A new profile's conversation has no pattern (hig-audit.md decision 4): content is content.
    await expect(backdrops.getByRole('radio', { name: '無', exact: true })).toBeChecked()
    // 6 (全局透明磨砂 task book): the frost is the window's own choice; the backdrop is only a
    // pattern laid over the conversation, none, or a picture of one's own (saved-backdrops.spec.ts),
    // of which a new profile keeps none yet.
    expect(await backdrops.getByRole('radio').allInnerTexts()).toEqual([
      '無',
      '光線',
      '極光',
      '晚霞',
      '格線',
    ])
    await expect(backdrops.getByRole('button', { name: '加入圖片…', exact: true })).toBeVisible()
    const transparency = page.getByRole('slider', { name: '透明度', exact: true })
    await expect(transparency).toHaveAttribute('aria-valuenow', '70')
    await backdrops.getByRole('radio', { name: '極光', exact: true }).click()
    await expect(backdrops.getByRole('radio', { name: '極光', exact: true })).toBeChecked()
    await expect(page.locator('html')).toHaveAttribute('data-backdrop', 'aurora')
    await chooseTransparency(page, 0)
    await page.getByRole('switch', { name: '減少動態', exact: true }).click()
    await category(page, '通知').click()
    await page.getByRole('switch', { name: 'Yuki 主動傳來的訊息', exact: true }).click()
    await category(page, '更新').click()
    await expect(page.getByRole('heading', { name: '更新', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '返回', exact: true }).click()
    const expectedSystem = await page.evaluate(
      (timestamp) =>
        new Date(timestamp!).toLocaleString('zh-Hant', { hour: '2-digit', minute: '2-digit' }),
      originalTimestamp,
    )
    await expect(time).toHaveText(expectedSystem)
    expect(await time.getAttribute('datetime')).toBe(originalTimestamp)
    await expect(page.getByText(modifierHint, { exact: true })).toBeVisible()
    await page.keyboard.press('ControlOrMeta+,')
    await category(page, '進階').click()
    await page.getByRole('button', { name: '匯出…', exact: true }).click()
    await expect(page.getByText('診斷記錄已匯出。', { exact: true })).toBeVisible()
    const raw = await readFile(exportPath, 'utf8'),
      snapshot = JSON.parse(raw)
    expect(raw).not.toContain(privateText)
    expect(raw).not.toContain(rig.root)
    expect(snapshot.local.connections).toBe(1)
    expect(
      Object.values(snapshot.local.messages).reduce((sum: number, value) => sum + Number(value), 0),
    ).toBe(1)
    expect(
      await app.evaluate((_, summary) => {
        const secret = (globalThis as typeof globalThis & { diagnosticToken?: string })
          .diagnosticToken
        if (!secret) throw Error('test did not observe the actual credential')
        return !summary.includes(secret)
      }, raw),
    ).toBe(true)
    await page.getByRole('button', { name: '返回', exact: true }).click()
    const keyboardText = '用平台對應的修飾鍵送出第二個原請求'
    await expect(page.getByText(modifierHint, { exact: true })).toBeVisible()
    await composer.fill(keyboardText)
    await composer.press('Enter')
    await expect(composer).toHaveValue(keyboardText + '\n')
    await composer.press('ControlOrMeta+Enter')
    await expect(composer).toHaveValue('')
    const saved = await page.evaluate(async () => (await window.yuki.boot()).preferences)
    expect(saved).toMatchObject({
      timeZone: 'system',
      theme: 'dark',
      backdrop: 'aurora',
      transparency: 0,
      reducedMotion: true,
      notifyProactive: false,
      sendKey: 'command-enter',
    })
    await captureViewport(app, page, test.info().outputPath('settings-platform-send-key.png'))
    await writeFile(
      test.info().outputPath('settings-platform.json'),
      JSON.stringify(
        {
          platform,
          trayLabel,
          modEnter,
          enterHint,
          modifierHint,
          saved,
          diagnosticMessages: snapshot.local.messages,
        },
        null,
        2,
      ),
    )
    // 6: the 「桌面」 backdrop an earlier version kept is read as 「無」, which is what it drew.
    await app.evaluate(({ app }) => {
      const path = process.getBuiltinModule('node:path')
      const require = process
        .getBuiltinModule('node:module')
        .createRequire(path.join(app.getAppPath(), 'package.json'))
      const Database = require('better-sqlite3') as typeof import('better-sqlite3')
      const db = new Database(path.join(app.getPath('userData'), 'desktop.sqlite3'))
      const row = db.prepare("SELECT value FROM preferences WHERE key='appearance'").get() as {
        value: string
      }
      db.prepare("UPDATE preferences SET value=? WHERE key='appearance'").run(
        JSON.stringify({ ...JSON.parse(row.value), backdrop: 'desktop' }),
      )
      db.close()
    })
    await app.close()
    app = await rig.launch('settings')
    page = await app.firstWindow()
    await expect(
      page.getByRole('textbox', { name: `和 ${await activeCharacterName(page)} 說點什麼` }),
    ).toBeVisible()
    await expect(page.getByText(modifierHint, { exact: true })).toBeVisible()
    expect(await page.evaluate(async () => (await window.yuki.boot()).preferences)).toEqual({
      ...saved,
      backdrop: 'plain',
    })
    await expect(page.locator('html')).toHaveAttribute('data-backdrop', 'plain')
    await page.keyboard.press('ControlOrMeta+,')
    await category(page, '外觀').click()
    await expect(
      page
        .getByRole('radiogroup', { name: '對話背景', exact: true })
        .getByRole('radio', { name: '無', exact: true }),
    ).toBeChecked()
    success = true
  } finally {
    await app.close().catch(() => {})
    await rig.close(success)
  }
})

test('settings categories remain keyboard reachable in all four themes and small workspaces', async () => {
  test.setTimeout(120000)
  const rig = await yukiFixture(),
    app = await rig.launch('settings-visual')
  let success = false
  try {
    const page = await app.firstWindow()
    await pairUI(page, rig.base, await rig.code())
    await page.keyboard.press('ControlOrMeta+,')
    for (const mode of ['light', 'dark', 'opaque', 'contrast'] as const) {
      await contentSize(app, page, 1440, 900)
      await category(page, '外觀').click()
      await page
        .getByRole('radio', { name: mode === 'dark' ? '深色' : '淺色', exact: true })
        .click()
      await chooseTransparency(page, mode === 'opaque' ? 0 : 70)
      for (const [label, value] of [
        ['增加對比', mode === 'contrast'],
        ['減少動態', true],
      ] as const) {
        const toggle = page.getByRole('switch', { name: label, exact: true })
        if ((await toggle.getAttribute('aria-checked')) !== String(value)) await toggle.click()
      }
      for (const [width, height] of [
        [1440, 900],
        [1100, 760],
        [960, 492],
      ] as const) {
        const viewportMethod = await contentSize(app, page, width, height)
        if (viewportMethod === 'electron-device-emulation')
          await expect
            .poll(() => page.evaluate(() => [innerWidth, innerHeight]))
            .toEqual([width, height])
        for (const name of ['一般', '外觀', '通知', '更新', '所有 Yuki', '進階']) {
          await category(page, name).click()
          await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
          await captureViewport(
            app,
            page,
            test
              .info()
              .outputPath(
                `${process.platform}-${mode}-settings-${name}-${width}x${height}${viewportMethod === 'electron-device-emulation' ? '-emulated' : ''}.png`,
              ),
          )
        }
      }
    }
    await page.keyboard.press('ControlOrMeta+1')
    await expect(
      page.getByRole('textbox', { name: `和 ${await activeCharacterName(page)} 說點什麼` }),
    ).toBeVisible()
    success = true
  } finally {
    await app.close().catch(() => {})
    await rig.close(success)
  }
})

test('a workspace command at the settings commit uses the current App state and original draft', async () => {
  test.setTimeout(120000)
  const rig = await yukiFixture(),
    app = await rig.launch('settings-command-commit')
  let success = false
  try {
    const page = await app.firstWindow()
    await pairUI(page, rig.base, await rig.code())
    await contentSize(app, page, 1440, 900)
    const original = await currentConnection(page)
    const draft = '設定提交邊界仍保留的原草稿'
    const composer = page.getByRole('textbox', {
      name: `和 ${await activeCharacterName(page)} 說點什麼`,
      exact: true,
    })
    await composer.fill(draft)
    const committed = await page.evaluate(
      () =>
        new Promise<{
          atCommit: { settingsVisible: boolean }
          afterCommand: { settingsVisible: boolean; worksVisible: boolean }
        }>((resolve) => {
          const visible = (element: Element | null) =>
            !!element &&
            element.getClientRects().length > 0 &&
            getComputedStyle(element).visibility !== 'hidden'
          const observer = new MutationObserver(() => {
            const settings = document.querySelector('section[aria-label="設定"]')
            if (!settings) return
            observer.disconnect()
            const atCommit = { settingsVisible: visible(settings) }
            window.dispatchEvent(new CustomEvent('yuki:command', { detail: 'works' }))
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                resolve({
                  atCommit,
                  afterCommand: {
                    settingsVisible: visible(document.querySelector('section[aria-label="設定"]')),
                    worksVisible: visible(
                      document.querySelector('[role="tablist"][aria-label="工作來源"]'),
                    ),
                  },
                })
              }),
            )
          })
          observer.observe(document.getElementById('root')!, { childList: true, subtree: true })
          window.dispatchEvent(new CustomEvent('yuki:command', { detail: 'settings' }))
        }),
    )
    await writeFile(
      test.info().outputPath('settings-command-commit.json'),
      JSON.stringify({ original, draft, committed }, null, 2) + '\n',
    )
    expect(committed.atCommit.settingsVisible).toBe(true)
    expect(committed.afterCommand.settingsVisible).toBe(false)
    expect(committed.afterCommand.worksVisible).toBe(true)
    await expect(page.getByRole('tablist', { name: '工作來源', exact: true })).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('settings-command-workspace.png') })
    await page.keyboard.press('ControlOrMeta+1')
    await expect(composer).toHaveValue(draft)
    const recovered = await currentConnection(page)
    expect(recovered).toMatchObject({
      characterId: original.characterId,
      personId: original.personId,
      bindingId: original.bindingId,
      conversationId: original.conversationId,
    })
    await writeFile(
      test.info().outputPath('settings-command-original-draft.json'),
      JSON.stringify({ original, recovered, draft: await composer.inputValue() }, null, 2) + '\n',
    )
    success = true
  } finally {
    await app.close().catch(() => {})
    await rig.close(success)
  }
})

test('full-window settings hide the workspace and restore its draft, reader position and layout', async () => {
  test.setTimeout(120000)
  const rig = await yukiFixture({ character: true }),
    app = await rig.launch('settings-workspace')
  let success = false
  try {
    const page = await app.firstWindow()
    await pairUI(page, rig.base, await rig.code())
    const seeded = await fetch(rig.base + '/__test/history?count=61', { method: 'POST' })
    expect(seeded.status).toBe(200)
    await page.reload()
    await contentSize(app, page, 1440, 900)
    const draft = '設定導覽切換仍保留的原角色草稿'
    const composer = page.getByRole('textbox', {
      name: '和 ' + (await activeCharacterName(page)) + ' 說點什麼',
      exact: true,
    })
    await composer.fill(draft)
    const sidebar = page.getByRole('navigation', { name: '主要導覽', exact: true })
    const divider = page.getByRole('separator', { name: '調整側邊欄', exact: true })
    await divider.focus()
    await page.keyboard.press('ArrowRight')
    await expect(divider).toHaveAttribute('aria-valuenow', '264')
    await page.getByRole('button', { name: '詳情', exact: true }).click()
    const inspector = page.getByRole('complementary', { name: '詳情', exact: true })
    await expect(inspector).toBeVisible()
    const log = page.getByRole('log', { name: '對話訊息', exact: true })
    await expect(log.locator('article[data-event-id]')).toHaveCount(50)
    const readerBefore = await log.evaluate((node) => {
      node.scrollTop = (node.scrollHeight - node.clientHeight) / 2
      return { top: node.scrollTop, height: node.scrollHeight, viewport: node.clientHeight }
    })
    expect(readerBefore.top).toBeGreaterThan(0)
    await page.keyboard.press('ControlOrMeta+,')
    await expect(sidebar).toBeHidden()
    await expect(inspector).toBeHidden()
    await expect(page.getByRole('navigation', { name: '設定分類', exact: true })).toBeVisible()
    await expect(page.locator('section[aria-label="設定"] > header > strong')).toHaveText('設定')
    await expect(page.getByRole('button', { name: '側邊欄', exact: true })).toHaveCount(0)
    await captureViewport(app, page, test.info().outputPath('settings-single-navigation.png'))
    await page.getByRole('button', { name: '返回', exact: true }).click()
    await expect(composer).toHaveValue(draft)
    await expect(inspector).toBeVisible()
    await expect(divider).toHaveAttribute('aria-valuenow', '264')
    await expect.poll(() => log.evaluate((node) => node.scrollTop)).toBe(readerBefore.top)
    const readerAfter = await log.evaluate((node) => ({
      top: node.scrollTop,
      height: node.scrollHeight,
      viewport: node.clientHeight,
    }))
    await page.getByRole('button', { name: '放大詳情', exact: true }).click()
    await expect(page.getByRole('button', { name: '還原版面', exact: true })).toBeVisible()
    await page.keyboard.press('ControlOrMeta+,')
    await expect(sidebar).toBeHidden()
    await expect(page.getByRole('navigation', { name: '設定分類', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '返回', exact: true }).click()
    await expect(page.getByRole('button', { name: '還原版面', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '還原版面', exact: true }).click()
    await page.keyboard.press('ControlOrMeta+,')
    await expect(page.getByRole('navigation', { name: '設定分類', exact: true })).toBeVisible()
    await page.keyboard.press('ControlOrMeta+2')
    await expect(page.getByRole('navigation', { name: '設定分類', exact: true })).toHaveCount(0)
    await expect(page.getByRole('tablist', { name: '工作來源', exact: true })).toBeVisible()
    await page.keyboard.press('ControlOrMeta+1')
    await expect(composer).toHaveValue(draft)
    await page.keyboard.press('ControlOrMeta+,')
    const method = await contentSize(app, page, 960, 492)
    await expect(sidebar).toBeHidden()
    await expect(page.getByRole('button', { name: '側邊欄', exact: true })).toHaveCount(0)
    await expect(category(page, '一般')).toBeVisible()
    await captureViewport(app, page, test.info().outputPath('settings-small-' + method + '.png'))
    await page.getByRole('button', { name: '返回', exact: true }).click()
    await expect(inspector).toBeVisible()
    await expect(composer).toBeHidden()
    await inspector.getByRole('button', { name: '關閉詳情', exact: true }).click()
    await expect(composer).toHaveValue(draft)
    await writeFile(
      test.info().outputPath('settings-workspace.json'),
      JSON.stringify(
        {
          readerBefore,
          readerAfter,
          draft,
          sidebarWidth: 264,
          narrowViewportMethod: method,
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
