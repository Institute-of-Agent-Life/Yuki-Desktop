import { expect, test, type Locator, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'

// 液态玻璃组件统一任务书 (2026-11-12), step 3: one filter per tier, ending in the seal, and glass
// that materialises by bending in. Failure cases 2, 4 and 12. The tiers are the final glass's
// (docs/reports/2026-11-23-liquid-glass §15): regular panes, sheets over the page, and the lens of a held control.
// On the Mac a sheet is no glass but the window's opaque face (meniscus-glass 0.2.0, as macOS 27
// draws it, scripts/native-ab): what opens over the page as glass is a palette or a menu. The lens
// is a held slider's thumb (`ios.slider.lens` on the Mac too since meniscus-glass 0.2.1).
const evidence: Record<string, unknown> = {}
test.afterAll(async () => {
  await writeFile(
    test.info().outputPath('glass-tiers.json'),
    JSON.stringify(evidence, null, 2) + '\n',
  )
})

const regressions = 'http://127.0.0.1:4178/renderer-regressions.html'
const gallery = 'http://127.0.0.1:4178/components.html'

// A pane's filter with its own lens named alike, so panes of one tier can be compared.
const filter = (pane: Locator) =>
  pane.evaluate((element) =>
    getComputedStyle(element).backdropFilter.replace(/meniscus-glass-\d+/, 'lens'),
  )
const frost = (page: Page) =>
  page.evaluate(() => {
    document.documentElement.dataset.material = 'vibrancy'
    document.documentElement.dataset.opaque = 'false'
  })

test('every pane of a tier bends, blurs and seals the same way', async ({ page }) => {
  const tiers: Record<string, Record<string, string>> = { regular: {}, sheet: {}, lens: {} }
  await page.goto(`${regressions}?case=conversation-glass`)
  await expect(page.getByText('幫我整理一下這週的訪談筆記。', { exact: true })).toBeVisible()
  await frost(page)
  const composer = page.locator('[data-region="composer"] > [data-glass="field"]')
  await expect(composer).toHaveAttribute('data-refracting', 'true')
  tiers.regular!.composer = await filter(composer)
  tiers.regular!.toolbar = await filter(
    page.locator('[data-region="toolbar"] [data-glass="bar"]').first(),
  )

  await page.goto(gallery)
  await frost(page)
  const thumb = page.locator('[data-glass="slider"]').first()
  const box = (await thumb.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await expect(thumb).toHaveAttribute('data-refracting', 'true')
  tiers.lens!['held slider'] = await filter(thumb)
  await page.mouse.up()
  await page.getByRole('button', { name: '開啟對話框', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  // The Mac's sheet: no glass, so no filter.
  await expect(dialog).toHaveCSS('backdrop-filter', 'none')
  await page.keyboard.press('Escape')

  await page.goto(`${regressions}?case=palette`)
  await frost(page)
  const palette = page.locator('dialog[data-glass="palette"]')
  await expect(palette).toHaveAttribute('data-refracting', 'true')
  tiers.sheet!.palette = await filter(palette)

  await page.goto('http://127.0.0.1:4178/role-switcher.html')
  await frost(page)
  await page.getByRole('button', { name: '切換 Yuki', exact: true }).click()
  const menu = page.getByRole('menu')
  await expect(menu).toHaveAttribute('data-refracting', 'true')
  tiers.sheet!.menu = await filter(menu)
  evidence.tiers = tiers

  // 2: one filter per tier, each ending in the seal while the frost is on, its blur its role's
  // material's (meniscus-glass: materials.ts, macos.ts). A pane that carries text is blurred by
  // its size (Apple's clear glass: the composer's about 11pt), a toolbar's group by the Dock's
  // 2pt, a menu by 14pt (meniscus-glass 0.2.1: `macos.menu.app`, read over a bar of the accent
  // laid under the native menu), and the palette in a window by the thick tier's 32pt
  // (meniscus-glass 0.2.0, docs/controls.md: `--glass-sheet`): the same chain, its blur aside.
  expect(tiers.regular!.composer).toMatch(/^blur\((?:9|1\d)(?:\.5)?px\)/)
  expect(tiers.regular!.toolbar).toMatch(/^blur\(2px\)/)
  expect(tiers.sheet!.palette).toMatch(/^blur\(32px\)/)
  expect(tiers.sheet!.menu).toMatch(/^blur\(14px\)/)
  for (const [tier, panes] of Object.entries(tiers)) {
    const filters = new Set(
      Object.values(panes).map((value) =>
        tier === 'lens' ? value : value.replace(/^blur\([\d.]+px\)/, 'blur()'),
      ),
    )
    expect([...filters], tier).toHaveLength(1)
    expect([...filters][0], tier).toMatch(/url\("#lens"\)/)
    expect([...filters][0], tier).toMatch(/url\("#meniscus-seal"\)$/)
  }
  expect(tiers.regular!.composer).not.toBe(tiers.lens!['held slider'])
  expect(tiers.regular!.composer).not.toBe(tiers.sheet!.palette)

  // 4: asked to be opaque, no pane filters at all.
  await page.evaluate(() => (document.documentElement.dataset.opaque = 'true'))
  await expect(menu).toHaveCSS('backdrop-filter', 'none')
})

// The Mac's sheet is no glass (meniscus-glass 0.2.0, as macOS 27 draws it): a menu is the pane that
// opens over the page in glass here.
for (const reduced of [false, true])
  test(`a pane materialises by bending in${reduced ? ', at once with reduced motion' : ''}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' })
    await page.goto('http://127.0.0.1:4178/role-switcher.html')
    await page.evaluate(() => {
      const state = window as unknown as { bends: number[] }
      state.bends = []
      const record = () => {
        const menu = document.querySelector('[role="menu"]')
        const id = menu && getComputedStyle(menu).backdropFilter.match(/#(meniscus-glass-\d+)/)?.[1]
        const warp = id && document.getElementById(id)?.querySelector('feDisplacementMap')
        if (warp) state.bends.push(Number(warp.getAttribute('scale')))
        requestAnimationFrame(record)
      }
      requestAnimationFrame(record)
    })
    await page.getByRole('button', { name: '切換 Yuki', exact: true }).click()
    await expect(page.getByRole('menu')).toHaveAttribute('data-refracting', 'true')
    await page.waitForTimeout(800)
    const bends = await page.evaluate(() => (window as unknown as { bends: number[] }).bends)
    evidence[`bends-${reduced ? 'reduced' : 'normal'}`] = bends
    const full = bends.at(-1)!
    expect(full).toBeGreaterThan(0)
    // 12: the bend rises frame by frame to its full strength, never straight from nothing to all of
    // it; with reduced motion it is whole from the first frame.
    if (reduced) expect(bends[0]).toBe(full)
    else {
      const rising = bends.filter((value) => value > 0 && value < full)
      expect(rising.length).toBeGreaterThanOrEqual(3)
      for (const [index, value] of bends.slice(1).entries())
        expect(value).toBeGreaterThanOrEqual(bends[index]! - 0.01)
    }
  })
