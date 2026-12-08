import { expect, test, type Locator, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { dockGlass } from '../fixtures/dock-glass'

const regressions = 'http://127.0.0.1:4178/renderer-regressions.html'
const gallery = 'http://127.0.0.1:4178/components.html'
const evidence: Record<string, unknown> = {}

test.afterAll(async () => {
  await writeFile(
    test.info().outputPath('liquid-glass.json'),
    JSON.stringify(evidence, null, 2) + '\n',
  )
})

// Each pane's glass is its role's material (meniscus-glass: roles.ts, materials.ts, macos.ts):
//   dock: the macOS Dock's (a control, a toolbar, the composer): it bends once, its rim adds 76
//     (dark) or 65 (light) levels at the top's outermost pixel and 7 or 7.5 at 3pt, and it takes
//     the Dock's colour;
//   held: a control held under the finger, the same rim, clear (no colour of its own);
//   wide: a sheet (`macos.pane`) past 200pt across, read as a sheet of glass the window floats:
//     no rim, the Dock's colour;
//   spotlight: the command palette (`macos.spotlight`, a menu's glass): its rim a table whose
//     top's outermost pixel adds 75.5 (dark) or 68.3 (light), its colour raised 1.86 times.
const looks = {
  dock: { edge: { dark: 76, light: 65 }, gain: { dark: 1.08, light: 1.2 }, slack: 0 },
  held: { edge: { dark: 76, light: 65 }, gain: { dark: 1, light: 1 }, slack: 2 },
  wide: { edge: { dark: 0, light: 0 }, gain: { dark: 1.08, light: 1.2 }, slack: 0 },
  spotlight: { edge: { dark: 75.5, light: 68.3 }, gain: { dark: 1.86, light: 1.86 }, slack: 0 },
} as const
async function expectLiquidGlass(name: string, pane: Locator, look: keyof typeof looks = 'dock') {
  const theme =
    (await pane.evaluate(() => document.documentElement.dataset.theme)) === 'dark'
      ? 'dark'
      : 'light'
  const { edge, gain, slack } = looks[look]
  // 1: refracting glass.
  await expect(pane).toHaveAttribute('data-refracting', 'true', { timeout: 5000 })
  // A pane growing out of a button is read once it has its own corners.
  await expect.poll(() => pane.evaluate((element) => element.getAnimations().length)).toBe(0)
  const glass = await dockGlass(pane)
  evidence[name] = glass
  expect(glass.backdrop).toMatch(/url\(/)
  expect(glass.bends).toBe(1)
  expect(glass.rim?.added).toBe(true)
  // A held control is small: the middle of its top lies between device pixels, a degree or two
  // off the vertical, where the rim falls 28 levels in 15° (dock.ts), so it reads a few under.
  expect(Math.abs(glass.rim!.edge - edge[theme])).toBeLessThanOrEqual(2 + slack)
  // Its tail, pressed thinner than the Dock's (dock.ts), adds nothing 3pt in (the Dock's 7–7.5).
  expect(Math.abs(glass.rim!.inside)).toBeLessThanOrEqual(1 + slack / 2)
  expect(glass.gain).toBeCloseTo(gain[theme], 2)
}

// 2: transparency off turns every pane into solid material.
async function expectSolid(page: Page, pane: Locator) {
  await page.evaluate(() => (document.documentElement.dataset.opaque = 'true'))
  await expect(pane).not.toHaveAttribute('data-refracting', 'true')
  expect(await pane.evaluate((element) => getComputedStyle(element).backdropFilter)).toBe('none')
  const alpha = await pane.evaluate((element) => {
    const sample = document.createElement('canvas').getContext('2d')!
    sample.fillStyle = getComputedStyle(element).backgroundColor
    sample.fillRect(0, 0, 1, 1)
    return sample.getImageData(0, 0, 1, 1).data[3]! / 255
  })
  expect(alpha).toBe(1)
  await page.evaluate(() => delete document.documentElement.dataset.opaque)
}

async function brightness(
  page: Page,
  clip: { x: number; y: number; width: number; height: number },
) {
  const shot = await page.screenshot({ clip })
  return page.evaluate(async (bytes) => {
    const image = new Image()
    image.src = 'data:image/png;base64,' + bytes
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    const data = context.getImageData(0, 0, image.width, image.height).data
    let sum = 0
    for (let k = 0; k < data.length; k += 4) sum += data[k]! + data[k + 1]! + data[k + 2]!
    return sum / (data.length / 4) / 3
  }, shot.toString('base64'))
}

test('every floating conversation pane is lit liquid glass', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.goto(`${regressions}?case=conversation-glass`)
  await expect(page.getByText('幫我整理一下這週的訪談筆記。', { exact: true })).toBeVisible()
  await page.evaluate(() =>
    (
      window as unknown as { regression: { connection(state: 'online'): void } }
    ).regression.connection('online'),
  )
  const composer = page.locator('[data-region="composer"] > [data-glass="field"]')
  await expectLiquidGlass('composer', composer)
  // Q1 of the 液态玻璃组件统一 task book: bubbles and work cards are content, with no lens: only
  // frosted, by the backdrop blurred once (frosted-bubbles), not a filter of their own.
  for (const content of [
    page.locator('article[data-event-id="34"] [data-surface="bubble"]'),
    page.locator('[data-surface="work-card"]').first(),
  ])
    await expect(content).toHaveCSS('backdrop-filter', 'none')
  await page.screenshot({ path: test.info().outputPath('conversation-light.png') })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  await expectLiquidGlass('composer-dark', composer)
  await page.screenshot({ path: test.info().outputPath('conversation-dark.png') })

  await expectSolid(page, composer)
})

test('a conversation from another platform ends in a glass notice, not a frosted slab', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.goto(`${regressions}?case=conversation-glass&readonly=1`)
  const notice = page.locator('[data-floating-footer]')
  await expect(notice.getByText(/這是你在 QQ/)).toBeVisible()
  await expectLiquidGlass('readonly', notice)
  await page.screenshot({ path: test.info().outputPath('readonly-notice.png') })
  await expectSolid(page, notice)
})

