/** Renders of every control in its states, light and dark, to set beside macOS and iOS. Run only
 *  on request: GALLERY_OUT=<dir> npx playwright test tests/e2e/control-gallery.spec.ts
 *  Each file is <control>-<state>-<theme>.png. */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const out = process.env.GALLERY_OUT!
test.use({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 })

async function open(page: Page, theme: string, sheet = false) {
  await page.goto(
    `http://127.0.0.1:4178/control-gallery.html?theme=${theme}${sheet ? '&sheet' : ''}`,
  )
  await expect(page.locator('html[data-ready]')).toBeAttached()
  await page.mouse.move(1390, 890)
  await page.waitForTimeout(800)
}

const centre = async (target: Locator) => {
  const box = (await target.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

test('control gallery', async ({ page }) => {
  test.skip(!out, 'Set GALLERY_OUT to render the gallery')
  test.setTimeout(240000)
  mkdirSync(out, { recursive: true })
  for (const theme of ['light', 'dark']) {
    await open(page, theme)
    const shot = (name: string, state: string) =>
      page
        .locator(`[data-shot="${name}"]`)
        .screenshot({ path: join(out, `${name}-${state}-${theme}.png`), animations: 'allow' })
    // Held where `target` is, moved by `dx` once pressed; let go after the render.
    const held = async (name: string, state: string, target: Locator, dx = 0) => {
      const at = await centre(target)
      await page.mouse.move(at.x, at.y)
      await page.mouse.down()
      if (dx) {
        for (let step = 1; step <= 8; step++) await page.mouse.move(at.x + (dx * step) / 8, at.y)
      }
      await page.waitForTimeout(450)
      await shot(name, state)
      await page.mouse.up()
      await page.mouse.move(1390, 890)
      await page.waitForTimeout(700)
    }
    for (const variant of ['secondary', 'primary', 'destructive', 'plain']) {
      const name = `button-${variant}`
      await shot(name, 'rest+disabled')
      await held(name, 'pressed', page.locator(`[data-shot="${name}"] button`).first())
    }
    await shot('button-sizes', 'rest')
    await page.waitForTimeout(500)
    await shot('button-loading', 'loading')
    await shot('toolbar', 'rest')
    await held('toolbar', 'pressed', page.getByRole('button', { name: '搜尋' }))
    await shot('text-field', 'rest+disabled')
    await page.getByRole('textbox', { name: '名稱' }).click()
    await page.keyboard.type('Yuki')
    await shot('text-field', 'focused')
    await page.mouse.click(1390, 890)
    await shot('select', 'rest+disabled')
    await shot('checkbox', 'on+off+disabled')
    await shot('disclosure', 'open')
    await shot('banner', 'rest')
    await shot('empty-state', 'rest')
    await shot('settings', 'rest')
    await page.locator('[data-shot="tooltip"] button').hover()
    await page.waitForTimeout(1500)
    await shot('tooltip', 'shown')
    await page.mouse.move(1390, 890)
    await shot('toggle', 'off+on+disabled')
    await held('toggle', 'pressed', page.getByRole('switch', { name: '關' }))
    await held('toggle', 'dragged', page.getByRole('switch', { name: '關' }), 14)
    await shot('segmented', 'rest')
    const selected = page.locator('[data-shot="segmented"] [aria-selected="true"]')
    await held('segmented', 'pressed', selected)
    await held('segmented', 'dragged', selected, 34)
    await shot('segmented-disabled', 'disabled')
    await shot('slider', 'rest+disabled')
    const thumb = page.locator('[data-shot="slider"] [role="slider"]').first()
    const track = (await thumb.boundingBox())!
    const value = Number(await thumb.getAttribute('aria-valuenow'))
    const at = { x: track.x + (track.width * value) / 100, y: track.y + track.height / 2 }
    for (const [state, dx] of [
      ['pressed', 0],
      ['dragged', 50],
    ] as const) {
      await page.mouse.move(at.x, at.y)
      await page.mouse.down()
      for (let step = 1; step <= 8; step++) await page.mouse.move(at.x + (dx * step) / 8, at.y)
      await page.waitForTimeout(450)
      await shot('slider', state)
      await page.mouse.up()
      await page.mouse.move(1390, 890)
      await page.waitForTimeout(900)
    }
    await shot('composer', 'empty')
    await shot('composer-ready', 'ready')
    await held(
      'composer-ready',
      'send-pressed',
      page.locator('[data-shot="composer-ready"] [data-send]'),
    )
    await page.screenshot({ path: join(out, `gallery-all-${theme}.png`) })

    await open(page, theme, true)
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await page.waitForTimeout(800)
    const box = (await dialog.boundingBox())!
    await page.screenshot({
      path: join(out, `sheet-open-${theme}.png`),
      clip: { x: box.x - 40, y: box.y - 40, width: box.width + 80, height: box.height + 80 },
    })
  }
})
