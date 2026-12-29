import { navigate, category } from '../fixtures/navigation'
import { activeCharacterName } from '../fixtures/active-character'
import { crashElectron } from '../fixtures/electron-process'
import { captureViewport, contentSize } from '../fixtures/visual'
import { expect, test, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import {
  currentConnection,
  pairUI,
  waitForAcceptedMessage,
  waitForMainEnded,
  yukiFixture,
} from '../fixtures/backend'
import { forwardProxy } from '../fixtures/forward-proxy'
import { chooseTransparency } from '../fixtures/transparency'
import type { Home } from '../../src/shared/api'

const openQQEntry = (page: Page) => navigate(page, /^QQ 私聊 ·/)

async function open(page: Page, text = '') {
  await page.keyboard.press('ControlOrMeta+k')
  const dialog = page.getByRole('dialog', { name: '指令面板', exact: true }),
    input = dialog.getByRole('combobox')
  await expect(input).toBeFocused()
  await input.fill(text)
  return { dialog, input }
}

test('palette searches only actual loaded entries and exact-event verification never opens the next event after deletion', async () => {
  test.setTimeout(150000)
  const rig = await yukiFixture(),
    proxy = await forwardProxy(rig.base, '/palette'),
    app = await rig.launch('palette-messages')
  let success = false
  try {
    const page = await app.firstWindow()
    await pairUI(page, proxy.base, await rig.code())
    const source = (await (
      await fetch(`${rig.base}/__test/qq-entry`, { method: 'POST' })
    ).json()) as { event_id: number; conversation_id: string }
    let palette = await open(page, 'QQ 原入口')
    await expect(palette.dialog.getByRole('option')).toHaveCount(0)
    expect(
      proxy.calls.some((call) =>
        call.path.includes(`/conversations/${source.conversation_id}/events`),
      ),
    ).toBe(false)
    await page.keyboard.press('Escape')
    await openQQEntry(page)
    await expect(page.getByText('QQ 原入口的真實帳本內容', { exact: true })).toBeVisible()
    await navigate(page, '桌面對話')
    const composer = page.getByRole('textbox', {
      name: `和 ${await activeCharacterName(page)} 說點什麼`,
    })
    await composer.fill('新的桌面訊息不會移除已載入的 QQ 搜尋內容')
    await page.getByRole('button', { name: '送出', exact: true }).click()
    await expect(page.getByText('Desktop reference reply', { exact: true })).toBeVisible()
    await composer.focus()
    palette = await open(page, 'QQ 原入口')
    await expect(palette.dialog.getByRole('option')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(composer).toBeFocused()
    palette = await open(page, 'QQ 原入口')
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect(palette.dialog).not.toBeVisible()
    await expect(
      page
        .getByRole('region', { name: '原訊息舞台' })
        .locator(`article[data-event-id="${source.event_id}"]`),
    ).toBeVisible()
    await page.keyboard.press('ControlOrMeta+,')
    await page.getByRole('button', { name: '返回', exact: true }).click()
    await expect(
      page
        .getByRole('region', { name: '原訊息舞台' })
        .locator(`article[data-event-id="${source.event_id}"]`),
    ).toBeVisible()
    await contentSize(app, page, 960, 720)
    await page.keyboard.press('ControlOrMeta+Shift+e')
    const inspector = page.getByRole('complementary', { name: '詳情', exact: true })
    await expect(inspector.getByRole('button', { name: '關閉詳情', exact: true })).toHaveText(
      '返回',
    )
    await expect(composer).toBeHidden()
    await page.keyboard.press('ControlOrMeta+1')
    await expect(composer).toBeVisible()
    await expect(inspector).toBeHidden()
    await page.screenshot({ path: test.info().outputPath('narrow-palette-return-to-chat.png') })
    const nextResponse = await fetch(`${rig.base}/__test/qq-entry`, { method: 'POST' })
    expect(nextResponse.status).toBe(200)
    const next = (await nextResponse.json()) as { event_id: number; conversation_id: string }
    expect(next.conversation_id).toBe(source.conversation_id)
    await openQQEntry(page)
    await expect(page.locator(`article[data-event-id="${next.event_id}"]`)).toBeVisible()
    await navigate(page, '桌面對話')
    palette = await open(page, 'QQ 原入口')
    const original = palette.dialog.locator(
      `[data-id="message/${source.conversation_id}/${source.event_id}"]`,
    )
    await original.hover()
    await expect(original).toHaveAttribute('aria-selected', 'true')
    // The app hears of the deletion neither from its stream nor from a read of home: home carries
    // the conversation's new revision, and its loaded pages, the next event's included, would be
    // set aside as out of date. (A read of home comes whenever anything refreshes the window, as
    // the reply to the message sent above arriving does on a slow machine.)
    const home = '/client/v1/home?works=active'
    proxy.pauseActive('/client/v1/stream?works=active')
    proxy.faults.holdResponses.add(home)
    await fetch(`${rig.base}/__test/events/${source.event_id}`, { method: 'DELETE' })
    await page.keyboard.press('Enter')
    await expect(palette.dialog.getByRole('alert')).toHaveText('引用的訊息無法讀取')
    await expect(original).toHaveCount(0)
    // The palette is meniscus-glass's Palette (0.2.1): once the chosen result is gone none is
    // chosen, and Enter opens nothing until an arrow, the pointer or the query chooses again. The
    // next event, now in sight, is neither chosen nor opened.
    const nextResult = palette.dialog.locator(
      `[data-id="message/${source.conversation_id}/${next.event_id}"]`,
    )
    await expect(nextResult).toBeVisible()
    await expect(palette.dialog.locator('[aria-selected="true"]')).toHaveCount(0)
    await page.keyboard.press('Enter')
    await expect(palette.dialog).toBeVisible()
    await expect(palette.dialog.locator('[aria-selected="true"]')).toHaveCount(0)
    await expect(palette.dialog.getByRole('alert')).toHaveText('引用的訊息無法讀取')
    // An arrow chooses again: ↓ the first result.
    await page.keyboard.press('ArrowDown')
    await expect(palette.dialog.getByRole('option').first()).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(
      proxy.calls.some(
        (call) =>
          call.path.includes(`after=${source.event_id - 1}`) && call.path.includes('limit=1'),
      ),
    ).toBe(true)
    await expect(palette.dialog).toBeVisible()
    proxy.resumeActive('/client/v1/stream?works=active')
    proxy.faults.holdResponses.delete(home)
    proxy.releaseResponses(home)
    await page.keyboard.press('Escape')
    await openQQEntry(page)
    await expect(page.locator(`article[data-event-id="${source.event_id}"]`)).toHaveCount(0)
    await expect(page.locator(`article[data-event-id="${next.event_id}"]`)).toBeVisible()
    success = true
  } finally {
    await app.close().catch(() => {})
    await proxy.close()
    await rig.close(success)
  }
})

// A conversation hint received while hidden can be dropped, can fetch an unseen page,
// or can update the latest page but leave a previously visited anchor showing a deletion.
test('restoring a hidden entry reconciles its latest page and a cached search anchor', async () => {
  const rig = await yukiFixture(),
    proxy = await forwardProxy(rig.base, '/history'),
    app = await rig.launch('palette-history')
  let success = false
  const stream = '/client/v1/stream?works=active'
  try {
    const page = await app.firstWindow()
    await pairUI(page, proxy.base, await rig.code())
    const { characterId } = await currentConnection(page)
    const add = async () => {
      const response = await fetch(`${rig.base}/__test/qq-entry`, { method: 'POST' })
      expect(response.ok).toBe(true)
      return (await response.json()) as { event_id: number; conversation_id: string }
    }
    const first = await add()
    const target = await add()
    const cid = target.conversation_id
    expect(first.conversation_id).toBe(cid)
    const original = page.locator(`article[data-event-id="${first.event_id}"]`)
    const anchor = page.locator(`article[data-event-id="${target.event_id}"]`)
    const jump = async () => {
      await navigate(page, '桌面對話')
      const { dialog } = await open(page, 'QQ 原入口')
      await dialog.locator(`[data-id="message/${cid}/${target.event_id}"]`).click()
      await expect(page.getByRole('button', { name: '回到最新訊息' })).toBeVisible()
      await expect(anchor).toBeVisible()
    }
    await openQQEntry(page)
    await expect(anchor).toBeVisible()
    await jump()
    await expect(original).toBeVisible()
    await page.getByRole('button', { name: '回到最新訊息' }).click()
    await expect(original).toBeVisible()
    // Deliver just the committed entry, without a broad sync masking a stale history key.
    expect(proxy.pauseActive(stream)).toBeGreaterThan(0)
    const win = await app.browserWindow(page)
    await win.evaluate((w) => w.hide())
    // macOS can omit the hide event. The next hint carries native visibility.
    await expect.poll(() => win.evaluate((w) => w.isVisible())).toBe(false)
    const start = proxy.calls.length
    const deleted = await fetch(`${rig.base}/__test/events/${first.event_id}`, { method: 'DELETE' })
    expect(deleted.ok).toBe(true)
    const entry = await page.evaluate(
      async ({ characterId, cid }) => {
        const home = await window.yuki.client.read<Home>(characterId, { kind: 'home' })
        if (!home.ok) throw Error(home.code)
        return home.value.entries.find((item) => item.conversation_id === cid)
      },
      { characterId, cid },
    )
    expect(entry).toBeDefined()
    const notice = await page.evaluateHandle(() => ({
      seen: new Promise<void>((resolve) => {
        const dispose = window.yuki.client.onHint((_id, kind) => {
          if (kind === 'conversation') {
            dispose()
            resolve()
          }
        })
      }),
    }))
    proxy.replay('conversation', entry)
    await notice.evaluate(({ seen }) => seen)
    expect(await page.evaluate(() => window.yuki.windowShown())).toBe(false)
    const reads = () => proxy.calls.slice(start).filter((call) => call.path.includes('/events?'))
    const hiddenReads = reads().length
    expect(hiddenReads).toBe(0)
    await app.evaluate(({ app }) => app.emit('activate'))
    await expect.poll(() => page.evaluate(() => window.yuki.windowShown())).toBe(true)
    await expect(original).toHaveCount(0)
    await expect(anchor).toBeVisible()
    await jump()
    await expect(original).toHaveCount(0)
    await writeFile(
      test.info().outputPath('palette-history.json'),
      JSON.stringify({
        hiddenReads,
        totalReads: reads().length,
        latestAndAnchorReconciled: true,
      }),
    )
    success = true
  } finally {
    proxy.resumeActive(stream)
    await app.close()
    await proxy.close()
    await rig.close(success)
  }
})

test(
  'real cached work and immutable artifacts open through Enter and the stage shortcut; wake uses the original command',
  { tag: '@unix-manager' },
  async () => {
    test.setTimeout(150000)
    const rig = await yukiFixture({ computer: true }),
      app = await rig.launch('palette-resources')
    let success = false
    try {
      const page = await app.firstWindow()
      await pairUI(page, rig.base, await rig.code())
      await fetch(`${rig.base}/__test/work-scenario`, { method: 'POST' })
      await page
        .getByRole('textbox', { name: `和 ${await activeCharacterName(page)} 說點什麼` })
        .fill('請建立原工作整合測試')
      await page.getByRole('button', { name: '送出', exact: true }).click()
      const connection = await currentConnection(page)
      const submitted = await waitForAcceptedMessage(
        page,
        connection.characterId,
        '請建立原工作整合測試',
      )
      const receipt = await waitForMainEnded(page, connection.characterId, submitted.requestId)
      expect(receipt.event_id).toBe(submitted.eventId)
      if (!receipt.work) throw Error('Original Work association is missing')
      await expect(page.getByText('需要你提供城市', { exact: true }).first()).toBeVisible()
      await page.keyboard.press('ControlOrMeta+2')
      await expect(page.getByRole('button', { name: /原工作整合測試/ }).first()).toBeVisible()
      let palette = await open(page, '原工作整合測試')
      const work = palette.dialog.locator('[role="option"][data-id^="work/"]')
      await expect(work).toHaveCount(1)
      await expect(work).toHaveAttribute('data-id', `work/${receipt.work.work_id}`)
      await work.hover()
      await page.keyboard.press('ControlOrMeta+Enter')
      await expect(
        page
          .getByRole('complementary', { name: '詳情' })
          .getByText('需要你提供城市', { exact: true })
          .first(),
      ).toBeVisible()
      await expect(page.getByRole('button', { name: '還原版面', exact: true })).toBeVisible()
      await page.keyboard.press('ControlOrMeta+Shift+e')
      await fetch(`${rig.base}/__test/artifacts`, { method: 'POST' })
      await page.keyboard.press('ControlOrMeta+4')
      await expect(page.getByRole('button', { name: /same\s*\.md/ }).first()).toBeVisible()
      palette = await open(page, 'same.md')
      let files = palette.dialog.locator('[role="option"][data-id^="file/"]')
      await expect(files).toHaveCount(2)
      const ids = await files.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-id')))
      expect(new Set(ids).size).toBe(2)
      await files.first().hover()
      await page.keyboard.press('Enter')
      await expect(palette.dialog).not.toBeVisible()
      await expect(
        page.getByText(/Original immutable content|Different immutable content/).first(),
      ).toBeVisible()
      palette = await open(page, 'same.md')
      files = palette.dialog.locator('[role="option"][data-id^="file/"]')
      await files.first().hover()
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('ControlOrMeta+Enter')
      await expect(page.getByRole('button', { name: '還原版面', exact: true })).toBeVisible()
      await expect(
        page
          .getByRole('complementary', { name: '詳情' })
          .getByText(/Original immutable content|Different immutable content/)
          .first(),
      ).toBeVisible()
      await contentSize(app, page, 960, 720)
      palette = await open(page, '喚醒')
      await expect(
        palette.dialog.getByRole('option', {
          name: `喚醒 ${await activeCharacterName(page)} 的電腦`,
          exact: true,
        }),
      ).toHaveCount(1)
      await page.keyboard.press('Enter')
      await expect(page.getByRole('button', { name: '接手', exact: true })).toBeVisible()
      const commands = () =>
        page.evaluate(async () => {
          const c = await window.yuki.client.connections()
          if (!c.ok) throw Error(c.code)
          const r = await window.yuki.client.computerCommands(c.value[0]!.characterId)
          if (!r.ok) throw Error(r.code)
          return r.value
        })
      await expect
        .poll(async () => (await commands()).filter((item) => item.command.action === 'wake'))
        .toEqual([expect.objectContaining({ state: 'result', problem: null })])
      success = true
    } finally {
      await app.close().catch(() => {})
      await rig.close(success)
    }
  },
)

test('palette navigation preserves the original unsaved prompt guard', async () => {
  const rig = await yukiFixture({ character: true, prompts: true }),
    app = await rig.launch('palette-prompt')
  let success = false
  try {
    const page = await app.firstWindow()
    await pairUI(page, rig.base, await rig.code())
    await navigate(page, `關於 ${await activeCharacterName(page)}`)
    await page.getByRole('button', { name: '編輯提示詞', exact: true }).click()
    const editor = page.getByRole('textbox', { name: 'SOUL.md 內容', exact: true })
    await expect(editor).toHaveAttribute('aria-readonly', 'false')
    await editor.click()
    await page.keyboard.press('ControlOrMeta+A')
    await page.keyboard.insertText('尚未儲存的原角色提示詞')
    const settings = await open(page, '開啟設定')
    const selectedSettings = settings.dialog.getByRole('option', { selected: true })
    await test.info().attach('settings-palette-option-aria', {
      body: await selectedSettings.ariaSnapshot(),
      contentType: 'text/plain',
    })
    await test.info().attach('settings-palette-option-dom', {
      body: await selectedSettings.evaluate((element) => element.outerHTML),
      contentType: 'text/html',
    })
    await expect(
      settings.dialog.getByRole('option', { name: '開啟設定', exact: true }),
    ).toHaveCount(1)
    await page.keyboard.press('Enter')
    const guard = page.getByRole('dialog', { name: '要儲存變更嗎？', exact: true })
    await expect(guard).toBeVisible()
    await guard.getByRole('button', { name: '取消', exact: true }).click()
    await expect(editor).toHaveText('尚未儲存的原角色提示詞')
    await open(page, '開啟設定')
    await page.keyboard.press('Enter')
    await guard.getByRole('button', { name: '不儲存', exact: true }).click()
    await expect(category(page, '一般')).toBeVisible()
    success = true
  } finally {
    await crashElectron(app).catch(() => {})
    await app.close().catch(() => {})
    await rig.close(success)
  }
})

test('palette geometry, keyboard focus and footer remain usable across themes, small windows and zoom', async () => {
  test.setTimeout(120000)
  const rig = await yukiFixture(),
    app = await rig.launch('palette-visual')
  let success = false
  try {
    const page = await app.firstWindow()
    await pairUI(page, rig.base, await rig.code())
    await page
      .getByRole('textbox', { name: `和 ${await activeCharacterName(page)} 說點什麼` })
      .fill('可搜尋的真實訊息')
    await page.getByRole('button', { name: '送出', exact: true }).click()
    await expect(page.getByText('Desktop reference reply', { exact: true })).toBeVisible()
    for (const mode of ['light', 'dark', 'opaque', 'contrast'] as const) {
      await contentSize(app, page, 1440, 900)
      await page.keyboard.press('ControlOrMeta+,')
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
      await page.getByRole('button', { name: '返回', exact: true }).click()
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
        const palette = await open(page)
        await expect(palette.dialog).toHaveCSS('width', '640px')
        await expect(palette.dialog).toHaveCSS('top', height < 600 ? '16px' : '120px')
        // The search field is the palette's row of 52pt (meniscus-glass's Spotlight).
        await expect(palette.input.locator('..')).toHaveCSS('height', '52px')
        await expect(
          palette.dialog.getByText('只搜尋這台電腦已載入的內容', { exact: true }),
        ).toBeInViewport()
        await page.keyboard.press('ArrowDown')
        await expect(palette.input).toBeFocused()
        await captureViewport(
          app,
          page,
          test
            .info()
            .outputPath(
              `${process.platform}-${mode}-palette-${width}x${height}${viewportMethod === 'electron-device-emulation' ? '-emulated' : ''}.png`,
            ),
        )
        await page.keyboard.press('Escape')
      }
    }
    await contentSize(app, page, 960, 640)
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1.5),
    )
    const palette = await open(page)
    await expect(palette.dialog).toHaveCSS('width', '576px')
    await expect(
      palette.dialog.getByText('只搜尋這台電腦已載入的內容', { exact: true }),
    ).toBeInViewport()
    const footer = await palette.dialog
      .getByText('只搜尋這台電腦已載入的內容', { exact: true })
      .boundingBox()
    expect(footer).not.toBeNull()
    expect(footer!.y + footer!.height).toBeLessThanOrEqual(await page.evaluate(() => innerHeight))
    // Electron's native capture includes the full zoomed surface; the CDP
    // screenshot clip is expressed in unzoomed coordinates on this platform.
    const capture = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toDataURL(),
    )
    await writeFile(
      test.info().outputPath('darwin-palette-150-percent-native.png'),
      Buffer.from(capture.split(',')[1]!, 'base64'),
    )
    await page.keyboard.press('Escape')
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1),
    )
    success = true
  } finally {
    await app.close().catch(() => {})
    await rig.close(success)
  }
})