test('dialogs, the command palette and controls share the glass without long tasks, and pairing lies on the window', async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 640 })
  await page.goto(gallery)
  await page.evaluate(() => {
    const long: number[] = []
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) long.push(entry.duration)
    }).observe({ type: 'longtask' })
    ;(window as unknown as { longTasks: number[] }).longTasks = long
  })
  await page.getByRole('button', { name: '開啟對話框', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expectLiquidGlass('dialog', dialog, 'wide')
  // 8: opening the pane builds its lens without a long task.
  const long = await page.evaluate(() => (window as unknown as { longTasks: number[] }).longTasks)
  evidence.dialogLongTasks = long
  expect(long.filter((duration) => duration > 100)).toEqual([])
  await page.screenshot({ path: test.info().outputPath('dialog.png') })
  await expectSolid(page, dialog)
  await page.keyboard.press('Escape')
  // 1, as revised by the 液态玻璃组件统一 task book: a control is glass while it is held.
  for (const [kind, control] of [
    ['toggle', page.getByRole('switch').first()],
    [
      'segment',
      page.locator('[data-glass="segment"]').first().locator('..').locator('button').first(),
    ],
  ] as const) {
    const box = (await control.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await expectLiquidGlass(kind, page.locator(`[data-glass="${kind}"]`).first(), 'held')
    await page.mouse.up()
  }
  // The slider's held thumb bends too, but draws its own rim (slider-v2.md), none in the map.
  const slider = page.getByRole('slider').first(),
    thumb = slider.locator('[data-glass="slider"]'),
    box = (await thumb.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await expect(thumb).toHaveAttribute('data-refracting', 'true')
  expect(await thumb.evaluate((element) => getComputedStyle(element).backdropFilter)).toMatch(
    /^url\(/,
  )
  expect((await dockGlass(thumb)).rim!.edge).toBe(0)
  await page.mouse.up()

  await page.goto(`${regressions}?case=palette`)
  const palette = page.locator('dialog[data-glass="palette"]')
  await expectLiquidGlass('palette', palette, 'spotlight')
  await page.screenshot({ path: test.info().outputPath('palette.png') })
  await expectSolid(page, palette)

  // Pairing is a page, not a pane over one (hig-audit.md §6): it lies on the window, no glass but
  // its buttons'.
  await page.goto('http://127.0.0.1:4178/pairing-regressions.html')
  await expect(page.locator('[data-page="connection"]').first()).toBeVisible()
  await expect(
    page.locator('[data-page="connection"] [data-glass]:not([data-glass="control"])'),
  ).toHaveCount(0)
  await page.screenshot({ path: test.info().outputPath('pairing.png') })
})

test("the floating macOS sidebar is a pane's glass, untinted; a flush one is not glass", async ({
  page,
}) => {
  await page.goto(`${regressions}?case=settings-transition`)
  const sidebar = page.locator('[data-glass="sidebar"]')
  await expect(sidebar).toBeVisible()
  const glass = (platform: string) =>
    sidebar.evaluate((element, platform) => {
      document.documentElement.dataset.platform = platform
      const style = getComputedStyle(element)
      return { filter: style.backdropFilter, fill: style.backgroundColor, shadow: style.boxShadow }
    }, platform)
  // 9: on macOS it floats as the `sidebar` role's glass (a pane's, blurred by its size: 20pt at a
  // sidebar's), no tint, no shadow.
  const floating = await glass('darwin')
  expect(floating.filter).toMatch(/^blur\(20px\)/)
  expect(floating.fill).toBe('rgba(0, 0, 0, 0)')
  expect(floating.shadow).toBe('none')
  // On Windows and Linux the sidebar lies flush with the window, divided by a hairline.
  expect((await glass('win32')).filter).toBe('none')
})

test('no pane disperses, and blue buttons are tinted glass lit like the rest', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.goto(`${regressions}?case=conversation-glass`)
  await expect(page.getByText('幫我整理一下這週的訪談筆記。', { exact: true })).toBeVisible()
  // Dispersion cost a red and a blue bend on every frame; the Dock parts no colours (measured).
  const composer = page.locator('[data-region="composer"] > [data-glass="field"]')
  await expect(composer).toHaveAttribute('data-refracting', 'true')
  const bubble = page.locator('article[data-event-id="34"] [data-surface="bubble"]')
  const glass = await dockGlass(composer)
  evidence.bends = { composer: glass }
  // The bevel's bend alone.
  expect(glass.bends).toBe(1)
  // Content bends nothing at all (Q1 of the 液态玻璃组件统一 task book): it is only frosted, by the
  // backdrop blurred once, with no filter of its own.
  expect(await bubble.evaluate((element) => getComputedStyle(element).backdropFilter)).toBe('none')

  await page.goto(gallery)
  const primary = page.getByRole('button', { name: '開啟對話框', exact: true })
  const look = (button: Locator) =>
    button.evaluate((node) => ({
      glass: node.dataset.glass,
      filter: getComputedStyle(node).backdropFilter,
      fill: getComputedStyle(node).backgroundImage,
      tint: getComputedStyle(node).backgroundColor,
    }))
  // A small piece of the Dock's glass, the accent laid through it at 38% (as the send button with
  // something to send): no gradient in the colour, depth from its rim.
  await expect(primary).toHaveAttribute('data-refracting', 'true')
  const lit = await look(primary)
  evidence.tinted = lit
  expect(lit.glass).toBe('control')
  expect(lit.filter).toMatch(/#meniscus-glass-\d/)
  expect(lit.fill).toBe('none')
  expect(lit.tint).toMatch(/ 0\.38\)$/)
  // The rim nearest the pointer catches more light, as on clear glass.
  const box = (await primary.boundingBox())!
  const edge = { x: box.x + box.width - 14, y: box.y, width: 8, height: 2 }
  await page.mouse.move(5, 5)
  await page.waitForTimeout(100)
  const far = await brightness(page, edge)
  await page.mouse.move(edge.x + 4, edge.y - 6)
  await page.waitForTimeout(100)
  const near = await brightness(page, edge)
  evidence.tintedPointer = { far, near }
  // (Gently: its amount is glass-edges.spec.ts's.)
  expect(near).toBeGreaterThan(far)
  // Disabled, it keeps its glass; only its ink fades.
  expect((await look(page.getByRole('button', { name: '停用', exact: true }))).filter).not.toBe(
    'none',
  )
})
