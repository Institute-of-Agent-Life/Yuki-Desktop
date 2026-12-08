/** Whole windows of the real app over a drawn picture, light and dark, to set beside the controls'
 *  gallery (control-gallery.spec.ts). Run only on request, with a backend (README):
 *  GALLERY_OUT=<dir> npx playwright test tests/e2e/window-gallery.spec.ts
 *  Each file is window-<view>-<theme>.png. */
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pairUI, yukiFixture } from '../fixtures/backend'
import { category, sidebar } from '../fixtures/navigation'
import { picture } from '../fixtures/pictures'

const out = process.env.GALLERY_OUT!

async function settings(page: Page, tab: string) {
  if (!(await page.locator('#settings-panel').count())) await page.keyboard.press('ControlOrMeta+,')
  await page.locator('#settings-panel').waitFor()
  await category(page, tab).click()
}
async function leaveSettings(page: Page) {
  if (await page.locator('#settings-panel').count())
    await page.getByRole('button', { name: '返回', exact: true }).click()
}
async function go(page: Page, label: string) {
  await leaveSettings(page)
  await (await sidebar(page)).getByText(label, { exact: true }).first().click()
}
async function size(app: ElectronApplication, width: number, height: number) {
  await app.evaluate(
    ({ BrowserWindow }, { width, height }) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(width, height),
    { width, height },
  )
}

test('window gallery', async () => {
  test.skip(!out, 'Set GALLERY_OUT to render the windows')
  test.setTimeout(600000)
  mkdirSync(out, { recursive: true })
  const rig = await yukiFixture({ character: true, computer: process.platform !== 'win32' }),
    app = await rig.launch('window-gallery')
  try {
    const page = await app.firstWindow()
    await pairUI(page, rig.base, await rig.code())
    for (let i = 0; i < 3; i++) await fetch(`${rig.base}/__test/work`, { method: 'POST' })
    await expect(page.getByText('Desktop reference reply', { exact: true }).first()).toBeVisible()
    await size(app, 1280, 820)
    const path = join(out, 'berries.png')
    await writeFile(path, await picture(page, 'berries'))
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as never
    }, path)
    await settings(page, '外觀')
    await page.getByRole('button', { name: '加入圖片…', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('data-backdrop', 'custom')
    for (const [shade, theme] of [
      ['淺色', 'light'],
      ['深色', 'dark'],
    ] as const) {
      const shot = async (name: string) => {
        await page.waitForTimeout(700)
        await page.screenshot({ path: join(out, `window-${name}-${theme}.png`) })
      }
      await settings(page, '外觀')
      await page
        .getByRole('radiogroup', { name: '主題', exact: true })
        .getByRole('radio', { name: shade, exact: true })
        .click()
      await shot('settings')
      await go(page, '桌面對話')
      await shot('chat')
      await page.getByRole('button', { name: '搜尋已載入內容', exact: true }).click()
      await shot('search')
      await page.keyboard.press('Escape')
      await (await sidebar(page)).getByRole('button', { name: '切換 Yuki', exact: true }).click()
      await expect(page.getByRole('menu', { name: 'Yuki' })).toBeVisible()
      await shot('role-menu')
      await page.keyboard.press('Escape')
      await go(page, '工作')
      await page
        .locator('[data-region="content"] button')
        .filter({ hasText: 'Desktop reference work' })
        .first()
        .click()
      await page.getByRole('button', { name: '取消工作', exact: true }).first().click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await shot('cancel-dialog')
      await page.keyboard.press('Escape')
      const close = page.locator('[data-region="inspector"]').getByLabel('關閉詳情').first()
      if (await close.isVisible()) await close.click()
      await go(page, '桌面對話')
      const toggle = page.getByRole('button', { name: '側邊欄', exact: true })
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await shot('sidebar-collapsed')
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await size(app, 980, 760)
      await page.waitForTimeout(500)
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await shot('sidebar-floating')
      await toggle.click()
      await size(app, 1280, 820)
      await page.waitForTimeout(500)
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
    }
  } finally {
    await app.close()
    await rig.close(true)
  }
})
